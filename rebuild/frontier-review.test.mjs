import assert from 'node:assert/strict'
import test from 'node:test'
import receipt from './frontier-proof.mjs'
import {fingerprint,inspect,restore,qualified} from './frontier-review.mjs'
import {probeFrontier} from './frontier.mjs'

test('zero drops, a new kind and both random controls and ablation are all mandatory',()=>{
  const m={clean:11520,lost:0,novel:1,score:700,pool:699,random:650,plain:640}
  assert.ok(qualified(m))
  for(const bad of [{lost:1},{clean:11519},{novel:0},{pool:700},{random:701},{plain:700}]){
    assert.ok(!qualified({...m,...bad}))
  }
  for(const bad of [{pool:-1},{random:0.1},{score:900},{extra:42}]){
    assert.throws(()=>qualified({...m,...bad}))
  }
})
test('offline verdict is limited to the exact code, metrics and suite',async()=>{
  assert.ok(receipt)
  const result=await inspect()
  assert.equal(result.review.selected,receipt.body.selected)
  assert.equal(result.report.checks,0)
  for(let i=0;i<5;i++)assert.deepEqual(probeFrontier(result.report.suite,i),{checks:48,failures:[]})
  const guard=()=>{}
  assert.throws(()=>restore(null,guard))
  for(const edit of [b=>b.revision.pop(),b=>b.metrics.lost=1,b=>b.accepted.pop(),
      b=>b.examples[0].expected='',b=>b.examples=[],b=>b.selected='fixed',b=>b.tested='']){
    const altered=structuredClone(receipt)
    edit(altered.body)
    assert.throws(()=>restore(altered,guard))
    altered.checksum=fingerprint(altered.body)
    assert.throws(()=>restore(altered,guard))
  }
  const rejected=structuredClone(receipt)
  Object.assign(rejected.body,{selected:'fixed',accepted:null})
  rejected.body.metrics.lost=1
  rejected.checksum=fingerprint(rejected.body)
  assert.equal(restore(rejected,guard).review.selected,'fixed')
  assert.throws(()=>restore(receipt,()=>{throw Error('cancel')}),/cancel/)
})
