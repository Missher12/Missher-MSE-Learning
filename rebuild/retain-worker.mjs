// Explicit manual research command. No learning-store, model, or file paths
// are accepted by this worker. No assumption about a fresh single edit.
import {parentPort,workerData} from 'node:worker_threads'
import {record,OP,cooperate} from './mse-core.mjs'
import {compile} from './retain-static.mjs'
import {planSelfImprovement as subject} from './self-improve.mjs'
import {nameOf,validate} from './retain-pairs.mjs'
import policy from './retain-policy.json' with {type:'json'}
import sample from './budget-example.json' with {type:'json'}

export function chooseUnseen(library,finished=[]){
  return cooperate(30,[true,library.map(m=>m.id),finished],(op,index)=>{
    if(op!==50)throw Error('mse_unexpected_request')
    const m=library[index], graph=compile(m,library.slice(0,index))
    return policy.obligations[nameOf(m,graph)]?.length??0
  })
}
export function measure({library,finished},options){
  const {example,ignore}=record(OP.budget,[6,library.length,true])
  const tasks=example?[sample]:library
  const selected=chooseUnseen(tasks,ignore?[]:finished)
  if(!selected)return {error:record(OP.budget,[7,true,false])}
  const {index,pins}=selected
  // The original critic checks the vote and decision, while the learned
  // predicates also inspect mode and status. Do not let a malformed reply
  // refute a premise or support an interaction. This adds no planner calls.
  const run=options?.run??subject
  const r=validate(tasks[index],tasks.slice(0,index),{...options,run(input){
    const mode=input.mode
    const reply=run(input)
    const gaps=Array.isArray(reply?.failures)?reply.failures.map(f=>f?.gaps):null
    if(!record(OP.budget,[3,mode,reply?.mode,!!reply?.proposal,gaps,reply?.status]))throw Error('invalid planner evidence')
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
