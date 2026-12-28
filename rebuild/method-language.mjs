import { ordinal, run, OP, record, cooperate } from './mse-core.mjs'
// Data-only programs. Methods can invoke an earlier method by digest and
// edit a bounded synthetic ledger. They cannot address paths, text or tools.
import {actionSchema} from './self-improve.mjs'
import {instantiate} from './critic.mjs'
import {instantiateOrder} from './order.mjs'
import {fingerprint} from './frontier-review.mjs'
import prior from './order-proof.mjs'
import seeds from './method-seeds.json' with {type:'json'}

export const protectedIndices=Object.freeze([...seeds.protected])
const bounds=record(OP.conservation,[5,protectedIndices])
export const slots=bounds.slots
export const caps=Object.freeze(bounds.caps)
export const MAX_DEPTH=caps.depth
export const positions=Object.freeze(bounds.positions)
const key=JSON.stringify
const copy=structuredClone
export const goals=[...new Set(actionSchema.map(row=>row.target))]
export const seedCases=()=>copy(seeds.seeds)
export const baseline=()=>copy(prior.body.accepted)
export const control=()=>instantiate(Array(9).fill(0))
export const recipeId=item=>fingerprint(instantiateOrder(item,0,0))
const lesson=(...args)=>record(OP.curriculum,args)
export const coordinate=step=>lesson(0,step)
export function validEdit(step){lesson(1,step)}
export function applyEdits(base,steps){
  // Keep any unrelated metadata on old teaching records. Destinations and
  // replacement values are supplied by the closed Rust interpreter.
  const writes=lesson(2,steps,actionSchema)
  const out=copy(base), to=[out.observations,out.feedback,[out]]
  for(const [area,row,key,value] of writes)to[area][row][key]=value
  return out
}
export const primitives=x=>lesson(3,x,actionSchema)
// Infer a relative prescription. Identity numbers, targets and action labels
// do not survive transcription; only binding relationships are retained.
export const transcribe=example=>record(OP.example,[0,example,actionSchema])
export const coord=step=>step.slice(0,3).join('.')
export function programId(p){return fingerprint([p.parent,p.edits,p.remove,p.lens??null])}
const signature=item=>item.id===programId(item)
const source=({id,parent,edits,remove,slot,control})=>({id,parent,edits,remove,slot,control})
export function compile(program,library=[]){
  const records=[program,...library]
  const {chain,base,treatment,contrast,withoutParent}=lesson(4,source(program),library.map(source),records.map(signature),actionSchema)
  return {chain:chain.map(i=>records[i].id),steps:chain.flatMap(i=>records[i].edits),
    base,treatment,contrast,withoutParent}
}
export function suiteFor(library){
  return lesson(5,library.map(source),library.map(signature),prior.body.accepted,protectedIndices,actionSchema)
}
export function allocate(p,library,ids){
  const {treatment,contrast}=compile(p,library)
  const blocked=library.flatMap(m=>[m.slot,m.control]).filter(i=>i!==null)
  const result=run(OP.allocate,[Number(ids.includes(recipeId(treatment))),ids.indexOf(recipeId(contrast)),
    positions.length,...positions,...blocked])
  return result.length?{...p,slot:result[0],control:result[1]??null}:null
}

// String identity and ICU collation are host services. The kernel resolves
// priorities and protected equivalence classes before imposing the limit.
export function shortlist(rows,kind){
  if(!rows.length)return []
  const ids=rows.map(r=>r.item?.id??r.id)
  const rank=new Map(ids.toSorted((x,y)=>x.localeCompare(y)).map((id,i)=>[id,i]))
  const groups=new Map()
  const [proposal,limit]=record(OP.conservation,[7,kind,rows.length])
  const data=[limit]
  for(const [i,row] of rows.entries()){
    const item=row.item??row
    const tag=proposal?key([item.parent,item.after,item.before]):i
    data.push(row.gain??0,item.score,proposal?item.edits.length:0,rank.get(item.id),ordinal(groups,tag))
  }
  return Array.from(run(OP.shortlist,data),i=>rows[i])
}

// Projections are bounded, independent of the labels of a specific objective.
// Values are derived from observed behavior, not from a fault definition.
export function facts(input,output,group=0){
  const {status,proposal,failures,stats,policy}=output
  return record(OP.example,[1,input.mode,{status,proposal:proposal&&{target:proposal.target},
    failures:Array(failures.length).fill(null),stats,policy:{actions:policy.actions}},goals[group]])
}
export const factKeys=Object.freeze(['mode','status','winner','blocked','disagreement',
  'duplicates','goals','evidence','observations','unknown','losses','missing','incomplete'])
const labels=f=>factKeys.map(key=>String(f[key]))
export const atoms=f=>lesson(7,labels(f),false)
export const features=f=>lesson(7,labels(f),true)
export const holds=(f,condition)=>record(OP.example,[3,f,condition])
export const canonical=x=>JSON.parse(key(x))

// An induced observation lens. Unlike the fixed response fields, the row
// sequence, binding graph and vote conditions come from minimized witnesses.
// Concrete IDs, amounts, action names and target names never enter the lens.
export const pattern=(x,n=x.feedback.length)=>record(OP.example,[2,x,n])
export function relation(x,projected,method){
  return record(OP.example,[4,{mode:x.mode,feedback:x.feedback},projected,{lens:method.lens,target:method.target}])
}

// Each job yields explicit data-only requests. In particular it has no direct
// access to the private grader. Do not keep a caller-owned object or await
// on the synchronous path. Always dispose suspended frames on cancellation.
function answer([,op,data],io) {
  switch(op){
    case 1: io.guard(); return
    case 3: return facts(data,io.run(structuredClone(data)))
    case 4: return fingerprint(data)
    case 5: {
      const ranks=new Map(data.toSorted((a,b)=>a.localeCompare(b)).map((id,i)=>[id,i]))
      return data.map(id=>ranks.get(id))
    }
    case 6: return io.probe(...data)
    case 7: io.onTrial(data); return
    default: if(io.service)return io.service(op,data)
      throw Error('mse_unexpected_request')
  }
}
export function experiment(kind,input,io){
  return cooperate(kind,input,(op,data)=>answer([0,op,data],io))
}
export async function search(input,io,kind=0){
  let reply=record(OP.jobs,[0,kind,input])
  try{
    while(reply[0]){
      let result
      if(reply[1]===2){await io.pause();io.guard()}
      else result=answer(reply,io)
      reply=record(OP.jobs,[1,reply[0],result])
    }
    return reply[2]
  }finally{if(reply[0])record(OP.jobs,[2,reply[0]])}
}
