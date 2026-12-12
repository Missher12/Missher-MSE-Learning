// Offline transfer between independent tasks. Only public probe features and
// completed development feedback are carried forward. No evaluation labels.
import assert from 'node:assert/strict'
import {search} from './proposer.mjs'
const maxTasks=16
const round=x=>Math.round(x*1e6)/1e6
const key=p=>JSON.stringify([...new Set(p.tags)].sort())
function summarize(deck, attempts){
  const byId=new Map(deck.map(p=>[p.id,key(p)]))
  const observed=new Map()
  for(const {observation} of attempts)for(const row of observation)observed.set(row.id,row.hits)
  const votes=new Map()
  for(const [id,hits] of observed)for(const label of hits){
    if(!votes.has(label))votes.set(label,new Set())
    votes.get(label).add(byId.get(id))
  }
  // One vote per distinct development fault, shared between the probe
  // patterns that found it. Repeated executions cannot manufacture credit.
  const features=new Set([...observed.keys()].map(id=>byId.get(id)))
  return [...features].sort().map(feature=>({feature,credit:round([...votes.values()]
    .reduce((sum,set)=>sum+(set.has(feature)?1/set.size:0),0))}))
}
const hex=/^[0-9a-f]{64}$/u
function read(state,task){
  if(state==null)return []
  assert.equal(state.version,1)
  assert.ok(Array.isArray(state.banks)&&state.banks.length<=maxTasks)
  const seen=new Set()
  for(const bank of state.banks){
    assert.ok(hex.test(bank.task)&&!seen.has(bank.task))
    seen.add(bank.task)
    assert.ok(Array.isArray(bank.rows)&&bank.rows.length<=128)
    const used=new Set()
    for(const {feature,credit} of bank.rows){
      assert.ok(typeof feature==='string'&&feature.length<=50000&&!used.has(feature))
      assert.ok(Number.isFinite(credit)&&credit>=0&&credit<=128)
      used.add(feature)
    }
  }
  // A rerun is never its own experience.
  return state.banks.filter(b=>b.task!==task)
}
export function transfer({task,deck,evaluate,budget,state,control='history'}){
  assert.ok(typeof task==='string'&&hex.test(task))
  assert.ok(['history','reset','rotated'].includes(control))
  const banks=read(state,task)
  const stats=new Map()
  for(const b of control==='reset'?[]:banks)for(const r of b.rows){
    const stat=stats.get(r.feature)??{sum:0,count:0}
    stat.count++;stat.sum+=r.credit;stats.set(r.feature,stat)
  }
  const index=new Map(deck.map(p=>[p.id,key(p)]))
  const features=[...new Set(index.values())].sort()
  const relevant=features.flatMap(f=>stats.has(f)?[stats.get(f)]:[])
  const mean=relevant.reduce((s,r)=>s+r.sum,0)/Math.max(1,relevant.reduce((s,r)=>s+r.count,0))
  // Shrink sparse estimates toward the current domain mean. Missing evidence
  // is neutral. One earlier task alone is never enough to reorder a deck.
  const estimates=features.map(f=>{
    const r=stats.get(f)
    return !r||r.count<2?0:round((r.sum-mean*r.count)/(4+r.count))
  })
  if(control==='rotated')estimates.push(...estimates.splice(0,Math.floor(features.length/2)))
  const lifts=new Map(features.map((f,i)=>[f,estimates[i]]))
  const lift=id=>lifts.get(index.get(id))
  const ordered=[...deck].sort((a,b)=>lift(b.id)-lift(a.id))
  const run=search(ordered,'adaptive',evaluate,budget)
  // Reuse the existing adaptive search. Prior experience can break a tie
  // but cannot outvote observed development coverage.
  const value=plan=>plan.ids.reduce((sum,id)=>sum+lift(id),0)
  let selected=run.selected
  for(const plan of run.attempts){
    if(plan.detected.length===selected.detected.length&&value(plan)>value(selected)+1e-7)selected=plan
  }
  const bank={task,rows:summarize(deck,run.attempts)}
  const nextState={version:1,banks:[...banks,bank].slice(-maxTasks)}
  return {attempts:run.attempts,selected,probeCount:run.probeCount,nextState,
    adjusted:estimates.some(x=>x!==0)}
}
