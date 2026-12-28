import { serialize, deserialize } from 'node:v8'
import { kernel, run, record, OP, ordinal, partitionPage, textFields } from './mse-core.mjs'
/** Format-6 persistent trees keep collection size out of the atomic manifest and every page bounded. */
import { hash as digest, randomUUID } from 'node:crypto'
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { LearningError, MAX_STORE_BYTES, check } from '../src/store.mjs'
import { commitMemoryFile, syncMemoryDirectory } from './storage.mjs'
import { V5_BUCKETS, V5_TURN_FACT_BUCKETS, storedDirectoryValid, storedUsageValid,
  readStoredObject, readStoredObjectValue, putStoredObject, withReadTrace, withStoredObjectBatch, syncStoredObjects,
  updateStoredRequestIndex, getV5MigrationSource, isV5Manifest, v5RequestObjectReferences } from './storage-v5.mjs'
import { postingDelta } from './posting-delta.mjs'
import { entryRecallFeatures, queryRecallFeatures, recallCandidatesFromFeatures } from './recall-index.mjs'
import { createIndexedReader, visitIndexedRows, recallPageBytes } from './recall-entry-page.mjs'

export const V6_STORAGE_SCHEMA = 'mse-growth-store-v1'
export const V6_COLLECTION_PAGE_ROWS = 256
export const V6_COLLECTION_PAGE_BYTES = 256 * 1024
export const V6_ENTRY_USAGE_LIMIT = 256
const HASH = /^[a-f0-9]{64}$/u
const ENTRY_ID = /^mem_[a-f0-9]{24}$/u
const hash = value => digest('sha256', value, 'hex')
const jsonBytes = value => Buffer.from(JSON.stringify(value), 'utf8')
const bucketOf = route => Number.parseInt(route.slice(0, 2), 16)
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const HEX_BRANCH = /^[a-f0-9]$/u
const compareText = (left, right) => left < right ? -1 : left > right ? 1 : 0
export const v6StrategyHistoryKey = row => `${row.turnKey}\u0000${row.scope}\u0000${row.qualification}`
  + `\u0000${row.id}\u0000${row.version}`

const emptyCollection = depth => ({ kind: 'collection-leaf', depth, rows: [] })
const collectionPageFits = (rows, depth) => rows.length <= V6_COLLECTION_PAGE_ROWS
  && Buffer.byteLength(JSON.stringify({ kind: 'collection-leaf', depth, rows }), 'utf8')
    <= V6_COLLECTION_PAGE_BYTES

// Cache structural validation with the file identity. Cached rows are read-only here.
function validateCollectionNode(node) {
  check(plainObject(node) && Number.isInteger(node.depth) && node.depth >= 0 && node.depth <= 64,
    'invalid_memory')
  const { depth } = node
  if (node.kind === 'collection-leaf') {
    if (node[recallPageBytes] === undefined) check(Array.isArray(node.rows) && node.rows.length <= V6_COLLECTION_PAGE_ROWS
      && node.rows.every((row, index) => Array.isArray(row) && row.length === 3
        && typeof row[0] === 'string' && row[0].length > 0 && row[0].length <= 256
        && Number.isSafeInteger(row[1]) && row[1] >= 0
        && (index === 0 || compareText(node.rows[index - 1][0], row[0]) < 0))
      && (collectionPageFits(node.rows, depth)
        || node.rows.length === 1 && Buffer.byteLength(JSON.stringify(node), 'utf8') <= MAX_STORE_BYTES),
    'invalid_memory')
    return node
  }
  check(node.kind === 'collection-branch' && depth < 64 && plainObject(node.children), 'invalid_memory')
  const names = Object.keys(node.children)
  check(names.length > 0, 'invalid_memory')
  for (const key of names) check(HEX_BRANCH.test(key) && HASH.test(node.children[key]),'invalid_memory')
  return node
}

const decodeCollection = bytes => validateCollectionNode(JSON.parse(bytes.toString('utf8')))
const decodePage=createIndexedReader({compactOnIdle:true})
let sealed
const activeReader = () => sealed ??= (process.getBuiltinModule?.('node:worker_threads')?.workerData?.type === 'mse-scan')
const decodeIndexedCollection = (bytes,hash,selection,stat) =>
  validateCollectionNode(decodePage(bytes,hash,selection,selection && activeReader() ? stat : null))
decodeIndexedCollection.sector = (...args) => {
  if (!activeReader()) return
  const leaf = decodePage.sector(...args)
  return leaf && validateCollectionNode(leaf)
}

function collectionNode(root, reference, depth, decode = decodeCollection, wanted = null, scratch = undefined, selection = null) {
  if (reference === null) return emptyCollection(depth)
  const node = readStoredObjectValue(root, reference, decode,
    decode === decodeIndexedCollection ? decodeCollection : null, wanted, scratch, selection)
  check(node.depth === depth, 'invalid_memory')
  return node
}

const shallowJsonCopy = value => Array.isArray(value) ? value.slice() : { ...value }

function copyCollectionValue(value) {
  if (value === null || typeof value !== 'object') return value
  const copy = shallowJsonCopy(value)
  const pending = [copy]
  // Historical JSON can be nested deeper than structuredClone's native stack can handle.
  while (pending.length) {
    const node = pending.pop()
    for (const key of Object.keys(node)) {
      const child = node[key]
      if (child === null || typeof child !== 'object') continue
      const owned = shallowJsonCopy(child)
      node[key] = owned
      pending.push(owned)
    }
  }
  return copy
}

// The three V6 trees share one I/O adapter. The wire schemas and property
// order stay fixed because page references address the exact JSON bytes.
const trees = [
  {prefix:'collection',field:'rows',read:collectionNode,key:row=>row[0]},
  {prefix:'feature',field:'rows',read:featureNode,key:row=>row[0]},
  {prefix:'posting',field:'ids',read:postingNode,key:id=>id},
]
function writePage(root, kind, depth, rows) {
  const {prefix,field,key}=trees[kind]
  const bytes=jsonBytes({kind:prefix+'-leaf',depth,[field]:rows})
  const action=kernel().page_action(kind,depth,rows.length,bytes.length)
  if(action===0)return null
  if(action===1)return putStoredObject(root,bytes)
  check(action===2,'capacity')
  const children={}
  for(const [selector,childDepth,group] of partitionPage(kind,depth,rows,row=>hash(key(row)))) {
    children[selector]=writePage(root,kind,childDepth,group)
  }
  check(Object.keys(children).length,'capacity')
  return putStoredObject(root,{kind:prefix+'-branch',depth,children})
}
function editPage(root, kind, reference, depth, key, replacement, route=hash(key)) {
  const t=trees[kind],api=kernel()
  const node=t.read(root,reference,depth)
  if(node.kind===t.prefix+'-branch'){
    const nextDepth=depth+api.route_width(kind)
    const selector=route.slice(depth,nextDepth)
    const child=node.children[selector]??null
    const next=editPage(root,kind,child,nextDepth,key,replacement,route)
    const children={...node.children}
    const op=api.patch_child(Object.keys(children).length,child===null,next===null)
    if(op===0)return null
    if(op===1)children[selector]=next
    else delete children[selector]
    return putStoredObject(root,{kind:t.prefix+'-branch',depth,children})
  }
  const rows=node[t.field]
  const order=run(OP.edit,textFields([key,...rows.map(t.key)],[Number(replacement===null)]))
  return writePage(root,kind,depth,Array.from(order,i=>i===rows.length?replacement:rows[i]))
}
function buildCollectionNode(root,depth,rows) {
  return writePage(root,0,depth,rows.toSorted((a,b)=>compareText(a[0],b[0])))
}
function updateCollectionNode(root,ref,depth,key,value,sequence) {
  return editPage(root,0,ref,depth,key,value===null?null:[key,sequence,value])
}

function lookupCollection(root, roots, key) {
  if (typeof key !== 'string') return undefined
  const route = hash(key)
  let reference = roots === null ? null : roots[bucketOf(route)]
  let depth = roots === null ? 0 : 2
  while (reference !== null) {
    const node = collectionNode(root, reference, depth)
    if (node.kind === 'collection-leaf') {
      const row = node.rows.find(item => item[0] === key)
      return row === undefined ? undefined : { sequence: row[1], value: row[2] }
    }
    reference = node.children[route.slice(depth, depth + 1)] ?? null
    depth += 1
  }
  return undefined
}

// In-memory page depth travels with validated entries; a derived lookup never opens the source tree again.
const entryPageDepth = new WeakMap()
export function tidyPageFor(entry) {
  const depth = entryPageDepth.get(entry)
  return depth === undefined ? null : hash(entry.id).slice(0, depth)
}

export function* v6EntryPages(root, reference, prefix, after) {
  if (reference === null || (prefix <= after && !after.startsWith(prefix))) return
  const node = collectionNode(root, reference, prefix.length)
  if (node.kind === 'collection-leaf') {
    if (prefix > after) yield { prefix, entries: node.rows.map(row => copyCollectionValue(row[2])) }
    return
  }
  for (const key of Object.keys(node.children).sort()) {
    yield* v6EntryPages(root, node.children[key], prefix + key, after)
  }
}

function walkCollection(root, reference, depth, rows, markEntries, references, scratch = undefined) {
  if (reference === null) return
  // Keep at most one more than the cache limit so the caller can reject oversize proofs.
  if (references && references.length <= 512) references.push(reference)
  const node = collectionNode(root, reference, depth, decodeCollection, scratch ? 0 : null, scratch)
  if (node.kind === 'collection-leaf') {
    if (markEntries) for (const row of node.rows) entryPageDepth.set(row[2], depth)
    if (typeof rows === 'function') rows(node.rows)
    else rows.push(...node.rows)
    return
  }
  for (const selector of Object.keys(node.children).sort()) {
    walkCollection(root, node.children[selector], depth + 1, rows, markEntries, references, scratch)
  }
}

function collectionOrder(rows, key, sequence) {
  if (!rows.length) return []
  const keys = new Map(), data = new Uint32Array(rows.length * 3)
  for (let i = 0; i < rows.length; i++) {
    const n = sequence(rows[i])
    check(Number.isSafeInteger(n) && n >= 0, 'invalid_memory')
    data[i*3] = ordinal(keys, key(rows[i]))
    data[i*3+1] = n
    data[i*3+2] = Math.floor(n / 4294967296)
  }
  try { return Array.from(run(OP.collection, data), i => rows[i]) }
  catch { check(false, 'invalid_memory') }
}

function collectionRows(root, roots, expectedCount, markEntries = false, references = null) {
  const rows = []
  for (const reference of roots) if (reference !== null) walkCollection(root, reference, 2, rows, markEntries, references)
  check(rows.length === expectedCount, 'invalid_memory')
  return collectionOrder(rows, row => row[0], row => row[1]).map(row => row[2])
}

// A request-local tape. It owns only selected bytes, never a borrowed page,
// and parses at most one batch. If a mixed historical page is encountered,
// entries still have exact values and the lossless fallback codec is used.
function lookupCollectionMany(root, roots, keys, capture) {
  const found = new Map()
  let tape, cursor = 0, count = 0
  let compatibilityBytes = 0
  const take = (id, sequence, depth, bytes, start, size) => {
    // Preserve the original public snapshot API. Only the memory store
    // requests the packed internal form.
    if (capture === 'text') {
      const text = bytes.toString('utf8', start, start+size)
      compatibilityBytes += text.length
      if (!kernel().keep_frame(keys.size,1,compatibilityBytes)) capture = false
      found.set(id,{sequence,depth,value:JSON.parse(text),raw:capture?text:undefined})
      return
    }
    const next = cursor + size + 1
    const capacity = capture ? kernel().frame_capacity(keys.size,tape?.length??0,next+1) : 0
    if (!capacity) capture = false
    if (!capture) {
      const value = JSON.parse(bytes.toString('utf8', start, start+size))
      found.set(id, {sequence, depth, value, raw:undefined})
      return
    }
    if (!tape || next+1 > tape.length) {
      const grown = Buffer.alloc(capacity)
      tape?.copy(grown,0,0,cursor)
      tape = grown
    }
    tape[cursor] = count === 0 ? 91 : 44
    bytes.copy(tape, cursor+1, start, start+size)
    cursor = next
    found.set(id,{sequence,depth,value:null,raw:count++})
  }
  const byBucket = new Map()
  for (const key of keys) {
    const bucket = bucketOf(hash(key))
    const group = byBucket.get(bucket) ?? []
    group.push(key)
    byBucket.set(bucket, group)
  }
  // One traversal owns one buffer. Indexed leaves are exhausted before
  // the next descent. The tape and parsed rows own their data.
  let scratch
  const visit = (reference, depth, wanted) => {
    if (reference === null || wanted.length === 0) return
    // Each bucket is visited once. Keep matched rows while a transient page can be released.
    const borrow = kernel().borrow_page(depth,wanted.length,keys.size)
    const node = collectionNode(root, reference, depth, decodeIndexedCollection, wanted.length,
      borrow ? (scratch?.length ? scratch : scratch = decodePage.scratch()) : undefined,wanted)
    if (node.kind === 'collection-leaf') {
      if (node[recallPageBytes] !== undefined) visitIndexedRows(node, wanted, take)
      else {
        const keysNeeded = new Set(wanted)
        for (const [id,sequence,value] of node.rows) if (keysNeeded.has(id)) {
          found.set(id, {sequence, depth, value:copyCollectionValue(value), raw:undefined})
        }
      }
      return
    }
    const groups = new Map()
    for (const key of wanted) {
      const selector = hash(key).slice(depth, depth + 1)
      const group = groups.get(selector) ?? []
      group.push(key)
      groups.set(selector, group)
    }
    for (const [selector, group] of groups) visit(node.children[selector] ?? null, depth + 1, group)
  }
  for (const [bucket, wanted] of byBucket) visit(roots[bucket], 2, wanted)
  if (!tape) return {found}
  tape[cursor++] = 93
  const rows = JSON.parse(tape.toString('utf8',0,cursor))
  check(rows.length===count, 'invalid_memory')
  for (const row of found.values()) if (row.raw!==undefined) row.value=rows[row.raw]
  return {found, body:capture ? tape.subarray(0,cursor) : undefined}
}

// Ephemeral only. A value returned to the caller never shares an object
// with another call. The binary value codec preserves -0 and unpaired
// UTF-16 units and is never used for a file, setting, or external input.
export function encodeRecallFrame(entries, snapshot = null, takeTape = null) {
  // A complete, validated indexed row already has an exact JSON encoding.
  // Never stringify mutable JS entries. Unsupported pages retain the lossless
  // V8 codec, including signed zero, lone surrogates and historical fields.
  if (snapshot) {
    // Retain exactly the selected bytes. Charging spare tape capacity
    // would eject a second legitimate frame near the 4 MiB total cap.
    const depths = Uint8Array.from(entries, row => entryPageDepth.get(row))
    const order = snapshot.order?.slice()
    const overhead = depths.length+(order?.byteLength??0)
    const slice = snapshot.body
    // Only the store can give up its exclusive Buffer.alloc tape. External
    // snapshots retain the original copy-on-encode contract.
    const body = !slice ? Buffer.from('['+snapshot.join(',')+']') :
      typeof takeTape==='function' ? takeTape(slice) : Buffer.from(slice)
    return {body,depths,order,byteLength:body.length+overhead}
  }
  return serialize([entries, Uint8Array.from(entries, row => entryPageDepth.get(row) ?? 255)])
}

export function decodeRecallFrame(bytes, manifest) {
  const [decoded, depths] = bytes.body
    ? [JSON.parse(typeof bytes.body==='string' ? bytes.body : bytes.body.toString('utf8')), bytes.depths]
    : deserialize(bytes)
  const entries = bytes.order ? Array.from(bytes.order, i => decoded[i]) : decoded
  if (bytes.body) {
    const usage = new Map(manifest.hotState.entryUsage.map(row => [row.id, row]))
    for (const row of entries) if (usage.has(row.id)) applyEntryUsage(row, usage.get(row.id))
  }
  for (let i = 0; i < entries.length; i++) {
    if (depths[i] !== 255) entryPageDepth.set(entries[i], depths[i])
  }
  return entries
}

function buildCollectionRoots(root, values, keyOf) {
  const groups = Array.from({ length: V5_BUCKETS }, () => [])
  const keys = new Set()
  values.forEach((value, sequence) => {
    const key = keyOf(value)
    check(typeof key === 'string' && key.length > 0 && key.length <= 256 && !keys.has(key), 'invalid_memory')
    keys.add(key)
    const row = [key, sequence, value]
    groups[bucketOf(hash(key))].push(row)
  })
  return groups.map(rows => rows.length === 0 ? null : buildCollectionNode(root, 2, rows))
}

function applyCollectionChanges(root, previousRoots, previousCount, nextSequence, changes,
  keyOf, { bulkValues = null } = {}) {
  if (bulkValues !== null) {
    const roots = buildCollectionRoots(root, bulkValues, keyOf)
    return { roots, count: bulkValues.length, nextSequence: bulkValues.length }
  }
  const roots = [...previousRoots]
  let count = previousCount
  for (const change of changes ?? []) {
    const source = change.after ?? change.before
    if (source === null || source === undefined) continue
    const key = keyOf(source)
    const route = hash(key)
    const bucket = bucketOf(route)
    const prior = lookupCollection(root, roots, key)
    const action = kernel().collection_change(change.after === null, prior !== undefined)
    if (action === 0) continue
    if (action === 1) {
      roots[bucket] = updateCollectionNode(root, roots[bucket], 2, key, null, prior.sequence)
      count -= 1
      continue
    }
    const sequence = action === 2 ? nextSequence++ : prior.sequence
    roots[bucket] = updateCollectionNode(root, roots[bucket], 2, key, change.after, sequence)
    if (action === 2) count += 1
  }
  return { roots, count, nextSequence }
}

function copyCore(doc) {
  const excluded = new Set(['format', 'updatedAt', 'entries', 'requests', 'turnFacts', 'problemLoop', 'storage',
    'receipts', 'midTurnReceipts', 'turnUsage', 'methodHistory', 'adaptiveHistory', 'recallStrategyHistory'])
  return Object.fromEntries(Object.entries(doc).filter(([key]) => !excluded.has(key)))
}

const v6HotStateValid=v=>storedUsageValid(v,6)

function usageOverlay(entry) {
  return { id: entry.id, injected: entry.injected, lastInjectedAt: entry.lastInjectedAt,
    methodStats: entry.methodStats ?? null }
}

function usageOnlyEntryChange(change) {
  if (change.before === null || change.after === null) return false
  const withoutUsage = row => {
    const copy = { ...row }
    delete copy.injected
    delete copy.lastInjectedAt
    delete copy.methodStats
    return copy
  }
  return JSON.stringify(withoutUsage(change.before)) === JSON.stringify(withoutUsage(change.after))
}

function applyEntryUsage(entry, usage) {
  entry.injected = usage.injected
  entry.lastInjectedAt = usage.lastInjectedAt
  if (usage.methodStats === null) delete entry.methodStats
  else entry.methodStats = structuredClone(usage.methodStats)
}

export function copyOfferedEntries(entries, ids) {
  if (ids.size === 0) return []
  return entries.filter(entry => ids.has(entry.id)).map(copyCollectionValue)
}

// Metadata-only drafts never iterate the ordered entries. Visit each
// authenticated leaf once. Storage keys and positions still have to be
// globally unique. A historical record whose key is not its id uses the
// original independent checks for physical keys and logical ids instead.
function inspectCatalogue(root, manifest, usageById, validateEntry, collect) {
  const n = manifest.entryCount
  check(kernel().catalogue_mode(manifest.format, n, 0, 1) === 2, 'invalid_memory')
  const tape = new Uint32Array(1 + 5*n)
  const ids = Buffer.from(tape.buffer, 4, 12*n)
  let count = 0, canonical = true
  const consume = rows => {
    for (const [key, sequence, stored] of rows) {
      check(count < n, 'invalid_memory')
      const usage = usageById.get(stored.id)
      const entry = usage === undefined ? stored : { ...stored }
      if (usage !== undefined) applyEntryUsage(entry, usage)
      check(validateEntry(entry) !== false, 'invalid_memory')
      if (key !== entry.id || !ENTRY_ID.test(key)) canonical = false
      if (canonical) {
        check(ids.write(key.slice(4), 12*count, 12, 'hex') === 12, 'invalid_memory')
        const pos = 1 + 3*n + count*2
        tape[pos] = sequence
        tape[pos+1] = Math.floor(sequence / 4294967296)
      }
      count++
      collect(entry)
    }
  }
  // The parser owns the decoded fields. Reuse the byte buffer for the next
  // node and leave the ordinary LRU available for useful foreground queries.
  const scratch = Buffer.alloc(V6_COLLECTION_PAGE_BYTES + 1)
  try {
    for (const ref of manifest.entryRoots) {
      if (ref !== null) walkCollection(root, ref, 2, consume, false, null, scratch)
    }
    if (!canonical) return false
    tape[0] = count
    check(run(OP.catalogueCheck, tape)[0] === 1, 'invalid_memory')
    return true
  } finally {
    scratch.fill(0)
    tape.fill(0)
  }
}

function loadEntries(root, manifest, { validateEntry, comparisonEntries, copyEntries, entryReferences }) {
  const usageById = new Map(manifest.hotState.entryUsage.map(row => [row.id, row]))
  if (entryReferences?.collect && !copyEntries && !comparisonEntries &&
    withReadTrace(root, entryReferences.inventory, () =>
      inspectCatalogue(root, manifest, usageById, validateEntry, entryReferences.collect), true)) return []
  const rows = entryReferences?.inventory
    ? withReadTrace(root, entryReferences.inventory,
      () => collectionRows(root, manifest.entryRoots, manifest.entryCount, copyEntries), true)
    : collectionRows(root, manifest.entryRoots, manifest.entryCount, copyEntries, entryReferences)
  return rows.map(stored => {
    const usage = usageById.get(stored.id)
    const original = usage === undefined ? stored : { ...stored }
    if (usage !== undefined) applyEntryUsage(original, usage)
    // The writer only compares these originals. Ordinary snapshots and drafts get owned rows.
    comparisonEntries?.push(original)
    const entry = copyEntries ? copyCollectionValue(original) : original
    if (copyEntries) entryPageDepth.set(entry, entryPageDepth.get(stored))
    if (usage !== undefined) check(validateEntry?.(entry) !== false, 'invalid_memory')
    return entry
  })
}

const headerFields=new Set(record(OP.catalog,[2])[0])
const usageFields=new Set(['receipts','midTurnReceipts','turnUsage','entryUsage'])
const count=v=>Array.isArray(v)?v.length:-1
const numeric=v=>typeof v==='number'?v:NaN
const reference=v=>v===null||typeof v==='string'&&HASH.test(v)
const referenceCount=v=>Array.isArray(v)&&v.every(reference)?v.length:-1
function commonWidth(v){
  const n=referenceCount(v.entryRoots)
  for(const refs of [v.problemRoots,v.methodHistoryRoots,v.adaptiveHistoryRoots,
    v.recallStrategyHistoryRoots,v.seenEventRoots,v.requestIndexShards,v.recallRoots]){
    if(referenceCount(refs)!==n)return -1
  }
  return n
}
export function isV6Manifest(v){
  const hot=v?.hotState
  // These empty vectors admit a scalar ABI with no ticket/overlay strings.
  // Vectors containing data use the same full directory reader as V5.
  if(!plainObject(v)||!plainObject(hot)||count(v.turnFactOrder)!==0||count(hot.entryUsage)!==0||
    count(v.activeRequests)!==0||count(v.requestProjection)!==0||count(v.materialLatest)!==0)
    return storedDirectoryValid(v,6)
  const core=v.coreRefs
  return !!kernel().idle_directory(v.format===6?6:0,v.storageSchema===V6_STORAGE_SCHEMA,
    typeof v.generation==='string'?v.generation.length:-1,Number.isFinite(v.updatedAt),
    Object.keys(v).every(k=>headerFields.has(k))&&Object.keys(hot).every(k=>usageFields.has(k)),
    plainObject(core)&&Object.entries(core).every(([k,r])=>/^[A-Za-z][A-Za-z0-9]{0,31}$/u.test(k)
      &&typeof r==='string'&&HASH.test(r)),reference(v.problemHeader)&&reference(v.migrationSource),
    commonWidth(v),referenceCount(v.turnFactBuckets),numeric(v.turnFactCount),
    count(hot.receipts),count(hot.midTurnReceipts),count(hot.turnUsage),
    numeric(v.requestCount),numeric(v.nextRequestSequence),numeric(v.entryCount),numeric(v.nextEntrySequence),
    numeric(v.problemCount),numeric(v.nextProblemSequence),numeric(v.methodHistoryCount),numeric(v.nextMethodHistorySequence),
    numeric(v.adaptiveHistoryCount),numeric(v.nextAdaptiveHistorySequence),
    numeric(v.recallStrategyHistoryCount),numeric(v.nextRecallStrategyHistorySequence),
    numeric(v.seenEventCount),numeric(v.nextSeenEventSequence))
}

const FEATURE_PAGE_ROWS = 256
const FEATURE_INLINE_IDS = 16
const FEATURE_INLINE_BYTES = 2 * 1024
const POSTING_PAGE_BYTES = V6_COLLECTION_PAGE_BYTES
const emptyFeatureLeaf = depth => ({ kind: 'feature-leaf', depth, rows: [] })
const inlinePostingFits = ids => !!kernel().inline_posting(ids.length,
  ids.length<=FEATURE_INLINE_IDS ? Buffer.byteLength(JSON.stringify(ids),'utf8') : 0)

function postingNode(root, reference, depth, cache = null) {
  if (reference === null) return { kind: 'posting-leaf', depth, ids: [] }
  const cached = cache?.get(reference)
  if (cached !== undefined) {
    check(cached.depth === depth, 'invalid_memory')
    return cached
  }
  const node = cache === null ? readStoredObject(root, reference) : readStoredObjectValue(root, reference)
  check(plainObject(node) && node.depth === depth, 'invalid_memory')
  if (node.kind === 'posting-leaf') {
    check(Array.isArray(node.ids)
      && node.ids.every(id => ENTRY_ID.test(id))
      && new Set(node.ids).size === node.ids.length
      && node.ids.every((id, index) => index === 0 || compareText(node.ids[index - 1], id) < 0)
      && Buffer.byteLength(JSON.stringify(node), 'utf8') <= POSTING_PAGE_BYTES, 'invalid_memory')
    cache?.set(reference, node)
    return node
  }
  check(node.kind === 'posting-branch' && depth < 64 && plainObject(node.children)
    && Object.keys(node.children).length > 0
    && Object.entries(node.children).every(([key, ref]) => /^[a-f0-9]$/u.test(key) && HASH.test(ref)),
  'invalid_memory')
  cache?.set(reference, node)
  return node
}

function buildPostingTree(root, depth, ids) {
  return writePage(root,2,depth,[...ids].sort(compareText))
}
function updatePostingTree(root,reference,depth,id,present) {
  return editPage(root,2,reference,depth,id,present?id:null)
}

function postingContains(root, reference, id, cache = null) {
  const route = hash(id)
  let depth = 0
  while (reference !== null) {
    const node = postingNode(root, reference, depth, cache)
    if (node.kind === 'posting-leaf') return node.ids.includes(id)
    reference = node.children[route.slice(depth, depth + 1)] ?? null
    depth += 1
  }
  return false
}

function postingIds(root, reference, expectedCount, cache = null) {
  const cached = cache?.get(reference)
  if (cached !== undefined) {
    check(cached.expectedCount === expectedCount, 'invalid_memory')
    return cached.ids
  }
  const ids = []
  const walk = (hashRef, depth) => {
    if (hashRef === null) return
    const node = postingNode(root, hashRef, depth, cache)
    if (node.kind === 'posting-leaf') { ids.push(...node.ids); return }
    for (const selector of Object.keys(node.children).sort()) walk(node.children[selector], depth + 1)
  }
  walk(reference, 0)
  check(ids.length === expectedCount && new Set(ids).size === ids.length, 'invalid_memory')
  cache?.set(reference, { expectedCount, ids })
  return ids
}

function featureNode(root, reference, depth, cache = null) {
  if (reference === null) return emptyFeatureLeaf(depth)
  const cached = cache?.get(reference)
  if (cached !== undefined) {
    check(cached.depth === depth, 'invalid_memory')
    return cached
  }
  const node = cache === null ? readStoredObject(root, reference) : readStoredObjectValue(root, reference)
  check(plainObject(node) && node.depth === depth, 'invalid_memory')
  if (node.kind === 'feature-leaf') {
    check(Array.isArray(node.rows) && node.rows.length <= FEATURE_PAGE_ROWS
      && node.rows.every(row => Array.isArray(row) && row.length === 4
        && typeof row[0] === 'string' && row[0].length <= 128
        && (row[1] === null ? true : Array.isArray(row[1]) && inlinePostingFits(row[1])
          && row[1].every(id => ENTRY_ID.test(id))
          && new Set(row[1]).size === row[1].length
          && row[1].every((id, index) => index === 0 || compareText(row[1][index - 1], id) < 0))
        && (row[2] === null || HASH.test(row[2]))
        && (row[1] === null ? row[2] !== null : row[2] === null)
        && Number.isSafeInteger(row[3]) && row[3] > 0
        && (row[1] === null ? true : row[3] === row[1].length))
      && new Set(node.rows.map(row => row[0])).size === node.rows.length
      && node.rows.every((row, index) => index === 0 || compareText(node.rows[index - 1][0], row[0]) < 0)
      && Buffer.byteLength(JSON.stringify(node), 'utf8') <= V6_COLLECTION_PAGE_BYTES, 'invalid_memory')
    cache?.set(reference, node)
    return node
  }
  check(node.kind === 'feature-branch' && depth < 64 && plainObject(node.children)
    && Object.keys(node.children).length > 0
    && Object.entries(node.children).every(([key, ref]) => /^[a-f0-9]$/u.test(key) && HASH.test(ref)),
  'invalid_memory')
  cache?.set(reference, node)
  return node
}

function buildFeatureNode(root,depth,rows) {
  return writePage(root,1,depth,rows.toSorted((a,b)=>compareText(a[0],b[0])))
}
function updateFeatureNode(root,reference,depth,feature,inlineIds,postingRoot,count) {
  return editPage(root,1,reference,depth,feature,count===0?null:[feature,inlineIds,postingRoot,count])
}

function lookupFeature(root, roots, feature, cache = null) {
  const route = hash(feature)
  let reference = roots[bucketOf(route)]
  let depth = 2
  while (reference !== null) {
    const node = featureNode(root, reference, depth, cache)
    if (node.kind === 'feature-leaf') return node.rows.find(row => row[0] === feature) ?? null
    reference = node.children[route.slice(depth, depth + 1)] ?? null
    depth += 1
  }
  return null
}

function buildRecallRoots(root, entries) {
  const groups = Array.from({ length: V5_BUCKETS }, () => new Map())
  for (const entry of entries) {
    for (const feature of entryRecallFeatures(entry)) {
      const bucket = bucketOf(hash(feature))
      const ids = groups[bucket].get(feature) ?? new Set()
      ids.add(entry.id)
      groups[bucket].set(feature, ids)
    }
  }
  return groups.map((features, bucket) => {
    if (features.size === 0) return null
    const rows = []
    for (const [feature, ids] of features) {
      const sortedIds = [...ids].sort(compareText)
      if (inlinePostingFits(sortedIds)) rows.push([feature, sortedIds, null, sortedIds.length])
      else {
        const postingRoot = buildPostingTree(root, 0, sortedIds)
        rows.push([feature, null, postingRoot, sortedIds.length])
      }
    }
    return buildFeatureNode(root, 2, rows)
  })
}

function updateRecallRoots(root, priorRoots, changes) {
  const roots = [...priorRoots]
  for (const change of changes) {
    const {keys:names, edits:plan} = postingDelta(change,entryRecallFeatures)
    for (let step=0;step<plan.length;step+=2) {
      const removing = plan[step]===0
      const feature = names[plan[step+1]]
      const bucket = bucketOf(hash(feature))
      const current = lookupFeature(root, roots, feature)
      let inlineIds = current?.[1] === null ? null : current?.[1] ?? []
      let postingRoot = current?.[2] ?? null
      let count = current?.[3] ?? 0
      const prior = inlineIds === null ? postingContains(root, postingRoot, change.id)
        : inlineIds.includes(change.id)
      const stepCode=kernel().posting_action(removing,prior,inlineIds!==null,count)
      check(stepCode>=0,'invalid_memory')
      switch (stepCode&7) {
        case 1: inlineIds=inlineIds.filter(id=>id!==change.id); count--; break
        case 2: postingRoot=updatePostingTree(root,postingRoot,0,change.id,false); count--; break
        case 3:
          inlineIds=[...inlineIds,change.id].sort(compareText)
          count++
          if(!inlinePostingFits(inlineIds)){
            postingRoot=buildPostingTree(root,0,inlineIds)
            inlineIds=null
          }
          break
        case 4: postingRoot=updatePostingTree(root,postingRoot,0,change.id,true); count++; break
      }
      if (stepCode&8) {
        inlineIds = postingIds(root, postingRoot, count)
        postingRoot = null
      }
      roots[bucket] = updateFeatureNode(root, roots[bucket], 2, feature,
        inlineIds, postingRoot, count)
    }
  }
  return roots
}

function candidateIds(root, roots, prompt, bounded = false) {
  let remaining = bounded ? kernel().sparse_posting_budget() : 0
  const featureCache = new Map()
  const postingListCache = new Map()
  const seenBigrams = new Set()
  return recallCandidatesFromFeatures(queryRecallFeatures(prompt), feature => {
    const row = lookupFeature(root, roots, feature, featureCache)
    if (row === null) return []
    if (bounded && (row[1] !== null || !postingListCache.has(row[2]))) {
      remaining -= row[1]?.length ?? row[3]
      check(remaining >= 0, 'invalid_memory')
    }
    if (row[1] !== null) return row[1]
    const ids = postingIds(root, row[2], row[3], postingListCache)
    // Validate every reference and count. Only bigram membership is a union;
    // distinct strong features sharing a list must still count separately.
    if (feature.startsWith('b:')) {
      if (seenBigrams.has(row[2])) return []
      seenBigrams.add(row[2])
    }
    return ids
  })
}

function readTurnFacts(root, manifest, validateTurnFact) {
  // The manifest defines the only public order. Validate all rows before
  // resolving it, without rehashing every id into buckets just to flatten them.
  const byId = new Map()
  let count = 0
  for (const reference of manifest.turnFactBuckets) {
    if (reference === null) continue
    const rows = readStoredObject(root, reference)
    check(Array.isArray(rows), 'invalid_memory')
    for (const row of rows) {
      validateTurnFact?.(row)
      check(typeof row.id === 'string', 'invalid_memory')
      byId.set(row.id, row)
      count++
    }
  }
  check(byId.size === count && byId.size === manifest.turnFactCount, 'invalid_memory')
  return manifest.turnFactOrder.map(id => {
    const row = byId.get(id)
    check(row !== undefined, 'invalid_memory')
    return row
  })
}

function writeTurnFacts(root, values, validateTurnFact) {
  const groups = Array.from({ length: V5_TURN_FACT_BUCKETS }, () => [])
  for (const row of values) { validateTurnFact?.(row); groups[bucketOf(hash(row.id)) % V5_TURN_FACT_BUCKETS].push(row) }
  const refs = groups.map(rows => rows.length === 0 ? null : putStoredObject(root, rows))
  return { refs, order: values.map(row => row.id) }
}

export function loadV6Document(root, manifest, { validateEntry, validateProblem,
  validateRequest = null, validateTurnFact = null, includeEntries = true,
  includeProblems = true, includeRequests = true, includeHistory = true,
  includeAdaptiveHistory = true, includeStrategyHistory = true, comparisonEntries = null, copyEntries = true,
  entryReferences = null } = {}) {
  check(isV6Manifest(manifest), 'invalid_memory')
  const scan = includeEntries && typeof entryReferences?.begin === 'function' && !Object.hasOwn(manifest.coreRefs, 'entries')
  const doc = { format: 6, updatedAt: manifest.updatedAt,
    entries: includeEntries && !scan ? loadEntries(root, manifest, { validateEntry, comparisonEntries, copyEntries, entryReferences }) : [],
    requests: includeRequests ? manifest.requestProjection.map(projected => {
      const row = readV6Request(root, manifest, projected.ticket, validateRequest)
      check(row !== undefined, 'invalid_memory')
      return row
    }) : [],
    turnFacts: readTurnFacts(root, manifest, validateTurnFact) }
  for (const [key, reference] of Object.entries(manifest.coreRefs)) doc[key] = readStoredObject(root, reference)
  if (scan) {
    // Read the day ledger from this very manifest before streaming its
    // catalogue. Validation of the assembled document still follows.
    entryReferences.begin(doc.digest)
    doc.entries = loadEntries(root, manifest, { validateEntry, comparisonEntries, copyEntries, entryReferences })
  }
  if (includeHistory) {
    doc.methodHistory = copyCollectionValue(collectionRows(root, manifest.methodHistoryRoots, manifest.methodHistoryCount))
  }
  if (includeAdaptiveHistory) {
    doc.adaptiveHistory = copyCollectionValue(collectionRows(root, manifest.adaptiveHistoryRoots, manifest.adaptiveHistoryCount))
  }
  if (includeStrategyHistory) {
    doc.recallStrategyHistory = copyCollectionValue(collectionRows(root, manifest.recallStrategyHistoryRoots,
      manifest.recallStrategyHistoryCount))
  }
  // A transaction may append before trimming. The committed manifest must stay valid throughout.
  doc.receipts = structuredClone(manifest.hotState.receipts)
  doc.midTurnReceipts = structuredClone(manifest.hotState.midTurnReceipts)
  doc.turnUsage = structuredClone(manifest.hotState.turnUsage)
  if (includeProblems && manifest.problemHeader !== null) {
    const header = readStoredObject(root, manifest.problemHeader)
    check(plainObject(header) && header.format === 1, 'invalid_memory')
    const problems = copyCollectionValue(collectionRows(root, manifest.problemRoots, manifest.problemCount))
    const seenEvents = copyCollectionValue(collectionRows(root, manifest.seenEventRoots, manifest.seenEventCount))
    for (const row of problems) validateProblem?.(row)
    doc.problemLoop = { format: header.format, problems, seenEvents }
  }
  return doc
}

function readV6Request(root, manifest, ticket, validateRequest) {
  // The persistent request index encoding is shared with format 5.
  return importV5Request(root, manifest, ticket, validateRequest)
}

// Kept as an indirect function below to avoid introducing a second request body format.
import { getV5Request as importV5Request } from './storage-v5.mjs'

function manifestShapeFits(manifest) {
  return Buffer.byteLength(JSON.stringify(manifest), 'utf8') <= MAX_STORE_BYTES
}

function writeV6DocumentImpl(root, doc, { previousManifest = null, sourceBytes = null,
  validateEntry, validateProblem, validateRequest, validateTurnFact,
  entryChanges = null, problemChanges = null, methodHistoryChanges = null,
  adaptiveHistoryChanges = null, recallStrategyHistoryChanges = null, seenEventChanges = null, requestChanges = [],
  bootstrapRequests = null, partialEntries = false } = {}) {
  const priorFormat = previousManifest===null ? 0 : isV6Manifest(previousManifest) ? 6 :
    isV5Manifest(previousManifest) ? 5 : -1
  check(priorFormat>=0,'invalid_memory')
  const migration=kernel().migration_plan(priorFormat,doc.format,partialEntries,sourceBytes!==null)
  const previousV6=migration&32 ? null : previousManifest
  const entries = doc.entries ?? []
  const problems = doc.problemLoop?.problems ?? []
  const methodHistory = doc.methodHistory ?? []
  const adaptiveHistory = doc.adaptiveHistory ?? []
  const recallStrategyHistory = doc.recallStrategyHistory ?? []
  const seenEvents = doc.problemLoop?.seenEvents ?? []
  const changedEntries = entryChanges ?? []
  const usageChanges = new Set(changedEntries.filter(usageOnlyEntryChange).map(change => change.id))
  const storedEntryChanges = changedEntries.filter(change => !usageChanges.has(change.id))
  const plan = kernel().write_plan(previousV6===null,partialEntries,
    changedEntries.some(c=>c.before===null||c.after===null),storedEntryChanges.length,
    problemChanges?.length,methodHistoryChanges?.length,adaptiveHistoryChanges?.length,
    recallStrategyHistoryChanges?.length,seenEventChanges?.length)
  check(plan>=0,'invalid_memory')
  const [bulkEntries,bulkProblems,bulkMethodHistory,bulkAdaptiveHistory,bulkRecallStrategyHistory,bulkSeenEvents] =
    [1,2,4,8,16,32].map(flag => (plan&flag)!==0)
  let entryState = applyCollectionChanges(root, previousV6?.entryRoots ?? Array(V5_BUCKETS).fill(null),
    previousV6?.entryCount ?? 0, previousV6?.nextEntrySequence ?? 0, storedEntryChanges, row => row.id,
    { bulkValues: bulkEntries ? entries : null })
  const problemState = doc.problemLoop === undefined && previousV6 !== null
    ? { roots: previousV6.problemRoots, count: previousV6.problemCount, nextSequence: previousV6.nextProblemSequence }
    : applyCollectionChanges(root, previousV6?.problemRoots ?? Array(V5_BUCKETS).fill(null),
      previousV6?.problemCount ?? 0, previousV6?.nextProblemSequence ?? 0, problemChanges,
      row => row.id, { bulkValues: bulkProblems ? problems : null })
  const methodHistoryState = applyCollectionChanges(root,
    previousV6?.methodHistoryRoots ?? Array(V5_BUCKETS).fill(null), previousV6?.methodHistoryCount ?? 0,
    previousV6?.nextMethodHistorySequence ?? 0, methodHistoryChanges, row => `${row.entryId}\u0000${row.version}`,
    { bulkValues: bulkMethodHistory ? methodHistory : null })
  const adaptiveHistoryState = applyCollectionChanges(root,
    previousV6?.adaptiveHistoryRoots ?? Array(V5_BUCKETS).fill(null), previousV6?.adaptiveHistoryCount ?? 0,
    previousV6?.nextAdaptiveHistorySequence ?? 0, adaptiveHistoryChanges, row => row.id,
    { bulkValues: bulkAdaptiveHistory ? adaptiveHistory : null })
  const recallStrategyHistoryState = applyCollectionChanges(root,
    previousV6?.recallStrategyHistoryRoots ?? Array(V5_BUCKETS).fill(null),
    previousV6?.recallStrategyHistoryCount ?? 0,
    previousV6?.nextRecallStrategyHistorySequence ?? 0, recallStrategyHistoryChanges,
    v6StrategyHistoryKey, { bulkValues: bulkRecallStrategyHistory ? recallStrategyHistory : null })
  const seenEventState = doc.problemLoop === undefined && previousV6 !== null
    ? { roots: previousV6.seenEventRoots, count: previousV6.seenEventCount,
      nextSequence: previousV6.nextSeenEventSequence }
    : applyCollectionChanges(root, previousV6?.seenEventRoots ?? Array(V5_BUCKETS).fill(null),
      previousV6?.seenEventCount ?? 0, previousV6?.nextSeenEventSequence ?? 0,
      seenEventChanges, row => row.eventId, { bulkValues: bulkSeenEvents ? seenEvents : null })
  const recallRoots = bulkEntries
    ? buildRecallRoots(root, entries)
      : updateRecallRoots(root, previousV6.recallRoots, storedEntryChanges)
  const turnFacts = writeTurnFacts(root, doc.turnFacts ?? [], validateTurnFact)
  const coreRefs = {}
  for (const [key, value] of Object.entries(copyCore(doc))) coreRefs[key] = putStoredObject(root, value)
  const problemHeader = doc.problemLoop === undefined ? previousV6?.problemHeader ?? null
    : putStoredObject(root, { format: doc.problemLoop.format })
  const priorRequestManifest = previousManifest ?? null
  const requestState = updateStoredRequestIndex(root, priorRequestManifest, doc, {
    requestChanges, bootstrapRequests: bootstrapRequests ?? [], validateRequest })
  const priorHotState = previousV6?.hotState ?? { receipts: [], midTurnReceipts: [], turnUsage: [], entryUsage: [] }
  const entryUsage = new Map(priorHotState.entryUsage.map(row => [row.id, row]))
  for (const change of changedEntries) {
    if (change.after === null) entryUsage.delete(change.id)
    else if (usageChanges.has(change.id)) {
      entryUsage.delete(change.id)
      entryUsage.set(change.id, usageOverlay(change.after))
    } else entryUsage.delete(change.id)
  }
  for(let remaining=kernel().fold_overlays(entryUsage.size);remaining>0;remaining--){
    const oldestId = entryUsage.keys().next().value
    const [overlay] = [entryUsage.get(oldestId)]
    entryUsage.delete(oldestId)
    const stored = lookupCollection(root, entryState.roots, oldestId)
    check(stored !== undefined, 'invalid_memory')
    const folded = structuredClone(stored.value)
    folded.injected = overlay.injected
    folded.lastInjectedAt = overlay.lastInjectedAt
    if (overlay.methodStats === null) delete folded.methodStats
    else folded.methodStats = structuredClone(overlay.methodStats)
    const route = hash(oldestId)
    const bucket = bucketOf(route)
    entryState.roots[bucket] = updateCollectionNode(root, entryState.roots[bucket], 2,
      oldestId, folded, stored.sequence)
  }
  const hotState = { receipts: doc.receipts ?? priorHotState.receipts,
    midTurnReceipts: doc.midTurnReceipts ?? priorHotState.midTurnReceipts,
    turnUsage: doc.turnUsage ?? priorHotState.turnUsage, entryUsage: [...entryUsage.values()] }
  check(v6HotStateValid(hotState), 'invalid_memory')
  const migrationSource = sourceBytes !== null ? putStoredObject(root, Buffer.from(sourceBytes))
    : previousManifest?.migrationSource ?? null
  const manifest = { format: 6, storageSchema: V6_STORAGE_SCHEMA, generation: randomUUID(),
    updatedAt: Number.isFinite(doc.updatedAt) ? doc.updatedAt : Date.now(),
    entryCount: entryState.count, nextEntrySequence: entryState.nextSequence, entryRoots: entryState.roots,
    problemCount: problemState.count, nextProblemSequence: problemState.nextSequence,
    problemRoots: problemState.roots,
    methodHistoryCount: methodHistoryState.count,
    nextMethodHistorySequence: methodHistoryState.nextSequence, methodHistoryRoots: methodHistoryState.roots,
    adaptiveHistoryCount: adaptiveHistoryState.count,
    nextAdaptiveHistorySequence: adaptiveHistoryState.nextSequence,
    adaptiveHistoryRoots: adaptiveHistoryState.roots,
    recallStrategyHistoryCount: recallStrategyHistoryState.count,
    nextRecallStrategyHistorySequence: recallStrategyHistoryState.nextSequence,
    recallStrategyHistoryRoots: recallStrategyHistoryState.roots,
    seenEventCount: seenEventState.count, nextSeenEventSequence: seenEventState.nextSequence,
    seenEventRoots: seenEventState.roots,
    turnFactCount: (doc.turnFacts ?? []).length, turnFactOrder: turnFacts.order, turnFactBuckets: turnFacts.refs,
    requestCount: requestState.requestCount, nextRequestSequence: requestState.nextRequestSequence,
    requestIndexShards: requestState.requestIndexShards,
    requestProjection: requestState.requestProjection, activeRequests: requestState.activeRequests,
    materialLatest: requestState.materialLatest, recallRoots, coreRefs, problemHeader, migrationSource, hotState }
  check(isV6Manifest(manifest) && manifestShapeFits(manifest), 'capacity')
  syncStoredObjects(root)
  commitMemoryFile(join(root, 'memory-v1.json'), JSON.stringify(manifest))
  return manifest
}

export function writeV6Document(root, doc, options = {}) {
  return withStoredObjectBatch(root, () => writeV6DocumentImpl(root, doc, options))
}

export function recoverEntryDepth(row, depth) {
  if (depth !== 255) entryPageDepth.set(row, depth)
}

export function readV6RecallCandidates(root, manifest, prompt, { validateEntry, extraIds = [], frame = null } = {}) {
  check(isV6Manifest(manifest) && typeof prompt === 'string', 'invalid_memory')
  const ids = candidateIds(root, manifest.recallRoots, prompt, frame?.isolated)
  if (frame?.isolated && ids.size) check(kernel().sparse_read(ids.size, extraIds.length), 'invalid_memory')
  const requested = extraIds.length === 0 ? ids : new Set([...ids, ...extraIds])
  const capture = frame !== null && kernel().capture_payloads(requested.size)
    ? (frame.packed === true ? 'tape' : 'text') : false
  const {found:loaded,body} = lookupCollectionMany(root, manifest.entryRoots, requested, capture)
  for (const id of extraIds) if (loaded.has(id)) ids.add(id)
  if (ids.size === 0) return []
  const usageById = new Map(manifest.hotState.entryUsage.map(row => [row.id, row]))
  const rows = []
  for (const id of ids) {
    const stored = loaded.get(id)
    check(stored !== undefined, 'invalid_memory')
    const entry = stored.value
    entryPageDepth.set(entry, stored.depth)
    const usage = usageById.get(id)
    if (usage !== undefined) applyEntryUsage(entry, usage)
    validateEntry?.(entry)
    rows.push({ sequence: stored.sequence, entry, raw: id === entry.id ? stored.raw : undefined })
  }
  const ordered = collectionOrder(rows, row => row.entry.id, row => row.sequence)
  if (capture && ordered.every(row=>row.raw!==undefined)) {
    if (capture==='text') frame.snapshot=ordered.map(row=>row.raw)
    else if (body) frame.snapshot={body,order:Uint16Array.from(ordered,row=>row.raw)}
  }
  return ordered.map(row => row.entry)
}

export function v6DocumentFits(doc, reserve = 0, { entryAdds = 0 } = {}) {
  if (!Number.isSafeInteger(reserve) || reserve < 0 || !Number.isSafeInteger(entryAdds) || entryAdds < 0
    || !Array.isArray(doc?.entries) || !Array.isArray(doc?.requests)) return false
  const fitsObject = value => Buffer.byteLength(JSON.stringify(value), 'utf8') + reserve <= MAX_STORE_BYTES
  if (doc.entries.some(row => !fitsObject(row))
    || (doc.problemLoop?.problems ?? []).some(row => !fitsObject(row))
    || (doc.methodHistory ?? []).some(row => !fitsObject(row))
    || (doc.adaptiveHistory ?? []).some(row => !fitsObject(row))
    || (doc.recallStrategyHistory ?? []).some(row => !fitsObject(row))
    || doc.requests.some(row => !fitsObject(row))
    || Object.values(copyCore(doc)).some(value => !fitsObject(value))) return false
  const facts = Array.from({ length: V5_TURN_FACT_BUCKETS }, () => [])
  for (const row of doc.turnFacts ?? []) facts[bucketOf(hash(row.id)) % V5_TURN_FACT_BUCKETS].push(row)
  if (facts.some(rows => !fitsObject(rows))) return false
  const hotState = { receipts: doc.receipts ?? [], midTurnReceipts: doc.midTurnReceipts ?? [],
    turnUsage: doc.turnUsage ?? [], entryUsage: (doc.entries ?? []).slice(-V6_ENTRY_USAGE_LIMIT).map(usageOverlay) }
  if (!fitsObject(hotState)) return false
  return true
}

export function getV6MigrationSource(root, manifest) {
  check(isV6Manifest(manifest), 'invalid_memory')
  return manifest.migrationSource === null ? null : getV5MigrationSource(root, manifest)
}

export function v6HasAdaptivePolicyHistory(root, manifest, id) {
  check(isV6Manifest(manifest) && typeof id === 'string', 'invalid_memory')
  return lookupCollection(root, manifest.adaptiveHistoryRoots, id) !== undefined
}

export function v6GetMethodHistory(root, manifest, entryId, version, validateRow = null) {
  check(isV6Manifest(manifest) && ENTRY_ID.test(entryId)
    && Number.isSafeInteger(version) && version >= 1, 'invalid_memory')
  const found = lookupCollection(root, manifest.methodHistoryRoots, `${entryId}\u0000${version}`)
  if (found === undefined) return undefined
  check(found.sequence < manifest.nextMethodHistorySequence
    && found.value?.entryId === entryId && found.value?.version === version, 'invalid_memory')
  const value = copyCollectionValue(found.value)
  validateRow?.(value)
  return value
}

export function v6HasRecallStrategyHistory(root, manifest, row) {
  check(isV6Manifest(manifest) && plainObject(row), 'invalid_memory')
  return lookupCollection(root, manifest.recallStrategyHistoryRoots, v6StrategyHistoryKey(row)) !== undefined
}

export function v6StorageStats(root, manifest, manifestBytes = null) {
  check(isV6Manifest(manifest), 'invalid_memory')
  let bytes = manifestBytes?.length ?? 0
  for (const name of readdirSync(root)) {
    if (!name.startsWith('.memory-v1-object-')) continue
    const stat = lstatSync(join(root, name))
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_STORE_BYTES) {
      throw new LearningError('invalid_memory')
    }
    bytes += stat.size
  }
  return { entries: manifest.entryCount, problems: manifest.problemCount, requests: manifest.requestCount,
    bytes, maxObjectBytes: MAX_STORE_BYTES }
}

export function v6ObjectReferences(root, manifest) {
  check(isV6Manifest(manifest), 'invalid_memory')
  const references = new Set([...Object.values(manifest.coreRefs),
    ...manifest.entryRoots.filter(Boolean), ...manifest.problemRoots.filter(Boolean),
    ...manifest.methodHistoryRoots.filter(Boolean), ...manifest.adaptiveHistoryRoots.filter(Boolean),
    ...manifest.recallStrategyHistoryRoots.filter(Boolean),
    ...manifest.seenEventRoots.filter(Boolean), ...manifest.turnFactBuckets.filter(Boolean),
    ...manifest.requestIndexShards.filter(Boolean), ...manifest.recallRoots.filter(Boolean),
    ...(manifest.problemHeader === null ? [] : [manifest.problemHeader]),
    ...(manifest.migrationSource === null ? [] : [manifest.migrationSource]),
    ...v5RequestObjectReferences(root, manifest)])
  const visitedCollections = new Set()
  const walkCollectionRefs = (reference, depth) => {
    if (reference === null || visitedCollections.has(reference)) return
    visitedCollections.add(reference)
    references.add(reference)
    const node = collectionNode(root, reference, depth)
    if (node.kind === 'collection-branch') for (const child of Object.values(node.children)) walkCollectionRefs(child, depth + 1)
  }
  const roots = [manifest.entryRoots, manifest.problemRoots, manifest.methodHistoryRoots,
    manifest.adaptiveHistoryRoots, manifest.recallStrategyHistoryRoots, manifest.seenEventRoots]
  for (const set of roots) for (const reference of set) if (reference !== null) walkCollectionRefs(reference, 2)
  const visitedFeatures = new Set()
  const visitedPostings = new Set()
  const walkPostingRefs = (reference, depth) => {
    if (reference === null || visitedPostings.has(reference)) return
    visitedPostings.add(reference)
    references.add(reference)
    const node = postingNode(root, reference, depth)
    if (node.kind === 'posting-branch') for (const child of Object.values(node.children)) {
      walkPostingRefs(child, depth + 1)
    }
  }
  const walkFeatureRefs = (reference, depth) => {
    if (reference === null || visitedFeatures.has(reference)) return
    visitedFeatures.add(reference)
    references.add(reference)
    const node = featureNode(root, reference, depth)
    if (node.kind === 'feature-leaf') for (const row of node.rows) {
      if (row[1] === null) walkPostingRefs(row[2], 0)
    }
    else for (const child of Object.values(node.children)) walkFeatureRefs(child, depth + 1)
  }
  for (const reference of manifest.recallRoots) if (reference !== null) walkFeatureRefs(reference, 2)
  return [...references]
}
