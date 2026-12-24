import test from 'node:test'
import assert from 'node:assert/strict'
import method from './budget-example.json' with {type:'json'}
import {probe,candidates} from './method-pairs.mjs'
import {revision} from './method-store.mjs'
import {experiment48,checkpoints,priority,screened} from './budget-pair.mjs'
import {planSelfImprovement as plan} from './self-improve.mjs'
import {assess,train} from './budget-pair-fit.mjs'
test('pair ordering cannot call the subject or supply its own finding',()=>{
 let calls=0
 const e=probe(method,[],()=>{calls++;throw Error('leak')})
 const pool=candidates(screened(method,revision()),e)
 const trace=priority(method,e,pool)
 assert.equal(calls,0)
 assert.equal(trace.length,24)
 assert.equal(new Set(trace).size,24)
 assert.equal(new Set(checkpoints).size,16)
})
test('previously screened comparisons pay for all mandatory checks',()=>{
 const e=probe(method,[])
 const singletons=e.neutral()
 assert.deepEqual(singletons,screened(method,revision()))
 assert.equal(screened(method,'obsolete'),null)
 assert.equal(screened({...method,target:[]},revision()),null)
 {
  let billed=0
  const trace=[]
  const r=experiment48(method,[],{singletons,run:x=>{billed++;return plan(x)},step:v=>trace.push(v)})
  assert.equal(billed,48)
  assert.equal(r.reviews+r.observed,48)
  assert.equal(r.accepted.length,1)
  const first=r.accepted[0]
  const certificate=trace.filter(t=>t.index===first.index)
  assert.equal(certificate.length,34)
  assert.ok(first.at>=certificate.length)
  for(let group=0;group<5;group++)for(const role of ['original','A','B','AB']){
    if(group===0&&role!=='AB')continue
    const tag=group===0&&role==='AB'?'observe':role
    assert.equal(certificate.filter(t=>t.group===group&&t.role===tag).length,2)
  }
 }
})
test('invalid schedules, malformed responses and interruption cannot manufacture a confirmation',()=>{
 const seen=[]
 assert.throws(()=>experiment48(method,[],{run:x=>{seen.push(x);return plan(x)}}))
 assert.throws(()=>experiment48(method,[],{singletons:screened(method,revision()),schedule:Array(24).fill(0),run:x=>{seen.push(x);return plan(x)}}))
 assert.equal(seen.length,0)
 assert.throws(()=>experiment48(method,[],{singletons:screened(method,revision()),run:()=>({})}))
 let paid=0
 assert.throws(()=>experiment48(method,[],{singletons:screened(method,revision()),guard(){if(paid===7)throw Error('cancel')},run:x=>{paid++;return plan(x)}}),/cancel/)
 assert.equal(paid,7)
})
test('the same model learns a different order if a different part of verification fails',()=>{
 const sample={rows:Buffer.from([0,1,0,1]),width:1,methods:[{start:0,size:4,positives:[0,2],refuted:[[3,4]]}]}
 const a=train(sample,{trees:1})
 assert.equal(a.checkpoints[0].id,0)
 assert.ok(assess(a,[0])>assess(a,[1]))
 sample.methods[0].positives=[1,3]
 sample.methods[0].refuted=[[0,34]]
 const b=train(sample,{trees:1})
 assert.equal(b.checkpoints[0].id,15)
 assert.ok(assess(b,[0])<assess(b,[1]))
})
