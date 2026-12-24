// Independent of the experiment generator. The oracle groups all rows;
// the shipping selector instead updates and retires votes as they arrive.
import assert from 'node:assert/strict'
import {verify} from './critic.mjs'
import {planSelfImprovement as plan} from './self-improve.mjs'
import {historicalFault} from './method-shadows.mjs'
import {instantiateOrder} from './order.mjs'
import {applyEdits,compile,relation,facts,recipeId,slots} from './method-language.mjs'

const copy=structuredClone
const known=['fixed-fallback','sibling-veto','late-veto']
// Exercise plausible input loss and aggregation defects independently of
// the historical mutations. None has access to the method or its targets.
function* disturbances(x){
  for(const result of ['improved','unchanged','regressed']){
    for(const field of ['id','action']){
      const seen=new Set()
      let lost=false
      const filtered=x.feedback.filter(r=>{
        if(!r.verified||r.result!==result)return true
        if(seen.has(r[field])){lost=true;return false}
        seen.add(r[field])
        return true
      })
      if(lost)yield [result+'-dedup-'+field,{...x,feedback:filtered}]
    }
  }
  for(const k of ['feedback','observations']){
    const rows=x[k]
    const ordered=new Map(rows.map(r=>[r.id,r]))
    if(ordered.size<rows.length)yield [k+'-last',{...x,[k]:[...ordered.values()]}]
  }
  const adverse=x.feedback.filter(r=>r.verified&&r.result==='regressed')
  if(adverse.length){
    const targets=new Set(adverse.map(r=>r.target))
    if(x.observations.some(r=>!targets.has(r.target)))
      yield ['drop-secondary',{...x,observations:x.observations.filter(r=>targets.has(r.target))}]
    const byID=Map.groupBy(x.feedback,r=>r.id)
    const winners=adverse.filter(r=>byID.get(r.id).some(s=>s.action!==r.action))
    if(winners.length)yield ['mute-disputed',{...x,feedback:x.feedback.map(r=>winners.includes(r)?{...r,verified:false}:r)}]
  }
  if(x.feedback.some(r=>!r.verified))
    yield ['trust-all',{...x,feedback:x.feedback.map(r=>({...r,verified:true}))}]
  if(x.feedback.some(r=>!Number.isSafeInteger(r.cost)||r.cost<0))
    yield ['free-on-missing',{...x,feedback:x.feedback.map(r=>({...r,cost:r.cost??0}))}]
  for(const kind of ['gap','unknown','counterexample','ok']){
    if(x.observations.filter(r=>r.outcome===kind).length>1)
      yield ['merge-'+kind,{...x,observations:x.observations.filter((r,i,rows)=>r.outcome!==kind||
        i===rows.findIndex(t=>t.outcome===kind))}]
  }
}
export function gradeSingle(x){
  const correct=plan(copy(x))
  assert.deepEqual(verify(x,correct),[],'clean output failed independent verification')
  let trials=0
  const failures=[]
  function test(tag,output){
    trials++
    if(verify(x,output).length)failures.push(tag)
  }
  for(const [i,name] of known.entries())test(name,historicalFault(i,copy(x)))
  for(const [label,bad] of disturbances(x))test(label,plan(bad))
  return {trials,failures}
}
export function validateRelation(program,library){
  const {treatment,contrast,withoutParent,base}=compile(program,library)
  let passed=0,ablated=0,cuts=0,redundant=0
  for(const group of [0,1,2,3,4]){
    function result(t){
      const x=instantiateOrder(t,group,10+group)
      const out=plan(x)
      assert.deepEqual(verify(x,out),[])
      return relation(x,facts(x,out,group),program)
    }
    if(result(treatment)&&!result(contrast)&&!result(base))passed++
    if(result(withoutParent))ablated++
    for(let i=0;i<program.edits.length;i++){
      if(result(applyEdits(base,program.edits.toSpliced(i,1))))redundant++
      cuts++
    }
  }
  return {passed,ablated,cuts,redundant,ok:passed===5&&redundant===0&&(!program.parent||!ablated)}
}
export function grader(guard=()=>{}){
  const cache=new WeakMap(),samples=new Map()
  let calls=0
  function evidence(item,group){
    if(!cache.has(item))cache.set(item,new Map())
    const row=cache.get(item)
    if(!row.has(group)){
      const hits=[]
      const v=instantiateOrder(item,group,0)
      for(const reverse of [false,true])for(let shift=0;shift<4;shift++){
        const x=copy(v)
        if(reverse){x.feedback.reverse();x.observations.reverse()}
        x.feedback.push(...x.feedback.splice(0,shift))
        const id=JSON.stringify(x)
        if(!samples.has(id)){
          const result=gradeSingle(x)
          calls+=result.trials+1
          samples.set(id,result.failures)
        }
        for(const label of samples.get(id))hits.push(group+'-'+Number(reverse)+'-'+shift+'/'+label)
      }
      row.set(group,hits)
    }
    return row.get(group)
  }
  const score=(suite,groups)=>{
    assert.equal(suite.length,slots)
    assert.equal(new Set(suite.map(recipeId)).size,slots)
    const hits=new Set()
    for(const group of groups){
      guard()
      for(const t of suite)for(const v of evidence(t,group))hits.add(v)
    }
    return [...hits].sort()
  }
  return {score,calls:()=>calls}
}
export function compare(before,after){
  const old=new Set(before),next=new Set(after)
  const added=next.difference(old),lost=old.difference(next)
  return {before:old.size,after:next.size,added:[...added],lost:[...lost],ok:lost.size===0&&added.size>0}
}
