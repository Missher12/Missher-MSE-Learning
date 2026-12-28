// Host boundary for paired validation. All selection, deduplication, call
// accounting and replication live in Rust. Each charged request must run both
// arms and independently verify the clean answers before returning a verdict.
import {kernel,cooperate} from './mse-core.mjs'
import assert from 'node:assert/strict'
import {planSelfImprovement as plan,actionSchema} from './self-improve.mjs'
import {verify} from './critic.mjs'
import {instantiateOrder} from './order.mjs'
import {compile,applyEdits,facts,relation,experiment} from './method-language.mjs'

export const pairBudget=24
const logs=Array.from({length:pairBudget+1},(_,i)=>Math.log2(1+i))
export function candidates(singletons,{steps,treatment,contrast},guard=()=>{}){
  return experiment(3,{schema:actionSchema,singletons,steps,treatment,contrast},{guard})
}
function reader(method,{treatment,contrast},run,guard){
  let calls=0
  function probe(edits,group){
    guard()
    return [treatment,contrast].map(seed=>{
      const x=instantiateOrder(applyEdits(seed,edits),group,0)
      const out=run(structuredClone(x))
      calls++
      assert.deepEqual(verify(x,out),[])
      return relation(x,facts(x,out,group),method)
    })
  }
  return {probe,calls:()=>calls}
}
export function probe(method,library,run=plan,guard=()=>{}){
  const {steps,treatment,contrast}=compile(method,library)
  const io=reader(method,{treatment,contrast},run,guard)
  const test=(edits,group=0)=>!!kernel().paired_witness(...io.probe(edits,group),0)
  const neutral=()=>experiment(5,{steps},io)
  const replicate=edits=>experiment(6,{edits},io)
  return {steps,treatment,contrast,test,neutral,replicate,calls:io.calls}
}
export function paired(kind,method,library,{run=plan,guard=()=>{},singletons,noReuse=false,
    schedule=null,onTrial}={}){
  const {steps,treatment,contrast,withoutParent}=compile(method,library)
  const {parent,changed,lens,target}=method
  const prior=library.flatMap(m=>m.challenge?.paired?.rules??[])
  const io=reader(method,{treatment,contrast},run,guard)
  const result=experiment(kind,{steps,treatment,contrast,withoutParent,schema:actionSchema,logs,
    method:{parent,changed,lens,target},singletons,prior,noReuse:!!noReuse,schedule,native:run===plan,
    notify:!!onTrial},{...io,guard,run,onTrial})
  assert.equal((result.paired??result).calls,io.calls())
  return result
}
export function investigate(method,library,options=undefined){return paired(4,method,library,options)}


// Budget calls go through the same released subject and independent oracle
// as an ordinary probe. The Rust ledger awaits both actual debits before a
// result becomes evidence. An exception cancels the suspended comparison.
export function paidExperiment(method,library,{guard,run,step}){
  let spent=0,active
  const experiment=probe(method,library,input=>{
    guard()
    spent=kernel().spend(spent)
    assert.ok(spent>0)
    step({call:spent,...active})
    return run(input)
  },guard)
  function conduct(kind,pool,config,notify){
    const {treatment,contrast}=experiment
    const result=cooperate(kind,{...config,size:pool.length,treatment,contrast,schema:actionSchema},(op,data)=>{
      switch(op){
        case 1: guard();return
        case 47: return pool[data].edits
        case 48: active=data[0];return [experiment.test(data[1],data[2]),spent]
        case 49: notify(data);return
        default: throw Error('mse_unexpected_request')
      }
    })
    assert.equal(experiment.calls(),spent)
    assert.equal(result.spent,spent)
    return result
  }
  return {experiment,conduct}
}
