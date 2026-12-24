import test from 'node:test'
import assert from 'node:assert/strict'
import {recheck} from './critic-guard.mjs'
import {fixedSuite} from './critic.mjs'
import data from './critic-history.json' with {type:'json'}
test('external feedback stops repeated research and retains incumbent cases only',()=>{
  const v=recheck()
  assert.deepEqual(v.review.blocked,['replay_collision'])
  assert.equal(v.review.proposal,'isolate_turn')
  assert.equal(v.review.repeated,data.history[0].fingerprint)
  assert.equal(v.review.witnesses,16)
  assert.equal(v.report.checks,0)
  assert.deepEqual(v.report.suite,fixedSuite())
  v.report.suite.length=0
  assert.deepEqual(recheck().report.suite,fixedSuite())
})
test('missing or edited receipts, stale inputs and cancellation fail closed',()=>{
  for(const edit of [r=>r.history.pop(),r=>r.history.reverse(),r=>r.history[1].feedback.result='improved',
    r=>r.history[0].feedback.verified=false,r=>r.hashes[0]='',r=>r.witnesses.pop(),
    r=>r.witnesses[0].input.mode="invalid"]){
    const record=structuredClone(data)
    edit(record)
    assert.throws(()=>recheck({record}))
  }
  assert.throws(()=>recheck({record:null}))
  let n=0
  assert.throws(()=>recheck({guard(){if(++n===9)throw Error('stop')}}),/stop/u)
})
