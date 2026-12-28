import test from 'node:test'
import { Session } from 'node:inspector/promises'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RebuildEngine } from './engine.mjs'
import { readV6RecallCandidates } from './storage-v6.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')

test('readRecallView applies real archived-version extra IDs in one candidate load', async t => {
  const root = mkdtempSync(join(tmpdir(), 'mse-recall-candidate-passes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const engine = new RebuildEngine({ stateRoot: root })
  engine.recordCorrection({ text: '共享检索 zebra11 alpha21 保存配置前核对字段',
    sessionId: 'candidate-passes', turnId: '1' })
  engine.recordCorrection({ text: '共享检索 zebra11 beta22 保存配置后核对字段',
    sessionId: 'candidate-passes', turnId: '2' })
  engine.recordCorrection({ text: 'quasar37 unrelated maintenance cache path',
    sessionId: 'candidate-passes', turnId: '3' })
  const seeded = engine.store.read().entries
  const extra = seeded.find(row => row.instruction.includes('quasar37'))
  engine.store.transaction(doc => {
    const current = doc.entries.find(row => row.id === extra.id)
    current.version = 2
    current.parentVersion = 1
    doc.methodHistory.push({ entryId: extra.id, version: 1, instruction: extra.instruction,
      applicability: extra.applicability, exclusions: extra.exclusions, visibility: extra.visibility,
      lesson: null, originScope: extra.originScope, originEnvironment: extra.originEnvironment,
      originSession: extra.originSession, stats: null, status: 'legacy_partial',
      reason: 'legacy_superseded_partial', archivedAt: 1, evidenceHash: null })
    return true
  })
  const manifest = JSON.parse(readFileSync(engine.store.path, 'utf8'))
  const prompt = '共享检索 zebra11'
  const expected = readV6RecallCandidates(root, manifest, prompt, { extraIds: [extra.id] })
  assert.deepEqual(expected.map(row => row.id), [seeded[0].id, seeded[1].id, extra.id])

  // Count real lookups independently of whether the storage reader uses
  // structuredClone, field copying, or the indexed WASM decoder.
  const profiler = new Session()
  profiler.connect()
  let view, coverage
  try {
    await profiler.post('Profiler.enable')
    await profiler.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true })
    view = engine.store.readRecallView(prompt, [extra.id])
    coverage = (await profiler.post('Profiler.takePreciseCoverage')).result
    await profiler.post('Profiler.stopPreciseCoverage')
  } finally { profiler.disconnect() }

  // The build links the same implementations into launch.mjs. Count
  // both owning URLs so a duplicate modular load would also fail.
  const calls = (file, name) => coverage.filter(row =>
    row.url === new URL('./'+file,import.meta.url).href ||
    row.url === new URL('./launch.mjs',import.meta.url).href)
    .flatMap(row => row.functions).filter(fn => fn.functionName === name)
    .reduce((n, fn) => n + fn.ranges[0].count, 0)
  assert.equal(calls('storage-v6.mjs', 'readV6RecallCandidates'), 1)
  assert.equal(calls('storage-v6.mjs', 'lookupCollectionMany'), 1)
  // One candidate-boundary check per requested row, plus one final document validation.
  assert.equal(calls('memory.mjs', 'validateRecallCandidate'), expected.length)
  assert.equal(calls('memory.mjs', 'entryValid'), 2 * expected.length)
  assert.deepEqual(view.entries, expected, 'recall order and the archived-version entry stay exact')
  for (const row of view.entries) row.instruction = 'mutated outside the store'
  assert.deepEqual(engine.store.readRecallView(prompt, [extra.id]).entries, expected,
    'each returned entry is independently owned')
})
