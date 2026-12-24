// A proposal is not evidence. Each run owns a new 48-call ledger. Reject a
// conjunction only on an actual contradiction, never on classifier output.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {control,goals,applyEdits,recipeId,probe} from './retain-static.mjs'
import {proposals} from './retain-pool.mjs'
import {planSelfImprovement as subject} from './self-improve.mjs'
import {inputGeometry} from './retain-features.mjs'
import {assess} from './budget-pair-fit.mjs'
import policy from './retain-policy.json' with {type:'json'}
const base=control()
const origin={o:base.observations.map(r=>r.id),f:base.feedback.map(r=>r.id),target:goals,
  action:[base.feedback[0].action,applyEdits(base,[['f',0,'action',1]]).feedback[0].action]}
const key=JSON.stringify
const hash=x=>createHash('sha256').update(key(x)).digest('hex')
const noop=()=>{}
export const nameOf=(m,e)=>hash([recipeId(e.treatment),recipeId(e.contrast),m.target,m.lens??null])
function predict(features,what){
  let total=0
  for(const m of policy.models){
    const data=m.variant==='thin'?features:m.variant==='simple'?features.subarray(0,186):
      Uint8Array.from([...features.subarray(0,55),...features.subarray(306)])
    total+=assess(m[what],data)
  }
  return total/policy.models.length
}
export function recommend(m,e,pool,guard=noop,{memory=true}={}){
  const describe=inputGeometry(m,e,origin),seen=new Map()
  // The first 45 fields encode the original method target and removed
  // coordinate. A transfer learner deliberately cannot see either one.
  const channels=m.target.map(([k])=>policy.impacts[k]).filter(Boolean)
  const project=x=>x.subarray(45)
  const stable=x=>channels.reduce((p,t)=>p*(1-assess(t.breaks,project(x))),1)
  const opportunity=x=>1-channels.reduce((p,t)=>p*(1-assess(t.joint,project(x))),1)
  const risk=op=>{
    if(!seen.has(op)){
      const v=describe({edits:[op,op]})
      seen.set(op,{direct:predict(v,'single'),transfer:stable(v)})
    }
    return seen.get(op)
  }
  const learned=memory?policy.obligations[nameOf(m,e)]:undefined
  const priority=learned?.map(edits=>key(edits))??[]
  const order=pool.map(item=>{
    if(item.index%64===0)guard()
    const [a,b]=item.edits.map(risk)
    const v=describe(item)
    const raw=predict(v,'pair')*a.direct*b.direct
    const joint=opportunity(v)*a.transfer*b.transfer
    const score=channels.length?raw*(1-policy.mix)+joint*policy.mix:raw
    const pin=priority.length?priority.indexOf(key(item.edits)):-1
    return {index:item.index,risk:a.direct<=b.direct?1:2,score,retain:pin<0?0:priority.length-pin}
  }).sort((a,b)=>b.retain-a.retain||b.score-a.score||a.index-b.index)
  // A stale or incomplete projection must not silently retire a regression.
  assert.equal(order.filter(x=>x.retain).length,priority.length)
  // Calibrate exploration on paid historical runs. Retained controls
  // stay ahead of speculative edits even if all their scores are low.
  const count=new Map()
  for(const r of order){
    const k=pool[r.index].edits.map(a=>a[0]+'.'+a[2]).sort().join('+')
    const n=count.get(k)??0
    count.set(k,n+1)
    r.merit=r.score/Math.pow(1+n,policy.discount)
  }
  return order.sort((a,b)=>b.retain-a.retain||b.merit-a.merit||a.index-b.index)
}
export function prepare(m,library,guard=noop){
  const e=probe(m,library,()=>{throw Error('unbudgeted subject')},guard)
  const {pool,original,identical}=proposals(e,guard)
  assert.equal(e.calls(),0)
  return {e,pool,original,identical}
}
assert.equal(policy.format,1)
assert.ok(Number.isFinite(policy.discount)&&policy.discount>=0)
assert.deepEqual(policy.checks.toSorted((a,b)=>a-b),Array.from({length:16},(_,i)=>i))
export function validate(m,library,{guard=noop,run=subject,step=noop,record=noop,plan=null}={}){
  const {pool,e,original,identical}=plan??prepare(m,library,guard)
  const order=plan?.order??recommend(m,e,pool,guard)
  assert.ok(order.length>=24&&new Set(order.map(t=>t.index)).size===order.length)
  const paid=new Map(),receipts=[],pending=[],early=[]
  let current,spent=0,screen=0,reviews=0,diagnostics=0,reused=0,refuted=0,skipped=0
  let disproved=false
  const experiment=probe(m,library,input=>{
    guard()
    assert.ok(spent<48)
    step({call:++spent,...current})
    if(current.role==='screen')screen++
    else if(current.role==='audit')diagnostics++
    else reviews++
    return run(input)
  },guard)
  const canonical=new Map()
  // A result may be reused only in the same attempt, with both sides and
  // objective identical. Sharing an AB screen does not share either solo.
  function id(edits){
    const tag=key(edits)
    if(!canonical.has(tag)){
      const left=recipeId(applyEdits(experiment.treatment,edits))
      const right=recipeId(applyEdits(experiment.contrast,edits))
      canonical.set(tag,left+'/'+right)
    }
    return canonical.get(tag)
  }
  const address=(edits,g)=>g+'/'+id(edits)
  function check(index,forms,k,g,role){
    const name=address(forms[k],g)
    let result=paid.get(name)
    if(result){reused++;return result}
    current={index,g,k,role}
    const ok=experiment.test(forms[k],g)
    result={at:spent,ok}
    paid.set(name,result)
    record({...current,...result})
    return result
  }
  for(const {index,risk=1}of order){
    if(spent===48||disproved)break
    guard()
    assert.ok(pool[index]&&(risk===1||risk===2))
    const [a,b]=pool[index].edits
    const forms=[[],[a],[b],[a,b]]
    const checks=[[0,3],[0,risk],[0,3-risk],[0,0],...policy.checks.map(i=>[1+Math.floor(i/4),i%4])]
    assert.equal(checks.length,20)
    let missing=0,contradiction
    for(const [g,k]of checks){
      const item=paid.get(address(forms[k],g))
      if(!item)missing+=2
      else if(item.ok!==(k!==3)){contradiction=item.at;break}
    }
    if(contradiction){skipped++;early.push({index,by:contradiction});continue}
    if(receipts.length||spent+missing>48){
      // A lead can be logged for later examination. It earns no credit.
      if(!paid.has(address(forms[3],0))&&!check(index,forms,3,0,'screen').ok)pending.push(index)
      continue
    }
    const proof=[]
    for(const [g,k]of checks){
      const r=check(index,forms,k,g,g===0&&k===3?'screen':'review')
      if(r.ok!==(k!==3)){
        if(proof.length)refuted++
        if(k===0)disproved=true
        break
      }
      proof.push([g,k,r.at])
    }
    if(proof.length===20){
      assert.equal(new Set(proof.map(t=>t[2])).size,20)
      receipts.push({index,at:spent,proof})
    }
  }
  // An invalid original disqualifies all pairs. Use the residual budget
  // to locate the failed premise across objectives and single changes.
  if(spent<48)for(const {index}of order){
    const [a,b]=pool[index].edits
    const forms=[[],[a],[b],[a,b]]
    for(let k=0;k<=3&&spent<48;k++)for(let g=0;g<5&&spent<48;g++)
      if(!paid.has(address(forms[k],g)))check(index,forms,k,g,'audit')
    if(spent===48)break
  }
  assert.equal(experiment.calls(),48)
  assert.equal(spent,48)
  assert.equal(screen+reviews+diagnostics,48)
  assert.equal(paid.size*2,48)
  assert.ok(receipts.length<=1)
  return {spent,screen,reviews,diagnostics,reused,skipped,refuted,disproved,early,
    pool:pool.length,original,identical,pending,receipts,first:receipts[0]?.at??0}
}
