import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { RebuildEngine } from './engine.mjs'
import { distinguishFailures, priorTurnEnd, chooseDigestBatch, digestEvidence } from './improvement-evidence.mjs'

const hash = text => createHash('sha256').update(text).digest('hex')
const time = new Date(2026,10,21,12).getTime()
const day = '2026-11-21'
function setup(t) {
  const stateRoot = mkdtempSync(join(tmpdir(),'mse-cycle-'))
  t.after(() => rmSync(stateRoot, { recursive:true, force:true }))
  return () => {
    const e = new RebuildEngine({ stateRoot, now: () => time })
    e.setRoute({provider:'demo',model:'fixed'})
    return e
  }
}
function add(e, turnId) {
  const turn = {sessionId:'same',turnId}
  e.recordTurnFacts({...turn,taskSummary:'核对项目配置文件 '+turnId})
  e.complete({...turn,outcome:'unknown'})
}
function cut(e, row, outputBytes, total=5000) {
  assert.ok(row.ticket, JSON.stringify(row))
  e.markDispatched(row.ticket)
  e.abortWork({ticket:row.ticket, failure:'truncated', usage: total ? {total,output:4096} : null,
    outputBytes,finishKind:'max-tokens'})
}
function commit(e, row) {
  e.markDispatched(row.ticket)
  const out = e.finishWork({ticket:row.ticket,usage:{total:100},outputBytes:100,finishKind:'stop',
    result:{schema:'mse-daily-digest-v1',summary:'核对了配置',actions:[]}})
  assert.equal(out.ok,true, JSON.stringify(out))
}
test('compact retry binds the same facts across a restart, has a distinct prompt and a real commit', t => {
  const open = setup(t)
  const e = open()
  add(e,'1')
  const a = e.beginReviewDay(day)
  cut(e,a,0)
  const f = open()
  const b = f.beginReviewDay(day)
  assert.equal(a.material,b.material)
  assert.notEqual(a.requestHash,b.requestHash)
  assert.equal(a.request.text,b.request.text)
  assert.match(b.request.system,/没有正文/u)
  commit(f,b)
  assert.equal(f.beginReviewDay(day).reason,'done_today')
  const before=readFileSync(f.store.path)
  const stats = open().statusView().improvement
  assert.equal(stats.digest.retries,1)
  assert.equal(stats.digest.recovered,1)
  assert.equal(stats.digest.repeats,0)
  assert.equal(stats.policy.changed,true)
  assert.equal(stats.digest.cost,5100)
  assert.deepEqual(readFileSync(f.store.path),before)
})
test('a failed compact retry remains one gap and changes the next suggestion only with real evidence', t => {
  const e = setup(t)()
  add(e,'1')
  cut(e,e.beginReviewDay(day),81)
  e.improvementMode = 'paused'
  assert.equal(e.beginReviewDay(day).run,false)
  assert.equal(e.statusView().improvement.status,'paused')
  e.improvementMode = 'adaptive'
  cut(e,e.beginReviewDay(day),81)
  assert.equal(e.beginReviewDay(day).reason,'material_exhausted')
  assert.equal(e.statusView().improvement.proposal.action,'replay_budget')
  e.improvementMode = 'fixed'
  assert.equal(e.statusView().improvement.proposal.action,'compact_retry')
  assert.equal(e.statusView().improvement.proposal.gaps,1)
})
test('unpriced earlier input cannot hide under a new hash, even with a fresh independent fact', t => {
  const open = setup(t), e=open()
  add(e,'1')
  cut(e,e.beginReviewDay(day),0,null)
  const next = open()
  assert.equal(next.beginReviewDay(day).reason,'unknown_cost_never_auto_replayed')
  add(next,'2')
  const b = next.beginReviewDay(day)
  assert.equal(JSON.parse(b.request.text).facts.length,1)
  assert.match(b.request.text,/配置文件 2/u)
  commit(next,b)
  assert.equal(next.beginReviewDay(day).reason,'unknown_cost_never_auto_replayed')
})
test('two independent truncations shrink an untouched 64-fact group to two single attempts across restart', t => {
  const open=setup(t), e=open()
  for (const id of ['1','2']) {
    add(e,id)
    cut(e,e.beginReviewDay(day),0)
    cut(e,e.beginReviewDay(day),0)
  }
  e.store.transaction(doc=>{
    const original=doc.turnFacts[0]
    for(let i=0;i<64;i++){
      const id=hash('new'+i)
      doc.turnFacts.push({...original,turnKey:id,id,taskSummary:'新的独立任务 '+i})
    }
    return true
  })
  const a=e.beginReviewDay(day)
  assert.equal(JSON.parse(a.request.text).facts.length,32)
  cut(e,a,0)
  const f=open(), b=f.beginReviewDay(day)
  assert.equal(JSON.parse(b.request.text).facts.length,32)
  commit(f,b)
  const stored=f.store.read()
  const [one,two]=stored.requests.slice(-2)
  assert.equal(new Set([...one.digestKeys,...two.digestKeys]).size,64)
  assert.equal(f.statusView().improvement.digest.split,2)
  assert.equal(f.beginReviewDay(day).reason,'material_exhausted')
  assert.equal(f.store.read().requests.length,6)
})
test('unknown evidence never becomes a gain, another route and fixed mode retain the original batch limit', () => {
  const requests=[1,2].map(i=>({ticket:'x'+i,kind:'digest',routeId:'a',digestDay:'other',settled:true,dispatchedAt:i,maxTokens:4096,
    terminal:'truncated',material:'m'+i,outputBytes:0,usage:{known:true,total:100}}))
  const facts=Array.from({length:64},(_,i)=>({key:String(i)}))
  for(const [mode,routeId,n] of [['fixed','a',64],['adaptive','b',64],['adaptive','a',32]]){
    assert.equal(chooseDigestBatch({facts,day,requests,mode,routeId,limit:64}).batch.length,n)
  }
  assert.deepEqual(digestEvidence(requests).feedback,[])
})
test('only a matching original end can close an interrupted receipt and it never grants checker credit', t=>{
  const open=setup(t)
  const e=open()
  e.recordCorrection({sessionId:'same',turnId:'0',text:'核对配置文件后保存项目清单'})
  const one={sessionId:'same',turnId:'1'}
  e.recordTurnFacts({...one,taskSummary:'核对配置文件后保存项目清单'})
  assert.ok(e.prepare({...one,prompt:'核对配置文件后保存项目清单'}).offered.length)
  const events=[{type:'turn/start',data:{turn:1}},{type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},{type:'turn/start',data:{turn:2}}]
  const proof=rows=>priorTurnEnd({seq:rows.length,eventAt:i=>rows[i]},2)
  assert.equal(proof(events.slice(1)),null)
  assert.equal(proof([events[0],events[1],events[1]]),null)
  assert.equal(proof([events[0],{type:'turn/cancel',data:{turn:1}}]),null)
  const f=open()
  f.recordTurnFacts({sessionId:'other',turnId:'2',taskSummary:'别的项目',previous:()=>proof(events)})
  assert.equal(f.store.read().receipts.at(-1).settled,false)
  f.recordTurnFacts({sessionId:'same',turnId:'2',taskSummary:'核对',previous:()=>proof(events)})
  assert.equal(f.store.read().receipts.at(-1).outcome,'unknown')
  assert.equal(f.statusView().improvement.receipts.settled,1)
  assert.equal(f.store.read().entries[0].methodStats.checkPasses,0)
})
test('collision handling requires exactly one double match',()=>{
  const m={lesson:{problemId:'1'},problemSignature:'x'}
  const alt={lesson:{problemId:'2'},problemSignature:'x'}
  assert.deepEqual(distinguishFailures([m,alt],'1','x'),[m])
  for(const matches of [[m,m],[alt,alt],[{...m,problemSignature:'none'},alt]]){
    assert.deepEqual(distinguishFailures(matches,'1','x'),matches)
  }
})
test('manual retry stays available once after exhaustion and follows the approved ticket', t=>{
  const e=setup(t)()
  add(e,'1')
  const a=e.beginReviewDay(day)
  cut(e,a,1)
  const b=e.beginReviewDay(day)
  cut(e,b,2)
  assert.equal(e.beginReviewDay(day).reason,'material_exhausted')
  assert.equal(e.allowRetry(b.ticket).ok,true)
  e.improvementMode='paused'
  const c=e.beginReviewDay(day)
  assert.equal(c.material,b.material)
  assert.equal(e.store.read().requests.at(-1).retryOf,b.ticket)
  cut(e,c,3)
  assert.equal(e.beginReviewDay(day).reason,'material_exhausted')
})

test('problem IDs sharing a prefix are distinct even for identical signatures and later versions', () => {
  for (const seed of [913,1291]) {
    const id=hash(String(seed)), sig=hash('signature'+seed)
    const exact={lesson:{problemId:id},version:2,problemSignature:sig}
    for (const prefix of [1,4,32,63]) {
      const otherId=id.slice(0,prefix)+(id[prefix]==='f'?'0':'f')+id.slice(prefix+1)
      const other={lesson:{problemId:otherId},version:2,problemSignature:sig}
      for (const rows of [[exact,other],[other,exact]]) {
        assert.deepEqual(distinguishFailures(rows,id,sig),[exact])
        assert.deepEqual(distinguishFailures(rows,otherId,sig),[other])
        const conflict=[...rows,{...exact,version:3}]
        assert.equal(distinguishFailures(conflict,id,sig),conflict)
        assert.equal(distinguishFailures(rows,id,sig.slice(0,32)),rows)
      }
    }
  }
})

test('adaptive retry pauses after two independent paid failures, survives restart and keeps audited recovery', t=>{
  const open=setup(t), e=open()
  for(const id of ['first','second']) {
    add(e,id)
    cut(e,e.beginReviewDay(day),0)
    cut(e,e.beginReviewDay(day),0)
  }
  add(e,'third')
  const first=e.beginReviewDay(day)
  cut(e,first,0)
  const f=open()
  assert.equal(f.beginReviewDay(day).reason,'retry_low_yield')
  assert.equal(f.statusView().improvement.limits.deferred,1)
  assert.equal(f.statusView().tasks[0].nextStep,'retry_low_yield')
  assert.equal(f.store.read().requests.length,5)
  const before=readFileSync(f.store.path)
  assert.equal(f.beginScheduledReviews([day]),null)
  assert.deepEqual(readFileSync(f.store.path),before)
  assert.equal(f.allowRetry(first.ticket).ok,true)
  const b=f.beginReviewDay(day)
  assert.equal(first.material,b.material)
  commit(f,b)
  assert.equal(f.statusView().improvement.limits.deferred,0)
  add(f,'fourth')
  const c=f.beginReviewDay(day)
  cut(f,c,0)
  assert.equal(f.beginReviewDay(day).material,c.material)
})

test('the retry hold separates routes, failure types, unknown billing and duplicates', async()=>{
  const { strategies }=await import('./improvement-evidence.mjs')
  const pair=id=>{
    const original={ticket:id,material:id,requestHash:'a'+id,kind:'digest',settled:true,digestDay:day,
      terminal:'truncated',usage:{known:true,total:2500},dispatchedAt:time,routeId:'route',outputBytes:0,maxTokens:4096}
    return [original,{...original,methodFingerprint:strategies.compact,ticket:'b'+id,requestHash:'b'+id,retryOf:id}]
  }
  const [a,b]=pair('x'),[c,d]=pair('y'),[fresh]=pair('z')
  for(const events of [[a,b,a,b],[a,b,c,{...d,usage:null}],[a,b,c,{...d,maxTokens:4097}],
    [a,b,c,{...d,dispatchedAt:null}],[a,b,c,{...d,routeId:'other'}]]) {
    assert.equal(digestEvidence(events).holds(fresh),false)
  }
  const events=[a,b,c,d]
  const ev=digestEvidence(events)
  assert.equal(ev.holds(fresh),true)
  assert.equal(ev.holds({...fresh,outputBytes:1}),false)
  assert.equal(ev.holds({...fresh,routeId:'another'}),false)
  assert.equal(digestEvidence([...events,{...fresh,terminal:'committed',outputBytes:55}]).holds(fresh),false)
  for(const mode of ['fixed','adaptive']){
    const r=chooseDigestBatch({facts:[{key:'new'}],day,mode,limit:64,requests:[{...fresh,digestKeys:['new']}],
      gates:[{key:'z',autoRetryAllowed:true,attempts:1}],getEvidence:()=>ev})
    assert.equal(r.batch.length,mode==='fixed'?1:0)
  }
})

for (const relapse of [false,true]) test(relapse
  ? 'a failed full trial keeps the retry bound and resumes splitting only fresh material'
  : 'after a split outage only a fresh larger success allows a full trial across restart', t=>{
  const open=setup(t)
  const e=open()
  for(const id of ['first','second']) {
    add(e,id)
    cut(e,e.beginReviewDay(day),0)
    cut(e,e.beginReviewDay(day),0)
  }
  function seed(engine,prefix,n=64) {
    engine.store.transaction(doc=>{
      for (let i=0;i<n;i++) {
        const id=hash(prefix+i)
        doc.turnFacts.push({...doc.turnFacts[0],turnKey:id,id,taskSummary:'分批核对 '+prefix+i})
      }
      return true
    })
  }
  seed(e,'a')
  for (let i=0;i<2;i++) {
    const half=e.beginReviewDay(day)
    assert.equal(JSON.parse(half.request.text).facts.length,32)
    cut(e,half,0)
  }
  assert.equal(e.statusView().improvement.batchChoice.reason,'watch')
  seed(e,'natural',48)
  const natural=e.beginReviewDay(day)
  assert.equal(JSON.parse(natural.request.text).facts.length,48)
  commit(e,natural)
  const f=open()
  assert.equal(f.statusView().improvement.batchChoice.reason,'reconsider')
  seed(f,'b')
  const next=f.beginReviewDay(day)
  assert.equal(JSON.parse(next.request.text).facts.length,64)
  const rows=f.store.read().requests.slice(-4)
  assert.equal(new Set(rows.flatMap(row=>row.digestKeys)).size,176)
  assert.equal(rows.at(-1).retryOf,null)
  if (!relapse) {
    commit(f,next)
    assert.equal(f.statusView().improvement.batchChoice.successes,2)
    return
  }
  cut(f,next,0)
  const retry=f.beginReviewDay(day)
  assert.equal(retry.material,next.material)
  assert.equal(retry.request.text,next.request.text)
  cut(f,retry,0)
  assert.equal(f.beginReviewDay(day).ticket,undefined)
  seed(f,'fresh')
  const resumed=f.beginReviewDay(day)
  assert.equal(JSON.parse(resumed.request.text).facts.length,32)
  const sent=f.store.read().requests
  assert.equal(sent.filter(row=>row.material===next.material).length,2)
  assert.ok(sent.at(-1).digestKeys.every(key=>!sent.at(-2).digestKeys.includes(key)))
  commit(f,resumed)
})
