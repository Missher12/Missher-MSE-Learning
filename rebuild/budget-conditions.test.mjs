import test from 'node:test'
import assert from 'node:assert/strict'
import traces from '../tests/fixtures/budget-next.json' with {type:'json'}
import {planSelfImprovement as plan} from './self-improve.mjs'
import {verify} from './critic.mjs'
const labels=['votes','attribution','missing','veto','verification','cost','weight','decision']
function aliasReplay(x,n){
  const y=structuredClone(x)
  for(const rows of [y.observations,y.feedback])for(const r of rows)r.id='check-'+n+'-'+r.id
  return y
}

assert.equal(traces.length,54)
assert.equal(new Set(traces.map(r=>r.name+'-'+r.id)).size,54)
for(const {name,id,input,mask,entry}of traces)test('guard '+name+' in batch '+id+' column '+entry,()=>{
  const actual=plan(input)
  assert.deepEqual(verify(input,actual),[])
  assert.deepEqual(plan(aliasReplay(input,id)),actual)
  const change=structuredClone(actual)
  if(name==='learn-block-free'){
    assert.equal(input.mode,'fixed')
    const adaptive=plan({...input,mode:'adaptive'})
    let changed=0
    for(const [i,row]of change.policy.actions.entries())if(!row.blocked&&row.unchanged){
      assert.equal(row.weight,1)
      row.weight=adaptive.policy.actions[i].weight
      if(row.weight!==1)changed++
    }
    assert.ok(changed)
    for(const value of [0,100,20100,null]){
      const next=plan({...input,feedback:input.feedback.map(r=>({...r,cost:value}))})
      for(const a of next.policy.actions)assert.equal(a.weight,a.blocked?0:1)
    }
  }else if(name==='same-goal-cross-action'){
    assert.ok(actual.stats.conflicts>0)
    change.stats.conflicts--
    const first=input.feedback[0]
    const other=input.feedback.find(r=>r.action!==first.action)
    assert.ok(other)
    const a={...first,id:'paired',verified:true,result:'improved'}
    const b={...other,id:'paired',verified:true,result:'regressed'}
    for(const feedback of [[a,b],[b,a],[a,b,a]]){
      const r=plan({...input,feedback})
      assert.equal(r.stats.feedback,0)
      assert.equal(r.stats.conflicts,1)
      assert.ok(r.policy.actions.some(t=>t.target===b.target&&t.action===b.action&&t.blocked))
    }
  }else{
    assert.equal(name,'reset-on-equal-cost')
    const bad=input.feedback.find(r=>r.result==='regressed'&&r.verified)
    const isBad=row=>row.target===bad.target&&row.action===bad.action
    const row=change.policy.actions.find(isBad)
    assert.equal(row.blocked,true)
    row.blocked=false
    for(const price of [0,10,20000,null]){
      const a={...bad,cost:price,id:'earlier'}
      const b={...bad,cost:price,id:'later',result:'unchanged'}
      for(const feedback of [[a,b],[b,a],[a,b,b]])assert.ok(plan({...input,feedback}).policy.actions.find(isBad).blocked)
    }
  }
  const observed=verify(input,change)
  assert.ok(observed.some(k=>mask&(1<<labels.indexOf(k))))
})
