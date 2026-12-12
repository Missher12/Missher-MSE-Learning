// Score a locked trace without calling the proposer. All arms use the exact
// same healthy reference, hidden label matrix and deduplication rules.
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {config,modes} from './contract-plan.mjs'
import {tasks,buildDeck,hash,oracle} from './contract-cases.mjs'
import {held} from './contract-unseen.mjs'
const [folder,digest]=process.argv.slice(2)
const raw=readFileSync(join(folder,'locked.json'))
assert.equal(hash(raw),digest)
const lock=JSON.parse(raw)
assert.deepEqual(lock.config,config)
const distinct=xs=>[...new Set(xs)].sort()
const except=(a,b)=>a.filter(x=>!b.includes(x))
const failures=[],catalogue=[],matrices=new Map()
let calls=0
for(const task of tasks){
 const {judge,programs}=await oracle(task,held(task))
 const matrix={}
 for(const probe of buildDeck(task,config.seeds[0])){
   matrix[probe.tags[1]]=judge(probe).hits
   calls+=1+programs.length
 }
 const detectable=distinct(Object.values(matrix).flat())
 for(const p of programs)if(!detectable.includes(p.key))failures.push([task.name,p.key])
 catalogue.push({name:task.name,programs,detectable,matrix})
 matrices.set(task.key,matrix)
}
const perSeed=[]
for(const seed of config.seeds){
 const cases=[]
 for(const task of tasks){
   const matches=lock.executions.filter(x=>x.task===task.key&&x.seed===seed)
   assert.equal(matches.length,1)
   const trace=matches[0]
   const probes=new Map(buildDeck(task,seed).map(p=>[p.id,p.tags[1]]))
   const m=matrices.get(task.key)
   const record={task:task.name,available:distinct(Object.values(m).flat())}
   const programs=catalogue.find(r=>r.name===task.name).programs
   for(const p of programs)assert.ok(!trace.development.some(t=>p.sha===t.sha))
   for(const arm of modes){
     const r=trace[arm],selected=r.attempts[r.chosen]
     assert.equal(r.attempts.length,6)
     assert.ok(r.attempts.every(a=>a.ids.length===3&&new Set(a.ids).size===3&&a.ids.every(id=>probes.has(id))))
     assert.equal(selected.hits,Math.max(...r.attempts.map(a=>a.hits)))
     const all=r.attempts.flatMap(a=>a.ids)
     assert.equal(all.length,r.charged)
     const labels=ids=>distinct(ids.flatMap(id=>m[probes.get(id)]))
     record[arm]={selected:labels(selected.ids),any:labels(all),tags:selected.ids.map(id=>probes.get(id)),
       charged:r.charged,uniqueProbes:new Set(all).size,dev:selected.hits,programCalls:all.length*(1+trace.development.length),
       adjusted:r.adjusted,trainingMs:r.timeMs}
   }
   cases.push(record)
 }
 const summary={}
 for(const arm of modes){
   const sum=key=>cases.reduce((n,r)=>n+Number(r[arm][key]),0)
   summary[arm]=Object.fromEntries(['charged','uniqueProbes','dev','programCalls','adjusted','trainingMs'].map(k=>[k,sum(k)]))
   assert.equal(summary[arm].charged,432)
   for(const field of ['selected','any']){
     const labels=cases.flatMap(r=>r[arm][field])
     summary[arm][field]={types:distinct(labels),count:distinct(labels).length,sites:labels.length}
   }
 }
 const delta={}
 for(const field of ['selected','any']){
   const warm=summary.history[field],cold=summary.reset[field]
   const results=cases.map(r=>Math.sign(r.history[field].length-r.reset[field].length))
   delta[field]={gain:except(warm.types,cold.types),lost:except(cold.types,warm.types),net:warm.count-cold.count,
     siteDelta:warm.sites-cold.sites,win:results.filter(x=>x>0).length,tie:results.filter(x=>x===0).length,
     loss:results.filter(x=>x<0).length}
 }
 perSeed.push({seed,summary,delta,cases})
}
const union={}
for(const arm of modes){
 union[arm]={}
 for(const k of ['selected','any']){
   const labels=distinct(perSeed.flatMap(run=>run.cases.flatMap(r=>r[arm][k].map(v=>r.task+'#'+v))))
   union[arm][k]={sites:labels.length,types:distinct(labels.map(l=>l.split('#')[1]))}
 }
}
const primary=perSeed[0].delta.selected
const result={locked:digest,config,scoring:['contract-score','contract-unseen'].map(n=>hash(readFileSync(new URL(n+'.mjs',import.meta.url)))),
  programs:catalogue.reduce((n,r)=>n+r.programs.length,0),availableTypes:distinct(catalogue.flatMap(c=>c.detectable)),
  failures,calls,primary:primary.net>0&&primary.siteDelta>=0?'gain':'unproven',perSeed,union,catalogue}
writeFileSync(join(folder,'scores.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600})
console.log(JSON.stringify({primary:result.primary,sites:result.programs,undetectable:failures,classes:result.availableTypes.length}))
for(const run of perSeed){
 console.log(run.seed,...modes.map(m=>[m,run.summary[m].selected.count,run.summary[m].selected.sites,
 run.summary[m].any.count,run.summary[m].any.sites].join(' ')),JSON.stringify(run.delta.selected))
}
