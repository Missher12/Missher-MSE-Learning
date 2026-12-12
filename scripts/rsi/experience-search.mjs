// A recorded task contributes one anonymous detection signature per confirmed
// regression. The proposer never receives its source, fault name or input data.
import assert from 'node:assert/strict'
import { search } from './proposer.mjs'

const feature=p=>JSON.stringify([...new Set(p.tags)].sort())
export function compileExperience(executions){
  const tasks=new Map()
  for(const {task,probe,hits} of executions){
    assert.ok(typeof task==='string'&&Array.isArray(hits))
    const rows=tasks.get(task)??new Map()
    const key=feature(probe)
    const value=[...new Set(hits)].sort()
    if(rows.has(key))assert.deepEqual(rows.get(key),value,'conflicting replay')
    else rows.set(key,value)
    tasks.set(task,rows)
  }
  const result=[]
  for(const [task,rows] of tasks){
    const lookup=new Map()
    for(const [key,values] of rows)for(const hit of values){
      const set=lookup.get(hit)??new Set()
      set.add(key)
      lookup.set(hit,set)
    }
    result.push({task,patterns:[...lookup.values()].map(set=>[...set].sort())})
  }
  return result
}

function projections(task,deck,archive,mode){
  const keys=deck.map(feature)
  assert.equal(new Set(keys).size,deck.length)
  const order=[...keys].sort()
  const shifted=new Map(order.map((k,i)=>[k,order[(i+Math.floor(order.length/2))%order.length]]))
  const signals=new Map(deck.map(p=>[p.id,new Set()]))
  const labels=new Map(deck.map(p=>[mode==='rotated'?shifted.get(feature(p)):feature(p),p.id]))
  const used=new Set()
  let index=0
  for(const row of archive){
    if(row.task===task||used.has(row.task))continue
    used.add(row.task)
    for(const pattern of row.patterns){
      for(const k of pattern)if(labels.has(k))signals.get(labels.get(k)).add(index)
      index++
    }
  }
  return signals
}

// Specialise one of six proposals, retaining the other five, including the
// existing in-task diversity step. No reranking can lower observed coverage.
export function fillGap({task,deck,budget,archive,control,evaluate}){
  assert.ok(['reset','history','rotated'].includes(control))
  assert.equal(budget.probes,3)
  assert.ok(budget.proposals>=4&&budget.proposals<=64)
  const signals=projections(task,deck,control==='reset'?[]:archive,control)
  const cold=()=>search(deck,'adaptive',evaluate,budget)
  if(![...signals.values()].some(row=>row.size))return cold()
  const run=search(deck,'adaptive',evaluate,{...budget,proposals:budget.proposals-1})
  const past=new Map(run.attempts.flatMap(a=>a.observation.map(r=>[r.id,r.hits])))
  const identity=ids=>JSON.stringify([...ids].sort())
  const tried=new Set(run.attempts.map(a=>identity(a.ids)))
  const union=rows=>new Set(rows.flatMap(x=>[...x]))
  const recalled=ids=>union(ids.map(id=>signals.get(id)))
  const current=recalled(run.selected.ids)
  const quality=ids=>{
    const known=union(ids.map(id=>past.get(id)??[])).size
    const coverage=recalled(ids)
    const extra=[...coverage].filter(x=>!current.has(x)).length
    // Retain observed coverage when possible. Credit each past defect at
    // most once per proposal, with preference for any uncovered evidence.
    return [known,coverage.size,extra,ids.filter(id=>!past.has(id)).length]
  }
  let best=null
  const better=(a,b)=>{const i=a.findIndex((v,j)=>v!==b[j]);return i>=0&&a[i]>b[i]}
  for(let a=0;a<deck.length-2;a++)for(let b=a+1;b<deck.length-1;b++)for(let c=b+1;c<deck.length;c++){
    const ids=[deck[a].id,deck[b].id,deck[c].id]
    if(tried.has(identity(ids)))continue
    const score=quality(ids)
    if(!best||better(score,best.score))best={ids,score}
  }
  assert.ok(best)
  const ids=best.ids
  const observation=evaluate([...ids])
  assert.equal(observation.length,3)
  for(const [i,r] of observation.entries()){
    assert.equal(r.id,ids[i])
    assert.ok(Array.isArray(r.hits)&&r.hits.every(x=>typeof x==='string'))
    if(past.has(r.id))assert.deepEqual([...new Set(r.hits)].sort(),past.get(r.id))
  }
  const detected=[...union(observation.map(r=>r.hits))].sort()
  const last={ids,observation,detected,trial:budget.proposals}
  const promote=detected.length>run.selected.detected.length
    || (detected.length===run.selected.detected.length&&best.score[1]>current.size)
  return {attempts:[...run.attempts,last],selected:promote?last:run.selected,
    probeCount:run.probeCount+3,adjusted:promote}
}
