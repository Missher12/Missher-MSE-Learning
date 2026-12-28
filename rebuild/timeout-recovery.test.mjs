import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { RebuildEngine } from './engine.mjs'

for (const sent of [false, true]) {
  test('timeout after restart preserves dispatch state and cost, sent=' + sent, t => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'mse-timeout-'))
    t.after(() => rmSync(stateRoot, { recursive: true, force: true }))
    const open = () => {
      const engine = new RebuildEngine({ stateRoot, now: () => 1797669600000 })
      engine.setRoute({ provider: 'offline', model: 'fixture' })
      return engine
    }
    const engine = open()
    assert.ok(engine.recordCorrection({ text: '迁移失败先看日志再改脚本', sessionId: 's1', turnId: 'a1' }).ok)
    const { ticket } = engine.beginReviewDay()
    assert.ok(ticket)
    if (sent) assert.ok(engine.markDispatched(ticket).ok)
    assert.equal(open().abandonStale(0).released, 0)
    assert.equal(open().abandonStale(-1).released, 1)
    const reader = open()
    const row = reader.store.read().requests.find(r => r.ticket === ticket)
    assert.ok(row.settled)
    assert.equal(reader.abandonStale(-1).released, 0)
    if (sent) {
      assert.equal(row.terminal, 'stale_unknown_cost')
      assert.equal(row.usage, null)
      assert.equal(reader.allowRetry(ticket).code, 'unknown_cost_never_replayed')
      assert.equal(reader.beginReviewDay().reason, 'unknown_cost_never_auto_replayed')
    } else {
      assert.equal(row.terminal, 'stale_unsent')
      assert.deepEqual(row.usage, { input: 0, output: 0, cached: 0, cacheWrite: 0,
        reasoning: 0, total: 0, known: true })
      assert.ok(reader.allowRetry(ticket).ok)
      const second = reader.beginReviewDay()
      assert.ok(second.ticket)
      assert.notEqual(second.ticket, ticket)
      assert.equal(reader.abandonStale(-1).released, 1)
    }
  })
}

test('settled work stays byte-identical across duplicate completion after restart', t => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'mse-settled-'))
  t.after(() => rmSync(stateRoot, { recursive: true, force: true }))
  const open = () => {
    const engine = new RebuildEngine({ stateRoot, now: () => 1797669600000 })
    engine.setRoute({ provider: 'offline', model: 'fixture' })
    return engine
  }
  const e = open()
  assert.ok(e.recordCorrection({ text: '按单据的货币精度汇总订单', sessionId: 's1', turnId: 't1' }).ok)
  const {ticket} = e.beginReviewDay()
  assert.ok(e.markDispatched(ticket).ok)
  const result = {schema: 'mse-daily-digest-v1', summary: '记录单据小数位', actions: []}
  assert.ok(e.finishWork({ticket, result, usage: {total: 10}}).ok)
  const original = readFileSync(e.store.path)
  const reopened = open()
  assert.deepEqual(reopened.finishWork({ticket, result: null}), {ok: true, duplicate: true})
  assert.deepEqual(readFileSync(e.store.path), original)
  assert.equal(reopened.store.read().requests.find(r => r.ticket === ticket).usage.total, 10)
})
