import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import { proposeProperties, replayProperty, runPropertyLab } from './property-lab.mjs'

const seed = 20261212

test('reproducible equal budgets cover gaps and change when a counterexample arrives', () => {
  const first = proposeProperties(seed, 5)
  const passed = first.map(({ seed, id }) => ({ seed, id, ok: true }))
  const second = proposeProperties(seed, 5, passed)
  assert.deepEqual(second, proposeProperties(seed, 5, passed))
  assert.equal(new Set([...first, ...second].map(row => row.id)).size, 10)
  assert.ok(second.every(row => row.missing.length > 0))
  const failed = passed.map((row, i) => ({ ...row, ok: i !== 0 }))
  const focused = proposeProperties(seed, 5, failed)
  assert.equal(focused[0].neighbourOf, failed[0].id)
  assert.notDeepEqual(focused.map(row => row.id), second.map(row => row.id))
  assert.equal(['method', 'stop', 'field'].filter(key => first[0][key] !== focused[0][key]).length, 1)
  const matrix = proposeProperties(seed, 45)
  assert.equal(new Set(matrix.map(row => [row.method, row.stop, row.field].join('/'))).size, 45)
})

test('isolated libraries exercise abort, retrieval, held readers and healthy commit across rounds', async () => {
  const result = await runPropertyLab({ seed, budget: 2, rounds: 2 })
  assert.equal(result.executed, 4)
  const rows = result.batches.flatMap(batch => batch.results)
  assert.equal(result.failed, 0, JSON.stringify(rows.filter(row => !row.ok)))
  assert.ok(rows.some(row => row.method === 'transactionRecall'))
  assert.ok(rows.some(row => row.method === 'transaction'))
  assert.ok(rows.some(row => row.stages.includes('late')))
  for (const row of rows) {
    assert.equal(row.reads, row.stages.includes('late') ? 30 : 24)
    assert.ok(row.stages.includes('inside') && row.stages.includes('aborted'))
    assert.ok(row.stages.includes('committed') && row.elapsedMs > 0)
  }
})

test('single-probe replay restores rename hook and rejects path or budget overrides', async () => {
  const rename = fs.renameSync
  const row = await replayProperty(seed, 39)
  assert.equal(fs.renameSync, rename)
  assert.equal(row.stop, 'rename')
  assert.equal(row.method, 'transactionRecall')
  assert.equal(row.ok, true, JSON.stringify(row.counterexample))
  await assert.rejects(runPropertyLab({ stateRoot: '/must-not-open' }))
  await assert.rejects(runPropertyLab({ seed, rounds: 7, budget: 8 }))
  await assert.rejects(replayProperty(seed, 45))
  assert.throws(() => proposeProperties(seed, 1, [{ seed: seed - 1, id: 0, ok: true }]))
})
