import { kernel, OP, run, textFields, asString, record as query, evidenceTask } from './mse-core.mjs'
/**
 * mse-rebuild evolution (EVOLUTION016) — PURE version evidence helpers. No I/O, no model call,
 * no clock read except the caller-supplied `now`.
 *
 * One lesson entry is a FAMILY of method editions:
 *   entry.injected / entry.recurrences  — family totals (kept forever, never reset)
 *   entry.methodStats                   — the CURRENT edition's own window (or null/unknown)
 *   doc.methodHistory                   — bounded archived editions (≤128 rows / ≤6144 B each)
 *
 * REVIEW-FIX1 guarantees held here:
 *   - one mechanism definition (case/parameter/negation/order/punctuation preserved) is used for
 *     both the live parent and archived FAILED editions;
 *   - a history row is admitted only when its OWN immutable provenance passes the CURRENT source
 *     guard AND its material passes the content guard; unknown provenance is a fixed reason;
 *   - a partial legacy snapshot can never gain a complete window or a recovered method body;
 *   - a legal current edition is archived byte-for-byte (never re-truncated with another unit);
 *   - guard wording states only what really happened (a recurrence is not a checker failure).
 */
import { createHash } from 'node:crypto'


export const MAX_HISTORY_ENTRIES = 6
export const MAX_HISTORY_PROMPT_BYTES = 1536
export const MAX_HISTORY_SOURCES = 4
const hash = text => createHash('sha256').update(text).digest('hex')

/** Whitespace-only normalization: keeps case, parameters, order, negation and punctuation. */
const decide=(...args)=>query(OP.editions,args)
const text=value=>String(value??'')
const numericTime=now=>Number.isFinite(now)?now:Date.now()
export const normalizeMechanismText=value=>decide(0,text(value))
export function mechanismKey(lesson){
  const parts=decide(1,Array.isArray(lesson?.repairSteps)?lesson.repairSteps.map(text):[],
    text(lesson?.verification?.check),text(lesson?.verification?.expected))
  return hash(JSON.stringify(parts))
}
const statsProjection=e=>({version:e?.version,methodStats:e?.methodStats,updatedAt:e?.updatedAt,
  injected:e?.injected,recurrences:e?.recurrences,superseded:e?.superseded===null?null:undefined})
export const versionWindow=(entry,now=Date.now())=>decide(2,statsProjection(entry),now,0)
export function ensureMethodStats(entry,now){
  const replacement=decide(2,statsProjection(entry),now,1)
  if(replacement!==null)entry.methodStats=replacement
  return entry.methodStats
}
export function resolveMethodVersion(doc,id,version){
  const current=doc.entries.find(row=>row.id===id)
  switch(decide(9,id,version,current?.version)){
    case 1:return {kind:'current',record:current}
    case 2:{
      const archived=(doc.methodHistory??[]).find(row=>row.entryId===id&&row.version===version)
      if(archived)return {kind:'history',record:archived}
    }
  }
  return null
}
export const historyRecordComplete=row=>decide(7,row)
export function methodNeedsGuard(entry){
  return !!kernel().method_guard(entry?.type==='lesson',entry?.status==='needs_revision')
}
export function guardSummary(entry,now=Date.now(),{materialAdmit=null}={}){
  const [known,...values]=decide(8,statsProjection(entry),now,
    text(entry?.lesson?.verification?.check),text(entry?.lesson?.failurePattern))
  const pattern=values.at(-1)
  if(pattern!==''&&materialAdmit!==null&&materialAdmit(pattern)!==true)values[values.length-1]=''
  return asString(run(OP.warning,textFields(values.map(String),[Number(known)])))
}
export function methodAttribution(doc,receipt,entryId,version=null){
  const input=[10,receipt&&{offered:receipt.offered,settled:receipt.settled,outcome:receipt.outcome},entryId,version]
  let claim=decide(...input),target
  if('resolve' in claim){
    target=resolveMethodVersion(doc,entryId,claim.resolve)
    claim=decide(...input,target&&{kind:target.kind,missingLesson:target.record.lesson==null,status:target.record.status})
  }
  if('target' in claim)claim.target=target
  if('offered' in claim)claim.offered=receipt.offered[claim.offered]
  return claim
}
export function creditWindow(target,now){
  const row=target.record
  if(target.kind==='current')return ensureMethodStats(row,now)
  const replacement=decide(2,{version:row.version,stats:row.stats},numericTime(now),2)
  if(replacement!==null)row.stats=replacement
  return row.stats
}
export function editionSources(entry){
  const one=entry?.originSession,many=entry?.originSessions
  switch(kernel().provenance_mode(typeof one==='string'&&one.length>0,Array.isArray(many))){
    case 0:return []
    case 1:return [one]
    default:return decide(3,one,many)
  }
}
export function sourceSnapshot(capsules,limit=MAX_HISTORY_SOURCES){
  return decide(4,Array.from(capsules??[],c=>c?.originSessionId),Number(limit))
}
const bytes=row=>Buffer.byteLength(JSON.stringify(row))
function audit(kind,row,sourceAdmit,materialAdmit,items){
  return evidenceTask(16,[kind,row,typeof sourceAdmit==='function'],(service,data)=>{
    switch(service){
      case 1:return materialAdmit(data.map(String).join('\n'))===true
      case 2:return sourceAdmit(data)===true
      case 3:return items[data]
      case 4:return bytes(data)
      default:throw Error('mse_unexpected_archive_request')
    }
  })
}
export const historySourceAdmitted=(row,sourceAdmit)=>audit(0,row,sourceAdmit)
export function historyAdmission(row,{materialAdmit=()=>true,sourceAdmit=null}={}){
  return audit(1,row,sourceAdmit,materialAdmit)
}
export function selectHistory(doc,entry,admit=()=>true,{sourceAdmit=null}={}){
  const items=doc.methodHistory??[]
  const data=new Uint32Array(items.length*3)
  const value=new Float64Array(1),words=new Uint32Array(value.buffer)
  for(let i=0;i<items.length;i++){
    const row=items[i]
    data[3*i]=Number(row.entryId===entry.id)|((row.version<entry.version)<<1)
      |((row.status!=='retired')<<2)|((row.stats?.recurrences>0)<<3)
      |((row.stats?.checkFails>0)<<4)|((row.status==='needs_revision')<<5)
      |((row.originEnvironment===entry.originEnvironment)<<6)|((row.stats?.checkPasses>0)<<7)
    value[0]=row.archivedAt
    data[3*i+1]=words[0]
    data[3*i+2]=words[1]
  }
  return audit(2,Array.from(run(OP.history,data)),sourceAdmit,admit,items)
}
export function renderHistoryPrompt(rows){
  const body=JSON.stringify(rows??[])
  return decide(11,Buffer.byteLength(body))?body:'[]'
}
export function historyRowFor(entry,{now,reason='matched_recurrence'}={}){
  // Match the old JSON snapshot including conversion of undefined keys.
  const lesson=entry.lesson==null?null:JSON.parse(JSON.stringify(entry.lesson))
  return decide(5,{...entry,lesson},String(reason),numericTime(now))
}
export const historyRowRepresentable=row=>decide(6,row?.instruction,row==null?0:bytes(row))
export function historyRowPreview(entry,options={}){
  const row=historyRowFor(entry,options),size=bytes(row)
  return {row,bytes:size,tooLarge:!decide(6,row.instruction,size)}
}
export function archiveVersion(doc,entry,{now,reason='matched_recurrence'}={}){
  if(!Array.isArray(doc.methodHistory))doc.methodHistory=[]
  const exists=doc.methodHistory.some(row=>row.entryId===entry.id&&row.version===entry.version)
  if(exists)return decide(13,true)
  const row=historyRowFor(entry,{now,reason})
  const result=decide(13,false,historyRowRepresentable(row))
  if(result.ok){doc.methodHistory.push(row);result.row=row}
  return result
}
export const historyCapacity=doc=>decide(12,(doc.methodHistory??[]).length)
