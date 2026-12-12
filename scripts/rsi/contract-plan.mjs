import assert from 'node:assert/strict'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {hash,origin,tasks,buildDeck,oracle} from './contract-cases.mjs'
import {development} from './contract-development.mjs'
import {transfer} from './cross-task.mjs'
export const modes=['reset','history','rotated']
export const config={seeds:[19081,27437,35617,43189,58511,67961],budget:{proposals:6,probes:3},
 source:origin,files:Object.fromEntries(['contract-plan','contract-cases','contract-development','cross-task','proposer'].map(name=>
  [name,hash(readFileSync(new URL('./'+name+'.mjs',import.meta.url)))]))}
export async function plan(directory){
 const out=resolve(directory)
 mkdirSync(out,{recursive:true,mode:0o700})
 const judges=await Promise.all(tasks.map(t=>oracle(t,development(t))))
 assert.equal(new Set(tasks.map(t=>t.key)).size,tasks.length)
 const executions=[]
 for(const seed of config.seeds){
  const states={}
  // Each seed restarts every arm. Vary order independently within each domain.
  const order=[...tasks].sort((a,b)=>hash(seed+a.key).localeCompare(hash(seed+b.key)))
  for(const task of order){
   const deck=buildDeck(task,seed)
   const byId=new Map(deck.map(p=>[p.id,p]))
   const {judge,programs}=judges[tasks.indexOf(task)]
   const row={seed,task:task.key,name:task.name,development:programs}
   for(const control of modes){
     const start=performance.now()
     let charged=0
     const result=transfer({task:task.key,deck:structuredClone(deck),control,budget:config.budget,
       state:states[control],evaluate:ids=>ids.map(id=>{charged++;return judge(byId.get(id))})})
     const timeMs=performance.now()-start
     assert.equal(charged,18)
     assert.equal(result.probeCount,charged)
     assert.ok(result.attempts.includes(result.selected))
     const attempts=result.attempts.map(p=>({ids:p.ids,hits:p.detected.length,observations:p.observation}))
     const bank=result.nextState.banks.at(-1)
     states[control]=control==='reset'?null:JSON.parse(JSON.stringify(result.nextState))
     row[control]={attempts,chosen:result.selected.trial-1,adjusted:result.adjusted,
       charged,timeMs,bank,stateDigest:hash(JSON.stringify(states[control]))}
   }
   executions.push(row)
  }
 }
 const data=JSON.stringify({config,executions})+'\n'
 writeFileSync(join(out,'locked.json'),data,{flag:'wx',mode:0o600})
 return hash(data)
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href)console.log(await plan(process.argv[2]))
