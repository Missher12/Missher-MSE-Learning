/**
 * Detached self-review of planSelfImprovement. A program is a small list
 * of bounded input edits; it cannot name code, files, commands or a model.
 * The released planner is both the subject and the feedback arbiter.
 */
import {record,cooperate,laboratory,run as rust,OP,ordinal} from './mse-core.mjs'
import assert from 'node:assert/strict'
import {planSelfImprovement as plan,actionSchema} from './self-improve.mjs'

const groups = [...new Set(actionSchema.map(r => r.target))]
const modes = ['adaptive','fixed','paused']
const name=x=>x.join('')
const actions=groups.map(g=>actionSchema.filter(r=>r.target===g).map(r=>r.action))
const results=['improved','unchanged','unknown','regressed']
const kinds=['gap','ok','counterexample','unknown']
const price=n=>(n|0)===-2?undefined:(n|0)===-3?null:n|0
function header(group,serial) {
  assert.ok(Number.isInteger(group)&&group>=0&&group<groups.length&&Number.isSafeInteger(serial))
}
export function material(code,group,serial,cost){
  header(group,serial)
  assert.ok(Array.isArray(code)&&code.length===9)
  const data=[0,group]
  for(const k of code){
    assert.ok(Number.isInteger(k)&&k>=0&&k<4294967296)
    data.push(k)
  }
  if(cost){
    assert.ok(Array.isArray(cost)&&cost.length===4)
    for(const n of cost){
      assert.ok(Number.isInteger(n)&&n>=0&&n<4294967296)
      data.push(n)
    }
  }
  const plan=rust(OP.studyRender,data)
  const input={mode:modes[plan[0]],observations:[],feedback:[]}
  for(let i=1,j=0;i<plan.length;i+=9,j++){
    input.observations.push({id:'o'+serial+'-'+plan[i],target:groups[plan[i+1]],
      outcome:kinds[plan[i+2]],cost:price(plan[i+3])})
    input.feedback.push({id:'f'+serial+'-'+plan[i+4],target:groups[group],action:actions[group][plan[i+5]],
      verified:!!plan[i+6],cost:cost?cost[j]:price(plan[i+7]),result:results[plan[i+8]]})
  }
  return input
}
export const instantiate=(code,group=0,serial=0)=>material(code,group,serial)
export function rotated(item,group,serial){
  header(group,serial)
  if(item.code)return material(item.code,group,serial,item.cost)
  const input=structuredClone(item),tables=[input.feedback,input.observations],data=[1,group]
  for(const rows of tables){
    assert.equal(rows.length,4)
    const ids=new Map()
    for(const r of rows){
      const i=groups.indexOf(r.target)
      data.push(ordinal(ids,r.id),i,r.action?(actions[i]?.indexOf(r.action)??-1):2)
    }
  }
  const result=rust(OP.studyRender,data)
  let i=0
  for(const [n,rows] of tables.entries())for(const row of rows){
    const id=result[i++],g=result[i++],a=result[i++]
    if(a!==2)row.action=actions[g][a]
    row.target=groups[g]
    row.id=(n?'o':'f')+serial+'-'+id
  }
  return input
}
export const fixedSuite=()=>record(OP.laboratory,[0])
export function randomSuite(draw){
  return cooperate(20,null,(event,widths)=>{
    if(event!==23)throw Error('mse_unexpected_request')
    return widths.map(n=>draw(n))
  })
}
export async function study({guard=()=>{},pause=()=>new Promise(ok=>setImmediate(ok))}={}){
  return laboratory(21,{schema:actionSchema},{guard,pause})
}

// Pass the raw ledgers and the subject's report independently. All grouping,
// scoring, veto and attribution checks belong to the Rust oracle, which
// never calls the subject. Preserve strict number comparisons, including
// fractional wrong answers and absent values in a damaged report.
const feedbackLabels=['improved','unchanged','unknown','regressed']
const observationLabels=['gap','counterexample','ok','unknown']
const issues=['votes','attribution','missing','veto','verification','cost','weight','decision']
const targetIds=new Map(groups.map((name,i)=>[name,i]))
const actionIds=new Map([...new Set(actionSchema.map(({action})=>action))].map((action,i)=>[action,i]))
const count=n=>Number.isInteger(n)&&n>=0&&n<=0xfffffffd?n:0xffffffff
function ledger(data,rows,feedback,targets,names){
  const ids=new Map(),votes=new Map((feedback?feedbackLabels:observationLabels).map((name,i)=>[name,i]))
  data.push(rows.length)
  for(const r of rows){
    const cost=Number.isSafeInteger(r.cost)&&r.cost>=0?r.cost:-1
    data.push(ordinal(ids,r.id),ordinal(targets,r.target),ordinal(names,r.action),
      ordinal(votes,feedback?r.result:r.outcome),r.verified===true?1:r.verified?2:0,
      cost<0?0xffffffff:cost>>>0,cost<0?0xffffffff:Math.floor(cost/4294967296))
  }
}
export function verify(input,output){return verifyAgainst(input)(output)}

// Many independent responses are checked against one sealed synthetic
// ledger. Encode only the input once. Responses keep their own numeric
// buffers and every trial still invokes the independent Rust oracle.
export function verifyAgainst(input){
  const data=[modes.indexOf(input.mode)]
  const targets=new Map(targetIds),names=new Map(actionIds)
  // Duplicated action labels may share an id, but each target is compared
  // separately. Assign any new label strictly above the known range.
  ledger(data,input.observations,false,targets,names)
  ledger(data,input.feedback,true,targets,names)
  // Response layout is bounded by the frozen action catalogue. Re-entry
  // from a user-supplied getter gets its own independent scratch area.
  const length=data.length
  const size=length+10+5*groups.length+12*actionSchema.length
  if(size>16777216)throw RangeError('mse_kernel_capacity')
  let spare
  return output=>{
    const words=spare??new Uint32Array(size)
    spare=undefined
    try{
      words.set(data)
      return judge(words,length,targets,names,output)
    }finally{spare=words}
  }
}
const littleEndian=new Uint8Array(Uint16Array.of(1).buffer)[0]===1
function judge(data,i,targets,names,output){
  const bits=new DataView(data.buffer)
  const real=x=>{
    bits.setFloat64(i*4,typeof x==='number'?x:NaN,littleEndian)
    if(!littleEndian){
      const hi=data[i]
      data[i]=data[i+1]
      data[i+1]=hi
    }
    i+=2
  }
  const {stats,proposal}=output
  data[i++]=count(stats.executions)
  data[i++]=count(stats.feedback)
  data[i++]=count(stats.duplicates)
  data[i++]=count(stats.conflicts)
  data[i++]=groups.length
  for(let g=0;g<groups.length;g++){
    const target=groups[g]
    const d=output.failures.find(r=>r.target===target)
    data[i++]=count(d?.gaps)
    data[i++]=count(d?.counterexamples)
    data[i++]=count(d?.ok)
    data[i++]=count(d?.unknown)
    data[i++]=actions[g].length
    for(const action of actions[g]){
      const row=output.policy.actions.find(r=>r.target===target&&r.action===action)
      data[i++]=names.get(action)
      data[i++]=Number(Boolean(row))
      if(!row)continue
      data[i++]=typeof row.blocked==='boolean'?Number(row.blocked):2
      for(const key of feedbackLabels)data[i++]=count(row[key])
      data[i++]=count(row.unmeasured)
      real(row.cost===null?-1:row.cost<0?NaN:row.cost)
      real(row.weight)
    }
  }
  data[i++]=proposal===null?0:1
  data[i++]=targets.get(proposal?.target)??0xffffffff
  data[i++]=names.get(proposal?.action)??0xffffffff
  real(proposal?.score)
  if(i>data.length)throw Error('mse_verifier_bounds')
  return Array.from(rust(OP.oracle,i===data.length?data:data.subarray(0,i)),id=>issues[id])
}
export function probe(report,{group=4,serial=100}={}){
  assert.ok(report?.schema===1&&record(OP.conservation,[3,report.suite.length,new Set(report.suite.map(name)).size]))
  const failures=[]
  for(const [i,program] of report.suite.entries()){
    const input=instantiate(program,group,serial+i)
    const issues=verify(input,plan(structuredClone(input)))
    if(issues.length)failures.push({i,issues})
  }
  return {checks:48,failures}
}
