// Only a verified, previously screened pool is eligible for scheduling.
import assert from 'node:assert/strict'
import screen from './budget-screen.json' with {type:'json'}
import model from './budget-pair-model.json' with {type:'json'}
import {assess} from './budget-pair-fit.mjs'
import {describePairs} from './budget-pair-fields.mjs'
import {control,goals,applyEdits} from './method-language.mjs'
import {probe,candidates} from './method-pairs.mjs'
import {planSelfImprovement as plan} from './self-improve.mjs'
const neutral=control()
export const origin={o:neutral.observations.map(r=>r.id),f:neutral.feedback.map(r=>r.id),
  target:goals,action:[neutral.feedback[0].action,applyEdits(neutral,[['f',0,'action',1]]).feedback[0].action]}
const no=()=>{}
export const checkpoints=model.checkpoints.map(t=>t.id)
assert.deepEqual(checkpoints.toSorted((a,b)=>a-b),Array.from({length:16},(_,i)=>i))
export function rank(method,experiment,pool){
  const describe=describePairs(method,experiment,origin)
  return pool.map(item=>({index:item.index,score:assess(model,describe(item))}))
    .sort((a,b)=>b.score-a.score||a.index-b.index)
    .slice(0,24)
}
export function priority(method,experiment,pool){
  return rank(method,experiment,pool).map(x=>x.index)
}
// Compare the estimated yield of recorded unresolved hypotheses using
// only the input graph. The subject is not callable during this ranking.
export function screened(method,revision){
  const row=screen.receipts[method.id]
  if(revision!==screen.revision||!row||
      JSON.stringify(row.projection)!==JSON.stringify([method.target,method.lens??null]))return null
  return structuredClone(row.ops)
}
export function choose(library,revision,guard=no,finished=[]){
  const leads=[]
  for(const [i,m]of library.entries()){
    guard()
    if(finished.includes(m.id))continue
    const ops=screened(m,revision)
    if(!ops)continue
    const e=probe(m,library.slice(0,i),()=>{throw Error('planning spent evidence')},guard)
    const pool=candidates(ops,e,guard)
    const [top]=rank(m,e,pool)
    if(top)leads.push({i,score:top.score,open:!m.challenge?.paired.examples.length})
  }
  return leads.sort((a,b)=>Number(b.open&&b.score>0)-Number(a.open&&a.score>0)||
    b.score-a.score||a.i-b.i)[0]?.i
}
export function experiment48(method,library,{singletons,run=plan,guard=no,step=no,onTrial=no,
    schedule=null,referenceOrder=false}={}){
  let spent=0,first=0,refuted=0,pending=0,tried=0,reviews=0
  let role,group,index
  const experiment=probe(method,library,input=>{
    guard()
    assert.ok(spent<48)
    step({call:++spent,index,role,group})
    if(role!=='observe')reviews++
    return run(input)
  },guard)
  // A pool must be supplied by the checked journal, never inferred on
  // demand here. Cold work uses a separate, fully charged admission path.
  assert.ok(Array.isArray(singletons))
  const cold=false
  const pool=candidates(singletons,experiment,guard)
  const order=schedule??priority(method,experiment,pool)
  assert.ok(order.length===24&&new Set(order).size===24&&order.every(i=>Number.isInteger(i)&&pool[i]))
  const checks=referenceOrder?Array.from({length:16},(_,i)=>i):checkpoints
  const reserve=32
  const accepted=[]
  for(const id of order){
    if(spent===48)break
    index=id
    const {edits}=pool[id]
    const arms=[[],[edits[0]],[edits[1]],edits]
    const test=(g,k)=>{
      group=g
      role=['original','A','B','AB'][k]
      return experiment.test(arms[k],g)===(k!==3)
    }
    const start=spent
    role='observe'
    group=0
    const violated=!experiment.test(edits)
    tried++
    let hit=false
    if(violated&&48-spent>=reserve){
      hit=checks.every(i=>test(1+Math.floor(i/4),i%4))
      if(hit){
        assert.equal(spent-start,reserve+2)
        assert.equal(first,0)
        first=spent
        accepted.push({index,at:first})
      }else refuted++
    }else if(violated)pending++
    onTrial({index,hit,violated,spent,reviewed:spent-start-2})
  }
  assert.equal(spent,48)
  assert.equal(experiment.calls(),spent)
  assert.equal(reviews+tried*2,spent)
  return {spent,first,refuted,pending,tried,reviews,observed:spent-reviews,accepted,available:pool.length,cold}
}
