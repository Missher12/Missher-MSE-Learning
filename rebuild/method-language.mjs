// Data-only programs. Methods can invoke an earlier method by digest and
// edit a bounded synthetic ledger. They cannot address paths, text or tools.
import assert from 'node:assert/strict'
import {planSelfImprovement as plan} from './self-improve.mjs'
import {instantiate} from './critic.mjs'
import {instantiateOrder} from './order.mjs'
import {fingerprint} from './frontier-review.mjs'
import prior from './order-proof.mjs'
import seeds from './method-seeds.json' with {type:'json'}

export const MAX_DEPTH=6
export const slots=48
export const caps=Object.freeze({programs:6,cycles:8,observations:5600,depth:MAX_DEPTH,edits:16})
const key=JSON.stringify
const copy=structuredClone
const modes=['adaptive','fixed','paused']
const results=['improved','unchanged','unknown','regressed']
const outcomes=['gap','ok','counterexample','unknown']
const catalog=Object.groupBy(plan().policy.actions,r=>r.target)
export const goals=Object.keys(catalog)
const actions=catalog[goals[0]].map(r=>r.action)
const coordinates={
  mode:modes, outcome:outcomes, target:[0,1], id:[0,1,2,3],
  result:results, verified:[true,false], action:[0,1], cost:[null,0,10,60,512,10000,16384]
}
const fields={o:['target','id','outcome'],f:['id','action','result','verified','cost'],m:['mode']}
export const seedCases=()=>copy(seeds.seeds)
export const baseline=()=>copy(prior.body.accepted)
export const protectedIndices=Object.freeze([...seeds.protected])
export const positions=Object.freeze(Array.from({length:slots},(_,i)=>i).filter(i=>!protectedIndices.includes(i)))
assert.equal(positions.length,14)
export const control=()=>instantiate(Array(9).fill(0))
export const recipeId=item=>fingerprint(instantiateOrder(item,0,0))
const indexOf=(row)=>catalog[row.target].findIndex(a=>a.action===row.action)

export function validEdit(step){
  assert.ok(Array.isArray(step)&&step.length===4)
  const [area,i,col,value]=step
  assert.ok(typeof area==='string'&&Object.hasOwn(fields,area)&&fields[area].includes(col))
  assert.ok(Number.isInteger(i)&&i>=0&&i<4&&(area!=='m'||i===0))
  assert.ok(coordinates[col].includes(value))
}
function read(x,area,i,col){
  if(area==='m')return x.mode
  const r=area==='o'?x.observations[i]:x.feedback[i]
  if(col==='target')return goals.indexOf(r.target)
  if(col==='action')return indexOf(r)
  if(col==='id')return Number(r.id.slice(-1))
  return r[col]??null
}
export function applyEdits(base,steps){
  assert.ok(Array.isArray(steps)&&steps.length<=caps.edits)
  const out=copy(base)
  for(const step of steps){
    validEdit(step)
    const [area,i,col,value]=step
    if(area==='m'){out.mode=value;continue}
    const row=(area==='o'?out.observations:out.feedback)[i]
    if(col==='target')row.target=goals[value]
    else if(col==='id')row.id=area+'0-'+value
    else if(col==='action')row.action=actions[value]
    else row[col]=value
  }
  return out
}
export function primitives(x){
  const list=[]
  for(const [area,columns]of Object.entries(fields))
    for(let i=0;i<(area==='m'?1:4);i++)for(const col of columns){
      const current=read(x,area,i,col)
      for(const value of coordinates[col])if(current!==value)list.push([area,i,col,value])
    }
  return list
}
// Infer a relative prescription. Identity numbers, targets and action labels
// do not survive transcription; only binding relationships are retained.
export function transcribe(example){
  const base=control(),steps=[]
  if(example.mode!==base.mode)steps.push(['m',0,'mode',example.mode])
  const primary=example.feedback[0]?.target??example.observations[0]?.target
  for(const area of ['o','f']){
    const input=area==='o'?example.observations:example.feedback
    assert.ok(input.length<=4)
    const groups=new Map()
    for(const [i,row]of input.entries()){
      if(!groups.has(row.id))groups.set(row.id,i)
      for(const col of fields[area]){
        const value=col==='id'?groups.get(row.id):col==='target'?Number(row.target!==primary):
          col==='action'?indexOf(row):col==='cost'?row.cost??null:row[col]
        if(value!==read(base,area,i,col))steps.push([area,i,col,value])
      }
    }
  }
  steps.forEach(validEdit)
  return steps
}
export const coord=step=>step.slice(0,3).join('.')
export function programId(p){return fingerprint([p.parent,p.edits,p.remove,p.lens??null])}
export function compile(program,library=[]){
  const methods=new Map(library.map(m=>[m.id,m]))
  const chain=[]
  let next=program
  while(next){
    assert.ok(chain.length<MAX_DEPTH&&!chain.includes(next))
    assert.equal(next.id,programId(next))
    assert.ok(Array.isArray(next.edits)&&next.edits.length&&next.edits.length<=caps.edits)
    assert.ok(Number.isInteger(next.remove)&&next.remove>=0&&next.remove<next.edits.length)
    chain.unshift(next)
    if(next.parent===null)break
    assert.ok(methods.has(next.parent))
    next=methods.get(next.parent)
  }
  const steps=chain.flatMap(x=>x.edits)
  assert.ok(steps.length<=caps.edits&&new Set(steps.map(coord)).size===steps.length)
  const inherited=steps.slice(0,-program.edits.length)
  const base=applyEdits(control(),inherited)
  return {chain:chain.map(m=>m.id),steps,base,
    treatment:applyEdits(base,program.edits),
    contrast:applyEdits(base,program.edits.filter((_,i)=>i!==program.remove)),
    withoutParent:applyEdits(control(),program.edits)}
}

export function suiteFor(library){
  const suite=baseline()
  assert.ok(Array.isArray(library)&&library.length<=caps.programs)
  const installed=[]
  for(const program of library){
    const {treatment,contrast}=compile(program,installed)
    for(const [slot,item] of [[program.slot,treatment],[program.control,contrast]]){
      if(slot===null){
        assert.ok(suite.some(t=>recipeId(t)===recipeId(item)))
        continue
      }
      assert.ok(positions.includes(slot)&&!installed.some(t=>t.slot===slot||t.control===slot))
      suite[slot]=item
    }
    assert.notEqual(program.slot,program.control)
    installed.push(program)
  }
  assert.equal(new Set(suite.map(recipeId)).size,slots)
  return suite
}
export function allocate(p,library,ids){
  const {treatment,contrast}=compile(p,library)
  if(ids.includes(recipeId(treatment)))return null
  const occupied=library.flatMap(m=>[m.slot,m.control])
  const reusable=positions.filter(i=>!occupied.includes(i))
  // Reuse an already protected control if possible. A referenced control
  // must stay protected for the lifetime of a method.
  const shared=ids.indexOf(recipeId(contrast))
  if(shared>=0&&!occupied.includes(shared)&&positions.includes(shared))return null
  if(!reusable.length||(shared<0&&reusable.length<2))return null
  return {...p,slot:reusable[0],control:shared<0?reusable[1]:null}
}

// Projections are bounded, independent of the labels of a specific objective.
// Values are derived from observed behavior, not from a fault definition.
export function facts(input,output,group=0){
  const top=output.policy.actions.filter(a=>a.target===goals[group])
  return {
    mode:input.mode, status:output.status,
    winner:!output.proposal?'none':output.proposal.target===goals[group]?'local':'other',
    blocked:top.filter(a=>a.blocked).length,
    disagreement:output.stats.conflicts,
    duplicates:output.stats.duplicates,
    goals:output.failures.length,
    evidence:output.stats.feedback,
    observations:output.stats.executions,
    unknown:top.reduce((sum,a)=>sum+a.unknown,0),
    losses:top.reduce((sum,a)=>sum+a.regressed,0),
    missing:top.reduce((sum,a)=>sum+a.unmeasured,0),
    incomplete:top.filter(a=>a.blocked&&!a.regressed).length
  }
}
export const factKeys=Object.keys(facts(control(),plan(control())))
export function atoms(f){
  const out=[]
  for(const k of factKeys)out.push(k+'='+f[k])
  return out
}
export function features(f){
  const parts=atoms(f)
  const out=parts.slice()
  for(let i=0;i<parts.length;i++)for(let j=i+1;j<parts.length;j++)out.push(parts[i]+'|'+parts[j])
  return out
}
export function holds(f,condition){return condition.every(([k,v])=>factKeys.includes(k)&&v===f[k])}
export const canonical=x=>JSON.parse(key(x))

// An induced observation lens. Unlike the fixed response fields, the row
// sequence, binding graph and vote conditions come from minimized witnesses.
// Concrete IDs, amounts, action names and target names never enter the lens.
export function pattern(x,n=x.feedback.length){
  assert.ok(Number.isInteger(n)&&n>=2&&n<=4)
  const roles=new Map(),ids=new Map()
  const bind=(m,k)=>{if(!m.has(k))m.set(k,m.size);return m.get(k)}
  return x.feedback.slice(0,n).map(r=>[
    bind(ids,r.id),bind(roles,r.action),r.verified?r.result:'unverified'
  ])
}
export function relation(x,projected,method){
  if(!method.lens)return holds(projected,method.target)
  const {rows,mode}=method.lens
  return mode===x.mode&&key(pattern(x,rows.length))===key(rows)
}
