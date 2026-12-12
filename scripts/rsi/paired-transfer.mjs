// A finite, reproducible test with separate planning and scoring processes.
// Only feature tags and requested development outcomes reach each selector.
import assert from 'node:assert/strict'
import {readFileSync as read,writeFileSync as write,mkdirSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import { families, hash, sources, catalogue, oracle } from './transfer-cases.mjs'
import { search } from './proposer.mjs'
const [phase,path,previous]=process.argv.slice(2)
assert.ok(path, 'paired-transfer.mjs <train|frozen-sha256> <out> [prior-proposer.mjs]')
const out=resolve(path)
mkdirSync(out,{recursive:true,mode:0o700})
const fingerprint=name=>hash(read(new URL(name,import.meta.url)))
const config={judge:fingerprint('paired-transfer.mjs'),cases:fingerprint('transfer-cases.mjs'),
  selector:fingerprint('proposer.mjs'),previous:previous?hash(read(previous)):null,sources:sources(),
  seeds:[4241,7057,9467,10133,11971,16451],budget:{proposals:6,probes:3}}
const modes=previous?['fixed','prior','adaptive']:['fixed','adaptive']
const freeze=join(out,'frozen.json')
const total=items=>[...new Set(items.flatMap(r=>r.hits))].sort()
const save=(file,obj)=>write(file,JSON.stringify(obj,null,2)+'\n',{flag:'wx',mode:0o600})
if(phase==='train'){
 const prior=previous?(await import(pathToFileURL(resolve(previous)))).search:null
 const judges=Object.fromEntries(await Promise.all(families.map(async f=>[f,await oracle(f,false)])))
 const states={}, sessions=[]
 for(const seed of config.seeds)for(const family of families){
   const deck=catalogue(family,seed)
   const row={seed,family,deck}
   for(const mode of modes){
     const select=mode==='prior'?prior:search
     const start=performance.now()
     const result=select(structuredClone(deck),mode==='fixed'?'fixed':'adaptive',
       ids=>ids.map(id=>judges[family](deck.find(p=>p.id===id),seed)), config.budget,states[mode])
     assert.equal(result.probeCount,18)
     assert.ok(result.attempts.includes(result.selected))
     row[mode]={...result,trainingMs:performance.now()-start}
     states[mode]=result.nextState
   }
   sessions.push(row)
 }
 save(freeze,{config,sessions})
 console.log(hash(read(freeze)))
}else{
 const raw=read(freeze)
 assert.equal(hash(raw),phase)
 const locked=JSON.parse(raw)
 assert.deepEqual(locked.config,config)
 const judges=Object.fromEntries(await Promise.all(families.map(async f=>[f,await oracle(f,true)])))
 const sums=Object.fromEntries(modes.map(m=>[m,{dev:0,held:0,charged:0,uniqueProbes:0,unique:new Set(),trainingMs:0}]))
 const comparisons={won:0,tied:0,lost:0}
 const sessions=[]
 for(const task of locked.sessions){
   const {family,seed,deck}=task
   assert.deepEqual(deck,catalogue(family,seed))
   const judge=probe=>judges[family](probe,seed)
   const row={family,seed}
   for(const mode of modes){
     const result=task[mode], s=sums[mode]
     const ids=result.selected.ids
     assert.equal(ids.length,config.budget.probes)
     row[mode]=total(ids.map(id=>judge(deck.find(p=>p.id===id))))
     s.held+=row[mode].length
     s.dev+=result.selected.detected.length
     s.trainingMs+=result.trainingMs
     s.charged+=result.attempts.flatMap(a=>a.ids).length
     s.uniqueProbes+=new Set(result.attempts.flatMap(a=>a.ids)).size
     for(const hit of row[mode])s.unique.add(family+'/'+hit)
   }
   // Only after both arms are frozen and scored, verify that every injected
   // fault can actually be found and every healthy control passed.
   row.detectable=total(deck.map(judge))
   assert.equal(row.detectable.length,6,'undetectable fault in '+family+' / '+seed)
   comparisons[row.adaptive.length>row.fixed.length?'won':row.adaptive.length<row.fixed.length?'lost':'tied']++
   sessions.push(row)
 }
 for(const arm of Object.values(sums)){
   arm.unique=[...arm.unique].sort()
   assert.equal(arm.charged,432)
 }
 const summary={sums,comparisons,maximum:sessions.reduce((sum,row)=>sum+row.detectable.length,0),
   decision:comparisons.lost||!comparisons.won?'retain_fixed':'offline_only'}
 save(join(out,'holdout.json'),{config,frozen:phase,summary,sessions})
 console.log(JSON.stringify(summary))
}
