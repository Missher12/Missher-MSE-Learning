import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,readFileSync,writeFileSync,mkdirSync,rmSync,mkdtempSync,readdirSync,
  symlinkSync,statSync,renameSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fingerprint} from './frontier-review.mjs'
import {loadJournal,appendEvent} from './method-store.mjs'
import {nextMethod} from './method-cycle.mjs'
import {run,currentStudy} from './method-runner.mjs'
const location=t=>{
  const dir=mkdtempSync(join(tmpdir(),'method-journal-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return join(dir,'mse-experiments')
}
const file=root=>join(root,'event-001.json')
let cached
async function first(){
  if(!cached)cached=await nextMethod([])
  return structuredClone(cached)
}
test('status and aborted work never initialize an experiment or a learning store',async t=>{
  const root=location(t)
  assert.equal((await run(root,'status')).view.sequence,0)
  assert.equal((await currentStudy(root)).review.selected,'order')
  await assert.rejects(run(root,'step',{signal:AbortSignal.abort()}),/interrupted/)
  await assert.rejects(run(root,'step',{expected:5}),/changed/)
  await assert.rejects(run(root,'restore'),/empty/)
  await assert.rejects(run(root,'anything'),/invalid/)
  assert.equal(existsSync(root),false)
  const controller=new AbortController()
  await assert.rejects(run(root,'run',{signal:controller.signal,progress(stage){
    if(stage==='validation')controller.abort()
  }}),/interrupted/)
  assert.equal(existsSync(root),false)
})
test('interrupt just before linking, stale writers, interrupted files and duplicated events',async t=>{
  const root=location(t),event=await first(),empty=loadJournal(root)
  let checks=0
  assert.throws(()=>appendEvent(root,empty,event,()=>{if(++checks===3)throw Error('halt')}),/halt/)
  assert.equal(loadJournal(root).sequence,0)
  assert.deepEqual(readdirSync(root),[])
  writeFileSync(join(root,'.pending-1234'),'{')
  const one=appendEvent(root,empty,event)
  assert.equal(one.sequence,1)
  assert.equal(loadJournal(root).head,one.head)
  if(process.platform!=='win32')assert.equal(statSync(file(root)).mode&0o777,0o600)
  assert.throws(()=>appendEvent(root,empty,event),/changed/)
  assert.throws(()=>appendEvent(root,one,event))
  assert.throws(()=>appendEvent(root,one,{type:'restore',id:event.method.id}))
  assert.equal(loadJournal(root).sequence,1)
  const second=join(root,'event-002.json')
  renameSync(file(root),second)
  assert.throws(()=>loadJournal(root))
  assert.ok(!existsSync(file(root)))
})
test('validation rejects incomplete data, wrong revision, invalid proof and a forged aggregate',async t=>{
  const root=location(t)
  appendEvent(root,loadJournal(root),await first())
  const bytes=readFileSync(file(root))
  const attempt=mutate=>{
    const doc=JSON.parse(bytes)
    mutate(doc.body)
    doc.checksum=fingerprint(doc.body)
    writeFileSync(file(root),JSON.stringify(doc))
    assert.throws(()=>loadJournal(root))
  }
  attempt(b=>b.parent='bad')
  attempt(b=>b.revision='unknown')
  attempt(b=>b.event.proof.transfer.lost=1)
  attempt(b=>b.event.proof.relation.redundant=1)
  attempt(b=>b.event.method.edits[0][3]='arbitrary')
  attempt(b=>b.event.method.challenge.paired.ids.fill(1))
  const forged=JSON.parse(bytes)
  forged.body.event.method.challenge.stable--
  forged.body.event.method.challenge.paired.tested--
  forged.checksum=fingerprint(forged.body)
  writeFileSync(file(root),JSON.stringify(forged))
  await assert.rejects(run(root,'verify'),/evidence/)
  await assert.rejects(currentStudy(root),/evidence/)
  await assert.rejects(run(root,'step'),/evidence/)
  assert.equal(loadJournal(root).sequence,1)
  for(const corrupt of [bytes.subarray(0,-4),Buffer.alloc(32800),Buffer.from('{"body":{}}')]){
    writeFileSync(file(root),corrupt)
    await assert.rejects(run(root,'step'))
    assert.deepEqual(readFileSync(file(root)),corrupt)
  }
})
test('a journal or record symlink cannot redirect reads or commits',async t=>{
  const root=location(t),other=location(t)
  mkdirSync(other)
  symlinkSync(other,root,process.platform==='win32'?'junction':'dir')
  assert.throws(()=>loadJournal(root))
  assert.deepEqual(readdirSync(other),[])
  if(process.platform==='win32')return
  appendEvent(other,loadJournal(other),await first())
  const clean=location(t);mkdirSync(clean)
  symlinkSync(file(other),file(clean))
  assert.throws(()=>loadJournal(clean))
  assert.equal(loadJournal(other).sequence,1)
})
test('stopping and explicitly rolling back do not silently replay rejected methods',async t=>{
  const root=location(t)
  const one=appendEvent(root,loadJournal(root),await first())
  const stopped=appendEvent(root,one,{type:'stop',why:'no-gain'})
  assert.equal(stopped.stop,'no-gain')
  assert.equal((await run(root,'run')).saved,0)
  const prev=(await run(root,'rollback',{expected:2})).view
  assert.equal(prev.stop,'rolled-back')
  assert.equal(prev.methods.length,0)
  assert.equal((await run(root,'run')).saved,0)
  assert.equal((await currentStudy(root)).review.selected,'order')
  const restored=(await run(root,'restore',{expected:3})).view
  assert.equal(restored.methods.length,1)
  assert.equal(restored.stop,'no-gain')
  assert.deepEqual((await currentStudy(root)).result,{checks:48,failures:[]})
  assert.equal((await run(root,'verify')).verification.checks,240)
  assert.equal(loadJournal(root).sequence,4)
})

test('compiled observations and feedback have separate id coordinates',async()=>{
  const {control,primitives,applyEdits,compile,programId}=await import('./method-language.mjs')
  const base=control()
  const choices=primitives(base)
  const edits=['o','f'].map(area=>choices.find(step=>step[0]===area&&step[1]===0&&step[2]==='id'))
  assert.ok(edits.every(Boolean))
  const p={parent:null,remove:0,edits}
  const result=compile({...p,id:programId(p)})
  assert.equal(result.treatment.observations[0].id,'o0-'+edits[0][3])
  assert.equal(result.treatment.feedback[0].id,'f0-'+edits[1][3])
  assert.deepEqual(result.contrast,applyEdits(base,[edits[1]]))
  assert.throws(()=>applyEdits(base,[['m',1,'mode','adaptive']]))
})

test('a verified older journal can advance once without rewriting old events or accepting a backwards revision',async t=>{
  const root=location(t)
  const accepted=await first()
  const state=appendEvent(root,loadJournal(root),accepted)
  const path=file(root)
  const firstRecord=JSON.parse(readFileSync(path))
  const seal=doc=>JSON.stringify({...doc,checksum:fingerprint(doc.body)})+'\n'
  firstRecord.body.revision='bb3963af8816570a3a35aaf5112ae590894e120c184cc5c60d3bd789c83f9ea4'
  const initial=seal(firstRecord)
  writeFileSync(path,initial)
  const inherited=loadJournal(root)
  assert.deepEqual(inherited.library,state.library)
  const after=appendEvent(root,inherited,{type:'rollback',id:accepted.method.id})
  assert.equal(after.stop,'rolled-back')
  assert.equal(readFileSync(path,'utf8'),initial)
  const restored=appendEvent(root,loadJournal(root),{type:'restore',id:accepted.method.id})
  assert.deepEqual(restored.library,state.library)
  const last=join(root,'event-003.json')
  const row=JSON.parse(readFileSync(last))
  row.body.revision=firstRecord.body.revision
  writeFileSync(last,seal(row))
  assert.throws(()=>loadJournal(root),/version-mismatch/)
  firstRecord.body.revision='f'.repeat(64)
  writeFileSync(path,seal(firstRecord))
  assert.throws(()=>loadJournal(root,'f'.repeat(64)),/version-mismatch/)
})
