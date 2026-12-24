import test from 'node:test'
import assert from 'node:assert/strict'
import {learn,instantiateOrder,checkSuite,historical} from './order.mjs'
import {planSelfImprovement as plan} from './self-improve.mjs'
import {fixedSuite} from './critic.mjs'

test('discovery separates changes to identity from a rename and tests the condition for a vote to matter',async()=>{
  const r=await learn()
  assert.deepEqual(await learn(),r)
  assert.ok(r.priorCovered)
  assert.equal(historical(),24)
  assert.equal(r.suite.length,48)
  assert.deepEqual(r.suite.slice(0,12).map(t=>t.code),fixedSuite().slice(0,12))
  assert.equal(new Set(r.selected).size,r.selected.length)
  assert.equal(2*r.selected.length+r.kept.length,48)
  const rules=new Map(r.discoveries.map(t=>[t.label,t]))
  for(const key of ['swap feedback','swap observations','rename identities','result unchecked']){
    assert.ok(rules.get(key).stable)
    assert.ok(rules.get(key).validation.n>0)
  }
  assert.ok(!rules.get('identity link').stable&&rules.get('identity link').different>0)
  assert.ok(r.interaction.checkedOnly>0)
  assert.ok(r.interaction.neither>0)
  assert.equal(r.interaction.uncheckedOnly+r.interaction.both,0)
  for(let i=0;i<5;i++){
    for(const suite of [r.suite,r.plain])assert.deepEqual(checkSuite(suite,i),{checks:48,failures:[]})
  }
  assert.throws(()=>checkSuite(Array(48).fill(r.kept[0])))
  assert.throws(()=>instantiateOrder(r.kept[0],5,0))
})
test('declines order invariance when the teacher observes only the first vote',async()=>{
  await assert.rejects(learn({run(x){
    const v=plan(x)
    v.stats.feedback=Number(x.feedback[0].verified)
    return v
  }}),/order counterexample/)
})
test('does not claim unverified result invariance on a planner that accepts it',async()=>{
  const r=await learn({run(x){
    for(const row of x.feedback)row.verified=true
    return plan(x)
  }})
  const rule=r.discoveries.find(t=>t.label==='result unchecked')
  assert.ok(!rule.stable&&rule.different>0)
  assert.ok(r.interaction.both>0)
})
test('interrupted observation has no partial plan',async()=>{
  let n=0
  await assert.rejects(learn({guard(){if(++n===3)throw Error('cancel')}}),/cancel/)
})
