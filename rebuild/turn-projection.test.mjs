import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { RebuildEngine } from './engine.mjs'
import { validateDoc } from './memory.mjs'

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
