import { kernel, OP, run, record, evidenceTask, ordinal } from './mse-core.mjs'
/**
 * mse-rebuild memory: ONE atomic document holding every durable fact of the small learning chain.
 *
 *  entries     — long-term memory rows (user rules, specific failure lessons, digest insights).
 *                Statuses state facts directly: user_rule / pending / check_passed / needs_revision
 *                / retired. Visibility (global|scoped) is RECALL policy and is kept SEPARATE from
 *                origin scope/environment attribution. Long-term rules never mechanically expire.
 *  problemLoop — the existing bounded failure ledger (src/problems.mjs, pure): independent-event
 *                observations, capsules, evidence revisions, tickets. Reused unchanged.
 *  turnFacts   — one row per REAL turn (injected or not): sanitized task summary + the completion
 *                fact (failed / cancelled / unknown / verified) with a non-null evidenceHash once
 *                settled. This is what the daily digest sees, and what makes settlement survive a
 *                crash without ever crediting a lesson from turn prose.
 *  receipts    — per-turn injection ledger with PERSISTENT event identity (`turnKey`), the exact
 *                entry versions injected, and the settled outcome + evidenceHash. Recurrence
 *                attribution reads THESE, not history guesses.
 *  requests    — the request audit: written BEFORE dispatch with the FROZEN facts the answer will
 *                be judged against (evidenceIds, token hashes, parent version, route identity,
 *                material key); one in-flight slot; unknown cost recorded and never auto-replayed;
 *                settled rows with unknown cost are never pruned away.
 *  materials   — per-material attempt gate: at most one audited automatic retry for a known
 *                truncation/failure; a material that ended with unknown cost is never re-issued
 *                automatically (not even across restarts) until new facts change the material.
 *  digest      — daily watermark with PER-DAY processing boundaries (throughAt), persisted summary
 *                text and produced entry ids, plus the backlog. Used ONLY for the digest, never
 *                for turn settlement.
 *
 * Importing an old lessons-v1.json is read-only and idempotent: the source file is never written,
 * and re-importing the same content digest adds nothing.
 */
import { createHash } from 'node:crypto'
import { opendirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { types, isDeepStrictEqual } from 'node:util'
import { serialize, deserialize } from 'node:v8'
import { LearningError, MAX_STORE_BYTES, check } from '../src/store.mjs'
import { commitMemoryFile, prepareMemoryDirectory, readBoundedMemoryFileBytes, resolveMemoryDirectory,
  withMemoryStoreLock, decodeMemoryDocument, REQUEST_AUDIT_LIMIT }
  from './storage.mjs'
import { localDayKey } from './time.mjs'
import { completedTidy, tidyBatch, tidyDay, tidyReader } from './idle-tidy.mjs'
import { workflowChecksValid } from './workflow-checks.mjs'
import { problemLoopValid, problemRowValid, ensureProblemLoop } from '../src/problems.mjs'
import { pythonReceiptBirthProofValid } from '../src/failure-evidence.mjs'
import { isV5Manifest, loadV5Document, getV5Request, iterateV5Requests,
  getV5RequestMetadata, getV5LatestMaterialRequest, listV5RequestMetadata,
  getV5MigrationSource, readV5RecallCandidates,
  v5StorageStats, v5DocumentFits, readStoredObject, cachedObjectIdentity, withReadTrace, verifiedPages, V5_OBJECT_PREFIX, borrowReader, outsideTrace, readerActive } from './storage-v5.mjs'
import { isV6Manifest, encodeRecallFrame, decodeRecallFrame, recoverEntryDepth, copyOfferedEntries, loadV6Document, writeV6Document, readV6RecallCandidates,
  getV6MigrationSource, v6StorageStats, v6DocumentFits, v6StrategyHistoryKey,
  v6HasAdaptivePolicyHistory, v6HasRecallStrategyHistory, v6GetMethodHistory } from './storage-v6.mjs'

// Format 6 adds persistent collection trees while formats 3/4/5 remain read-compatible. A
// format-5 or legacy source is upgraded only by the first successful real write.
export const MEMORY_FORMAT = 6
export const READABLE_FORMATS = [3, 4, 5, 6]
const vocabulary = record(OP.schema,[0])
export const ENTRY_STATUSES = [...vocabulary.status]
export const TURN_OUTCOMES = [...vocabulary.outcome]
export const METHOD_HISTORY_LIMIT = 128
export const METHOD_HISTORY_ROW_BYTES = 6144
export const METHOD_FEEDBACK_LIMIT = 12
export const METHOD_STATS_COVERAGES = [...vocabulary.coverage]
export const METHOD_HISTORY_STATUSES = [...vocabulary.history]
export const METHOD_FEEDBACK_KINDS = [...vocabulary.feedback]
export const OFFER_MODES = [...vocabulary.mode]
export const RECALL_STRATEGY_LIMIT = 128
export const ADAPTIVE_RECALL_POLICY_LIMIT = 128
export const ADAPTIVE_RECALL_PROBE_LIMIT = 128
export const ADAPTIVE_RECALL_DECISION_LIMIT = 128
export const ENTRY_LIMIT = 4096
export const RECEIPT_LIMIT = 256
export const MID_TURN_RECEIPT_LIMIT = 256
export const REQUEST_LIMIT = REQUEST_AUDIT_LIMIT
export const FACT_LIMIT = 256
const hash = text => createHash('sha256').update(text).digest('hex')
export const digestOf = value => hash(JSON.stringify(value))
/**
 * MSE20: ONE unit for every bounded text field — UTF-16 code units, the same unit every validator
 * in this file uses (`value.length`), truncated WITHOUT splitting a surrogate pair. Producers must
 * clamp with THIS helper so an emoji-heavy value can never pass a codepoint check and then fail a
 * UTF-16 validator (the invalid_memory counterexample), and nothing unbounded ever reaches a store.
 */
export const boundedUnits = (value, maxUnits) => {
  const text = String(value ?? '')
  let out = ''
  let units = 0
  for (const ch of text) {
    if (units + ch.length > maxUnits) break
    out += ch
    units += ch.length
  }
  return out
}
/**
 * REVIEW-FIX1: a code-point/byte bounded clamp for LEGACY snapshots whose original bounds are
 * unknown. It never splits a surrogate pair and never exceeds either bound; it is NOT used for a
 * legal current edition (that one is archived verbatim).
 */
export const boundedCodepoints = (value, maxCodepoints, maxBytes) => {
  const text = String(value ?? '')
  let out = ''
  let points = 0
  let bytes = 0
  for (const ch of text) {
    const size = Buffer.byteLength(ch, 'utf8')
    if (points + 1 > maxCodepoints || bytes + size > maxBytes) break
    out += ch
    points += 1
    bytes += size
  }
  return out
}
const isPlainObject = value => value !== null && typeof value === 'object'
  && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
const HEX64 = /^[a-f0-9]{64}$/u, HEX_ENTRY = /^mem_[a-f0-9]{24}$/u, ISO_DAY = /^\d{4}-\d{2}-\d{2}$/u
const UNSAFE_STRING = /[\u0000-\u001f\u007f]/u
const hex64 = value => typeof value === 'string' && HEX64.test(value)
const entryHex = value => typeof value === 'string' && HEX_ENTRY.test(value)
const dayText = value => typeof value === 'string' && ISO_DAY.test(value)
// Only compute native string and type facts on the common foreground path.
// Closed names, bounds, nullability, legacy shapes and statistics are defined
// in schema.rs. Empty and absent remain distinguishable across the ABI.
const entryFields=new Set(vocabulary.fields)
function closed(row){
  for(const key in row)if(!entryFields.has(key)&&Object.hasOwn(row,key))return false
  return true
}
// A UTF-16 surrogate pair contributes one point. Even an unpaired
// surrogate must retain its original count and byte measurement.
const surrogatePair=/[\ud800-\udbff][\udc00-\udfff]/
function pointCount(value){
  if(typeof value!=='string')return -3
  const first=value.search(surrogatePair)
  if(first===-1)return value.length
  let n=first
  for(let i=first;i<value.length;i++){
    if(value.codePointAt(i)>0xffff)i++
    n++
  }
  return n
}
const lengthOf=value=>value===null?-1:value===undefined?-2:
  typeof value==='string'&&!UNSAFE_STRING.test(value)?value.length:-3
const digestCode=value=>value===null?-1:value===undefined?-2:Number(hex64(value))
const measured=v=>typeof v==='number'?v:NaN
const optionalNumber=v=>v===null?0:measured(v)
const encodedBytes=v=>v===undefined||v===null?0:Buffer.byteLength(JSON.stringify(v),'utf8')
function entryValid(row){
  if(!isPlainObject(row))return false
  const date=row.digestDay
  if(!kernel().entry_record(closed(row),entryHex(row.id),vocabulary.types.indexOf(row.type),
    vocabulary.status.indexOf(row.status),pointCount(row.instruction),
    typeof row.instruction==='string'?Buffer.byteLength(row.instruction):-1,
    lengthOf(row.applicability),lengthOf(row.exclusions),vocabulary.visibility.indexOf(row.visibility),
    hex64(row.originScope),hex64(row.originEnvironment),lengthOf(row.originSession),
    digestCode(row.problemSignature),measured(row.version),measured(row.injected),measured(row.recurrences),
    measured(row.createdAt),measured(row.updatedAt),optionalNumber(row.lastInjectedAt),optionalNumber(row.parentVersion),
    digestCode(row.evidenceHash),digestCode(row.factDigest),date===null?-1:date===undefined?-2:Number(dayText(date)),
    digestCode(row.sourceDigest)))return false
  // Avoid a second encoding for the empty extension tuple.
  const proof=row.pythonReceiptBirthProof
  if(row.originSessions===undefined&&row.superseded===null&&row.lesson===null&&
      row.methodStats===undefined&&proof===undefined&&row.importedFrom===null)return true
  const sealed=proof===undefined?undefined:pythonReceiptBirthProofValid(proof,{entryId:row.id,
    version:row.version,problemId:row.lesson?.problemId,parentVersion:row.parentVersion,
    evidenceIds:row.lesson?.evidenceIds,command:row.lesson?.verification?.check})
  return record(OP.schema,[1,row,encodedBytes(row.lesson),sealed,encodedBytes(proof)])
}
const historyRowValid=row=>record(OP.schema,[2,row,encodedBytes(row?.lesson)])
// Project only ordinary own data properties, never a proxy or accessor.
// A different key order, a missing column, or a nested extension requires
// the original record encoder. No row identity survives across calls.
function scalarColumns(row,columns,nested=-1) {
  if(types.isProxy(row)||!isPlainObject(row))return false
  const keys=Object.keys(row)
  if(keys.length!==columns.length)return false
  for(let i=0;i<keys.length;i++){
    const key=keys[i]
    if(key!==columns[i])return false
    const d=Object.getOwnPropertyDescriptor(row,key)
    if(!d||!Object.hasOwn(d,'value'))return false
    // Preserve the wire encoder's own capacity errors on unusual inputs.
    if(typeof d.value==='string'&&d.value.length>65536)return false
    if(i!==nested&&d.value!==null&&(typeof d.value==='object'||typeof d.value==='function'))return false
  }
  return true
}
const offeredColumn=vocabulary.receiptColumns.indexOf('offered')
function enumCode(value,values,empty){
  if(value===empty)return -1
  const n=values.indexOf(value)
  return n<0?-2:n
}
function receiptValid(row){
  if(!scalarColumns(row,vocabulary.receiptColumns,offeredColumn)||
     row.source!==null||row.budgetUnit!==vocabulary.tokenUnit||
     types.isProxy(row.offered)||!Array.isArray(row.offered)||row.offered.length>vocabulary.offerCapacity)
    return record(OP.schema,[3,row])
  for(let i=0;i<row.offered.length;i++){
    const d=Object.getOwnPropertyDescriptor(row.offered,i)
    if(!d||!Object.hasOwn(d,'value')||!scalarColumns(d.value,vocabulary.offerColumns))
      return record(OP.schema,[3,row])
    const item=d.value
    if(!kernel().offered_record(entryHex(item.id),measured(item.version),
      enumCode(item.mode,vocabulary.mode,undefined)))
      return record(OP.schema,[3,row])
  }
  return Boolean(kernel().token_receipt_record(hex64(row.id),hex64(row.turnKey),measured(row.at),
    measured(row.bytes),measured(row.budgetLimit),measured(row.contextTokens),row.offered.length,
    typeof row.settled==='boolean',enumCode(row.outcome,vocabulary.outcome,null),digestCode(row.evidenceHash)))
}
const midTurnReceiptValid=row=>record(OP.schema,[4,row])
function factValid(row){
  if(!scalarColumns(row,vocabulary.factColumns)||row.diagnostic!==null)return record(OP.schema,[5,row])
  return Boolean(kernel().fact_record(hex64(row.id),hex64(row.turnKey),lengthOf(row.sessionId),
    dayText(row.day),measured(row.at),lengthOf(row.taskSummary),enumCode(row.outcome,vocabulary.outcome,null),
    lengthOf(row.evidenceBrief),digestCode(row.evidenceHash),measured(row.failures),measured(row.cancellations),
    row.settledAt===undefined?0:measured(row.settledAt)))
}
const correctionValid=row=>record(OP.schema,[6,row,String(row?.turnId)])
const requestValid=row=>record(OP.schema,[7,row,Array.isArray(row?.digestFacts)
  ?row.digestFacts.map(fact=>String(fact?.kind??'')):null])
const materialValid=row=>record(OP.schema,[8,row])
export const nativeCheckPairValid=row=>record(OP.schema,[9,row])
const checkEventValid=row=>record(OP.schema,[10,row])
const routeValid=row=>record(OP.schema,[11,row])
const digestDayValid=row=>record(OP.schema,[13,row])
const usageRowValid=row=>record(OP.schema,[14,row])

const recallStrategyRowValid=row=>record(OP.schema,[20,row])
const adaptivePolicyValid=row=>record(OP.schema,[21,row,encodedBytes(row)])
const measureRows=rows=>Array.isArray(rows)?rows.map(encodedBytes):null
const recallStrategyValid=state=>{
  if (isDeepStrictEqual(state,vocabulary.initialStrategy)) return true
  const a=state?.adaptive
  return record(OP.schema,[22,state,[encodedBytes(a),measureRows(a?.policies),measureRows(a?.probes)]])
}
export function createDoc() { return record(OP.migration,[0]) }

function documentKind(doc) {
  return kernel().memory_format(typeof doc?.format === 'number' ? doc.format : NaN,
    doc != null && Object.hasOwn(doc,'storageSchema'))
}

const collectionLength=v=>Array.isArray(v)?v.length:v===undefined?-1:-2
const tableSize=v=>Array.isArray(v)?v.length:v===undefined?undefined:null
function disjoint(rows,key,active){
  const ids=new Set()
  for(const r of rows)ids.add(key(r))
  return kernel().distinct_records(rows.length,ids.size,active?.some(r=>ids.has(key(r)))??false)
}
const ownId=row=>row.id
const editionKey=row=>row.entryId+'\u0000'+row.version
const archivedMethod=row=>historyRowValid(row)&&kernel().historical_row(0,encodedBytes(row))

// Keep a named entry point for independent coverage of candidate reads.
// Validation of the final assembled document is intentionally separate.
function validateRecallCandidate(row){check(entryValid(row),'invalid_memory')}

export function validateDoc(doc) {
  if(!isPlainObject(doc)||!documentKind(doc))throw new LearningError('invalid_memory')
  const digest=doc.digest
  const mask=kernel().table_checks(collectionLength(doc.entries),collectionLength(doc.receipts),
    collectionLength(doc.midTurnReceipts),collectionLength(doc.turnFacts),collectionLength(doc.requests),
    collectionLength(doc.materials),collectionLength(doc.checkEvents),collectionLength(doc.recallStrategyHistory),
    collectionLength(doc.methodHistory),collectionLength(doc.adaptiveHistory),collectionLength(doc.corrections),
    collectionLength(doc.routes),collectionLength(digest?.days),collectionLength(doc.turnUsage),
    isPlainObject(doc.controls)?Object.keys(doc.controls).length:-1,
    doc.controls!=null&&Object.prototype.propertyIsEnumerable.call(doc.controls,'userPaused')&&typeof doc.controls.userPaused==='boolean')
  const controls=mask&(1<<14)
  const missing=Number(doc.midTurnReceipts===undefined)|Number(doc.recallStrategy===undefined)<<1|
    Number(doc.recallStrategy?.adaptive===undefined)<<2|Number(doc.recallStrategyHistory===undefined)<<3|
    Number(doc.methodHistory===undefined)<<4|Number(doc.adaptiveHistory===undefined)<<5|Number(doc.corrections===undefined)<<6
  // Only private Rust defaults can be reused. Each draft owns a fresh
  // copy. Never memoize recognition of a mutable user object or array.
  const defaults=missing===vocabulary.projectionMask ? structuredClone(vocabulary.projectionDefaults)
    : missing ? record(OP.migration,[1,missing]) : null
  const accept=(n,rows,validate)=>{
    if(!(mask&(1<<n))||!rows.every(validate))throw new LearningError('invalid_memory')
  }
  const require=condition=>{if(!condition)throw new LearningError('invalid_memory')}
  accept(0,doc.entries,entryValid)
  accept(1,doc.receipts,receiptValid)
  if(defaults?.midTurnReceipts)doc.midTurnReceipts=defaults.midTurnReceipts
  accept(2,doc.midTurnReceipts,midTurnReceiptValid)
  require(disjoint(doc.midTurnReceipts,ownId))
  accept(3,doc.turnFacts,factValid)
  accept(4,doc.requests,requestValid)
  accept(5,doc.materials,materialValid)
  accept(6,doc.checkEvents,checkEventValid)
  if(defaults?.recallStrategy)doc.recallStrategy=defaults.recallStrategy
  if(defaults?.adaptive)doc.recallStrategy.adaptive=defaults.adaptive
  require(recallStrategyValid(doc.recallStrategy))
  if(defaults?.recallStrategyHistory)doc.recallStrategyHistory=defaults.recallStrategyHistory
  accept(7,doc.recallStrategyHistory,recallStrategyRowValid)
  require(disjoint(doc.recallStrategyHistory,v6StrategyHistoryKey,doc.recallStrategy.rows))
  if(defaults?.methodHistory)doc.methodHistory=defaults.methodHistory
  accept(8,doc.methodHistory,archivedMethod)
  require(disjoint(doc.methodHistory,editionKey))
  if(defaults?.adaptiveHistory)doc.adaptiveHistory=defaults.adaptiveHistory
  accept(9,doc.adaptiveHistory,adaptivePolicyValid)
  require(disjoint(doc.adaptiveHistory,ownId,doc.recallStrategy.adaptive.policies))
  require(controls)
  if(doc.workflowChecks!==undefined)require(workflowChecksValid(doc.workflowChecks))
  if(defaults?.corrections)doc.corrections=defaults.corrections
  accept(10,doc.corrections,correctionValid)
  accept(11,doc.routes,routeValid)
  require(isPlainObject(digest)&&(isDeepStrictEqual(digest,vocabulary.initialDigest)||record(OP.schema,[12,{lastDoneDay:digest.lastDoneDay,
    lastRunAt:digest.lastRunAt,waitReason:digest.waitReason,backlog:digest.backlog}])))
  accept(12,digest.days,digestDayValid)
  accept(13,doc.turnUsage,usageRowValid)
  if(doc.problemLoop!==undefined)require(problemLoopValid(doc))
  require(disjoint(doc.entries,ownId))
}

export const memoryOf = doc => (doc.problemLoop === undefined ? ensureProblemLoop(doc) : doc.problemLoop)

// Extraction needs a queued correction. Revision and reflection both need a stored problem.
export const hasBackgroundWorkInputs = doc => doc.corrections.some(row => row.status === 'pending')
  || (doc.problemLoop?.problems.length ?? 0) > 0

const NO_COMMIT = Symbol('mse-rebuild.no-commit')
export const noCommit = value => ({ [NO_COMMIT]: value })

/**
 * EVOLUTION016 format3 → format4 logical migration, executed ONLY inside the first real write
 * transaction (a pure read never calls this); the writer then stores the migrated doc as format 6.
 * Old text/status/counters/gates are untouched. The one existing
 * `superseded` snapshot of a LESSON becomes a partial history row — no statistics, no evidence
 * hash and no lesson body are invented. User-rule snapshots never enter the method ledger.
 */
export function upgradeDocFormat(doc,now){
  let archived
  const identity=(entryId,version)=>JSON.stringify([entryId,version])
  const target=evidenceTask(26,{op:0,format:doc.format},(op,data)=>{
    switch(op){
      case 1:
        if(!Array.isArray(doc.methodHistory))doc.methodHistory=[]
        archived=new Set(doc.methodHistory.map(r=>identity(r.entryId,r.version)))
        return doc.entries.length
      case 2:{
        const [i,n]=data
        return doc.entries.slice(i,i+n).map(e=>{
          const version=e.superseded?.version
          return [2,{id:e.id,type:e.type,superseded:{version},visibility:e.visibility,originScope:e.originScope,
            originEnvironment:e.originEnvironment,originSession:e.originSession,originSessions:e.originSessions},
            Number(e.version),archived.has(identity(e.id,version)),String(e.superseded?.instruction??''),
            String(e.applicability??''),String(e.exclusions??''),Number.isFinite(now)?now:Date.now()]
        })
      }
      case 3:
        for(const row of data){
          doc.methodHistory.push(row)
          archived.add(identity(row.entryId,row.version))
        }
        return
      default:throw Error('mse_upgrade_service')
    }
  })
  if(target!==null)doc.format=target
  return doc
}

function hasStoredObjects(root) {
  try {
    const directory = opendirSync(root)
    try {
      for (let entry; (entry = directory.readSync()) !== null;) {
        if (entry.name.startsWith(V5_OBJECT_PREFIX)) return true
      }
      return false
    } finally { directory.closeSync() }
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw new LearningError('state_unavailable')
  }
}

function offeredIds(doc, turnKey) {
  const ids = new Set()
  for (const receipts of [doc.receipts, doc.midTurnReceipts]) {
    for (const receipt of receipts) {
      if (receipt.turnKey === turnKey) for (const offer of receipt.offered) ids.add(offer.id)
    }
  }
  return ids
}

// Only a same-turn, read-only engine call has this capability. In
// particular, a regular readRecallView() always returns all validated rows.
const project = Symbol('project')
const collect = Symbol('collect')
export function midRead() { return { [project]: true } }

// Copy only plain scalar exclusion keys. Descriptors avoid invoking a
// user getter or proxy twice. Any other shape keeps the ordinary selector.
function offerKeys(rows) {
  if (types.isProxy(rows) || !Array.isArray(rows) || rows.length > 16 || Object.getPrototypeOf(rows) !== Array.prototype
    || Object.hasOwn(rows,'map') || Object.hasOwn(rows,'constructor')) return
  const output = []
  for (let i=0; i<rows.length; i++) {
    const entry = Object.getOwnPropertyDescriptor(rows,i)?.value
    if (!entry || types.isProxy(entry) || typeof entry !== 'object') return
    const id = Object.getOwnPropertyDescriptor(entry,'id')?.value
    const version = Object.getOwnPropertyDescriptor(entry,'version')?.value
    if (!entryHex(id) || !Number.isSafeInteger(version)) return
    output.push({id,version})
  }
  return output
}

const turnFactDraft = Symbol('turnFactDraft')
const digestSync = Symbol('digestSync')
function timeZoneIdentity() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return typeof zone === 'string' && zone ? JSON.stringify([process.env.TZ, zone]) : null
  } catch { return null }
}
function calendarDemand(digest) {
  if (!Array.isArray(digest?.days) || digest.days.length > 31) return null
  const plan = new Map()
  for (const row of digest.days) {
    if (!row) return null
    const count = kernel().calendar_demand(row.factKeys?.length ?? 0, row.unprovenKeys?.length ?? 0)
    if (count < 0) return null
    // As in chronicle::backlog, the last row for a historical date wins.
    plan.set(row.day, count)
  }
  return plan
}
// Keep only coordinates of real, eligible events. Rust requests the maximum
// time for a watermark or a sufficient number of distinct ids for a key
// ledger. The public digest reader and actual daily summaries remain full.
function inventoryProof(compact) {
  const proof = { inventory: { size: 0 } }
  if (!compact) return proof
  const { calendar_stamp, calendar_page, calendar_pick } = kernel()
  proof.begin = digest => {
    const zone = timeZoneIdentity(), plan = calendarDemand(digest)
    if (zone && plan) proof.calendar = { zone, plan, days: new Map(), count: 0 }
  }
  proof.collect = row => {
    const c = proof.calendar
    if (!c) return
    const { id, type, version, parentVersion, createdAt, updatedAt } = row
    const at = calendar_stamp(vocabulary.types.indexOf(type), row.importedFrom === null, parentVersion !== null, createdAt, updatedAt)
    if (!Number.isFinite(at)) return
    const day = localDayKey(at)
    let group = c.days.get(day)
    if (!group) {
      group = { target: c.plan.get(day) ?? 0, latest: -Infinity, rows: [] }
      c.days.set(day, group)
    }
    const action = calendar_pick(group.target, group.rows.length, at, group.latest)
    if (action === 0) return
    if (action === 1) {
      group.latest = at
      c.count -= group.rows.length
      group.rows.length = 0
    }
    group.rows.push({ id, type, version, parentVersion, createdAt, updatedAt, importedFrom: null })
    if (!calendar_page(c.days.size, ++c.count, 1)) delete proof.calendar
  }
  return proof
}
const maintenanceDraft = Symbol('maintenanceDraft')
const correctionDraft = Symbol('correctionDraft')

// Only this path constructs a private snapshot. An internally owned
// Buffer.alloc tape has no aliases once the rows have been parsed.
function takeReadTape(slice){
  if(slice.byteOffset===0&&typeof slice.buffer.transferToFixedLength==='function'){
    try{return Buffer.from(slice.buffer.transferToFixedLength(slice.length))}
    catch{/* Older hosts may prohibit transfers. Preserve their copy path. */}
  }
  return Buffer.from(slice)
}

// Release only large, exclusive buffers owned by a private read frame.
// Neither user-visible views nor public dependency maps ever enter this path.
function retirePart(part){
  if(part?.length>=65536&&part.byteOffset===0&&part.byteLength===part.buffer?.byteLength){
    try{part.buffer.transferToFixedLength?.(0)}catch{/* optional, GC remains the fallback */}
  }
}
function retireFrame(frame){
  if(!frame)return
  retirePart(frame.entries?.body)
  retirePart(frame.refs.bytes)
}
function warmReadFrame(entries){
  const part=entries.body
  if(Buffer.isBuffer(part)&&kernel().warm_text(part.byteLength)){
    // The sealed JSON string is immutable. Each delivery still parses
    // fresh rows and authenticates every backing page before use.
    entries.body=part.toString('utf8')
    retirePart(part)
  }
  return entries
}
export class MemoryStore {
  // A single private proof of a fully validated catalogue, never a draft or
  // recalled text. Every branch and leaf must still have its verified identity.
  #catalogue = null
  #observation = null

  // A calendar read or the first tool-evidence check already validated the
  // entire state. The next observer may use that proof only with byte-for-byte
  // equal manifest data, and with *every* traced dependency still identical.
  // Only narrow readers and the fact-only update inside the writer lease
  // can rehydrate this copy. The latter reopens an owned, ordered catalogue
  // before any recovery that can need entries. The cache only holds inputs.
  #rememberObservation(root, bytes, references, doc, turn) {
    this.#observation = null
    try {
      const {keep_observation} = kernel()
      let size = bytes.length
      for (const identity of references.values()) size += Number(identity[2])
      if (!keep_observation(references.size, size, 0)) return
      const offeredIdsForTurn = turn === null ? null : offeredIds(doc, turn)
      const entries = turn === null ? [] : doc.entries.filter(row => offeredIdsForTurn.has(row.id))
      const body = serialize({ ...doc, entries })
      if (keep_observation(references.size, size, body.length)) {
        this.#observation = { root, bytes: Buffer.from(bytes), references, body, turn }
      }
    } catch { /* Reopen the backing objects on any packing failure. */ }
  }
  #repeatObservation(root, bytes, turn) {
    const previous = this.#observation
    if (!previous) return
    if (previous.root === root && previous.bytes.equals(bytes)
      && (turn === null || turn === previous.turn)) {
      try {
        const count = verifiedPages(root, previous.references)
        if (kernel().reuse_frame(1, 1, 1, previous.references.size, count)) {
          return deserialize(previous.body)
        }
      } catch { /* A failed proof must return to the ordinary path. */ }
    }
    this.#observation = null
  }

  #matchesCatalogue(root, manifest, correctionId) {
    const prior = this.#catalogue
    return prior !== null && prior.root === root && prior.count === manifest.entryCount
      && (correctionId === null || prior.duplicate === correctionId)
      && isDeepStrictEqual(prior.roots, manifest.entryRoots)
      && isDeepStrictEqual(prior.usage, manifest.hotState.entryUsage)
      && (prior.references.inventory
        ? kernel().complete_catalogue(prior.references.inventory.size, verifiedPages(root, prior.references.inventory)) === 1
        : prior.references.every(ref => cachedObjectIdentity(root, ref)))
  }

  // One bounded document with a private directory, exclusive cross-process writer lease, and an
  // explicit post-rename durability status. The public constructor/signatures stay unchanged.
  constructor({ stateRoot }) {
    check(typeof stateRoot === 'string' && isAbsolute(stateRoot) && stateRoot.length > 0, 'invalid_state_root')
    this.stateRoot = stateRoot
    this.root = null
    this.path = join(stateRoot, 'memory-v1.json')
    this.lastCommitDurability = 'none'
    this.hasObservedStore = false
    this.tidyRepairs = new Set()
    this.onCommit = null
  }
  // All frames refer to the same immutable manifest and root. Only encoded
  // rows can cross a call. A failed validation also invalidates the window.
  #frames = null
  #clearFrames() {
    if (!this.#frames) return
    for (const item of this.#frames.items.values()) retireFrame(item)
    this.#frames=null
  }
  #remember(frame, hot = false) {
    const recent = this.#frames
    if (recent?.stamp !== frame.stamp || recent.root !== frame.root) return
    recent.items.delete(frame.query)
    const ids = new Map(), history = recent.history ?? []
    const input = [recent.items.size + 1]
    for (const item of [frame,...Array.from(recent.items.values()).reverse()]) {
      input.push(item.entries.byteLength, item.refs.size, ordinal(ids,item.topic))
    }
    for (const key of history) input.push(ordinal(ids,key))
    const [admit,capacity,limit] = run(OP.admission, input)
    // These are digests only. The window never owns a prompt, page view
    // or caller object. Failed and speculative reads cannot reach here.
    recent.history = [frame.topic,...history.slice(0,limit-1)]
    recent.stream = (!hot || recent.projected) && frame.topic === frame.query && frame.entries.body !== undefined
      && kernel().sparse_window(frame.total, frame.entries.depths.length, frame.refs.size, ids.size)
    if (!admit) { retireFrame(frame); return }
    recent.items.set(frame.query, frame)
    while (recent.items.size > capacity) {
      const first=recent.items.keys().next().value
      retireFrame(recent.items.get(first))
      recent.items.delete(first)
    }
  }
  #recordCommit(durability) {
    this.#observation = null
    this.#clearFrames()
    this.lastCommitDurability = durability
    try { this.onCommit?.(durability) } catch { /* an observer must not change commit semantics */ }
  }
  #resolveRoot({ writable = false } = {}) {
    try {
      this.root = writable ? prepareMemoryDirectory(this.stateRoot) : resolveMemoryDirectory(this.stateRoot)
    } catch (error) {
      if (error?.storePresent === true) this.hasObservedStore = true
      throw error
    }
    this.path = join(this.root, 'memory-v1.json')
    return this.root
  }
  #readManifestBytes(root) {
    try {
      const bytes = readBoundedMemoryFileBytes(join(root, 'memory-v1.json'))
      this.hasObservedStore = true
      return bytes
    } catch (error) {
      // Object pages can outlive the manifest and the last process that observed it.
      if (error.code === 'ENOENT' && !this.hasObservedStore && !hasStoredObjects(root)) return null
      this.hasObservedStore = true
      if (error instanceof LearningError) throw error
      throw new LearningError('state_unavailable')
    }
  }
  #readSnapshotAt(root, { readOnlyRecall = false, recallPrompt = null, extraEntryIds = [], includeRequests = true,
    comparisonEntries = null, copyEntries = true, checkCatalogue = false, rememberCatalogue = false,
    offeredTurn = null, correctionId = null, contractor = null, maintenance = 0, observe = false } = {}) {
    const bytes = this.#readManifestBytes(root)
    if (contractor) check(bytes && hash(bytes) === contractor.stamp, 'invalid_memory')
    if (bytes === null) return { doc: createDoc(), exists: false, bytes, manifest: null }
    let doc
    let manifest = null
    let pending = null
    let entryReferences = null
    let calendar = null, calendarOnly = false
    let observation = null
    let metadataOnly = false
    let reused = false
    try {
      const observing = observe && outsideTrace()
      if (observing && !rememberCatalogue) {
        const prior = this.#repeatObservation(root, bytes, offeredTurn)
        if (prior) return { doc: prior, exists: true, bytes, entriesOmitted: true,
          manifest: offeredTurn === null && observe !== turnFactDraft ? null : JSON.parse(bytes.toString('utf8')) }
      }
      const parsed = JSON.parse(bytes.toString('utf8'))
      const kind = documentKind(parsed)
      if (kind === 6) {
        // loadV6Document validates the full manifest before using any of its references.
        manifest = parsed
        if (recallPrompt === null) {
          if ((maintenance || checkCatalogue || rememberCatalogue) && !Object.hasOwn(manifest.coreRefs, 'entries')) {
            const mode = kernel().catalogue_mode(kind, manifest.entryCount, 0, maintenance)
            metadataOnly = mode === 2
            if (metadataOnly) {
              checkCatalogue = true
              copyEntries = false
              comparisonEntries = null
            }
            calendarOnly = mode !== 0 && maintenance === 3 && outsideTrace()
            if (calendarOnly) {
              const summary = this.#catalogue?.references.calendar
              if (summary && summary.zone === timeZoneIdentity() && this.#matchesCatalogue(root, manifest, null)) calendar = summary
            }
            reused = calendar !== null || (checkCatalogue && this.#matchesCatalogue(root, manifest, correctionId))
            if (!reused) entryReferences = mode ? inventoryProof(metadataOnly || calendarOnly) : []
          }
          const open = () => loadV6Document(root, manifest,
            { includeEntries: !reused || offeredTurn !== null, entryReferences,
              validateEntry: row => check(entryValid(row), 'invalid_memory'),
              validateProblem: row => check(problemRowValid(row), 'invalid_memory'),
              validateTurnFact: row => check(factValid(row), 'invalid_memory'),
              validateRequest: row => check(requestValid(row), 'invalid_memory'), includeRequests,
              comparisonEntries, copyEntries })
          if (observing && includeRequests && (rememberCatalogue || typeof offeredTurn === 'string')
            && !Object.hasOwn(manifest.coreRefs, 'entries')
            && kernel().observe_turn(manifest.entryCount, bytes.length, offeredTurn?.length ?? 0)) {
            observation = new Map()
          }
          doc = observation ? withReadTrace(root, observation, open) : open()
          if (reused && offeredTurn !== null) {
            // Rebuild the actual order. Recheck selected editions and all
            // mutable tables even when the complete catalogue has a proof.
            const ids = offeredIds(doc, offeredTurn)
            doc.entries = doc.entries.filter(entry => ids.has(entry.id))
          }
        } else {
          doc = loadV6Document(root, manifest, { includeEntries: false, includeProblems: false,
            includeRequests: false, includeHistory: false, includeAdaptiveHistory: false,
            includeStrategyHistory: false,
            validateTurnFact: row => check(factValid(row), 'invalid_memory'),
            validateRequest: row => check(requestValid(row), 'invalid_memory') })
          const extraIds = [...(doc.recallStrategy?.rows ?? []).map(row => row.id),
            ...(doc.recallStrategy?.adaptive?.policies ?? []).map(row => row.entryId), ...extraEntryIds]
          // No transaction can use or populate a read frame. A manifest is
          // authenticated by its exact bytes, never just a generation number.
          const eligible = readOnlyRecall && typeof recallPrompt === 'string'
            && extraIds.every(id => typeof id === 'string')
          const stamp = eligible ? hash(bytes) : null
          const query = eligible ? digestOf([recallPrompt, extraIds]) : null
          if (eligible && (this.#frames?.stamp !== stamp || this.#frames.root !== root)) {
            this.#clearFrames()
            this.#frames = { stamp, root, items: new Map() }
          }
          const current = eligible ? this.#frames.items.get(query) : null
          if (current) this.#frames.items.delete(query)
          const verified = current ? verifiedPages(root, current.refs) : 0
          if (current && kernel().reuse_frame(eligible, current.stamp === stamp, current.query === query,
            current.refs.size, verified)) {
            doc.entries = decodeRecallFrame(warmReadFrame(current.entries), manifest)
            pending = current
          } else {
            retireFrame(current)
            // Check each referenced row before constructing a snapshot. The
            // final document validator remains independent, even on reuse.
            const frame = eligible ? {packed:true, isolated:!!contractor} : null
            const load = () => readV6RecallCandidates(root, manifest, recallPrompt,
              { validateEntry: validateRecallCandidate, extraIds, frame })
            const refs = {size:0}
            doc.entries = eligible ? withReadTrace(root, refs, load) : load()
            if (eligible && kernel().keep_frame(doc.entries.length, refs.size, 0)) {
              // Admission groups variants of a prompt. Exact reuse above
              // still needs the complete key, including every requested ID.
              const topic = extraIds.length ? digestOf([recallPrompt, []]) : query
              pending = { stamp, root, query, topic, refs, snapshot: frame.snapshot, total: manifest.entryCount }
            }
          }
        }
      } else if (kind === 5) {
        check(isV5Manifest(parsed), 'invalid_memory')
        manifest = parsed
        if (recallPrompt === null) {
          doc = loadV5Document(root, manifest,
          { validateEntry: row => check(entryValid(row), 'invalid_memory'),
            validateProblem: row => check(problemRowValid(row), 'invalid_memory'),
              validateTurnFact: row => check(factValid(row), 'invalid_memory'),
            validateRequest: row => check(requestValid(row), 'invalid_memory'), includeRequests })
        } else {
          doc = loadV5Document(root, manifest, { includeEntries: false, includeProblems: false,
            includeRequests: false,
            validateProblem: row => check(problemRowValid(row), 'invalid_memory'),
            validateTurnFact: row => check(factValid(row), 'invalid_memory'),
            validateRequest: row => check(requestValid(row), 'invalid_memory') })
          const extraIds = [...(doc.recallStrategy?.rows ?? []).map(row => row.id),
            ...(doc.recallStrategy?.adaptive?.policies ?? []).map(row => row.entryId), ...extraEntryIds]
          doc.entries = readV5RecallCandidates(root, manifest, recallPrompt,
            { validateEntry: row => check(entryValid(row), 'invalid_memory'), extraIds })
        }
      } else {
        doc = decodeMemoryDocument(bytes)
      }
      validateDoc(doc)
      if (observation) this.#rememberObservation(root, bytes, observation, doc, offeredTurn)
      if (calendarOnly) {
        calendar ??= entryReferences?.calendar
        if (!calendar || !kernel().calendar_page(calendar.days.size, calendar.count, calendar.zone === timeZoneIdentity())
          || !isDeepStrictEqual(calendar.plan, calendarDemand(doc.digest))) {
          // A very diverse catalogue, a zone change or a different ledger
          // needs a complete fresh cursor. Never use the first part alone.
          return this.#readSnapshotAt(root, { copyEntries: false, rememberCatalogue: true })
        }
        doc.entries = [...calendar.days.values()].flatMap(group => group.rows)
      }
      if (pending?.entries) this.#remember(pending, true)
      else if (pending) {
        try {
          const entries = encodeRecallFrame(doc.entries, pending.snapshot, takeReadTape)
          delete pending.snapshot
          if (kernel().keep_frame(doc.entries.length, pending.refs.size, entries.byteLength)) {
            this.#remember({ ...pending, entries })
          }
        } catch { this.#clearFrames() }
      }
      // Proofs describe committed inputs only. Mutable entries and transaction
      // results must never be reachable through this cache.
      if (entryReferences !== null) {
        delete entryReferences.begin
        delete entryReferences.collect
        const inventory = entryReferences.inventory
        const valid = inventory ? kernel().complete_catalogue(inventory.size, inventory.size) : entryReferences.length <= 512
        this.#catalogue = !valid ? null : {
          root, count: manifest.entryCount, roots: manifest.entryRoots.slice(),
          usage: structuredClone(manifest.hotState.entryUsage), references: entryReferences,
          duplicate: correctionId !== null && doc.entries.some(row => row.id === correctionId)
            ? correctionId : null,
        }
      }
    }
    catch {
      this.#observation = null
      if (readOnlyRecall) this.#clearFrames()
      throw new LearningError('invalid_memory')
    }
    return { doc, exists: true, bytes, manifest, metadataOnly, entriesOmitted: reused, confirmedDuplicate: reused && correctionId !== null }
  }
  #attachRequestAccess(doc, root, manifest, changes = null) {
    if (manifest === null) return doc
    Object.defineProperties(doc, {
      __getMethodHistory: { enumerable: false, value: (entryId, version) => {
        const projected = doc.methodHistory.find(row => row.entryId === entryId && row.version === version)
        if (projected !== undefined) return projected
        if (!isV6Manifest(manifest)) return undefined
        return v6GetMethodHistory(root, manifest, entryId, version, row => check(historyRowValid(row)
          && Buffer.byteLength(JSON.stringify(row), 'utf8') <= METHOD_HISTORY_ROW_BYTES, 'invalid_memory'))
      } },
      __getRequest: { enumerable: false, value: ticket => {
        const projected = doc.requests.find(row => row.ticket === ticket)
        if (projected !== undefined) return projected
        const row = getV5Request(root, manifest, ticket, value => check(requestValid(value), 'invalid_memory'))
        if (row !== undefined && changes !== null) changes.set(ticket, row)
        return row
      } },
      __getRequestSummary: { enumerable: false, value: ticket => {
        const projected = doc.requests.find(row => row.ticket === ticket)
        if (projected !== undefined) return projected
        const changed = changes?.get(ticket)
        if (changed !== undefined) return changed
        return getV5RequestMetadata(root, manifest, ticket)
      } },
      __latestRequestForMaterial: { enumerable: false, value: material => {
        const changed = [...(changes?.values() ?? [])].filter(row => row.material === material)
          .sort((left, right) => right.at - left.at)[0]
        if (changed !== undefined) return changed
        return getV5LatestMaterialRequest(root, manifest, material)
      } },
      __hasInFlight: { enumerable: false, value: () => {
        const active = new Set(manifest.activeRequests)
        for (const row of doc.requests) row.settled === true ? active.delete(row.ticket) : active.add(row.ticket)
        for (const row of changes?.values() ?? []) row.settled === true
          ? active.delete(row.ticket) : active.add(row.ticket)
        return active.size > 0
      } },
      __inFlightTickets: { enumerable: false, value: () => {
        const active = new Set(manifest.activeRequests)
        for (const row of doc.requests) row.settled === true ? active.delete(row.ticket) : active.add(row.ticket)
        for (const row of changes?.values() ?? []) row.settled === true
          ? active.delete(row.ticket) : active.add(row.ticket)
        return [...active]
      } },
      __requestSummaries: { enumerable: false, value: predicate => {
        const rows = new Map(listV5RequestMetadata(root, manifest).map(row => [row.ticket, row]))
        for (const row of doc.requests) {
          const prior = rows.get(row.ticket)
          rows.set(row.ticket, { ...(prior ?? {}), ...row,
            sequence: prior?.sequence ?? Number.MAX_SAFE_INTEGER })
        }
        for (const row of changes?.values() ?? []) {
          const prior = rows.get(row.ticket)
          rows.set(row.ticket, { ...(prior ?? {}), ...row,
            sequence: prior?.sequence ?? Number.MAX_SAFE_INTEGER })
        }
        return [...rows.values()].filter(row => predicate === undefined || predicate(row))
          .sort((left, right) => left.sequence - right.sequence)
      } },
      __saveRequest: { enumerable: false, value: row => { if (changes !== null) changes.set(row.ticket, row) } },
      __hasArchivedAdaptivePolicy: { enumerable: false, value: id =>
        doc.adaptiveHistory.some(row => row.id === id)
          || (isV6Manifest(manifest) && v6HasAdaptivePolicyHistory(root, manifest, id)) },
      __hasArchivedRecallStrategyRow: { enumerable: false, value: row =>
        doc.recallStrategyHistory.some(item => v6StrategyHistoryKey(item) === v6StrategyHistoryKey(row))
          || (isV6Manifest(manifest) && v6HasRecallStrategyHistory(root, manifest, row)) },
      __forecastV5: { enumerable: false, value: (candidate, reserve, entryAdds = 0) =>
        isV6Manifest(manifest) ? v6DocumentFits(candidate, reserve, { entryAdds })
          : v5DocumentFits(candidate, reserve, { root, manifest, entryAdds }) },
    })
    return doc
  }
  #readAt(root) {
    const source = this.#readSnapshotAt(root)
    return this.#attachRequestAccess(source.doc, root, source.manifest)
  }
  read() { return this.#readAt(this.#resolveRoot()) }
  readLight() {
    const root = this.#resolveRoot()
    const snapshot = this.#readSnapshotAt(root, { includeRequests: false })
    return this.#attachRequestAccess(snapshot.doc, root, snapshot.manifest)
  }
  // A narrow projection has no access to entry objects. Sweep every
  // identity, then revalidate all other tables against the current manifest.
  // A changed root, overlay, reference or identity always reopens the pages.
  #withoutEntries(includeRequests = true) {
    return this.#readSnapshotAt(this.#resolveRoot(), {
      copyEntries: false, checkCatalogue: true, includeRequests, observe: true
    }).doc
  }
  assertReadable() {
    this.#withoutEntries()
  }
  // The projections still validate entry pages. Cached entry rows stay inside the store.
  // Evidence matching only consults editions offered on this turn. The full
  // collection is validated before projection. No cached row escapes the store.
  readTurnOffers(turnKey) {
    const root = this.#resolveRoot()
    const { doc, manifest } = this.#readSnapshotAt(root, {
      copyEntries: false, checkCatalogue: typeof turnKey === 'string', offeredTurn: turnKey, observe: typeof turnKey === 'string'
    })
    doc.entries = copyOfferedEntries(doc.entries, offeredIds(doc, turnKey))
    return this.#attachRequestAccess(doc, root, manifest)
  }
  readProbeInputs() {
    const doc = this.#withoutEntries()
    return { recallStrategy: doc.recallStrategy, turnFacts: doc.turnFacts }
  }
  readPaused() {
    const doc = this.#withoutEntries(false)
    return doc.controls.userPaused === true
  }
  readScheduleInputs() {
    const doc = this.#withoutEntries()
    return { corrections: doc.corrections, routes: doc.routes, backlog: doc.digest.backlog,
      hasWorkInputs: hasBackgroundWorkInputs(doc) }
  }
  static syncInputs(store) { return store.readDigestInputs({ [digestSync]: true }) }
  readDigestInputs(options = null) {
    const { doc } = this.#readSnapshotAt(this.#resolveRoot(), {
      copyEntries: false, rememberCatalogue: true, maintenance: options?.[digestSync] ? 3 : 0, observe: true
    })
    const { digest, turnFacts, checkEvents, problemLoop } = doc
    const entries = doc.entries.filter(row => row.importedFrom === null)
      .map(({ id, type, version, parentVersion, createdAt, updatedAt }) =>
        ({ id, type, version, parentVersion, createdAt, updatedAt }))
    return { digest, turnFacts, checkEvents, problemLoop, entries, paused: doc.controls.userPaused === true,
      hasWorkInputs: hasBackgroundWorkInputs(doc) }
  }
  /** One validated document plus its exact bounded source bytes; reads never create or migrate. */
  readSnapshot() {
    const snapshot = this.#readSnapshotAt(this.#resolveRoot())
    return { doc: this.#attachRequestAccess(snapshot.doc, this.root, snapshot.manifest), exists: snapshot.exists,
      bytes: snapshot.bytes === null ? null : Buffer.from(snapshot.bytes) }
  }
  transaction(mutate, options) {
    return this.#transaction(mutate, { factUpdate: options?.[turnFactDraft],
      correctionId: options?.[correctionDraft], maintenance: options?.[maintenanceDraft] })
  }
  transactionCorrection(id, mutate) {
    return this.transaction(mutate, { [correctionDraft]: id })
  }
  transactionTurnFacts(mutate, { sessionId, turnKey, recover, closing = false }) {
    return this.transaction(mutate, { [turnFactDraft]: { sessionId, turnKey, recover, closing } })
  }
  // Pass through the normal overridable entry points. No caller can switch
  // an ordinary transaction to an incomplete draft with a string option.
  static maintenance(store, purpose, mutate) {
    const options = { [maintenanceDraft]: purpose }
    return purpose === 1 ? store.transactionWithoutRequests(mutate, options) : store.transaction(mutate, options)
  }
  transactionWithoutRequests(mutate, options = null) {
    return this.#transaction(mutate, { includeRequests: false, maintenance: options?.[maintenanceDraft] })
  }
  transactionRecall(prompt, mutate, extraEntryIds = []) {
    check(typeof prompt === 'string' && prompt.length <= 32_768, 'invalid_prompt')
    check(Array.isArray(extraEntryIds), 'invalid_entry_ids')
    return this.#transaction(mutate, { recallPrompt: prompt, extraEntryIds })
  }
  #transaction(mutate, { recallPrompt = null, extraEntryIds = [], includeRequests = true,
    factUpdate = null, correctionId = null, maintenance = 0 } = {}) {
    const root = this.#resolveRoot({ writable: true })
    return withMemoryStoreLock(root, () => {
      const comparisonEntries = recallPrompt === null ? [] : null
      // A routine fact update cannot touch entries. Still validate every immutable page,
      // then discard the catalogue before exposing the draft. If a previous turn could
      // need settlement, open the standard owned draft under the same writer lock.
      // On a cold settlement retain the normal owned snapshot. Only the
      // warm, authenticated case can project entries away. This avoids
      // reopening the entire catalogue on a first-use cancellation.
      const closing = factUpdate?.closing
      const bareFacts = factUpdate && !closing
      let source = this.#readSnapshotAt(root, { recallPrompt, extraEntryIds, maintenance,
        observe: bareFacts ? turnFactDraft : false,
        checkCatalogue: Boolean(factUpdate) || typeof correctionId === 'string', correctionId,
        comparisonEntries: bareFacts ? null : comparisonEntries, copyEntries: !bareFacts,
        includeRequests: recallPrompt === null && includeRequests })
      let factsOnly = source.metadataOnly === true
      if (factsOnly) source.doc.entries = Object.freeze([])
      if (bareFacts || (closing && source.entriesOmitted)) {
        const prior=factUpdate.recover&&source.doc.turnFacts.some(f=>f.sessionId===factUpdate.sessionId
          && f.turnKey!==factUpdate.turnKey&&f.outcome===null)
        const key=factUpdate.turnKey,draft=source.doc
        const mode=closing
          ?record(OP.closure,[2,draft.format,closing,
            draft.receipts.some(r=>r.id===key&&r.methodFeedback?.length),
            draft.midTurnReceipts.some(r=>r.turnKey===key&&r.methodFeedback?.length),
            draft.recallStrategy.rows.some(r=>r.turnKey===key),
            draft.recallStrategy.adaptive.probes.some(r=>r.turnKey===key),
            draft.recallStrategy.adaptive.probes.some(r=>r.turnKey===key&&r.controlPolicies?.length),
            source.manifest?.format])
          :kernel().fact_draft(source.manifest?.format,!!factUpdate.recover,!!prior)
        if(mode===2 || (source.entriesOmitted && mode!==1)) source=this.#readSnapshotAt(root,{comparisonEntries})
        else if(mode===1){
          factsOnly=true
          source.doc.entries=Object.freeze([])
        }
      }
      // The one-time format-5 → format-6 migration needs the full legacy ordered collections.
      // Subsequent format-6 recall transactions stay indexed and only open candidates.
      const migration = kernel().migration_plan(source.manifest?.format ?? 0,source.doc.format,
        recallPrompt!==null,source.exists)
      if (migration & 1) source = this.#readSnapshotAt(root, { includeRequests })
      const doc = source.doc
      const fullV6 = (migration & 16) !== 0
      // Only an explicit correction with an existing deterministic id can take this exit.
      // The full snapshot was validated under the writer lock. No draft has been exposed.
      // Legacy documents still follow their normal migration and commit path.
      if (correctionId !== null && kernel().migration_duplicate(migration,
        source.confirmedDuplicate || doc.entries.some(entry => entry.id === correctionId))) {
        return { ok: true, duplicate: true, id: correctionId }
      }
      const beforeDoc = structuredClone(fullV6 ? { ...doc, entries: [] } : doc)
      if (fullV6) beforeDoc.entries = comparisonEntries
      const requestChanges = new Map()
      this.#attachRequestAccess(doc, root, source.manifest, requestChanges)
      // EVOLUTION016: migrate format3 only inside the one locked commit; pure reads do not rewrite.
      if (migration & 2) upgradeDocFormat(doc, Date.now())
      const out = mutate(doc, { exists: source.exists,
        bytes: source.bytes === null ? null : Buffer.from(source.bytes) })
      if (out !== null && (typeof out === 'object' || typeof out === 'function')
        && typeof out.then === 'function') {
        Promise.resolve(out).catch(() => {})
        throw new LearningError('transaction_async')
      }
      if (kernel().transaction_action(out===ROLLBACK,0,0,0)===0) return { ok: false, rolledBack: true }
      if (factsOnly) check(Array.isArray(doc.entries) && doc.entries.length === 0, 'invalid_memory')
      const requestedNoCommit = out !== null && typeof out === 'object'
        && Object.hasOwn(out, NO_COMMIT)
      const result = requestedNoCommit ? out[NO_COMMIT] : out
      const priorRequests = new Map(beforeDoc.requests.map(row => [row.ticket, row]))
      for (const row of doc.requests) {
        if (!priorRequests.has(row.ticket) || JSON.stringify(priorRequests.get(row.ticket)) !== JSON.stringify(row)) {
          requestChanges.set(row.ticket, row)
        }
      }
      const offset=kernel().audit_offset(doc.requests.length)
      if(offset)doc.requests=doc.requests.slice(offset)
      validateDoc(doc)
      if (requestedNoCommit) {
        const unchangedBody = JSON.stringify(doc)
        if (kernel().transaction_action(0,1,source.manifest!==null,unchangedBody===JSON.stringify(beforeDoc))===1) return result
      }
      // An empty optional ledger is losslessly reconstructed on read. Do not charge an old,
      // nearly-full library for carrying no policies: even pausing must remain writable. Keep
      // no-op detection above this serialization-only elision so an unchanged read shape is not
      // rewritten just to omit the reconstructable default.
      const adaptive = doc.recallStrategy.adaptive
      if (kernel().omit_initial_ledger(adaptive.generation,adaptive.policies.length,adaptive.probes.length,
        adaptive.decisions.length,doc.adaptiveHistory.length)) delete doc.recallStrategy.adaptive
      doc.updatedAt = Date.now()
      try {
        const legacyRequests = migration & 4 ? beforeDoc.requests : []
        if (doc.format !== MEMORY_FORMAT) doc.format = kernel().migration_target()
        const entryChanges = source.manifest === null ? null : diffRows(beforeDoc.entries, doc.entries,
          source.manifest.format === 6 ? sameV6Entry : undefined)
        const problemChanges = source.manifest === null ? null
          : diffRows(beforeDoc.problemLoop?.problems ?? [], doc.problemLoop?.problems ?? [])
        const turnFactChanges = source.manifest === null ? null
          : diffRows(beforeDoc.turnFacts, doc.turnFacts)
        const methodHistoryChanges = source.manifest === null ? null
          : diffKeyedRows(beforeDoc.methodHistory, doc.methodHistory, row => `${row.entryId}\u0000${row.version}`)
        const adaptiveHistoryChanges = source.manifest === null ? null
          : diffKeyedRows(beforeDoc.adaptiveHistory ?? [], doc.adaptiveHistory ?? [], row => row.id)
        const recallStrategyHistoryChanges = source.manifest === null ? null
          : diffKeyedRows(beforeDoc.recallStrategyHistory ?? [], doc.recallStrategyHistory ?? [], v6StrategyHistoryKey)
        const seenEventChanges = source.manifest === null ? null
          : diffKeyedRows(beforeDoc.problemLoop?.seenEvents ?? [], doc.problemLoop?.seenEvents ?? [], row => row.eventId)
        writeV6Document(root, doc, { previousManifest: source.manifest,
          sourceBytes: migration & 8 ? source.bytes : null,
          validateEntry: row => check(entryValid(row), 'invalid_memory'),
          validateProblem: row => check(problemRowValid(row), 'invalid_memory'),
          validateRequest: row => check(requestValid(row), 'invalid_memory'),
          entryChanges, problemChanges, methodHistoryChanges, adaptiveHistoryChanges,
          recallStrategyHistoryChanges, seenEventChanges,
          turnFactChanges,
          validateTurnFact: row => check(factValid(row), 'invalid_memory'),
          requestChanges: [...requestChanges.values()], bootstrapRequests: legacyRequests,
          partialEntries: recallPrompt !== null || factsOnly,
        })
        this.hasObservedStore = true
        this.#recordCommit('confirmed')
      } catch (error) {
        if (error?.committed === true) {
          this.hasObservedStore = true
          this.#recordCommit('unconfirmed')
        } else this.lastCommitDurability = 'not_committed'
        throw error
      }
      return result
    })
  }
  #readRawManifest() {
    const root = this.#resolveRoot()
    const bytes = this.#readManifestBytes(root)
    if (bytes === null) return { root, bytes, manifest: null }
    let parsed
    try { parsed = JSON.parse(bytes.toString('utf8')) }
    catch { throw new LearningError('invalid_memory') }
    if (parsed?.format === 5 && !isV5Manifest(parsed)) throw new LearningError('invalid_memory')
    if (parsed?.format === 6 && !isV6Manifest(parsed)) throw new LearningError('invalid_memory')
    return { root, bytes, manifest: isV6Manifest(parsed) ? parsed : isV5Manifest(parsed) ? parsed : null }
  }
  workflowCheck(scope) {
    const { root, bytes, manifest } = this.#readRawManifest()
    if (bytes === null) return { paused: false, policy: undefined }
    if (manifest === null) {
      const { doc } = this.#readSnapshotAt(root)
      return { paused: doc.controls.userPaused, policy: doc.workflowChecks?.find(row => row.id === scope) }
    }
    const controls = readStoredObject(root, manifest.coreRefs.controls)
    check(typeof controls?.userPaused === 'boolean', 'invalid_memory')
    const reference = manifest.coreRefs.workflowChecks
    if (reference === undefined) return { paused: controls.userPaused, policy: undefined }
    const policies = readStoredObject(root, reference)
    check(workflowChecksValid(policies), 'invalid_memory')
    return { paused: controls.userPaused, policy: policies.find(row => row.id === scope) }
  }
  tidyIdle(now, dailyHour, admit) {
    const root = this.#resolveRoot()
    const due = tidyDay(now, dailyHour)
    const completed = completedTidy(root, due)
    if (completed) return completed
    return withMemoryStoreLock(root, () => {
      const { manifest: current } = this.#readRawManifest()
      if (!isV6Manifest(current) || !current.entryCount) return { done: true, pages: 0 }
      if (current.activeRequests.length) return { done: false, pages: 0 }
      const controls = readStoredObject(root, current.coreRefs.controls)
      if (controls.userPaused) return { done: false, pages: 0 }
      return tidyBatch(root, current, due, admit, row => check(entryValid(row), 'invalid_memory'), this.tidyRepairs)
    })
  }
  tidyReader(admit) { return tidyReader(this.root, admit, this.tidyRepairs) }
  getRequest(ticket) {
    check(typeof ticket === 'string' && ticket.length > 0 && ticket.length <= 64, 'invalid_ticket')
    const { root, bytes, manifest } = this.#readRawManifest()
    if (bytes === null) return undefined
    if (manifest !== null) return getV5Request(root, manifest, ticket, row => check(requestValid(row), 'invalid_memory'))
    return this.#readSnapshotAt(root).doc.requests.find(row => row.ticket === ticket)
  }
  *iterateRequests() {
    const { root, bytes, manifest } = this.#readRawManifest()
    if (bytes === null) return
    if (manifest === null) yield* this.#readSnapshotAt(root).doc.requests
    else yield* iterateV5Requests(root, manifest, row => check(requestValid(row), 'invalid_memory'))
  }
  listRequests() { return [...this.iterateRequests()] }
  listRequestMetadata(predicate = null) {
    const { root, bytes, manifest } = this.#readRawManifest()
    if (bytes === null) return []
    const rows = manifest === null ? this.#readSnapshotAt(root).doc.requests : listV5RequestMetadata(root, manifest)
    return rows.filter(row => predicate === null || predicate(row))
  }
  getMigrationSource() {
    const { root, bytes, manifest } = this.#readRawManifest()
    if (bytes === null) return null
    return manifest === null ? Buffer.from(bytes)
      : isV6Manifest(manifest) ? getV6MigrationSource(root, manifest) : getV5MigrationSource(root, manifest)
  }
  stats() {
    const { root, bytes, manifest } = this.#readRawManifest()
    if (bytes === null) return { entries: 0, problems: 0, requests: 0, bytes: 0,
      maxObjectBytes: MAX_STORE_BYTES, format: MEMORY_FORMAT }
    if (isV6Manifest(manifest)) return { ...v6StorageStats(root, manifest, bytes), format: 6,
      generation: manifest.generation }
    if (manifest !== null) return { ...v5StorageStats(root, manifest, bytes), format: 5,
      generation: manifest.generation }
    const doc = this.#readSnapshotAt(root).doc
    return { entries: doc.entries.length, problems: doc.problemLoop?.problems.length ?? 0,
      requests: doc.requests.length, bytes: bytes.length, maxObjectBytes: MAX_STORE_BYTES, format: doc.format }
  }
  #tryProjection(root, prompt, request) {
    const recent = this.#frames
    if (!recent?.stream || recent.root !== root || !outsideTrace()) return
    const query = digestOf([prompt, []])
    if (recent.items.has(query)) return
    let link
    try {
      // A solitary request after natural idle should not pay to start a
      // new isolate. The next unseen topic may continue the stream.
      if (recent.projected && !recent.newBurst && !readerActive()) {
        recent.newBurst = true
        return
      }
      recent.newBurst = false
      if (!(link = borrowReader())) return
      link.send({root, prompt, stamp: recent.stamp, query})
      const {view, frame, usage, empty} = link.receive(2100)
      if (empty && view.entries.length === 0) {
        link.close()
        return view
      }
      const {entries, refs} = frame
      const count = view.entries.length
      check(frame.stamp === recent.stamp && frame.root === root && frame.topic === query && frame.query === query
        && entries.depths.length === count && entries.order.length === count && view.ids.length === count * 12
        && refs.words.buffer === refs.bytes.buffer && refs.words.length >= refs.size * 9
        && kernel().keep_frame(count, refs.size, entries.byteLength), 'invalid_memory')
      const keys = Buffer.from(view.ids.buffer)
      recent.projected = true
      entries.body = Buffer.from(entries.body.buffer, entries.body.byteOffset, entries.body.byteLength)
      refs.bytes = Buffer.from(refs.bytes.buffer, refs.bytes.byteOffset, refs.bytes.byteLength)
      let sent = false
      request.select = (options, tokenMode) => {
        // Guarded or host-specific selections are recomputed on the very
        // same validated tape. A callback may already have edited the store.
        try {
          const {guardAdmit, excludeOffers, ...input} = options
          const excluded = offerKeys(excludeOffers)
          if (excluded && Object.values(input).every(v => v == null || ['string','number','boolean'].includes(typeof v))) {
            link.send({input:{...input,excludeOffers:excluded}, tokenMode})
            sent = true
            const result = link.receive(500)
            if (result) {
              const {selection, rows} = result
              check(rows.length === selection.offered.length, 'invalid_memory')
              const matches = rows.map(([index, entry], i) => {
                const offer = selection.offered[i]
                check(entry.id === 'mem_' + keys.toString('hex',index * 12,index * 12 + 12)
                  && entry.version === view.entries[index]
                  && entry.id === offer.id && entry.version === offer.version, 'invalid_memory')
                recoverEntryDepth(entry, entries.depths[index])
                return entry
              })
              return {selection, entries: matches}
            }
          }
        } catch { link.close(true) }
        return {entries: decodeRecallFrame(entries, {hotState:{entryUsage:usage}})}
      }
      request.close = () => {
        // No callback or working row escapes a lease. A rejected source,
        // closed turn, cancellation or guard exception also drops the reader.
        try {
          delete request.select
          delete request.close
          if (!sent) link.discard()
          else link.close()
          if (this.#frames === recent) this.#remember(frame)
          else retireFrame(frame)
        } catch { this.#clearFrames() }
      }
      return view
    } catch {
      link?.close(true)
      // Never trust an incomplete projection. The ordinary reader below
      // must authenticate all files itself and report any storage error.
    }
  }
  readRecallView(prompt, extraIds = [], request = null) {
    const root = this.#resolveRoot()
    if (this.#frames?.stream && request?.[project] && extraIds.length === 0) {
      const view = this.#tryProjection(root, prompt, request)
      if (view) return view
    }
    const contractor = request?.[collect] ? request : null
    const source = this.#readSnapshotAt(root, { readOnlyRecall: true, recallPrompt: prompt, extraEntryIds: extraIds, contractor })
    if (contractor) {
      contractor.frame = this.#frames?.items.get(contractor.query)
      contractor.usage = source.manifest.hotState.entryUsage
    }
    return this.#attachRequestAccess(source.doc, root, source.manifest)
  }
}

// Executed by the reader only. Use the same store, tree walk, row
// validation, whole-document validation, admission and lossless encoder.
// Host callbacks and the projection of tidy receipts stay in the caller.
export function collectProjection({root, stamp, prompt, query}) {
  const capture = {[collect]: true, stamp, query}
  const doc = new MemoryStore({stateRoot: root}).readRecallView(prompt, [], capture)
  const {frame, usage} = capture
  const view = {
    receipts: doc.receipts.map(({turnKey, settled}) => ({turnKey, settled})),
    turnFacts: doc.turnFacts.map(({turnKey, outcome}) => ({turnKey, outcome})),
    entries: []
  }
  if (doc.entries.length === 0) return {view, empty: true}
  check(frame?.stamp === stamp && frame.root === root && frame.query === query && frame.topic === query
    && Buffer.isBuffer(frame.entries.body) && frame.entries.order, 'invalid_memory')
  // Each identity is mem_ followed by exactly 12 bytes in hex. Send
  // versions losslessly, without creating thousands of wrapper objects.
  view.ids = Buffer.alloc(doc.entries.length * 12)
  view.entries = Float64Array.from(doc.entries, (row, i) => {
    view.ids.write(row.id.slice(4), i * 12, 12, 'hex')
    return row.version
  })
  return {entries: doc.entries, frame, view, usage}
}

const sameJson = (before, after) => JSON.stringify(before) === JSON.stringify(after)

function sameScalarEntry(before, after) {
  if (before === null || after === null || types.isProxy(after)
    || Object.getPrototypeOf(after) !== Object.prototype || 'toJSON' in after) return false
  const beforeKeys = Object.keys(before)
  const afterKeys = Object.keys(after)
  if (beforeKeys.length !== afterKeys.length) return false
  for (let index = 0; index < beforeKeys.length; index += 1) {
    const key = beforeKeys[index]
    const value = before[key]
    const type = typeof value
    if (key !== afterKeys[index]
      || value !== null && type !== 'string' && type !== 'number' && type !== 'boolean'
      || Object.getOwnPropertyDescriptor(after, key)?.value !== value) return false
  }
  return true
}

// Unchanged scalar rows have identical JSON. Preserve the original comparison for other rows.
const sameV6Entry = (before, after) => sameScalarEntry(before, after) || sameJson(before, after)

function diffRows(before, after, same = sameJson) {
  const changes = []
  // Validated entry ids are unique. Prefer a linear scan if order and membership
  // stayed stable, including the usual case where just usage counters changed.
  if (same === sameV6Entry && before.length === after.length
    && before.every((row, index) => row.id === after[index].id)) {
    for (let i = 0; i < before.length; ++i) {
      if (!same(before[i], after[i])) changes.push({ id: before[i].id, before: before[i], after: after[i] })
    }
    return changes
  }
  const left = new Map(before.map(row => [row.id, row]))
  const right = new Map(after.map(row => [row.id, row]))
  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const old = left.get(id) ?? null
    const next = right.get(id) ?? null
    if (same(old, next)) continue
    changes.push({ id, before: old, after: next })
  }
  return changes
}

function diffKeyedRows(before, after, keyOf) {
  const left = new Map(before.map(row => [keyOf(row), row]))
  const right = new Map(after.map(row => [keyOf(row), row]))
  const changes = []
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const old = left.get(key) ?? null
    const next = right.get(key) ?? null
    if (JSON.stringify(old) === JSON.stringify(next)) continue
    changes.push({ id: key, before: old, after: next })
  }
  return changes
}

export function requestForDoc(doc, ticket, predicate = null) {
  const row = doc.requests.find(item => item.ticket === ticket)
    ?? doc.__getRequest?.(ticket)
  return row !== undefined && (predicate === null || predicate(row)) ? row : undefined
}

export function requestSummariesForDoc(doc, predicate = null) {
  if (typeof doc.__requestSummaries === 'function') return doc.__requestSummaries(predicate ?? undefined)
  return doc.requests.filter(row => predicate === null || predicate(row))
}

export function requestSummaryForDoc(doc, ticket) {
  return doc.requests.find(row => row.ticket === ticket) ?? doc.__getRequestSummary?.(ticket)
}

export function latestRequestForMaterialDoc(doc, material) {
  if (typeof doc.__latestRequestForMaterial === 'function') {
    return doc.__latestRequestForMaterial(material)
  }
  return doc.requests.filter(row => row.material === material).at(-1)
}

export function hasInFlightRequests(doc) {
  return typeof doc.__hasInFlight === 'function'
    ? doc.__hasInFlight() : doc.requests.some(row => row.settled !== true)
}

export function inFlightRequestRows(doc) {
  if (typeof doc.__inFlightTickets !== 'function') return doc.requests.filter(row => row.settled !== true)
  return doc.__inFlightTickets().map(ticket => requestForDoc(doc, ticket)).filter(Boolean)
}
export const ROLLBACK = Symbol.for('mse-rebuild.rollback')

/** Deterministic entry id: the same imported/observed body never duplicates. */
export function entryIdFor(kind, originScope, body) {
  return `mem_${hash(JSON.stringify([kind, originScope, body])).slice(0, 24)}`
}

/**
 * Read-only, idempotent import from an old lessons-v1.json. The FILE IS NEVER WRITTEN; the digest
 * of the exact bytes read is recorded, and importing the same content again adds nothing.
 */
export function importOldLessons(doc,rawText,{batch,now}){
  let source,ids
  try{source=JSON.parse(rawText)}catch{ /* the policy reports an unreadable source */ }
  const lessons=source?.lessons
  // Keep hash input exact, including an unnormalized original scope.
  // Over-limit fields need only their first illegal unit in the ABI.
  const head=(s,n)=>typeof s==='string'?s.slice(0,n):null
  return evidenceTask(26,{op:1,plain:isPlainObject(source),count:tableSize(lessons),batch,now},(op,data)=>{
    switch(op){
      case 4:{
        const digest=digestOf(rawText)
        return {digest,known:doc.entries.some(row=>row.importedFrom?.sourceDigest===digest&&row.importedFrom?.batch===batch)}
      }
      case 5:{
        ids=new Set(doc.entries.map(row=>row.id))
        return {scope:hash('import:'+batch),env:hash('default')}
      }
      case 6:{
        const [i,n]=data
        return lessons.slice(i,i+n).map(e=>{
          if(!isPlainObject(e))return [null,null,false]
          const id=entryIdFor('import',e.scope??'',e.instruction)
          return [{instruction:head(e.instruction,481),status:head(e.status,16),kind:head(e.kind,16),
            scope:head(e.scope,65),environment:head(e.environment,65),
            sessionId:head(e.sessionId,513),applicability:head(e.applicability,161),exclusions:head(e.exclusions,161),
            validation:{evidenceHash:e.validation?.evidenceHash}},id,ids.has(id)]
        })
      }
      case 7:
        for(const row of data){ids.add(row.id);doc.entries.push(row)}
        return
      default:throw Error('mse_import_service')
    }
  })
}
