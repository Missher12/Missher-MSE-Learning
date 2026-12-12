import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RebuildEngine } from './engine.mjs'

function make(t) {
  const stateRoot = mkdtempSync(join(tmpdir(), 'mse-wait-'))
  t.after(() => rmSync(stateRoot, { recursive: true, force: true }))
  let time = 0
  const e = new RebuildEngine({ stateRoot, now: () => time })
  e.setRoute({provider:'local',model:'mock'})
  const days = ['2026-10-10', '2026-10-11', '2026-10-12']
  for (const day of days) {
    time = +new Date(day+'T12:00:00')
    e.recordTurnFacts({sessionId:day,turnId:'1',taskSummary:'整理测试表格'})
    e.complete({sessionId:day,turnId:'1',outcome:'unknown'})
  }
  time += 86400000
  e.syncDigest()
  e.setSourceGuard(() => false)
  return {e,days}
}

test('backlog records all exclusions at once, idles without writes and rechecks late permission', t => {
  const {e,days} = make(t)
  let reads=0, writes=0
  const read=e.store.readLight.bind(e.store)
  e.store.readLight=()=>{reads++;return read()}
  const commit=e.store.onCommit
  e.store.onCommit=(...args)=>{writes++;commit?.(...args)}
  assert.equal(e.beginScheduledReviews(days),null)
  assert.equal(writes,1)
  const before=readFileSync(e.store.path)
  assert.deepEqual(read().digest.days.map(d=>d.excludedKeys.length),[1,1,1])
  assert.equal(e.beginScheduledReviews([...days,days[0]]),null)
  assert.equal(reads,2)
  assert.equal(writes,1)
  assert.deepEqual(readFileSync(e.store.path),before)
  e.setSourceGuard(id=>id===days[1])
  const work=e.beginScheduledReviews(days)
  assert.ok(work.ticket)
  assert.equal(work.day,days[1])
  assert.equal(read().digest.waitReason,null)
  assert.equal(e.beginScheduledReviews(days),null)
  assert.equal(read().digest.waitReason,null)
  assert.equal(e.store.read().requests.length,1)
})

test('an earlier snapshot cannot overwrite a concurrent digest change or unpause another writer',t=>{
  const {e,days}=make(t)
  const other=new RebuildEngine({stateRoot:e.store.stateRoot})
  const real=e.store.transactionWithoutRequests.bind(e.store)
  e.store.transactionWithoutRequests=fn=>{
    other.store.transaction(doc=>{doc.digest.waitReason='busy';doc.controls.userPaused=true;return true})
    return real(fn)
  }
  assert.equal(e.beginScheduledReviews(days),null)
  const after=e.store.read()
  assert.equal(after.controls.userPaused,true)
  assert.equal(after.digest.waitReason,'busy')
  assert.equal(after.digest.days.length,0)
  assert.equal(after.requests.length,0)
})

test('closed empty days and mixed wait reasons do not churn the manifest', t=>{
  const {e,days}=make(t)
  e.setSourceGuard(()=>true)
  const a=e.beginReviewDay(days[2])
  e.markDispatched(a.ticket)
  e.abortWork({ticket:a.ticket,failure:'truncated',usage:null})
  e.setSourceGuard(id=>id===days[2])
  const all=['2026-10-01', ...days]
  assert.equal(e.beginScheduledReviews(all),null)
  const before=readFileSync(e.store.path)
  assert.equal(e.beginScheduledReviews(days),null)
  assert.equal(e.store.read().digest.waitReason,'unknown_cost_never_auto_replayed')
  assert.deepEqual(before,readFileSync(e.store.path))
  assert.equal(e.store.read().requests.length,1)
})
