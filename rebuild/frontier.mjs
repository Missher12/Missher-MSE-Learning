// Standalone, bounded self-check. No access to evaluation data or user entries.
import assert from 'node:assert/strict'
import {cooperate,laboratory,record,OP} from './mse-core.mjs'
import {material,verify} from './critic.mjs'
import {planSelfImprovement as plan,actionSchema} from './self-improve.mjs'

const max=2**17
const string=JSON.stringify
const codeKey=t=>string([t.code,t.cost??null])
export const materialize=(item,group=0,serial=0)=>material(item.code,group,serial,item.cost)
export function scan(sample,limit=max){
  return cooperate(22,limit,(event,x)=>{
    if(event!==24)throw Error('mse_unexpected_request')
    return sample(x)
  })
}
export async function discover({run=plan,guard=()=>{},pause=()=>new Promise(ok=>setImmediate(ok))}={}){
  return laboratory(23,{schema:actionSchema,native:run===plan},{run,guard,pause})
}

export function probeFrontier(suite,group=4){
  assert.ok(record(OP.conservation,[3,suite.length,new Set(suite.map(codeKey)).size]))
  const failures=[]
  for(const [i,t] of suite.entries()){
    const input=materialize(t,group,i)
    const issues=verify(input,plan(structuredClone(input)))
    if(issues.length)failures.push({i,issues})
  }
  return {checks:48,failures}
}
