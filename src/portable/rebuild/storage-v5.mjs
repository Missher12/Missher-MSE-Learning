import { kernel, partitionPage, ordinal, run, OP, record } from './mse-core.mjs'
/** Format-5 chunk manifest: every published payload is immutable and individually bounded. */
import { hash as digest, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { setTimeout as afterIdle, clearTimeout as cancelIdle } from 'node:timers'
import { recallPageBytes, compactIndexedLeaf, expandIndexedLeaf } from './recall-entry-page.mjs'
import { join } from 'node:path'
import { LearningError, MAX_STORE_BYTES, check } from '../src/store.mjs'
import { commitMemoryFile, readBoundedMemoryFileBytes, writeExclusiveMemorySnapshot,
  syncMemoryDirectory, readSealedBlock } from './storage.mjs'
import { postingDelta, applyPostings } from './posting-delta.mjs'
import { buildRecallIndex, parseRecallShard, queryRecallFeatures, recallFeatureShard,
  recallCandidatesFromFeatures, serializeRecallShard, entryRecallFeatures } from './recall-index.mjs'

export const V5_STORAGE_SCHEMA = 'mse-capacity-store-v1'
export const V5_OBJECT_PREFIX = '.memory-v1-object-'
export const V5_BUCKETS = 256
export const V5_TURN_FACT_BUCKETS = 16
export const V5_REQUEST_PROJECTION_LIMIT = kernel().request_window()
const HASH = /^[a-f0-9]{64}$/u
const indexHash = value => digest('sha256', value, 'hex')
const requestIndexLimit = 64 * 1024
const requestIndexRows = 128
const OBJECT_CACHE_LIMIT = 512
const OBJECT_CACHE_BYTES = 32 * 1024 * 1024
const objectCache = new Map()
let cachedObjectBytes = 0
// Only unshared Buffer.alloc leaves of the internal index reader are
// releasable. A single timer owns no reader, query, path or draft and is
// never allowed to keep the process running. No idle file access or GC.
let idleSweep=null, resuming=false, pendingLeaves=false
function releaseIdleLeaves(){
  idleSweep=null
  resuming=false
  pendingLeaves=false
  let used=0
  for(const item of objectCache.values()){
    if(!item.release)continue
    const delay=kernel().yield_page_ms(used,item.weight)
    if(delay){
      pendingLeaves=resuming=true
      idleSweep=afterIdle(releaseIdleLeaves,delay).unref()
      return
    }
    const raw=item.release
    item.release=null
    used+=item.weight
    try{
      const packed=compactIndexedLeaf(item.value)
      if(!packed)continue
      // The cache keeps charging the full original byte length, so it
      // cannot expand its capacity by compressing a favourable page.
      item.packed=packed
      item.value[recallPageBytes]=null
      raw.transferToFixedLength?.(0)
    }catch{/* Compaction is optional. Keep the authenticated representation. */}
  }
}
function scheduleIdleRelease(){
  if(!pendingLeaves)return
  if(idleSweep){
    if(!resuming){idleSweep.refresh();return}
    cancelIdle(idleSweep)
    idleSweep=null
    resuming=false
  }
  const delay=kernel().page_idle_ms(cachedObjectBytes)
  if(delay)idleSweep=afterIdle(releaseIdleLeaves,delay).unref()
}
const batchedObjectRoots = new Set()
const dirtyObjectRoots = new Set()

const objectPath = (root, hash) => join(root, `${V5_OBJECT_PREFIX}${hash}.json`)
const asJsonBytes = value => Buffer.from(JSON.stringify(value), 'utf8')
const objectCacheKey = (root, hash) => `${root}\u0000${hash}`
const metadata = Object.freeze({bigint:true})
const objectIdentity = s => [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs]
const matchesIdentity = (s, prior) => prior !== undefined &&
  s.dev===prior[0] && s.ino===prior[1] && s.size===prior[2] && s.mtimeNs===prior[3] && s.ctimeNs===prior[4]
const PREFIX_BYTES=32, REF_BYTES=PREFIX_BYTES+5*8
function fileAt(root,hash) {
  check(typeof hash==='string' && HASH.test(hash),'invalid_memory')
  return root.startsWith('/') && !root.endsWith('/') ? root+'/'+V5_OBJECT_PREFIX+hash+'.json' : objectPath(root,hash)
}
// Packed identity witnesses are scoped to a single root and manifest.
// The digest is binary, but the five stat values retain all 64 bits.
function append(refs,hash,s,limit){
  // Diagnostic callers can still request the public Map form.
  if(refs instanceof Map){refs.set(hash,objectIdentity(s));return}
  if (refs.size>=limit){refs.size=limit+1;return}
  if(!refs.bytes || refs.size*REF_BYTES>=refs.bytes.length){
    const bytes=Buffer.alloc(Math.min(limit*REF_BYTES,refs.bytes?refs.bytes.length*4:REF_BYTES*16))
    refs.bytes?.copy(bytes)
    refs.bytes=bytes
    refs.words=new BigUint64Array(bytes.buffer,bytes.byteOffset,bytes.length/8)
  }
  refs.bytes.write(hash,refs.size*REF_BYTES,PREFIX_BYTES,'hex')
  const offset=refs.size*(REF_BYTES/8)+4
  refs.words[offset]=s.dev
  refs.words[offset+1]=s.ino
  refs.words[offset+2]=s.size
  refs.words[offset+3]=s.mtimeNs
  refs.words[offset+4]=s.ctimeNs
  refs.size++
}

export function cachedObjectIdentity(root, hash) {
  const key = objectCacheKey(root, hash)
  const cached = objectCache.get(key)
  if (cached === undefined) return false
  try {
    const stat = lstatSync(fileAt(root, hash), metadata)
    if (!stat.isFile() || stat.isSymbolicLink() || !matchesIdentity(stat,cached.identity)) {
      objectCache.delete(key)
      cachedObjectBytes -= cached.weight
      return false
    }
    objectCache.delete(key)
    objectCache.set(key, cached)
    return true
  } catch {
    objectCache.delete(key)
    cachedObjectBytes -= cached.weight
    return false
  }
}

function putObject(root, value) {
  const bytes = Buffer.isBuffer(value) ? value : asJsonBytes(value)
  check(bytes.length <= MAX_STORE_BYTES, 'capacity')
  const hash = indexHash(bytes)
  // The verified identity already requires a fresh lstat. A second
  // presence check on this same immutable page cannot strengthen it.
  if (cachedObjectIdentity(root, hash)) return hash
  const path = fileAt(root, hash)
  if (existsSync(path)) {
    const existing = readBoundedMemoryFileBytes(path)
    if (!existing.equals(bytes)) throw new LearningError('invalid_memory')
    return hash
  }
  try { writeExclusiveMemorySnapshot(path, bytes,
    { syncDirectory: !batchedObjectRoots.has(root) }) }
  catch (error) {
    // A content-addressed object can be left behind by an earlier failed manifest commit.
    if (existsSync(path)) {
      const existing = readBoundedMemoryFileBytes(path)
      if (existing.equals(bytes)) {
        if (batchedObjectRoots.has(root)) dirtyObjectRoots.add(root)
        return hash
      }
    }
    throw error
  }
  if (batchedObjectRoots.has(root)) dirtyObjectRoots.add(root)
  return hash
}

function readObjectBytes(root, hash, stat, scratch, path=objectPath(root,hash)) {
  check(typeof hash === 'string' && HASH.test(hash), 'invalid_memory')
  const bytes = readBoundedMemoryFileBytes(path, MAX_STORE_BYTES, stat, scratch)
  check(indexHash(bytes) === hash, 'invalid_memory')
  return bytes
}

const parseStoredObject = bytes => JSON.parse(bytes.toString('utf8'))

// Collect actual immutable reads, including cache hits. Always restore the
// enclosing scope on error. The synchronous callback never crosses an await.
let trace = null
export function withReadTrace(root, dependencies, read, catalogue = false) {
  const parent = trace
  try { trace = { root, dependencies, parent, limit: catalogue === true ? kernel().catalogue_pages() : kernel().max_dependencies() }; return read() }
  finally {
    trace = parent
    if(!parent && !(dependencies instanceof Map))scheduleIdleRelease()
  }
}

// Recheck the original file identities even after a page has left the
// general cache. Each record is created inside the authenticated read.
export function verifiedPages(root, refs) {
  if(idleSweep)scheduleIdleRelease()
  const { page_matches } = kernel()
  let count = 0
  if(refs instanceof Map){
    for(const [hash,identity] of refs){
      try{
        const s=lstatSync(fileAt(root,hash),metadata)
        if(!page_matches(s.isFile()&&!s.isSymbolicLink(),
          s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,...identity))break
        count++
      }catch{break}
    }
    return count
  }
  const {bytes,words}=refs
  for (let i=0;i<refs.size;i++) {
    try {
      const hash=bytes.toString('hex',i*REF_BYTES,i*REF_BYTES+PREFIX_BYTES)
      const s=lstatSync(fileAt(root,hash),metadata)
      const k=i*(REF_BYTES/8)+4
      if (!page_matches(s.isFile() && !s.isSymbolicLink(),
        s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs,
        words[k],words[k+1],words[k+2],words[k+3],words[k+4])) break
      count++
    } catch { break }
  }
  return count
}

function readObjectValue(root, hash, decode = parseStoredObject, keepDecoder = null, wanted = null, scratch = undefined, selection = null) {
  const path = fileAt(root, hash)
  const key = objectCacheKey(root, hash)
  try {
    const stat = lstatSync(path, metadata)
    check(stat.isFile() && !stat.isSymbolicLink() && stat.size <= BigInt(MAX_STORE_BYTES), 'invalid_memory')
    for (let t = trace; t; t = t.parent) {
      if (root === t.root && t.dependencies.size <= t.limit) {
        append(t.dependencies,hash,stat,t.limit)
      }
    }
    const cached = objectCache.get(key)
    if (matchesIdentity(stat,cached?.identity) && cached.decode === decode) {
      objectCache.delete(key)
      objectCache.set(key, cached)
      if(!cached.packed)return cached.value
      try{
        const view=expandIndexedLeaf(cached.value,cached.packed,cached.weight)
        if(view)return view
      }catch{/* Re-read and authenticate the backing object on a failed expansion. */}
    }
    // An indexed traversal can borrow a transient representation. Never evict a
    // validated collection page for that traversal, or retain both decodings.
    const transient = matchesIdentity(stat,cached?.identity) && cached.decode === keepDecoder
    if (cached !== undefined && !transient) {
      objectCache.delete(key)
      cachedObjectBytes -= cached.weight
    }
    // An authenticated slice is private scratch. Never cache it as the
    // backing object or allow it into any public page or mutable read.
    if (scratch && selection && decode.sector) {
      const leaf = decode.sector(hash, selection, stat, scratch,
        (start, length) => readSealedBlock(path, stat, scratch, start, length))
      if (leaf) return leaf
    }
    const bytes = readObjectBytes(root, hash, stat, scratch, path)
    const value = decode(bytes,hash,bytes.buffer===scratch?.buffer ? selection : null, stat)
    const after = lstatSync(path, metadata)
    check(after.isFile() && !after.isSymbolicLink()
      && after.dev===stat.dev && after.ino===stat.ino && after.size===stat.size
      && after.mtimeNs===stat.mtimeNs && after.ctimeNs===stat.ctimeNs,
    'invalid_memory')
    const weight = bytes.length
    if (!transient && bytes.buffer !== scratch?.buffer && weight <= OBJECT_CACHE_BYTES && (wanted === null
      || kernel().keep_index_page(value.depth, value.kind === 'collection-leaf', wanted, weight))) {
      const release=keepDecoder!==null && scratch===undefined && value?.[recallPageBytes]===bytes
        && bytes.byteOffset===0 && weight+1===bytes.buffer.byteLength ? bytes.buffer : null
      if(release)pendingLeaves=true
      objectCache.set(key, { identity:objectIdentity(stat), value, weight, decode, release, packed:null })
      cachedObjectBytes += weight
      while (objectCache.size > OBJECT_CACHE_LIMIT || cachedObjectBytes > OBJECT_CACHE_BYTES) {
        const oldestKey = objectCache.keys().next().value
        const oldest = objectCache.get(oldestKey)
        objectCache.delete(oldestKey)
        cachedObjectBytes -= oldest.weight
      }
    }
    return value
  }
  catch (error) {
    if (error instanceof LearningError) throw error
    throw new LearningError('invalid_memory')
  }
}

function readObject(root, hash) { return structuredClone(readObjectValue(root, hash)) }

// Format 6 keeps the same immutable object envelope and request index encoding. These narrow
// helpers are shared so the v5 read path remains frozen while the new manifest changes its list
// roots.
export const readStoredObject = readObject
export const readStoredObjectValue = readObjectValue
export const putStoredObject = putObject
export function withStoredObjectBatch(root, action) {
  batchedObjectRoots.add(root)
  try { return action() }
  finally { batchedObjectRoots.delete(root) }
}
export function syncStoredObjects(root) {
  if (!dirtyObjectRoots.has(root)) return
  syncMemoryDirectory(root)
  dirtyObjectRoots.delete(root)
}

// Measure the physical JSON directory without copying 2 MiB of reference
// strings. Missing, null, malformed and empty tables are distinct wire facts.
const objectValue=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const width=v=>Array.isArray(v)?v.length:v===undefined?undefined:null
const references=v=>Array.isArray(v)
  ?v.every(r=>r===null||typeof r==='string'&&HASH.test(r))?v.length:null
  :v===undefined?undefined:null
function coordinates(count,order,roots,pattern){
  const listed=Array.isArray(order)
  return [count,listed&&!order.every(s=>typeof s==='string'&&pattern.test(s))?null:width(order),
    listed?new Set(order).size:null,references(roots)]
}
function usageShape(v){
  if(!objectValue(v))return null
  return [Object.keys(v),width(v.receipts),width(v.midTurnReceipts),width(v.turnUsage),
    Array.isArray(v.entryUsage)?v.entryUsage.map(item=>objectValue(item)?[
      item.id,item.injected,item.lastInjectedAt,item.methodStats===null||objectValue(item.methodStats),Object.keys(item)]:null):null]
}
export const storedUsageValid=(v,format)=>record(OP.catalog,[1,format,usageShape(v)])
const hotStateValid=v=>storedUsageValid(v,5)
const branches=(count,next,roots)=>[count,next,references(roots)]
const requestShapes=items=>Array.isArray(items)?items.map(r=>objectValue(r)?[r.ticket,r.sequence,r.material]:null):null
export function storedDirectoryValid(v,format){
  if(!objectValue(v))return false
  const core=v.coreRefs
  const data={format:v.format,schema:v.storageSchema,generation:typeof v.generation==='string'?v.generation.length:null,
    updatedAt:v.updatedAt,fields:format===6?Object.keys(v):null,
    facts:coordinates(v.turnFactCount,v.turnFactOrder,v.turnFactBuckets,HASH),
    requests:branches(v.requestCount,v.nextRequestSequence,v.requestIndexShards),
    projection:requestShapes(v.requestProjection),active:v.activeRequests,latest:requestShapes(v.materialLatest),
    recall:references(format===5?v.recallShards:v.recallRoots),
    refs:objectValue(core)&&Object.entries(core).every(([k,ref])=>/^[A-Za-z][A-Za-z0-9]{0,31}$/u.test(k)
      &&typeof ref==='string'&&HASH.test(ref)),
    turnFactsInCore:core!=null&&Object.hasOwn(core,'turnFacts'),
    headers:[v.problemHeader,v.migrationSource].every(h=>h===null||typeof h==='string'&&HASH.test(h)),
    hot:usageShape(v.hotState)}
  if(format===5){
    data.entries=coordinates(v.entryCount,v.entryOrder,v.entryBuckets,/^mem_[a-f0-9]{24}$/u)
    data.problems=coordinates(v.problemCount,v.problemOrder,v.problemBuckets,HASH)
  }else data.collections=[
    branches(v.entryCount,v.nextEntrySequence,v.entryRoots),
    branches(v.problemCount,v.nextProblemSequence,v.problemRoots),
    branches(v.methodHistoryCount,v.nextMethodHistorySequence,v.methodHistoryRoots),
    branches(v.adaptiveHistoryCount,v.nextAdaptiveHistorySequence,v.adaptiveHistoryRoots),
    branches(v.recallStrategyHistoryCount,v.nextRecallStrategyHistorySequence,v.recallStrategyHistoryRoots),
    branches(v.seenEventCount,v.nextSeenEventSequence,v.seenEventRoots)]
  return record(OP.catalog,[0,format,data])
}
export const isV5Manifest=value=>storedDirectoryValid(value,5)

function requestMetadata(row) {
  return { ticket: row.ticket, at: row.at, kind: row.kind, problemId: row.problemId,
    entryId: row.entryId, digestDay: row.digestDay, requestHash: row.requestHash,
    dispatchHash: row.dispatchHash, dispatchedAt: row.dispatchedAt, settled: row.settled,
    terminal: row.terminal, usage: row.usage, maxTokens: row.maxTokens, evidenceIds: row.evidenceIds,
    tokenHashes: row.tokenHashes, parentVersion: row.parentVersion, routeId: row.routeId,
    material: row.material, retryOf: row.retryOf, sourceSessionId: row.sourceSessionId,
    sourceRoute: row.sourceRoute, methodFingerprint: row.methodFingerprint ?? null,
    verdictFields: row.verdictFields ?? null, verdictCode: row.verdictCode ?? null,
    outputBytes: row.outputBytes ?? null,
    finishKind: row.finishKind ?? null }
}
const indexedRequestMetadata = (row, sequence) => ({ ...requestMetadata(row), sequence })

function requestHash(ticket) { return indexHash(ticket) }
function bucketFromHash(hash) { return Number.parseInt(hash.slice(0, 2), 16) }
function emptyRequestLeaf(depth) { return { kind: 'leaf', depth, rows: [] } }

function readRequestNode(root, reference, depth) {
  if (reference === null) return emptyRequestLeaf(depth)
  const node = readObject(root, reference)
  check(node !== null && typeof node === 'object' && !Array.isArray(node)
    && (node.kind === 'leaf' || node.kind === 'branch') && node.depth === depth, 'invalid_memory')
  if (node.kind === 'leaf') {
    check(Array.isArray(node.rows) && node.rows.length <= requestIndexRows
      && node.rows.every(row => Array.isArray(row) && row.length === 3
        && typeof row[0] === 'string' && row[0].length > 0 && row[0].length <= 64
        && HASH.test(row[1]) && row[2]?.ticket === row[0]
        && Number.isSafeInteger(row[2]?.sequence) && row[2].sequence >= 0)
      && new Set(node.rows.map(row => row[0])).size === node.rows.length, 'invalid_memory')
  } else {
    check(depth < 64 && node.children !== null && typeof node.children === 'object'
      && !Array.isArray(node.children)
      && Object.entries(node.children).every(([key, ref]) => /^[0-9a-f]{2}$/u.test(key) && HASH.test(ref)),
    'invalid_memory')
  }
  return node
}

function writeRequestNode(root, reference, depth, ticket, bodyHash, metadata) {
  const route = requestHash(ticket)
  const node = readRequestNode(root, reference, depth)
  if (node.kind === 'branch') {
    const selector = route.slice(depth, depth + 2)
    const child = node.children[selector] ?? null
    const nextChild = writeRequestNode(root, child, depth + 2, ticket, bodyHash, metadata)
    const children = { ...node.children, [selector]: nextChild }
    return putObject(root, { kind: 'branch', depth, children })
  }
  const rows = new Map(node.rows.map(([key, rowHash, meta]) => [key, [rowHash, meta]]))
  rows.set(ticket, [bodyHash, metadata])
  const sortedRows = [...rows].sort(([left], [right]) => left.localeCompare(right))
    .map(([key, [rowHash, meta]]) => [key, rowHash, meta])
  const leaf = { kind: 'leaf', depth, rows: sortedRows }
  const leafBytes = asJsonBytes(leaf)
  const action=kernel().page_action(3,depth,sortedRows.length,leafBytes.length)
  if(action===1)return putObject(root,leafBytes)
  check(action===2,'capacity')
  const children={}
  for(const [selector,nextDepth,grouped] of partitionPage(3,depth,sortedRows,row=>requestHash(row[0]))) {
    children[selector]=putObject(root,{ kind:'leaf',depth:nextDepth,rows:grouped })
  }
  return putObject(root, { kind: 'branch', depth, children })
}

function findRequestPointer(root, manifest, ticket) {
  const digest = requestHash(ticket)
  let reference = manifest.requestIndexShards[bucketFromHash(digest)]
  if (reference === null) return null
  let depth = 2
  while (reference !== null) {
    const node = readRequestNode(root, reference, depth)
    if (node.kind === 'leaf') {
      const row = node.rows.find(item => item[0] === ticket)
      return row === undefined ? null : { bodyHash: row[1], metadata: row[2] }
    }
    const selector = digest.slice(depth, depth + 2)
    reference = node.children[selector] ?? null
    depth += 2
  }
  return null
}

function readRequestBody(root, manifest, ticket, validateRequest = null) {
  const pointer = findRequestPointer(root, manifest, ticket)
  if (pointer === null) return undefined
  const row = readObject(root, pointer.bodyHash)
  check(row?.ticket === ticket
    && JSON.stringify(indexedRequestMetadata(row, pointer.metadata.sequence)) === JSON.stringify(pointer.metadata),
  'invalid_memory')
  validateRequest?.(row)
  return row
}

function walkRequestIndex(root, reference, depth, rows, references = null) {
  if (reference === null) return
  references?.add(reference)
  const node = readRequestNode(root, reference, depth)
  if (node.kind === 'leaf') {
    rows.push(...node.rows)
    for (const row of node.rows) references?.add(row[1])
    return
  }
  for (const selector of Object.keys(node.children).sort()) {
    walkRequestIndex(root, node.children[selector], depth + 2, rows, references)
  }
}

function readBucketRows(root, refs, validateRow) {
  const rows = []
  for (const ref of refs) {
    if (ref === null) continue
    const bucket = readObject(root, ref)
    check(Array.isArray(bucket), 'invalid_memory')
    for (const row of bucket) {
      validateRow(row)
      rows.push(row)
    }
  }
  return rows
}

function hashBucket(row) { return bucketFromHash(indexHash(row.id)) }
function turnFactBucket(row) { return hashBucket(row) % V5_TURN_FACT_BUCKETS }

function buildRowsInBuckets(rows, validateRow) {
  const buckets = Array.from({ length: V5_BUCKETS }, () => [])
  for (const row of rows ?? []) {
    validateRow(row)
    buckets[hashBucket(row)].push(row)
  }
  return buckets
}

function buildTurnFactBuckets(rows, validateRow) {
  const buckets = Array.from({ length: V5_TURN_FACT_BUCKETS }, () => [])
  for (const row of rows ?? []) {
    validateRow?.(row)
    buckets[turnFactBucket(row)].push(row)
  }
  return buckets
}

function copyCore(doc) {
  const excluded = new Set(['format', 'updatedAt', 'entries', 'requests', 'turnFacts', 'problemLoop', 'storage',
    'receipts', 'midTurnReceipts', 'turnUsage'])
  return Object.fromEntries(Object.entries(doc).filter(([key]) => !excluded.has(key)))
}

function usageOverlay(entry) {
  return { id: entry.id, injected: entry.injected, lastInjectedAt: entry.lastInjectedAt,
    methodStats: entry.methodStats ?? null }
}

function applyEntryUsage(entries, hotState, validateEntry = null) {
  check(hotStateValid(hotState), 'invalid_memory')
  if (hotState.entryUsage.length === 0) return entries
  const byId = new Map(hotState.entryUsage.map(row => [row.id, row]))
  for (const entry of entries) {
    const usage = byId.get(entry.id)
    if (usage === undefined) continue
    entry.injected = usage.injected
    entry.lastInjectedAt = usage.lastInjectedAt
    if (usage.methodStats === null) delete entry.methodStats
    else entry.methodStats = structuredClone(usage.methodStats)
    validateEntry?.(entry)
  }
  return entries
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

function largestBucketSize(rows) {
  const buckets = buildRowsInBuckets(rows, () => {})
  let largest = 0
  for (let index = 0; index < buckets.length; index += 1) {
    if (buckets[index].length === 0) continue
    const bytes = Buffer.byteLength(JSON.stringify(buckets[index]), 'utf8')
    largest = Math.max(largest, bytes)
  }
  return largest
}

/** Capacity forecast for format 5: compare independent atomic objects, never their sum. */
export function v5DocumentFits(doc, reserve = 0, { root = null, manifest = null, entryAdds = 0 } = {}) {
  if (!Number.isSafeInteger(reserve) || reserve < 0 || !Number.isSafeInteger(entryAdds)
    || entryAdds < 0 || !Array.isArray(doc?.entries) || !Array.isArray(doc?.requests)) return false
  const entries = doc.entries
  const problems = doc.problemLoop?.problems ?? []
  const problemCount = manifest?.problemCount ?? problems.length
  if (entries.length + entryAdds > 4096 || problemCount > 4096) return false
  const maxEntryBucket = largestBucketSize(entries)
  const maxProblemBucket = largestBucketSize(problems)
  const factGroups = buildTurnFactBuckets(doc.turnFacts, null)
  const maxTurnFactBucket = Math.max(0, ...factGroups.map(rows =>
    Buffer.byteLength(JSON.stringify(rows), 'utf8')))
  const coreSizes = Object.values(copyCore(doc)).map(value => Buffer.byteLength(JSON.stringify(value), 'utf8'))
  const maxCore = Math.max(0, ...coreSizes)
  const maxRequest = Math.max(0, ...doc.requests.map(row => Buffer.byteLength(JSON.stringify(row), 'utf8')))
  const entryUsage = new Map((manifest?.hotState?.entryUsage ?? []).map(row => [row.id, row]))
  // Capacity checks must include usage rows changed by this transaction. Forecasting every
  // currently loaded entry is conservative for partial recall transactions and stays bounded.
  for (const entry of entries) entryUsage.set(entry.id, usageOverlay(entry))
  const hotState = { receipts: doc.receipts ?? [], midTurnReceipts: doc.midTurnReceipts ?? [],
    turnUsage: doc.turnUsage ?? [], entryUsage: [...entryUsage.values()] }
  const hotStateBytes = Buffer.byteLength(JSON.stringify(hotState), 'utf8')
  let maxRecallShard = 0
  if (manifest !== null && root !== null) {
    for (const reference of manifest.recallShards) {
      if (reference === null) continue
      try {
        const stat = lstatSync(objectPath(root, reference))
        if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_STORE_BYTES) return false
        maxRecallShard = Math.max(maxRecallShard, stat.size)
      } catch { return false }
    }
  } else {
    for (const shard of buildRecallIndex(entries)) {
      maxRecallShard = Math.max(maxRecallShard,
        Buffer.byteLength(JSON.stringify(serializeRecallShard(shard)), 'utf8'))
    }
  }
  const sizes = [maxEntryBucket + reserve, maxProblemBucket + reserve,
    maxTurnFactBucket + reserve, maxCore + reserve,
    maxRequest + reserve, maxRecallShard + reserve, hotStateBytes + reserve]
  if (sizes.some(size => size > MAX_STORE_BYTES)) return false

  // The manifest has bounded arrays and fixed-size hashes. Model the maximum legal shape so the
  // projection, order vectors, and roots are covered without reading historical request objects.
  const zeroHash = '0'.repeat(64)
  const manifestShape = { format: 5, storageSchema: V5_STORAGE_SCHEMA, generation: '0'.repeat(36),
    updatedAt: 0, entryCount: entries.length + entryAdds, problemCount,
    turnFactCount: doc.turnFacts?.length ?? 0,
    turnFactOrder: (doc.turnFacts ?? []).map(row => row.id),
    turnFactBuckets: Array(V5_TURN_FACT_BUCKETS).fill(zeroHash),
    requestCount: Number.MAX_SAFE_INTEGER, nextRequestSequence: Number.MAX_SAFE_INTEGER,
    entryOrder: Array(entries.length + entryAdds).fill(`mem_${'0'.repeat(24)}`),
    problemOrder: Array(problemCount).fill(zeroHash),
    entryBuckets: Array(V5_BUCKETS).fill(zeroHash), problemBuckets: Array(V5_BUCKETS).fill(zeroHash),
    recallShards: Array(V5_BUCKETS).fill(zeroHash), requestIndexShards: Array(V5_BUCKETS).fill(zeroHash),
    requestProjection: Array(V5_REQUEST_PROJECTION_LIMIT).fill({ ticket: 't'.repeat(64), sequence: Number.MAX_SAFE_INTEGER }),
    activeRequests: Array(3).fill('t'.repeat(64)),
    materialLatest: Array(64).fill({ material: zeroHash, ticket: 't'.repeat(64), sequence: Number.MAX_SAFE_INTEGER }),
    coreRefs: Object.fromEntries(Object.keys(copyCore(doc)).map(key => [key, zeroHash])),
    problemHeader: zeroHash, migrationSource: doc.format === 5 ? manifest?.migrationSource ?? null : zeroHash,
    hotState }
  return Buffer.byteLength(JSON.stringify(manifestShape), 'utf8') <= MAX_STORE_BYTES
}

export function loadV5Document(root, manifest, { validateEntry, validateProblem,
  validateRequest = null, validateTurnFact = null,
  includeEntries = true, includeProblems = true, includeRequests = true } = {}) {
  check(isV5Manifest(manifest), 'invalid_memory')
  const doc = { format: 5, updatedAt: manifest.updatedAt,
    entries: includeEntries ? orderRows(readBucketRows(root, manifest.entryBuckets, validateEntry), manifest.entryOrder) : [],
    requests: includeRequests ? manifest.requestProjection.map(projected => {
      const ticket = typeof projected === 'string' ? projected : projected.ticket
      const row = readRequestBody(root, manifest, ticket, validateRequest)
      check(row !== undefined, 'invalid_memory')
      return row
    }) : [] }
  for (const [key, hash] of Object.entries(manifest.coreRefs)) doc[key] = readObject(root, hash)
  if (manifest.turnFactBuckets !== undefined) {
    doc.turnFacts = orderRows(readBucketRows(root, manifest.turnFactBuckets, validateTurnFact),
      manifest.turnFactOrder)
  }
  check(hotStateValid(manifest.hotState), 'invalid_memory')
  doc.receipts = manifest.hotState.receipts
  doc.midTurnReceipts = manifest.hotState.midTurnReceipts
  doc.turnUsage = manifest.hotState.turnUsage
  if (includeEntries) {
    applyEntryUsage(doc.entries, manifest.hotState, validateEntry)
    if (manifest.hotState.entryUsage.length === 0) for (const entry of doc.entries) validateEntry?.(entry)
  }
  if (includeProblems && manifest.problemHeader !== null) {
    const header = readObject(root, manifest.problemHeader)
    check(header !== null && typeof header === 'object' && !Array.isArray(header)
      && Array.isArray(header.seenEvents), 'invalid_memory')
    const problems = orderRows(readBucketRows(root, manifest.problemBuckets, validateProblem), manifest.problemOrder)
    doc.problemLoop = { format: header.format, seenEvents: header.seenEvents, problems }
  }
  return doc
}

// The portable kernel uses opaque ordinals. No identifiers or values are
// retained across calls, and UTF-16 identities need no conversion to UTF-8.
function patchLegacy(rows, edits, order=false) {
  const ids=new Map()
  const words=new Uint32Array(2+rows.length+edits.length*2)
  words[0]=Number(order)
  words[1]=rows.length
  let at=2
  for(const row of rows) words[at++]=ordinal(ids,order?row:row.id)
  for(const edit of edits){
    words[at++]=ordinal(ids,edit.id)
    words[at++]=Number(edit.after!==null)
  }
  const plan=run(OP.legacy_patch,words)
  return {delta:plan[0]|0,rows:Array.from(plan.subarray(1),i=>
    i<rows.length?rows[i]:edits[i-rows.length].after)}
}
function writeLegacyBuckets(root,refs,changes,bucket,validate,skip=null){
  const dirty=new Set()
  const groups=new Map()
  for(const change of changes){
    const index=bucket(change)
    if(!skip?.has(change.id))dirty.add(index)
    if(!groups.has(index))groups.set(index,[])
    groups.get(index).push(change)
  }
  let count=0
  for(const index of dirty){
    const prior=refs[index]===null?[]:readObject(root,refs[index])
    const patch=patchLegacy(prior,groups.get(index))
    count+=patch.delta
    for(const row of patch.rows)validate?.(row)
    refs[index]=patch.rows.length?putObject(root,patch.rows):null
  }
  return count
}
function writeV5DocumentImpl(root, doc, { previousManifest = null, sourceBytes = null,
  validateEntry, validateProblem, validateRequest, validateTurnFact, entryChanges = null,
  problemChanges = null, requestChanges = [], bootstrapRequests = null,
  entryOrder = null, problemOrder = null, turnFactChanges = [] } = {}) {
  const entries = doc.entries ?? []
  const problems = doc.problemLoop?.problems ?? []
  const entryBuckets = previousManifest === null
    ? buildRowsInBuckets(entries, validateEntry).map(rows => rows.length === 0 ? null : putObject(root, rows))
    : [...previousManifest.entryBuckets]
  const changes = entryChanges ?? []
  const usageChanges = new Set(changes.filter(usageOnlyEntryChange).map(change => change.id))
  const api=kernel()
  const effects=changes.map(c=>api.legacy_effect(c.before!==null,c.after!==null,usageChanges.has(c.id)))
  if(previousManifest!==null)writeLegacyBuckets(root,entryBuckets,changes,hashBucket,validateEntry,usageChanges)
  const entryCount=previousManifest===null?entries.length:previousManifest.entryCount+
    effects.reduce((n,v)=>n+Number(!!(v&8))-Number(!!(v&16)),0)
  const problemBuckets = previousManifest === null
    ? buildRowsInBuckets(problems, validateProblem).map(rows => rows.length === 0 ? null : putObject(root, rows))
    : [...previousManifest.problemBuckets]
  let problemCount = previousManifest?.problemCount ?? problems.length
  const mode=api.legacy_storage(previousManifest!==null,problemChanges!==null,doc.problemLoop!==undefined)
  if(mode===1){
    problemCount+=writeLegacyBuckets(root,problemBuckets,problemChanges,hashBucket,validateProblem)
  }else if(mode===2){
    // Non-specialized transactions retain compatibility with callers that replace the ledger.
    const buckets = buildRowsInBuckets(problems, validateProblem)
    for (let index = 0; index < V5_BUCKETS; index += 1) {
      if (JSON.stringify(buckets[index]) === JSON.stringify(problemBuckets[index] === null
        ? [] : readObject(root, problemBuckets[index]))) continue
      problemBuckets[index] = buckets[index].length === 0 ? null : putObject(root, buckets[index])
    }
    problemCount = problems.length
  }
  let turnFactBuckets
  if (previousManifest === null || previousManifest.turnFactBuckets === undefined) {
    turnFactBuckets = buildTurnFactBuckets(doc.turnFacts, validateTurnFact)
      .map(rows => rows.length === 0 ? null : putObject(root, rows))
  } else {
    turnFactBuckets = [...previousManifest.turnFactBuckets]
    writeLegacyBuckets(root,turnFactBuckets,turnFactChanges,turnFactBucket,validateTurnFact)
  }
  const turnFactOrder = doc.turnFacts.map(row => row.id)
  const coreRefs = {}
  for (const [key, value] of Object.entries(copyCore(doc))) coreRefs[key] = putObject(root, value)
  const problemHeader = doc.problemLoop === undefined ? previousManifest?.problemHeader ?? null
    : putObject(root, { format: doc.problemLoop.format, seenEvents: doc.problemLoop.seenEvents })
  const priorHotState = previousManifest?.hotState ?? { receipts: [], midTurnReceipts: [], turnUsage: [], entryUsage: [] }
  const entryUsage = new Map(priorHotState.entryUsage.map(row => [row.id, row]))
  for (const [i,change] of changes.entries()) {
    if(effects[i]&2)entryUsage.set(change.id,usageOverlay(change.after))
    else entryUsage.delete(change.id)
  }
  const hotState = { receipts: doc.receipts ?? [], midTurnReceipts: doc.midTurnReceipts ?? [],
    turnUsage: doc.turnUsage ?? [], entryUsage: [...entryUsage.values()].sort((left, right) => left.id.localeCompare(right.id)) }
  check(hotStateValid(hotState), 'invalid_memory')
  let recallShards
  if (previousManifest === null) {
    const recallIndex = buildRecallIndex(entries)
    recallShards = recallIndex.map(shard => putObject(root, serializeRecallShard(shard)))
  } else {
    recallShards = [...previousManifest.recallShards]
    // A decoded legacy shard is private to this transaction. Read all
    // referenced shards as before, including unchanged overlapping terms,
    // and write in the same first-touch order. Release each edit immediately.
    const touched = new Map()
    const writable = feature => {
      const index = recallFeatureShard(feature)
      let shard = touched.get(index)
      if (!shard) {
        const ref = recallShards[index]
        shard = ref === null ? new Map() : parseRecallShard(readObject(root, ref))
        touched.set(index, shard)
      }
      return shard
    }
    for (const [i,change] of changes.entries()) {
      if (!(effects[i]&4)) continue
      const delta = postingDelta(change, entryRecallFeatures)
      if (!delta.edits.length) continue
      for (const feature of delta.keys) writable(feature)
      applyPostings(delta, change.id, writable)
    }
    for (const [index,shard] of touched) {
      recallShards[index] = putObject(root, serializeRecallShard(shard))
    }
  }
  const {requestCount,nextRequestSequence,requestIndexShards,requestProjection:existingProjection,
    activeRequests,materialLatest}=updateStoredRequestIndex(root,previousManifest,doc,{
      requestChanges,bootstrapRequests:bootstrapRequests??[],validateRequest})
  const migrationSource = sourceBytes === null ? previousManifest?.migrationSource ?? null
    : putObject(root, Buffer.from(sourceBytes))
  const manifest = { format: 5, storageSchema: V5_STORAGE_SCHEMA, generation: randomUUID(),
    updatedAt: Number.isFinite(doc.updatedAt) ? doc.updatedAt : Date.now(),
    entryCount, problemCount, requestCount, nextRequestSequence,
    turnFactCount: doc.turnFacts.length, turnFactOrder, turnFactBuckets,
    entryOrder: previousManifest === null ? [...entries].map(row => row.id)
      : entryOrder !== null ? [...entryOrder] : mergeOrder(previousManifest.entryOrder,
        changes.filter(change => change.after === null).map(change => change.id),
        changes.filter(change => change.before === null && change.after !== null).map(change => change.id), entryCount),
    problemOrder: previousManifest === null ? [...problems].map(row => row.id)
      : problemOrder !== null ? [...problemOrder] : mergeOrder(previousManifest.problemOrder,
        (problemChanges ?? []).filter(change => change.after === null).map(change => change.id),
        (problemChanges ?? []).filter(change => change.before === null && change.after !== null).map(change => change.id),
        problemCount),
    entryBuckets, problemBuckets, recallShards, requestIndexShards, requestProjection: existingProjection,
    activeRequests, materialLatest,
    coreRefs, problemHeader, migrationSource, hotState }
  check(isV5Manifest(manifest), 'invalid_memory')
  const body = JSON.stringify(manifest)
  check(Buffer.byteLength(body) <= MAX_STORE_BYTES, 'capacity')
  if (dirtyObjectRoots.has(root)) syncMemoryDirectory(root)
  commitMemoryFile(join(root, 'memory-v1.json'), body)
  dirtyObjectRoots.delete(root)
  return manifest
}

export function writeV5Document(root, doc, options = {}) {
  batchedObjectRoots.add(root)
  try { return writeV5DocumentImpl(root, doc, options) }
  finally {
    batchedObjectRoots.delete(root)
    dirtyObjectRoots.delete(root)
  }
}

function mergeOrder(previous, removals, additions, expectedLength) {
  const edits=removals.map(id=>({id,after:null})).concat(additions.map(id=>({id,after:id})))
  const {rows:result}=patchLegacy(previous,edits,true)
  check(result.length === expectedLength, 'invalid_memory')
  return result
}

function orderRows(rows,ids){
  const identity=new Map()
  const frame=new Uint32Array(1+rows.length+ids.length)
  frame[0]=rows.length
  let i=1
  for(const row of rows)frame[i++]=ordinal(identity,row.id)
  for(const id of ids)frame[i++]=ordinal(identity,id)
  const order=run(OP.reorder,frame)
  check(order[0]===1,'invalid_memory')
  return Array.from(order.subarray(1),i=>rows[i])
}

// Handles the `previousManifest === null` request-index bootstrap without accepting an unchecked root.
function manifestForLookup(previousManifest, roots) {
  if (previousManifest !== null) return { ...previousManifest, requestIndexShards: roots }
  return { format: 5, storageSchema: V5_STORAGE_SCHEMA, generation: 'bootstrap-v5-index', updatedAt: 0,
    entryCount: 0, problemCount: 0, requestCount: 0, entryBuckets: Array(V5_BUCKETS).fill(null),
    problemBuckets: Array(V5_BUCKETS).fill(null), recallShards: Array(V5_BUCKETS).fill(null),
    requestIndexShards: roots, requestProjection: [], activeRequests: [], materialLatest: [],
    coreRefs: {}, problemHeader: null, migrationSource: null,
    hotState: { receipts: [], midTurnReceipts: [], turnUsage: [], entryUsage: [] } }
}

/** Update only the shared persistent request index for a format-5 or format-6 manifest. */
export function updateStoredRequestIndex(root, previousManifest, doc, {
  requestChanges = [], bootstrapRequests = [], validateRequest = null,
} = {}) {
  const requestIndexShards = previousManifest === null
    ? Array(V5_BUCKETS).fill(null) : [...previousManifest.requestIndexShards]
  const requestUpdateMap = new Map()
  for (const row of [...bootstrapRequests, ...requestChanges]) requestUpdateMap.set(row.ticket, row)
  const requestRows = [...requestUpdateMap.values()]
  let requestCount = previousManifest?.requestCount ?? 0
  let nextRequestSequence = previousManifest?.nextRequestSequence ?? 0
  const changedRequestSequences = new Map()
  const newRequestTickets = new Set()
  for (const row of requestRows) {
    validateRequest?.(row)
    const bodyHash = putObject(root, row)
    const digest = requestHash(row.ticket)
    const index = bucketFromHash(digest)
    const rootHash = requestIndexShards[index]
    const lookupManifest = manifestForLookup(previousManifest, requestIndexShards)
    const prior = findRequestPointer(root, lookupManifest, row.ticket)
    if (prior === null) { requestCount += 1; newRequestTickets.add(row.ticket) }
    const sequence = prior?.metadata.sequence ?? nextRequestSequence++
    changedRequestSequences.set(row.ticket, sequence)
    requestIndexShards[index] = writeRequestNode(root, rootHash, 2, row.ticket, bodyHash,
      indexedRequestMetadata(row, sequence))
  }
  const projection = new Map(previousManifest === null ? []
    : previousManifest.requestProjection.map(row => Array.isArray(row)
      ? [row[0], row[1]] : [row.ticket, row.sequence]))
  const activeRequests=new Set(previousManifest?.activeRequests??[])
  const materialLatest=new Map((previousManifest?.materialLatest??[]).map(row=>[row.material,row]))
  const currentMaterialKeys=new Set((doc.materials??[]).map(row=>row.key))
  const api=kernel()
  for(const row of requestRows){
    const sequence=changedRequestSequences.get(row.ticket)
    const flags=api.request_mask(previousManifest===null,projection.has(row.ticket),newRequestTickets.has(row.ticket),
      row.settled===true,currentMaterialKeys.has(row.material),sequence,materialLatest.get(row.material)?.sequence)
    if(flags&1)projection.set(row.ticket,sequence)
    if(flags&2)activeRequests.add(row.ticket)
    else activeRequests.delete(row.ticket)
    if(flags&4)materialLatest.set(row.material,{material:row.material,ticket:row.ticket,sequence})
  }
  const requestProjection=[...projection].sort((left,right)=>left[1]-right[1])
    .slice(api.projection_begin(projection.size)).map(([ticket,sequence])=>({ticket,sequence}))
  for (const material of [...materialLatest.keys()]) {
    if (!currentMaterialKeys.has(material)) materialLatest.delete(material)
  }
  return { requestIndexShards, requestProjection, activeRequests: [...activeRequests],
    materialLatest: [...materialLatest.values()], requestCount, nextRequestSequence }
}

export function getV5Request(root, manifest, ticket, validateRequest = null) {
  return readRequestBody(root, manifest, ticket, validateRequest)
}

export function getV5RequestMetadata(root, manifest, ticket) {
  check(Array.isArray(manifest?.requestIndexShards) && typeof ticket === 'string', 'invalid_memory')
  const pointer = findRequestPointer(root, manifest, ticket)
  return pointer === null ? undefined : { ...pointer.metadata }
}

export function getV5LatestMaterialRequest(root, manifest, material) {
  check(Array.isArray(manifest?.requestIndexShards) && HASH.test(material), 'invalid_memory')
  const latest = manifest.materialLatest.find(row => row.material === material)
  return latest === undefined ? undefined : getV5RequestMetadata(root, manifest, latest.ticket)
}

function requestPointers(root, manifest) {
  check(Array.isArray(manifest?.requestIndexShards), 'invalid_memory')
  const pointers = []
  for (let bucket = 0; bucket < V5_BUCKETS; bucket += 1) {
    const reference = manifest.requestIndexShards[bucket]
    if (reference !== null) walkRequestIndex(root, reference, 2, pointers)
  }
  check(pointers.length === manifest.requestCount, 'invalid_memory')
  return pointers
}

export function* iterateV5Requests(root, manifest, validateRequest = null) {
  const pointers = requestPointers(root, manifest).sort((left, right) => left[2].sequence - right[2].sequence)
  for (const [ticket, bodyHash, metadata] of pointers) {
    const row = readObject(root, bodyHash)
    check(row.ticket === ticket && JSON.stringify(indexedRequestMetadata(row, metadata.sequence))
      === JSON.stringify(metadata), 'invalid_memory')
    validateRequest?.(row)
    yield row
  }
}

export function listV5Requests(root, manifest, validateRequest = null) {
  return [...iterateV5Requests(root, manifest, validateRequest)]
}

export function listV5RequestMetadata(root, manifest, predicate = null) {
  return requestPointers(root, manifest).map(([, , metadata]) => ({ ...metadata }))
    .filter(row => predicate === null || predicate(row))
    .sort((left, right) => left.sequence - right.sequence)
}

export function v5RequestObjectReferences(root, manifest) {
  check(Array.isArray(manifest?.requestIndexShards), 'invalid_memory')
  const references = new Set()
  for (const reference of manifest.requestIndexShards) {
    if (reference !== null) walkRequestIndex(root, reference, 2, [], references)
  }
  return [...references]
}

export function readV5RecallCandidates(root, manifest, prompt, { validateEntry, extraIds = [] } = {}) {
  check(isV5Manifest(manifest) && typeof prompt === 'string', 'invalid_memory')
  const ids = new Set(extraIds.filter(id => manifest.entryOrder.includes(id)))
  const loadedShards = new Map()
  const matches = recallCandidatesFromFeatures(queryRecallFeatures(prompt), feature => {
    const index = recallFeatureShard(feature)
    if (!loadedShards.has(index)) {
      const ref = manifest.recallShards[index]
      loadedShards.set(index, ref === null ? new Map() : parseRecallShard(readObject(root, ref)))
    }
    return loadedShards.get(index).get(feature) ?? []
  })
  for (const id of matches) ids.add(id)
  const wantedBuckets = new Set([...ids].map(id => bucketFromHash(indexHash(id))))
  const rows = []
  for (const bucketIndex of wantedBuckets) {
    const ref = manifest.entryBuckets[bucketIndex]
    if (ref === null) continue
    // The cached bucket is immutable internal data. Clone only rows the index selected instead
    // of cloning every row in a bucket and discarding most of them immediately.
    for (const row of readObjectValue(root, ref)) if (ids.has(row.id)) {
      const candidate = structuredClone(row)
      validateEntry?.(candidate)
      rows.push(candidate)
    }
  }
  check(rows.length === ids.size || [...ids].every(id => manifest.entryOrder.includes(id)), 'invalid_memory')
  const byId = new Map(rows.map(row => [row.id, row]))
  const ordered = manifest.entryOrder.filter(id => byId.has(id)).map(id => byId.get(id))
  return applyEntryUsage(ordered, manifest.hotState, validateEntry)
}

export function getV5MigrationSource(root, manifest) {
  return manifest.migrationSource === null ? null : readObjectBytes(root, manifest.migrationSource)
}

export function v5StorageStats(root, manifest, manifestBytes = null) {
  check(isV5Manifest(manifest), 'invalid_memory')
  let storageBytes = manifestBytes?.length ?? 0
  for (const name of readdirSync(root)) {
    if (!name.startsWith(V5_OBJECT_PREFIX)) continue
    const stat = statSync(join(root, name))
    if (!stat.isFile() || stat.size > MAX_STORE_BYTES) throw new LearningError('invalid_memory')
    storageBytes += stat.size
  }
  return { entries: manifest.entryCount, problems: manifest.problemCount, requests: manifest.requestCount,
    bytes: storageBytes, maxObjectBytes: MAX_STORE_BYTES }
}

export function v5ObjectReferences(manifest) {
  if (!isV5Manifest(manifest)) return []
  return [...Object.values(manifest.coreRefs), ...manifest.entryBuckets.filter(Boolean),
    ...(manifest.turnFactBuckets?.filter(Boolean) ?? []),
    ...manifest.problemBuckets.filter(Boolean), ...manifest.recallShards.filter(Boolean),
    ...manifest.requestIndexShards.filter(Boolean), ...(manifest.problemHeader === null ? [] : [manifest.problemHeader]),
    ...(manifest.migrationSource === null ? [] : [manifest.migrationSource])]
}

export function removeV5Object(root, hash) {
  if (!HASH.test(hash)) return false
  try { unlinkSync(objectPath(root, hash)); return true }
  catch (error) { if (error?.code === 'ENOENT') return false; throw error }
}
// A process-local optional transport. The public API is synchronous, so no
// callback, lock, draft or user object may be sent to another isolate. At most
// one lease may exist. The worker never needs to call the host. Never
// wait for an event loop callback on this thread to complete a request.
let channel, cooldown = 0
function retireReader(reader) {
  if (!reader || reader.closed) return
  reader.closed = true
  if (reader === channel) channel = undefined
  clearTimeout(reader.timer)
  reader.port.close()
  void reader.worker.terminate().catch(()=>{})
}
export function outsideTrace() { return trace === null }
export function readerActive() { return !!channel }
export function borrowReader() {
  if (process.permission || channel?.busy || performance.now() < cooldown) return
  const threads = process.getBuiltinModule?.('node:worker_threads')
  if (!threads?.isMainThread) return
  if (!channel) {
    const {port1, port2} = new threads.MessageChannel()
    const flag = new Int32Array(new SharedArrayBuffer(4))
    try {
      const worker = new threads.Worker(new URL('./mse-projection.mjs', import.meta.url), {
        workerData: {type: 'mse-scan', flag, port: port2},
        transferList: [port2], execArgv: [], env: {},
        resourceLimits: {maxYoungGenerationSizeMb: 2, maxOldGenerationSizeMb: 32, stackSizeMb: 4}
      })
      const reader = {worker, flag, port: port1}
      worker.on('error', () => retireReader(reader))
      worker.once('exit', () => retireReader(reader))
      port1.unref()
      worker.unref()
      channel = reader
    } catch {
      port1.close()
      port2.close()
      cooldown = performance.now() + 30000
      return
    }
  }
  const reader = channel
  clearTimeout(reader.timer)
  reader.busy = true
  let pending = false, done = false
  const close = (failed = false) => {
    if (done) return
    done = true
    if (failed || pending || reader.closed) {
      if (failed) cooldown = performance.now() + 30000
      retireReader(reader)
      return
    }
    reader.busy = false
    // Retirement drops the file proofs and transient decoding buffers.
    reader.timer = setTimeout(retireReader, kernel().sparse_lease_ms(), reader).unref()
  }
  return {
    send(value) {
      if (done || pending || reader.closed) throw Error('read_unavailable')
      pending = true
      Atomics.store(reader.flag, 0, 0)
      reader.port.postMessage(value)
    },
    receive(ms) {
      if (done || !pending || Atomics.wait(reader.flag, 0, 0, ms) === 'timed-out')
        throw Error('read_timeout')
      const reply = threads.receiveMessageOnPort(reader.port)?.message
      if (!reply?.ok) throw Error('read_unavailable')
      pending = false
      return reply.value
    },
    discard() { done = true; retireReader(reader) },
    close
  }
}
