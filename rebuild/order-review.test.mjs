import test from 'node:test'
import assert from 'node:assert/strict'
import {inspect,qualifies,restore} from './order-review.mjs'
import {fingerprint} from './frontier-review.mjs'
import earlier from './frontier-proof.mjs'
import current from './order-proof.mjs'
test('any one previous drop, missing comparison, tie, wrong budget or loss blocks promotion',()=>{
 const m={clean:11520,historical:1240,numeric:1660,total:1970,previous:1900,pool:1969,numericLoss:0,fixedLoss:0}
 assert.ok(qualifies(m))
 for(const bad of [{clean:11519},{numericLoss:1},{fixedLoss:1},{pool:m.total},{previous:m.total},
    {numeric:m.total},{historical:1230}])assert.ok(!qualifies({...m,...bad}))
 for(const bad of [{numericLoss:-1},{historical:1441},{pool:0.1},{total:2241},{newKey:0}])
   assert.throws(()=>qualifies({...m,...bad}))
})
test('review is bound to these source files and test programs, never to user data',async()=>{
 const baseline=earlier.body.accepted
 const accepted=await inspect()
 assert.equal(accepted.report.checks,0)
 assert.equal(accepted.review.witnesses,24)
 assert.equal(accepted.review.selected,current.body.selected)
 assert.equal(accepted.report.suite.length,48)
 assert.deepEqual(accepted.result,{checks:48,failures:[]})
 assert.throws(()=>restore(null,baseline))
 for(const edit of [b=>b.incumbent='',b=>b.metrics.numericLoss=1,b=>b.revision.pop(),
    b=>b.accepted.reverse(),b=>b.tested='',b=>b.selected='numeric']){
   const corrupted=structuredClone(current)
   edit(corrupted.body)
   assert.throws(()=>restore(corrupted,baseline))
   corrupted.checksum=fingerprint(corrupted.body)
   assert.throws(()=>restore(corrupted,baseline))
 }
 const fallback=structuredClone(current)
 fallback.body.selected='numeric'
 fallback.body.metrics.fixedLoss=1
 fallback.body.accepted=null
 fallback.checksum=fingerprint(fallback.body)
 assert.deepEqual(restore(fallback,baseline).report.suite,baseline)
})
