import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import alias from '../tests/fixtures/retain-alias.json' with {type:'json'}
import issues from '../tests/fixtures/retain-cases.json' with {type:'json'}
import sample from './budget-example.json' with {type:'json'}
import {prepare,recommend,validate} from './retain-pairs.mjs'
import {loadJournal,control,goals,factKeys,probe} from './retain-static.mjs'
import {control as before,goals as labels,factKeys as schema} from './method-language.mjs'
import {revision} from './method-store.mjs'
import {candidates} from './method-pairs.mjs'
import {proposals} from './retain-pool.mjs'
import {checkBudget,summarize} from './budget-service.mjs'
import {planSelfImprovement as plan} from './self-improve.mjs'
const none=()=>{throw Error('selection consulted the subject')}
for(const {m,library,edits,origin}of issues)test('preserve paid interaction '+origin,()=>{
 const before=JSON.stringify([m,library])
 const {pool,e}=prepare(m,library)
 const ranked=recommend(m,e,pool)
 assert.equal(e.calls(),0)
 assert.ok(ranked[0].retain)
 assert.deepEqual(pool[ranked[0].index].edits,edits)
 const trace=[]
 let called=0
 const r=validate(m,library,{step:q=>{assert.equal(q.call,called+1);trace.push(q)},run:x=>{called++;return plan(x)}})
 assert.equal(r.spent,48);assert.equal(called,48)
 assert.equal(r.screen+r.reviews+r.diagnostics,48)
 assert.equal(r.first,40)
 const [w]=r.receipts
 assert.equal(w.proof.length,20)
 assert.equal(new Set(w.proof.map(t=>t[2])).size,20)
 assert.equal(new Set(w.proof.map(([g,k])=>g*4+k)).size,20)
 assert.equal(trace.slice(0,40).filter(t=>t.role==='screen').length,2)
 assert.equal(JSON.stringify([m,library]),before)
})
test('same combined input is insufficient for dropping a different single control',()=>{
 const {m,library}=alias
 const e=probe(m,library)
 const {pool,ops,original,identical}=proposals(e)
 assert.ok(identical>=0)
 assert.deepEqual(pool.slice(0,original),candidates(ops,e))
 const find=value=>pool.find(t=>JSON.stringify(t.edits)===JSON.stringify([['o',1,'id',value],['o',3,'id',1]]))
 const bad=find(2),good=find(3)
 assert.ok(bad.index<original&&good.index>=original)
 for(let g=0;g<5;g++){
   assert.equal(e.test(bad.edits,g),false)
   assert.equal(e.test(good.edits,g),false)
   assert.equal(e.test([bad.edits[0]],g),false)
   assert.equal(e.test([good.edits[0]],g),true)
 }
 const extra=pool.filter(v=>v!==bad&&v!==good).slice(0,30)
 const order=[bad,good,...extra].map(v=>({index:v.index,risk:1}))
 const r=validate(m,library,{plan:{pool,e,original,identical,order}})
 assert.equal(r.first,42)
 assert.equal(r.receipts[0].index,good.index)
 assert.ok(r.reused>=1)
})
test('incomplete evidence, even the last call, cannot be committed',()=>{
 const {pool,e,original,identical}=prepare(sample,[])
 const order=recommend(sample,e,pool)
 let count=0
 assert.throws(()=>validate(sample,[],{plan:{pool,e,original,identical,order},
  guard(){if(count===39)throw Error('stop')},run:x=>{count++;return plan(x)}}),/stop/)
 assert.equal(count,39)
 const prior=probe(sample,[],none)
 assert.ok(prior.calls()===0)
 const alter={...sample,target:[['status','waiting'],['mode','paused']]}
 const unknown=prepare(alter,[])
 const rows=recommend(alter,unknown.e,unknown.pool)
 assert.ok(rows.every(t=>!t.retain))
 const r=validate(alter,[],{plan:{...unknown,order:rows}})
 assert.equal(r.first,0)
 assert.equal(r.receipts.length,0)
 assert.equal(r.spent,48)
 assert.ok(r.skipped>0||r.disproved)
})
test('schema and revision remain compatible, clean manual rehearsal leaves the journal empty',async t=>{
 assert.deepEqual(goals,labels);assert.deepEqual(factKeys,schema);assert.deepEqual(control(),before())
 const folder=mkdtempSync(join(tmpdir(),'cold-rehearsal-'))
 t.after(()=>rmSync(folder,{recursive:true,force:true}))
 const head=loadJournal(folder)
 assert.equal(head.revision,revision())
 const result=await checkBudget(folder,'budget cold',{guard(){},signal:new AbortController().signal})
 const r=result.receipt
 assert.ok(r.example&&!r.warm)
 assert.equal(r.first,40);assert.equal(r.confirmed,1)
 assert.equal(r.spent,r.observed+r.reviews+r.diagnostics)
 assert.match(summarize(r),/内置合成演练/)
 assert.deepEqual(loadJournal(folder),head)
})
