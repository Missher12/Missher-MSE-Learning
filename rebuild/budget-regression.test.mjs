// One named property test per lost (batch, fault). Only the tests contain
// these exact input examples. The shipping planner must keep its semantics.
import assert from 'node:assert/strict'
import test from 'node:test'
import {planSelfImprovement as plan} from './self-improve.mjs'
import {verify} from './critic.mjs'
import examples from '../tests/fixtures/budget-regressions.json' with {type:'json'}

assert.equal(examples.length,53)
assert.equal(new Set(examples.map(x=>[x.category,x.batch].join('/'))).size,53)
assert.deepEqual([...new Set(examples.map(e=>e.column))].sort(),[27,28,29,44])
const alias=(x,prefix)=>{
  const y=structuredClone(x)
  for(const rows of [y.observations,y.feedback]){
    const ids=new Map()
    for(const r of rows){
      if(!ids.has(r.id))ids.set(r.id,prefix+'-'+ids.size)
      r.id=ids.get(r.id)
    }
  }
  return y
}
for(const e of examples)test('protected '+e.category+' batch '+e.batch+' source slot '+(e.slot+1),()=>{
  for(const input of [e.input,e.minimal]){
    const expected=plan(structuredClone(input))
    assert.deepEqual(verify(input,expected),[])
    for(const prefix of ['other','0000','复核-'+e.batch])assert.deepEqual(plan(alias(input,prefix)),expected)
  }
  const x=structuredClone(e.minimal)
  const [a,b]=x.feedback
  assert.equal(a.action,b.action)
  const action=out=>out.policy.actions.find(t=>t.target===a.target&&t.action===a.action)
  const changed=plan(x)
  if(e.category==='waive-other-cost'){
    for(const price of [1,10,17,512,15000,200000]){
      for(const costs of [[0,price],[price,0]]){
        ;[a.cost,b.cost]=costs
        const v=action(plan(x))
        assert.equal(v.cost,null)
        assert.equal(v.unmeasured,1)
        assert.equal(v.improved,1)
      }
    }
    x.feedback=structuredClone(e.minimal.feedback)
    const v=action(changed)
    v.cost=x.feedback[1].cost
    v.unmeasured=0
  }else if(e.category==='retry-after-newer-win'){
    assert.equal(action(changed).blocked,true)
    assert.equal(action(plan({...x,feedback:x.feedback.toReversed()})).blocked,true)
    action(changed).blocked=false
  }else{
    assert.equal(a.id,b.id)
    assert.equal(changed.stats.feedback,0)
    assert.equal(changed.stats.conflicts,1)
    for(const result of ['unchanged','improved','regressed']){
      const dispute={...b,result}
      for(const feedback of [[a,dispute],[dispute,a],[a,dispute,a]]){
        const out=plan({...x,feedback})
        assert.equal(out.stats.feedback,0)
        assert.equal(out.stats.conflicts,1)
        assert.equal(action(out).blocked,result==='regressed')
      }
    }
    // Model last-only and first-only counting faults separately.
    changed.stats.feedback=1
    const vote=e.category==='unverified-timeout'?'unknown':'unchanged'
    action(changed)[vote]++
  }
  assert.ok(verify(e.minimal,changed).includes(e.issue))
})
