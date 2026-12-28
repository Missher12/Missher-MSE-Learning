import { ordinal, run as rust, OP, cooperate, record } from './mse-core.mjs'
// Independent of the experiment generator. The oracle groups all rows;
// the shipping selector instead updates and retires votes as they arrive.
import assert from 'node:assert/strict'
import {verify,verifyAgainst} from './critic.mjs'
import {planSelfImprovement as plan, actionSchema} from './self-improve.mjs'
import {historicalFault} from './method-shadows.mjs'
import {instantiateOrder} from './order.mjs'
import {programId,relation,facts,recipeId} from './method-language.mjs'

const known=['fixed-fallback','sibling-veto','late-veto']
// Exercise plausible input loss and aggregation defects independently of
// the historical mutations. None has access to the method or its targets.
const grades=['improved','unchanged','regressed']
const kinds=['gap','unknown','counterexample','ok']
const faultNames=[
  ...grades.flatMap(v=>[v+'-dedup-id',v+'-dedup-action']),
  'feedback-last','observations-last','drop-secondary','mute-disputed','trust-all',
  'free-on-missing',...kinds.map(k=>'merge-'+k)
]
function* disturbances(x){
  const ids=new Map(),actions=new Map(),targets=new Map()
  const input=[5*x.feedback.length]
  for(const r of x.feedback)input.push(ordinal(ids,r.id),ordinal(actions,r.action),ordinal(targets,r.target),
    grades.indexOf(r.result),Number(!!r.verified)|Number(!Number.isSafeInteger(r.cost)||r.cost<0)<<1)
  for(const r of x.observations)input.push(ordinal(ids,r.id),ordinal(targets,r.target),kinds.indexOf(r.outcome))
  const rows=rust(OP.perturb,input)
  for(let i=0;i<rows.length;){
    const operation=rows[i++],tag=rows[i++],n=rows[i++]
    const kept=rows.subarray(i,i+n)
    i+=n
    const y={...x}
    if(operation===0)y.feedback=Array.from(kept,j=>x.feedback[j])
    else if(operation===2)y.feedback=x.feedback.map((r,j)=>kept.includes(j)?{...r,verified:false}:r)
    else if(operation===3)y.feedback=x.feedback.map(r=>({...r,verified:true}))
    else if(operation===4)y.feedback=x.feedback.map(r=>({...r,cost:r.cost??0}))
    else if(operation===1)y.observations=Array.from(kept,j=>x.observations[j])
    else throw Error('mse_unknown_edit')
    yield [faultNames[tag],y]
  }
}
// A native exercise consists of scalar cells. Give each judge a private
// copy of both tables, never a resettable shared draft. Retain the general
// structured clone for callers and for any historical nested field.
function plainCells(ledger){
  for(const key of Object.keys(ledger)){
    if(key==='feedback'||key==='observations')continue
    const x=ledger[key]
    if(x!==null&&typeof x==='object')return false
  }
  for(const rows of [ledger.feedback,ledger.observations])for(const row of rows){
    if(!row||Object.getPrototypeOf(row)!==Object.prototype)return false
    for(const key in row)if(row[key]!==null&&typeof row[key]==='object')return false
  }
  return true
}
const copiedRow=row=>({...row})
const copyTables=x=>({...x,observations:x.observations.map(copiedRow),feedback:x.feedback.map(copiedRow)})
export function gradeSingle(x){return exercise(x,structuredClone)}
function exercise(x,copy){
  const correct=plan(copy(x))
  const validate=verifyAgainst(x)
  assert.deepEqual(validate(correct),[],'clean output failed independent verification')
  let trials=0
  const failures=[]
  function test(tag,output){
    trials++
    if(validate(output).length)failures.push(tag)
  }
  for(const [i,name] of known.entries())test(name,historicalFault(i,copy(x)))
  for(const [label,bad] of disturbances(x))test(label,plan(bad))
  return {trials,failures}
}
export function validateRelation(program,library){
  const source=({id,parent,edits,remove})=>({id,parent,edits,remove})
  return cooperate(9,{program:source(program),library:library.map(source),schema:actionSchema,
    signatures:[program,...library].map(m=>m.id===programId(m))},(op,[group,rows])=>{
      if(op!==41)throw Error('mse_unexpected_request')
      return rows.map(x=>{
        const output=plan(x)
        assert.deepEqual(verify(x,output),[])
        return relation(x,facts(x,output,group),program)
      })
    })
}
export function grader(guard=()=>{}){
  const cache=new WeakMap(),samples=new Map()
  // A grader owns its memo and plan, never the caller's mutable input.
  let calls=0, schedule
  function evidence(item,group){
    if(!cache.has(item))cache.set(item,new Map())
    const row=cache.get(item)
    if(!row.has(group)){
      const hits=[]
      const v=instantiateOrder(item,group,0)
      const copy=plainCells(v)?copyTables:structuredClone
      schedule??=record(OP.conservation,[4,v.observations.length,v.feedback.length])
      for(const [label,oi,fi] of schedule){
        const x={...v,observations:oi.map(i=>v.observations[i]),feedback:fi.map(i=>v.feedback[i])}
        const id=JSON.stringify(x)
        if(!samples.has(id)){
          const result=exercise(x,copy)
          calls+=result.trials+1
          samples.set(id,result.failures)
        }
        for(const fault of samples.get(id))hits.push(group+label+fault)
      }
      row.set(group,hits)
    }
    return row.get(group)
  }
  const score=(suite,groups)=>{
    assert.ok(record(OP.conservation,[3,suite.length,new Set(suite.map(recipeId)).size]))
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
  const ids=new Map(), words=[0]
  for(const key of before)words.push(ordinal(ids,key))
  words[0]=words.length-1
  for(const key of after)words.push(ordinal(ids,key))
  const names=[...ids.keys()],diff=rust(OP.coverage,words)
  return {before:diff[0],after:diff[1],added:Array.from(diff.subarray(4,4+diff[2]),i=>names[i]),
    lost:Array.from(diff.subarray(4+diff[2]),i=>names[i]),ok:diff[3]===1}
}
