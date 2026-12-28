import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { RebuildEngine } from './engine.mjs'
import { ROLLBACK, createDoc, validateDoc } from './memory.mjs'
import { withReadTrace, V5_OBJECT_PREFIX } from './storage-v5.mjs'
import { OP, kernel, run, record } from './mse-core.mjs'

const text = '生成 JSON 配置时先校验字段和解析结果，避免不完整写入'
const turn = { sessionId: 'sample', turnId: '1', taskSummary: text }
function seeded(t) {
  const stateRoot = mkdtempSync(join(tmpdir(), 'mse-projection-'))
  t.after(() => rmSync(stateRoot, { recursive: true, force: true }))
  const engine = new RebuildEngine({ stateRoot, now: () => 1_798_000_000_000 })
  engine.recordCorrection({ text, sessionId: 'seed', turnId: '1' })
  engine.recordTurnFacts(turn)
  engine.prepare({ ...turn, prompt: text, projectKey: '/repo/mse' })
  return engine.store
}

test('fact-only drafts preserve entries and fallback settlement owns its rollback copy', t => {
  const store = seeded(t)
  const before = store.read()
  assert.equal(before.entries.length, 1)
  const { turnKey, sessionId } = before.turnFacts[0]
  store.transactionTurnFacts(doc => {
    assert.ok(Object.isFrozen(doc.entries))
    assert.equal(doc.entries.length, 0)
    doc.turnFacts[0].failures++
  }, { turnKey, sessionId, recover: true })
  const after = store.read()
  assert.deepEqual(after.entries, before.entries)
  assert.deepEqual(after.receipts, before.receipts)
  assert.equal(after.turnFacts[0].failures, before.turnFacts[0].failures + 1)
  assert.throws(() => store.transactionTurnFacts(doc => {
    assert.deepEqual(doc.entries, before.entries)
    doc.entries[0].instruction = '撤回以后不能从缓存中读取这句话'
    throw new Error('abort previous settlement')
  }, { turnKey: '0'.repeat(64), sessionId, recover: true }), /abort previous settlement/)
  assert.deepEqual(store.read(), after)
})

test('offered entries and probe facts are detached and scoped to their turn', t => {
  const store = seeded(t)
  const before = store.read()
  const { turnKey, offered } = before.receipts[0]
  assert.equal(offered.length, 1)
  const projection = store.readTurnOffers(turnKey)
  assert.deepEqual(projection.entries.map(row => row.id), offered.map(row => row.id))
  assert.deepEqual(store.readTurnOffers('0'.repeat(64)).entries, [])
  projection.entries[0].instruction = '校验完成以后不能保留临时改动'
  store.readProbeInputs().turnFacts[0].failures++
  assert.deepEqual(store.read(), before)
})

test('instruction bounds match the full Unicode reference even for unpaired surrogates', t => {
  const doc = seeded(t).read()
  const entry = doc.entries[0]
  const accepts = instruction => {
    entry.instruction = instruction
    try { validateDoc(doc); return true }
    catch (e) { assert.equal(e.code, 'invalid_memory'); return false }
  }
  const units = ['x', '中', '🧪', '\udc00', '\ud800', 'a🧪', '🧪\udc00']
  for (const unit of units) {
    for (const n of [0, 1, 3, 4, 6, 7, 8, 9, 14, 15, 16, 119, 120, 121, 159, 160, 161, 239, 240, 241, 480, 481]) {
      const value = unit.repeat(n)
      const count = [...value].length
      assert.equal(accepts(value), count >= 8 && count <= 240 && Buffer.byteLength(value) <= 480)
    }
  }
  entry.extra = true
  assert.equal(accepts(text), false)
  delete entry.extra
  assert.equal(accepts(text), true)
})

test('verified observation owns its snapshots, respects traces and never conceals lost dependencies', t => {
  const store = seeded(t)
  const before = store.read()
  const { turnKey } = before.turnFacts[0]
  const first = store.readDigestInputs()
  const expected = structuredClone(first.turnFacts)
  first.turnFacts[0].taskSummary = 'not durable'
  const probe = store.readProbeInputs()
  assert.deepEqual(probe.turnFacts, expected)
  probe.turnFacts.pop()
  assert.deepEqual(store.readProbeInputs().turnFacts, expected)
  const schedule = store.readScheduleInputs()
  schedule.backlog.push('2000-05-01')
  assert.deepEqual(store.readScheduleInputs().backlog, before.digest.backlog)
  const offer = store.readTurnOffers(turnKey)
  const copy = structuredClone(offer)
  offer.entries[0].instruction = 'never durable'
  offer.turnFacts[0].failures++
  assert.deepEqual(store.readTurnOffers(turnKey), copy)
  const original = readFileSync(store.path)
  const manifest = JSON.parse(original)
  const ref = manifest.coreRefs.controls
  const dependencies = new Map()
  withReadTrace(store.root, dependencies, () => store.readPaused())
  assert.ok(dependencies.has(ref))
  const object = join(dirname(store.path), V5_OBJECT_PREFIX + ref + '.json')
  const data = readFileSync(object)
  const invalid = Buffer.from(data)
  invalid[0] ^= 1
  writeFileSync(object, invalid)
  assert.throws(() => store.assertReadable(), {code:'invalid_memory'})
  assert.throws(() => store.readTurnOffers(turnKey), {code:'invalid_memory'})
  writeFileSync(object, data)
  assert.deepEqual(store.readTurnOffers(turnKey), copy)
  const backup = object + '.copy'
  renameSync(object, backup)
  assert.throws(() => store.readScheduleInputs(), {code:'invalid_memory'})
  symlinkSync(backup, object)
  assert.throws(() => store.readProbeInputs(), {code:'invalid_memory'})
  unlinkSync(object)
  renameSync(backup, object)
  assert.deepEqual(store.readTurnOffers(turnKey), copy)
  store.transactionTurnFacts(draft => {
    draft.controls.userPaused = true
    draft.turnFacts[0].failures++
    return ROLLBACK
  }, { turnKey, sessionId: turn.sessionId, recover: true })
  assert.deepEqual(readFileSync(store.path), original)
  assert.deepEqual(store.readTurnOffers(turnKey), copy)
  assert.deepEqual(store.read(), before)
  const peer = new RebuildEngine({ stateRoot: store.stateRoot }).store
  peer.transaction(draft => { draft.controls.userPaused = true })
  assert.equal(store.readPaused(), true)
  assert.equal(store.readTurnOffers(turnKey).controls.userPaused, true)
})

test('catalogue checks compare every bit, and sorting never grows the foreground heap', () => {
  const make = n => {
    const words = new Uint32Array(n * 5 + 1)
    words[0] = n
    for (let i=0;i<n;i++) {
      words.set([1,2,i+1],1+i*3)
      words.set([7,i],1+n*3+i*2)
    }
    return words
  }
  const capacity = kernel().memory.buffer.byteLength
  const n = 32768, sample = make(n)
  const ok = input => run(OP.catalogueCheck, input)[0]
  assert.equal(ok(sample), 1)
  assert.deepEqual(sample, make(n))
  assert.equal(kernel().memory.buffer.byteLength, capacity)
  const bad = make(n)
  bad[3*n] = 1
  assert.equal(ok(bad), 0)
  const repeated = make(n)
  repeated[5*n] = 0
  assert.equal(ok(repeated), 0)
  assert.equal(ok(sample.subarray(0, sample.length-1)), 0)
  assert.equal(kernel().memory.buffer.byteLength, capacity)
})

test('an indexed catalogue keeps late events, key membership, clock order and its exact public cursor', t => {
  const example = seeded(t).read().entries[0]
  const home = mkdtempSync(join(tmpdir(), 'mse-calendar-proof-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const clock = d => new Date(2026, 3, d, 12).getTime()
  const engine = new RebuildEngine({ stateRoot: home, now: () => clock(5) })
  const id = i => 'mem_'+i.toString(16).padStart(24,'0')
  const summary = (day, throughAt, extra) => ({ day, throughAt, status: 'summarized', summary: 'local', entryIds: [], ...extra })
  const count = 32768
  engine.store.transaction(doc => {
    for (let i=0;i<count;i++) {
      const at = i===0 ? clock(1) : i===1 ? clock(2) : i===2 ? clock(3)+10 : i===3 ? clock(4) : clock(3)
      doc.entries.push({ ...example, id:id(i), instruction:'verify input record sample'+(i%32),
        createdAt:at, updatedAt:at, injected:0, lastInjectedAt:null })
    }
    doc.digest.days = [
      summary('2026-04-01',0,{factKeys:['correction:'+id(0)]}),
      summary('2026-04-02',clock(5),{unprovenKeys:['correction:'+id(0)]}),
      summary('2026-04-03',clock(3),{}),
      summary('2026-04-04',clock(4),{})
    ]
  })
  const initial = JSON.parse(readFileSync(engine.store.path))
  assert.equal(initial.entryCount,count)
  const fresh = new RebuildEngine({ stateRoot: home, now: () => clock(5) })
  assert.equal(fresh.abandonStale().released,0)
  assert.deepEqual(fresh.syncDigest().backlog,['2026-04-02','2026-04-03'])
  const manifest = readFileSync(fresh.store.path)
  assert.deepEqual(fresh.syncDigest().backlog,['2026-04-02','2026-04-03'])
  const cursor = fresh.store.readDigestInputs()
  assert.equal(cursor.entries.length,count)
  assert.equal(cursor.entries[0].id,id(0))
  assert.equal(cursor.entries.at(-1).id,id(count-1))
  assert.deepEqual(readFileSync(fresh.store.path),manifest)
  const updated = JSON.parse(manifest)
  for(const key of ['entryRoots','entryCount','nextEntrySequence','recallRoots','hotState']) {
    assert.deepEqual(updated[key],initial[key])
  }
})

// The scalar path is allowed for exact, plain layouts only. Pin the actual
// column order separately from Rust's table so a spelling change is visible.
function examples() {
  const id = '3'.repeat(64), turnKey = '4'.repeat(64)
  const offered = [{ id: 'mem_'+'f'.repeat(24), version: -1, mode: 'method' }]
  const fact = { id, turnKey, sessionId: null, day: '2026-12-01', at: 1,
    taskSummary: '测量', outcome: 'unknown', evidenceBrief: '', evidenceHash: null,
    failures: 0, cancellations: 0, diagnostic: null, settledAt: 1 }
  const receipt = { id, turnKey, at: 1, bytes: 256, offered, settled: true, outcome: 'unknown',
    evidenceHash: null, source: null, budgetUnit: 'dsh-memory-estimated-tokens-v1',
    budgetLimit: 512, contextTokens: 128 }
  return { fact, receipt }
}

function accepted(table,row) {
  const doc = createDoc()
  doc[table] = [row]
  try { validateDoc(doc); return true }
  catch (e) {
    if(e.code!=='invalid_memory')throw e
    return false
  }
}

test('ordinary ledger projections and complete Rust records agree at boundaries', () => {
  const { fact, receipt } = examples()
  const shape = record(OP.schema,[0])
  assert.deepEqual(Object.keys(fact), shape.factColumns)
  assert.deepEqual(Object.keys(receipt), shape.receiptColumns)
  assert.deepEqual(Object.keys(receipt.offered[0]), shape.offerColumns)
  const values = [null, undefined, '', false, true, -0, -1, 0.1, NaN, Infinity, -Infinity,
    -(2**53), Number.MAX_SAFE_INTEGER, 2**53, 'verified', 'method', 'guard', 'verified ',
    'a'.repeat(64), 'a'.repeat(64)+'\n', '2026-00-01', '\0', '\x1f', '\x7f', '\udfff',
    '🐈'.repeat(100), '🐈'.repeat(100)+'a', 'x'.repeat(512), 'x'.repeat(513), {}, []]
  for (const [table,opcode,row] of [['turnFacts',5,fact], ['receipts',3,receipt]]) {
    assert.ok(accepted(table, row))
    for (const k of [...Object.keys(row), 'future']) {
      for (const value of values) {
        const modified = { ...row, [k]:value }
        assert.equal(accepted(table,modified),record(OP.schema,[opcode,modified]),table+' '+k)
      }
    }
    const flip = Object.fromEntries(Object.entries(row).reverse())
    assert.ok(accepted(table, flip))
    Object.defineProperty(flip,'id',{enumerable:false})
    assert.equal(accepted(table,flip),false)
  }
  for (const k of ['id','version','mode','other']) {
    for (const value of values) {
      const item = { ...receipt.offered[0], [k]:value }
      const r = { ...receipt, offered:[item] }
      assert.equal(accepted('receipts',r),record(OP.schema,[3,r]),k)
    }
  }
})

test('validation does not trust a second visit, a getter or an inherited column', () => {
  const { fact, receipt } = examples()
  for (const table of ['turnFacts','receipts']) {
    const row = table === 'receipts' ? receipt : fact
    assert.ok(accepted(table,row))
    row.id = 'a'
    assert.equal(accepted(table,row), false)
    let n=0
    Object.defineProperty(row,'id',{enumerable:true,get(){
      n++
      assert.ok(accepted('turnFacts', examples().fact))
      return n===1 ? '2'.repeat(64) : 'tampered'
    }})
    assert.equal(accepted(table,row),true)
    assert.equal(n,1)
    assert.equal(accepted(table,row),false)
    assert.equal(n,2)
    assert.equal(accepted(table,Object.create(row)),false)
  }
  const a = examples().receipt
  const item=a.offered[0]
  let calls=0
  a.offered = new Proxy([item],{get(target,key,receiver){
    if(key==='0')calls++
    return Reflect.get(target,key,receiver)
  }})
  assert.ok(accepted('receipts',a))
  assert.equal(calls,1)
  item.mode = null
  assert.equal(accepted('receipts',a),false)
  assert.equal(calls,2)
  assert.equal(accepted('receipts',{ ...a, offered:Array(1) }),false)
  assert.throws(() => accepted('receipts',{ ...a, get offered(){throw new Error('cannot read')} }),/cannot read/)
})

test('complete wire path keeps legacy and nested extensions intact', () => {
  const { fact, receipt } = examples()
  delete fact.settledAt
  fact.diagnostic = { text:'a', hash:'f'.repeat(64), seq:0, at:1 }
  assert.ok(accepted('turnFacts',fact))
  fact.diagnostic.seq = -1
  assert.equal(accepted('turnFacts',fact),false)
  delete receipt.budgetUnit
  delete receipt.budgetLimit
  delete receipt.contextTokens
  delete receipt.offered[0].mode
  receipt.source = { routeId: '0'.repeat(64) }
  assert.ok(accepted('receipts',receipt))
  receipt.bytes=1537
  assert.equal(accepted('receipts',receipt),false)
  receipt.budgetUnit = 'bytes'
  receipt.bytes=receipt.budgetLimit=767
  assert.ok(accepted('receipts',receipt))
  receipt.methodFeedback=[{entryId:receipt.offered[0].id, version:1, kind:'check_pass', checkId:null, at:1}]
  assert.ok(accepted('receipts',receipt))
  receipt.methodFeedback.push({...receipt.methodFeedback[0]})
  assert.equal(accepted('receipts',receipt),false)
})
