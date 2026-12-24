import test from 'node:test'
import assert from 'node:assert/strict'
import {discover,scan,materialize,probeFrontier} from './frontier.mjs'
import {planSelfImprovement as plan} from './self-improve.mjs'
import {fixedSuite} from './critic.mjs'

test('cost thresholds are inferred from outputs and track a changed unit',async()=>{
  const initial=await discover()
  const changed=await discover({run(input){
    for(const r of input.feedback)if(r.cost>0)r.cost*=2
    return plan(input)
  }})
  function first(report,field){
    return report.discoveries.find(e=>e.field===field&&e.axis==='joint'&&e.code.every(n=>n===0)).x
  }
  for(const field of ['weight','choice']){
    const original=first(initial,field),next=first(changed,field)
    assert.ok(original>0&&next>0)
    assert.equal(next,Math.ceil(original/2))
    for(const [s,x] of [[initial,original],[changed,next]]){
      for(const n of [x-1,x,x+1])assert.ok(s.suite.some(t=>t.cost?.every(value=>value===n)))
    }
  }
  assert.notDeepEqual(initial.suite,changed.suite)
  assert.deepEqual(initial,await discover())
  assert.ok(initial.checks<=4096)
  assert.deepEqual(initial.suite.slice(0,12).map(t=>t.code),fixedSuite().slice(0,12))
  for(let group=0;group<5;group++)for(const suite of [initial.suite,initial.plain]){
    assert.deepEqual(probeFrontier(suite,group),{checks:48,failures:[]})
  }
})
test('monotone scans find unlabelled plateaus and do not invent a plateau on a line or constant',()=>{
  for(const cap of [13,97,521,4241,50001]){
    const r=scan(x=>({weights:[Math.max(-cap,-x),1,x],choice:x<cap+5?'L':'R'}))
    assert.deepEqual(r.events,[{field:'weight',i:0,x:cap},{field:'choice',x:cap+5}])
  }
  for(const v of [x=>x,x=>0,x=>x%3]){
    assert.deepEqual(scan(x=>({weights:[v(x)],choice:null})).events,[])
  }
})
test('cost programs and cancellation cannot escape the search bounds',async()=>{
  for(const bad of [-1,NaN,Infinity,2**18,0.25,'100']){
    assert.throws(()=>materialize({code:fixedSuite()[0],cost:[0,0,bad,0]}))
  }
  let calls=0
  await assert.rejects(discover({guard(){if(++calls===100)throw Error('cancel')}}),/cancel/)
  assert.throws(()=>probeFrontier(Array(48).fill({code:fixedSuite()[0]})))
})
