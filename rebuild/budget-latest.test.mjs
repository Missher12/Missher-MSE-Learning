// These fifteen controls remain regression tests after their scheduler
// was rejected. They contain only isolated synthetic rows.
import test from 'node:test'
import assert from 'node:assert/strict'
import cases from '../tests/fixtures/budget-latest.json' with {type:'json'}
import {planSelfImprovement as plan} from './self-improve.mjs'
import {verify} from './critic.mjs'

assert.equal(cases.length,15)
assert.equal(new Set(cases.map(e=>e.axis+'/'+e.id)).size,15)
for(const {axis,input,id,issues}of cases)test('protect '+axis+' '+id,()=>{
 const before=JSON.stringify(input)
 const clean=plan(input)
 assert.deepEqual(verify(input,clean),[])
 const copy=structuredClone(input)
 if(axis==='branch-controls'){
   const affected=clean.failures.find(f=>f.target===input.feedback[0].target)
   assert.ok(clean.stats.conflicts>0&&affected.unknown>0)
   affected.counterexamples+=affected.unknown
   assert.deepEqual(verify(input,clean).sort(),issues.toSorted())
   for(const mode of ['adaptive','fixed','paused']){
     const output=plan({...input,mode})
     assert.deepEqual(verify({...input,mode},output),[])
     assert.equal(output.failures.find(f=>f.target===affected.target).counterexamples,
       affected.counterexamples-affected.unknown)
   }
 }else{
   for(const [j,row]of copy.feedback.entries()){
     const left=input.feedback[j-1],right=input.feedback[j+1]
     if(axis==='admit-feedback-role'&&right?.result==='unchanged'&&row.result==='unknown')row.action=right.action
     if(axis==='admit-feedback-receipt'&&left?.result==='unchanged')row.verified=left.verified
   }
   assert.notDeepEqual(copy,input)
   assert.deepEqual(verify(input,plan(copy)).sort(),issues.toSorted())
   for(const prefix of ['new','0000','复验']){
     const next=structuredClone(input)
     for(const f of next.feedback)f.id=prefix+f.id
     assert.deepEqual(plan(next),clean)
   }
 }
 assert.equal(JSON.stringify(input),before)
})
