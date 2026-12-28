import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { RebuildEngine } from './engine.mjs'
import { createDoc, validateDoc, ROLLBACK } from './memory.mjs'
import { V5_OBJECT_PREFIX } from './storage-v5.mjs'
import { decodeRecallFrame, encodeRecallFrame, readV6RecallCandidates, tidyPageFor } from './storage-v6.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
test('new and migrated projections own all omitted tables and strictly validate later edits', () => {
  const previous = createDoc()
  delete previous.recallStrategy.adaptive
  for (const k of ['methodHistory','recallStrategyHistory','adaptiveHistory']) delete previous[k]
  const a = structuredClone(previous)
  validateDoc(a)
  assert.deepEqual(a,createDoc())
  a.recallStrategy.adaptive.probes.push({})
  a.methodHistory.push({})
  a.digest.backlog.push('bad')
  assert.throws(()=>validateDoc(a),{code:'invalid_memory'})
  validateDoc(previous)
  assert.deepEqual(previous,createDoc())
  for (const change of [
    d=>{d.digest.backlog=[null]},
    d=>{d.recallStrategy.unexpected=undefined},
    d=>{d.recallStrategy.adaptive.generation=-1},
    d=>{d.recallStrategy.rows=null},
    d=>{d.recallStrategy.adaptive.policies=[null]},
    d=>{d.controls.userPaused='false'},
  ]) {
    const doc=createDoc()
    validateDoc(doc)
    change(doc)
    assert.throws(()=>validateDoc(doc),{code:'invalid_memory'})
  }
})

test('entry batches preserve interleaved order, overlay precedence, ownership and a legacy fallback',t=>{
  const root=mkdtempSync(join(tmpdir(),'mse-read-batch-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const e=new RebuildEngine({stateRoot:root})
  const text='汇总报表时应该保留原有标识和原始单位'
  assert.ok(e.recordCorrection({text,sessionId:'local',turnId:'seed'}).ok)
  const ids=[], sizes=[0,0,0,0]
  for(let i=1;ids.length<192;i++){
    const id='mem_'+hash('batch'+i).slice(0,24)
    const bucket=Number.parseInt(hash(id).slice(0,2),16)
    if(bucket<4&&sizes[bucket]<48){sizes[bucket]++;ids.push(id)}
  }
  const query='cedartraining oakfixture'
  e.store.transaction(doc=>{
    const template=doc.entries[0]
    doc.entries=ids.map((id,i)=>({...template,id,instruction:text+' '+i,applicability:query}))
    return true
  })
  const manifest=JSON.parse(readFileSync(e.store.path))
  manifest.hotState.entryUsage=[{id:ids[17],injected:33,lastInjectedAt:20,methodStats:null}]
  writeFileSync(e.store.path,JSON.stringify(manifest))
  const get=(frame)=>readV6RecallCandidates(root,manifest,query,{frame})
  const original=get(null), compatibility={}, internal={packed:true}
  assert.deepEqual(original.map(x=>x.id),ids)
  assert.equal(original[17].injected,33)
  for(const frame of [compatibility,internal]){
    const entries=get(frame)
    assert.deepEqual(entries,original)
    if (frame.packed) assert.ok(frame.snapshot.order instanceof Uint16Array)
    else assert.ok(Array.isArray(frame.snapshot))
    const bytes=encodeRecallFrame(entries,frame.snapshot)
    assert.ok(bytes.byteLength>=bytes.body.length)
    if (frame.packed) {
      const {body,order}=frame.snapshot
      assert.ok(body.byteLength>0)
      assert.notEqual(bytes.body.buffer,body.buffer)
      assert.notEqual(bytes.order.buffer,order.buffer)
      body.fill(32)
      order.reverse()
    }
    for(let i=0;i<3;i++){
      const rows=decodeRecallFrame(bytes,manifest)
      assert.deepEqual(rows,original)
      assert.deepEqual(rows.map(tidyPageFor),original.map(tidyPageFor))
      rows[0].instruction='discard'
      rows[17].injected=4
      rows.reverse()
    }
  }
  const path=h=>join(root,V5_OBJECT_PREFIX+h+'.json')
  const page=readFileSync(path(manifest.entryRoots[1]),'utf8')
  const legacy=page.replaceAll('"recurrences":0','"recurrences":-0.0')
  assert.notEqual(page,legacy)
  manifest.entryRoots[1]=hash(legacy)
  writeFileSync(path(hash(legacy)),legacy,{flag:'wx'})
  writeFileSync(e.store.path,JSON.stringify(manifest))
  const mixed={packed:true}, expected=get(mixed)
  assert.equal(mixed.snapshot,undefined)
  assert.equal(expected.filter(row=>Object.is(row.recurrences,-0)).length,48)
  const view=()=>e.store.readRecallView(query).entries
  assert.deepEqual(view(),expected)
  assert.deepEqual(view(),expected)
  const stamp=hash(readFileSync(e.store.path))
  e.store.transaction(doc=>{doc.entries[0].instruction='discard';return ROLLBACK})
  assert.equal(hash(readFileSync(e.store.path)),stamp)
  assert.deepEqual(view(),expected)
})


test('cooled dense leaves retain exact bytes, offsets and row order only in a private reader',async t=>{
  const {createIndexedReader,compactIndexedLeaf,expandIndexedLeaf,decodeRecallEntryPage,readIndexedEntryRows,
    recallPageBytes}=await import('./recall-entry-page.mjs')
  const read=createIndexedReader({compactOnIdle:true})
  const keys=Array.from({length:124},(_,i)=>'mem_'+hash('private-'+i).slice(0,24)).sort()
  const rows=keys.map((id,i)=>[id,10000-i,{id,source:'合成练习'.repeat(28),
    note:'换行\n\t"\\\ud800',proof:'abcdefgh'.repeat(40),ordinal:i}])
  const body=Buffer.from(JSON.stringify({kind:'collection-leaf',depth:2,rows}))
  assert.equal(compactIndexedLeaf(decodeRecallEntryPage(body)),null)
  const page=read(body)
  if(!page[recallPageBytes]&&process.env.MSE_TEST_REQUIRE_WASM!=='1')return t.skip('build the Rust page reader')
  assert.ok(page[recallPageBytes])
  const packed=compactIndexedLeaf(page)
  assert.ok(packed?.length>0&&packed.length*2<=body.length)
  const expected=Buffer.from(body)
  body.fill(0)
  const other=read(Buffer.from(expected))
  assert.ok(compactIndexedLeaf(other))
  const view=expandIndexedLeaf(page,packed,expected.length)
  assert.deepEqual(view[recallPageBytes],expected)
  assert.deepEqual([...readIndexedEntryRows(view,new Set(keys))],rows)
  assert.equal(expandIndexedLeaf(page,packed.subarray(1),expected.length),null)
  assert.equal(expandIndexedLeaf(page,packed,expected.length-1),null)
  assert.equal(expandIndexedLeaf(page,packed,262145),null)
  assert.deepEqual(expandIndexedLeaf(page,packed,expected.length)[recallPageBytes],expected)
  assert.equal(page[recallPageBytes].every(byte=>byte===0),true)
})


test('a sparse read checks complete authenticated blocks, exact offsets, keys and file identity', async t => {
  const {createIndexedReader,recallPageBytes,readIndexedEntryRows} = await import('./recall-entry-page.mjs')
  const read = createIndexedReader()
  const rows = Array.from({length:192}, (_,i) => [
    'mem_'+i.toString(16).padStart(24,'0'), 999999999999999-i,
    {index:i, note:'行号和标点 ' + i, text:'雪'.repeat(258)}])
  const body = Buffer.from(JSON.stringify({kind:'collection-leaf',depth:4,rows}))
  const key = hash(body)
  const file = {dev:3n, ino:22n, mtimeNs:910000000000000007n, ctimeNs:910000000000000013n, size:BigInt(body.length)}
  const full = read.scratch().subarray(0,body.length)
  body.copy(full)
  const page = read(full, key, [rows[14][0]], file)
  if(!page[recallPageBytes]&&process.env.MSE_TEST_REQUIRE_WASM!=='1')return t.skip('build the Rust page reader')
  assert.ok(page[recallPageBytes])
  let hits = 0, crossing = 0
  for(let i=0;i<rows.length-2;i++){
    const selected = rows.slice(i,i+3), ids=selected.map(x=>x[0])
    const scratch=read.scratch()
    const section=read.sector(key, ids, file, scratch, (start,length)=>{
      assert.ok(start>=0 && length>0 && start+length<=body.length && length*2<=body.length)
      if(length>16384)crossing++
      body.copy(scratch,0,start,start+length)
      return scratch.subarray(0,length)
    })
    if (!section) continue
    assert.equal(section.depth,4)
    const found=[...readIndexedEntryRows(section,new Set(ids))]
    assert.deepEqual(found,selected)
    hits++
  }
  assert.ok(hits>150 && crossing>0)
  const target=[rows[6][0]]
  const never=()=>assert.fail('unproven reads must use the complete page')
  for (const k of Object.keys(file)) {
    const changed = {...file, [k]:file[k]+1n}
    assert.equal(read.sector(key,target,changed,read.scratch(),never),undefined)
  }
  assert.equal(read.sector(hash('other page'),target,file,read.scratch(),never),undefined)
  assert.equal(read.sector(key,[],file,read.scratch(),never),undefined)
  assert.equal(read.sector(key,[rows[0][0],rows.at(-1)[0]],file,read.scratch(),never),undefined)
  const scratch=read.scratch()
  // A changed byte outside the selected record but inside the fetched
  // block still disqualifies the entire transfer.
  for(const fault of ['damage','short','alias']){
    assert.throws(()=>read.sector(key,target,file,scratch,(start,length)=>{
      body.copy(scratch,0,start,start+length)
      if(fault==='damage')scratch[length-1]^=1
      const slice=scratch.subarray(0,length-Number(fault==='short'))
      return fault==='alias'?Buffer.from(slice):slice
    }),/invalid_block/)
  }
  assert.equal(hash(body),key)
  // The compact scanner accepts up to 15 decimal digits. A 16-digit
  // historical sequence must retain full precision via the general reader.
  rows[0][1]=Number.MAX_SAFE_INTEGER
  rows[0][2].note+='\u0000\udc00'
  const legacy=Buffer.from(JSON.stringify({kind:'collection-leaf',depth:4,rows}))
  const historical=read.scratch().subarray(0,legacy.length)
  legacy.copy(historical)
  const parsed=read(historical,hash(legacy),[rows[0][0]],{...file,size:BigInt(legacy.length)})
  const actual=parsed[recallPageBytes]?[...readIndexedEntryRows(parsed,new Set([rows[0][0]]))][0]:parsed.rows[0]
  assert.deepEqual(actual,rows[0])
  assert.equal(read.sector(hash(legacy),target,{...file,size:BigInt(legacy.length)},read.scratch(),never),undefined)
})

test('verified range reads enforce exact identity, bounds and regular files',async t => {
  const {lstatSync,renameSync,symlinkSync} = await import('node:fs')
  const {readSealedBlock} = await import('./storage.mjs')
  const root=mkdtempSync(join(tmpdir(),'mse-block-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const file=join(root,'page'), copy=join(root,'copy')
  const bytes=Buffer.from('0123456789abcdef'.repeat(8192))
  writeFileSync(file,bytes,{mode:0o600})
  const identity=lstatSync(file,{bigint:true})
  const scratch=Buffer.alloc(32768)
  const read=(start=16384,length=32768)=>readSealedBlock(file,identity,scratch,start,length)
  assert.deepEqual(read(),bytes.subarray(16384,49152))
  for(const [start,n]of [[0,0],[-1,1],[0,32769],[NaN,2],[bytes.length-1,2],[0,1.5]])
    assert.throws(()=>read(start,n),{code:'invalid_store'})
  renameSync(file,copy)
  writeFileSync(file,bytes,{mode:0o600})
  assert.throws(()=>read(),{code:'invalid_store'})
  rmSync(file)
  symlinkSync(copy,file)
  assert.throws(()=>read(),{code:'invalid_store'})
})
