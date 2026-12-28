import {record, OP, ordinal, kernel, evidenceTask} from './mse-core.mjs'
import {createHash} from 'node:crypto'
import {planSelfImprovement} from './self-improve.mjs'

// Only frame-local ordinals, counts, literal protocol enums and timestamps
// cross the ABI. Text, routes, tickets and source records stay in the host.
const key=name=>createHash('sha256').update('mse/digest/v1/'+name).digest('hex')
export const strategies=Object.freeze({first:key('half-1'),second:key('half-2'),compact:key('short-retry')})
const methods=[null,strategies.first,strategies.second,strategies.compact]
const method=row=>methods.indexOf(row?.methodFingerprint??null)
const ends=['committed','truncated','output_too_large','needs_compaction','stale_unsent']
const terminal=row=>ends.indexOf(row?.terminal)
const digest=row=>row?.kind==='digest'
const tokens=()=>{const refs=new Map();return v=>1+ordinal(refs,v)}
export const splitAttempt=row=>Boolean(kernel().digest_split(digest(row),method(row)))
function recent(requests,kind,day){
  const rows=[],api=kernel(),limit=api.digest_window(kind)
  for(let i=requests.length-1;i>=0&&rows.length<limit;i--){
    const r=requests[i]
    if(api.digest_select(digest(r),r.settled===true,!!r.settled,r.digestDay===day,kind))rows.push(r)
  }
  return rows.reverse()
}
function events(rows,routeId){
  const id=tokens(),names=new Map()
  const data=rows.map(r=>[id(r.ticket),id(r.material),ordinal(names,r.routeId),id(r.digestDay),
    r.retryOf==null?0:id(r.retryOf),id(r.requestHash),method(r),r.dispatchedAt,r.usage?.known,
    r.usage?.total,terminal(r),r.outputBytes,r.maxTokens,r.routeId===routeId,!!r.routeId,
    !!r.ticket,!!r.material,!!r.digestDay,r.outputBytes>0,Number(r.maxTokens),Number(r.usage?.total)])
  return {data,names}
}
export function batchExperience(requests,routeId,maxTokens,load){
  const rows=recent(requests,0)
  const [result,witness]=record(OP.digestFlow,[0,[events(rows,routeId).data,!!routeId,maxTokens]])
  if(witness){
    const recovery=rows[witness-1]
    const row=recovery.digestKeys?recovery:load?.(recovery.ticket)
    const keys=row?.digestKeys
    const usable=Array.isArray(keys)
    return record(OP.digestFlow,[3,result,row?.ticket===recovery.ticket,row?.material===recovery.material,
      row?.digestDay===recovery.digestDay,row?.requestHash===recovery.requestHash,
      usable,usable?keys.length:0,usable?new Set(keys).size:0])
  }
  return result
}

const gateRows=(gates,id)=>gates.map(g=>[id(g.key),!!g.unknownCost,!!g.manualAllowed,id(g.ticket),
  Number(g.attempts),!!g.autoRetryAllowed])
export function chooseDigestBatch({facts,day,requests,load,gates=[],mode,routeId,routeForBatch,limit,getEvidence,maxTokens=4096}){
  const prior=recent(requests,2,day),id=tokens()
  const select=indices=>indices.map(i=>facts[i])
  const info=r=>[r?.digestKeys?.map(id),digest(r),method(r)]
  const frame=prior.map(r=>[terminal(r),method(r),id(r.material),id(r.ticket),
    r.usage?.known,r.usage?.total,r.digestKeys?info(r):null])
  let evidence,first=true
  const result=evidenceTask(10,{mode,limit:limit===undefined?undefined:Number(limit),facts:facts.map(f=>id(f.key)),
    prior:frame,gates:gateRows(gates,id),route:!!routeId,dynamic:!!routeForBatch},(service,k)=>{
    switch(service){
      case 10: return info(load(prior[k].ticket))
      case 11:
        evidence??=getEvidence?.()??digestEvidence(requests)
        return !!evidence.holds(prior[k])
      case 12: {
        const route=routeForBatch(select(k))
        if(!first)return route===routeId
        first=false
        routeId=route
        return !!route
      }
      case 13: {
        const {reason,split}=batchExperience(requests,routeId,maxTokens,load)
        return [reason,split]
      }
      default:throw Error('mse_digest_request')
    }
  })
  const {splitRoute,...out}=result
  out.batch=select(out.batch)
  if('previous' in out)out.previous=prior[out.previous]
  if('fingerprint' in out)out.fingerprint=methods[out.fingerprint]
  out.latestTicket=prior.at(-1)?.ticket??null
  if(splitRoute)out.splitRoute=routeId
  return out
}

export function digestEvidence(requests){
  const rows=recent(requests,1)
  const {data,names}=events(rows)
  const {summary,observations,feedback,history,stops}=record(OP.digestFlow,[1,data])
  for(const row of observations)row.id=rows[row.id].material
  for(const row of feedback)row.id=rows[row.id].material
  for(const row of history)row.at=rows[row.at].at
  const blocked=new Set(stops)
  const holds=row=>Boolean(kernel().digest_holds(digest(row),terminal(row),row?.outputBytes!=null,
    blocked.has(names.get(row?.routeId)*2+Number(row?.outputBytes===0))))
  return {summary,observations,feedback,holds,history}
}

const states=['settled','running','excluded','interrupted','missing','historical']
const reasons=['ambiguous_native_failure','insufficient_safe_features']
export function improvementView({requests,load,decisions,receipts,facts,mode,live,now,
    evidence=digestEvidence(requests),gates=[]}){
  const {summary,observations,feedback,history}=evidence
  const id=tokens(),rows=requests.slice(-kernel().digest_window(1))
  const {limits,states:counts,additions}=evidenceTask(11,{mode,
    gates:gateRows(gates,id),requests:rows.map(r=>id(r.material)),
    observations:observations.map(o=>id(o.id)),decisions:decisions.map(r=>reasons.indexOf(r.reason)),
    receipts:receipts.map(r=>{
      const fact=facts.get(r.turnKey)
      return [!!r.settled,live.has(r.turnKey),!!fact,fact?.outcome!=null,now-r.at,states.indexOf(live.get(r.turnKey))]
    })},(service,i)=>{
      if(service!==11)throw Error('mse_digest_request')
      return !!evidence.holds(rows[i])
    })
  for(const [source,i,target] of additions){
    observations.push({id:[decisions,receipts][source][i].turnKey,target,outcome:'gap'})
  }
  const plan=planSelfImprovement({observations,feedback,mode})
  const api=kernel()
  const latest=requests.findLast(r=>api.digest_latest(mode==='adaptive',digest(r),!!r.settled,!!r.routeId,r.dispatchedAt!=null))
  const batchChoice=latest?batchExperience(requests,latest.routeId,latest.maxTokens,load):null
  return {...plan,digest:summary,limits,history,receipts:counts,batchChoice}
}
export function distinguishFailures(matches,problemId,signature){
  const i=record(OP.digestFlow,[2,matches.map(e=>[e.lesson?.problemId===problemId,
    e.problemSignature===signature]),!!problemId,!!signature])
  return i===null?matches:[matches[i]]
}
export function priorTurnEnd(session,turn){
  if(typeof session?.eventAt!=='function')return null
  try{
    return evidenceTask(12,[session.seq,turn],(service,i)=>{
      if(service!==14)throw Error('mse_turn_request')
      const {type,data}=session.eventAt(i)??{}
      return [['turn/start','turn/end','turn/cancel'].indexOf(type),data?.turn,['completed','aborted'].indexOf(data?.reason?.kind)]
    })
  }catch{return null}
}
