import { OP,record,cooperate } from './mse-core.mjs'
// Only a verified, previously screened pool is eligible for scheduling.
import assert from 'node:assert/strict'
import screen from './budget-screen.json' with {type:'json'}
import model from './budget-pair-model.json' with {type:'json'}
import {assessMany} from './budget-pair-fit.mjs'
import {describePairs} from './budget-pair-fields.mjs'
import {control,goals,applyEdits} from './method-language.mjs'
import {probe,candidates,paidExperiment} from './method-pairs.mjs'
import {planSelfImprovement as plan} from './self-improve.mjs'
const neutral=control()
export const origin={o:neutral.observations.map(r=>r.id),f:neutral.feedback.map(r=>r.id),
  target:goals,action:[neutral.feedback[0].action,applyEdits(neutral,[['f',0,'action',1]]).feedback[0].action]}
const no=()=>{}
export const checkpoints=model.checkpoints.map(t=>t.id)
assert.ok(record(OP.budget,[8,{checks:checkpoints}]))
export function rank(method,experiment,pool){
  const describe=describePairs(method,experiment,origin)
  const scores=assessMany(model,describe.batch(pool),true)
  return record(OP.budget,[0,pool.map((item,i)=>({index:item.index,score:scores[i]}))])
}
export function priority(method,experiment,pool){
  return rank(method,experiment,pool).map(x=>x.index)
}
// Compare the estimated yield of recorded unresolved hypotheses using
// only the input graph. The subject is not callable during this ranking.
export function screened(method,revision){
  const row=screen.receipts[method.id]
  if(!record(OP.budget,[4,revision,screen.revision,JSON.stringify(row?.projection),JSON.stringify([method.target,method.lens??null])]))return null
  return structuredClone(row.ops)
}
export function choose(library,revision,guard=no,finished=[]){
  return cooperate(30,[false,library.map(m=>m.id),finished],(op,i)=>{
    if(op===1){guard();return}
    if(op!==50)throw Error('mse_unexpected_request')
    const m=library[i]
    const ops=screened(m,revision)
    if(!ops)return
    const e=probe(m,library.slice(0,i),()=>{throw Error('planning spent evidence')},guard)
    const [top]=rank(m,e,candidates(ops,e,guard))
    if(top)return [top.score,m.challenge?.paired.examples.length??0]
  })
}
export function experiment48(method,library,{singletons,run=plan,guard=no,step=no,onTrial=no,
    schedule=null,referenceOrder=false}={}){
  const {experiment,conduct}=paidExperiment(method,library,{guard,run,step})
  assert.ok(Array.isArray(singletons))
  const pool=candidates(singletons,experiment,guard)
  const order=schedule??priority(method,experiment,pool)
  return conduct(27,pool,{order:ArrayBuffer.isView(order)?Array.from(order):order,checks:checkpoints,reference:!!referenceOrder},onTrial)
}
