import { OP, run as rust, record } from './mse-core.mjs'
// A proposal is not evidence. Each run owns a new 48-call ledger. Reject a
// conjunction only on an actual contradiction, never on classifier output.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {control,goals,applyEdits,recipeId,probe} from './retain-static.mjs'
import {paidExperiment} from './method-pairs.mjs'
import {proposals} from './retain-pool.mjs'
import {planSelfImprovement as subject} from './self-improve.mjs'
import {inputGeometry} from './retain-features.mjs'
import {ensemble} from './budget-pair-fit.mjs'
import policy from './retain-policy.json' with {type:'json'}
const base=control()
const origin={o:base.observations.map(r=>r.id),f:base.feedback.map(r=>r.id),target:goals,
  action:[base.feedback[0].action,applyEdits(base,[['f',0,'action',1]]).feedback[0].action]}
const key=JSON.stringify
const hash=x=>createHash('sha256').update(key(x)).digest('hex')
const noop=()=>{}
export const nameOf=(m,e)=>hash([recipeId(e.treatment),recipeId(e.contrast),m.target,m.lens??null])
export function recommend(m,e,pool,guard=noop,{memory=true}={}){
  const describe=inputGeometry(m,e,origin),seen=new Map()
  const channels=m.target.map(([k])=>policy.impacts[k]).filter(Boolean)
  const predict=ensemble(policy.models,channels)
  const priority=(memory?policy.obligations[nameOf(m,e)]:null)??[]
  const codes=record(OP.budget,[5,pool.map(item=>item.edits),priority])
  const scratch=new Float64Array(1)
  const words=new Uint32Array(scratch.buffer)
  const data=new Uint32Array(3+pool.length*18)
  let p=0
  function push(x){scratch[0]=x;data.set(words,p);p+=2}
  push(policy.mix)
  data[p++]=pool.length*2
  for(let i=1;i<=pool.length;i++)push(Math.pow(i,policy.discount))
  for(let first=0;first<pool.length;first+=64){
    guard()
    const group=pool.slice(first,first+64)
    const ops=[...new Set(group.flatMap(item=>item.edits))].filter(op=>!seen.has(op))
    if(ops.length){
      const single=describe.batch(ops.map(op=>({edits:[op,op]})))
      const predictions=predict.single(single)
      ops.forEach((op,i)=>seen.set(op,{direct:predictions[2*i],transfer:predictions[2*i+1]}))
    }
    const predicted=predict.pair(describe.batch(group))
    for(const [i,item] of group.entries()){
      const [a,b]=item.edits.map(op=>seen.get(op))
      data[p++]=item.index
      data[p++]=codes[2*(first+i)]
      data[p++]=codes[2*(first+i)+1]
      data[p++]=channels.length
      push(a.direct);push(b.direct);push(predicted[2*i])
      push(predicted[2*i+1]);push(a.transfer);push(b.transfer)
    }
  }
  assert.equal(p,data.length)
  const sorted=rust(OP.recommend,data)
  const read=i=>{words[0]=sorted[i];words[1]=sorted[i+1];return scratch[0]}
  const order=[]
  for(let i=0;i<sorted.length;i+=7)order.push({index:sorted[i],risk:sorted[i+1],
    score:read(i+3),retain:sorted[i+2],merit:read(i+5)})
  // A stale or incomplete projection must not silently retire a regression.
  assert.equal(order.filter(x=>x.retain).length,priority.length)
  return order
}
export function prepare(m,library,guard=noop){
  const e=probe(m,library,()=>{throw Error('unbudgeted subject')},guard)
  const {pool,original,identical}=proposals(e,guard)
  assert.equal(e.calls(),0)
  return {e,pool,original,identical}
}
assert.ok(record(OP.budget,[8,{checks:policy.checks},policy.format,policy.discount]))
export function validate(m,library,{guard=noop,run=subject,step=noop,record=noop,plan=null}={}){
  const {pool,e,original,identical}=plan??prepare(m,library,guard)
  const order=plan?.order??recommend(m,e,pool,guard)
  const {conduct}=paidExperiment(m,library,{guard,run,step})
  return conduct(26,pool,{order:order.map(item=>[item.index,item.risk]),checks:policy.checks,
    original,identical},record)
}
