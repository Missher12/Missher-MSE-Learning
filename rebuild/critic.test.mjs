import assert from 'node:assert/strict'
import test from 'node:test'
import { planSelfImprovement } from './self-improve.mjs'
import { fixedSuite, randomSuite, instantiate, study, probe, verify } from './critic.mjs'
import { randomInt } from 'node:crypto'
test('learned contrast operators and retained tests feed the next search',async()=>{
  const report=await study()
  const [first,second]=report.attempts
  assert.equal(report.attempts.length,2)
  assert.equal(first.action,'isolate_turn')
  assert.equal(second.action,'replay_collision')
  assert.deepEqual(first.discovered,second.features)
  assert.ok(first.accepted && second.accepted && first.unresolved && second.composed)
  assert.ok(second.suite.some(x=>x.filter(Boolean).length>=3))
  assert.ok(first.suite.every(x=>x.filter(Boolean).length<=2))
  for(const a of report.attempts){
    assert.ok(a.added.length>0 && !a.missing.length)
    assert.deepEqual(a.suite.slice(0,12),fixedSuite().slice(0,12))
    assert.equal(new Set(a.suite.map(x=>JSON.stringify(x))).size,48)
  }
  for(let group=0;group<5;group++)assert.deepEqual(probe(report,{group}),{checks:48,failures:[]})
  assert.ok(report.checks<12000)
  assert.deepEqual(await study(),report)
})
test('bounded inputs, pure reference and a clean randomly generated control',()=>{
  for(let group=0;group<5;group++)for(let i=0;i<5;i++)for(const code of randomSuite(randomInt)){
    const input=instantiate(code,group,i)
    const copy=structuredClone(input)
    assert.deepEqual(verify(input,planSelfImprovement(input)),[])
    assert.deepEqual(input,copy)
  }
  assert.throws(()=>randomSuite(()=>-1))
  assert.throws(()=>instantiate([1,4]))
  assert.throws(()=>instantiate(new Array(9).fill(200)))
  assert.throws(()=>probe({schema:1,suite:Array(48).fill(fixedSuite()[0])}))
})
test('the independent reference detects policy, count and feedback errors',()=>{
  const input=instantiate(fixedSuite()[0])
  for(const [k,change] of [
    ['votes',v=>v.stats.feedback++],
    ['decision',v=>v.proposal=null],
    ['veto',v=>v.policy.actions[0].blocked=true],
    ['weight',v=>v.policy.actions[0].weight+=2],
    ['cost',v=>v.policy.actions[0].cost=null],
    ['verification',v=>v.policy.actions[0].improved++],
  ]){
    const output=planSelfImprovement(input)
    change(output)
    assert.ok(verify(input,output).includes(k))
  }
})
test('interrupting search cannot return half a plan',async()=>{
  let checks=0
  await assert.rejects(study({guard(){if(++checks===5)throw Error('interrupted')}}),/interrupted/u)
})
