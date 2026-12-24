import assert from 'node:assert/strict'
import {test} from 'node:test'
import {planSelfImprovement as plan} from './self-improve.mjs'
import {verify} from './critic.mjs'
import {fingerprint} from './frontier-review.mjs'
import history from './order-history.json' with {type:'json'}

// The 24 prior failures are distinct batch witnesses of one error. Check
// the full failing ledger as well as its minimized, order-sensitive pair.
assert.equal(new Set(history.failures.map(t=>t.batch)).size,24)
for(const {batch,full,compact,expected} of history.failures){
 test('historical feedback conflict, batch '+batch,()=>{
   const [first,last]=compact.feedback
   assert.equal(first.id,last.id)
   assert.equal(first.verified,true)
   assert.equal(last.verified,false)
   assert.equal(fingerprint(plan(compact)),expected)
   for(const ledger of [full,compact]){
     const reference=plan(ledger)
     for(let i=0;i<ledger.feedback.length;i++)for(const reversed of [false,true]){
       const v=structuredClone(ledger)
       v.feedback.push(...v.feedback.splice(0,i))
       if(reversed)v.feedback.reverse()
       assert.deepEqual(plan(v),reference)
       assert.deepEqual(verify(v,plan(v)),[])
     }
   }
   // Changing an unrelated label cannot repair a collision. Separating
   // the IDs must restore one positive vote and one unverified row.
   const independent=structuredClone(compact)
   independent.feedback[1].id+='-other'
   assert.equal(plan(compact).stats.feedback,0)
   assert.equal(plan(independent).stats.feedback,2)
   const relabel=structuredClone(compact)
   relabel.feedback[1].result='improved'
   assert.deepEqual(plan(compact),plan(relabel))
 })
}
