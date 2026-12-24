// Explicit manual research command. No learning-store, model, or file paths
// are accepted by this worker. No assumption about a fresh single edit.
import {parentPort,workerData} from 'node:worker_threads'
import {compile} from './retain-static.mjs'
import {planSelfImprovement as subject} from './self-improve.mjs'
import {nameOf,validate} from './retain-pairs.mjs'
import policy from './retain-policy.json' with {type:'json'}
import sample from './budget-example.json' with {type:'json'}

export function chooseUnseen(library,finished=[]){
  const candidates=[]
  for(const [index,m]of library.entries()){
    if(finished.includes(m.id))continue
    const graph=compile(m,library.slice(0,index))
    const pins=policy.obligations[nameOf(m,graph)]?.length??0
    candidates.push({index,pins})
  }
  return candidates.sort((a,b)=>b.pins-a.pins||a.index-b.index)[0]
}
export function measure({library,finished},options){
  const example=library.length===0
  const tasks=example?[sample]:library
  const selected=chooseUnseen(tasks,example?[]:finished)
  if(!selected)return {error:'checked'}
  const {index,pins}=selected
  // The original critic checks the vote and decision, while the learned
  // predicates also inspect mode and status. Do not let a malformed reply
  // refute a premise or support an interaction. This adds no planner calls.
  const run=options?.run??subject
  const r=validate(tasks[index],tasks.slice(0,index),{...options,run(input){
    const mode=input.mode
    const reply=run(input)
    if(reply?.mode!==mode||!Array.isArray(reply?.failures))throw Error('invalid planner evidence')
    const expected=mode==='paused'?'paused':reply.proposal?'proposed':
      reply.failures.some(f=>f.gaps>0)?'blocked':'waiting'
    if(reply.status!==expected)throw Error('invalid planner evidence')
    return reply
  }})
  return {experiment:'cold',example,index:index+1,warm:false,spent:r.spent,observed:r.screen,reviews:r.reviews,
    diagnostics:r.diagnostics,skipped:r.skipped,reused:r.reused,retained:pins,confirmed:r.receipts.length,
    first:r.first,pending:r.pending.length,refuted:r.refuted,disproved:r.disproved}
}
if(parentPort&&workerData?.type==='mse-retain'){
  try{parentPort.postMessage(measure(workerData))}
  catch{parentPort.postMessage(null)}
}
