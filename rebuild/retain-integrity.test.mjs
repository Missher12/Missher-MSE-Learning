// Exercise the runtime boundary with the public synthetic method. No journal
// or real learning state is needed. Failure must precede any new credit.
import test from 'node:test'
import assert from 'node:assert/strict'
import sample from './budget-example.json' with {type:'json'}
import {measure} from './retain-worker.mjs'
import {prepare,recommend} from './retain-pairs.mjs'
import {planSelfImprovement as subject} from './self-improve.mjs'
const empty={library:[],finished:[]}
const input=prepare(sample,[])
const order=recommend(sample,input.e,input.pool)
const plan={...input,order}
for(const [name,tamper]of [
 ['unknown status',y=>{y.status='impossible'}],
 ['valid status with wrong meaning',y=>{y.status=y.status==='waiting'?'blocked':'waiting'}],
 ['different operating mode',y=>{y.mode=y.mode==='adaptive'?'fixed':'adaptive'}],
]){
 test('manual cold checks reject '+name+' at any paid stage',()=>{
   for(const fault of [1,2,3,6,8,39,40,41,48]){
     let at=0
     const attempt=()=>measure(empty,{plan,run:x=>{
       const y=subject(x)
       if(++at===fault)tamper(y)
       return y
     }})
     assert.throws(attempt,/invalid planner evidence/,'call '+fault)
     assert.equal(at,fault)
   }
   const clean=measure(empty,{plan})
   assert.equal(clean.first,40)
   assert.equal(clean.spent,48)
   assert.equal(clean.confirmed,1)
 })
}
