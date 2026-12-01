import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { projectTidySelection } from './idle-tidy.mjs'
import { selectRecall } from './recall.mjs'
import { RebuildEngine } from './engine.mjs'
import { localDayKey } from './time.mjs'
import { RECALL_INJECTION_PREFIX, estimateRecallTokens, resolveRecallBudget } from './recall-budget.mjs'

const now = new Date(2026, 5, 2, 23, 10).getTime()
const prompt = '检查 JSON 文件字段'
const key = index => 'mem_' + index.toString(16).padStart(24, '0')

function fixture(t, count = 2) {
  const root = mkdtempSync(join(tmpdir(), 'mse-idle-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const engine = new RebuildEngine({ stateRoot: root, now: () => now })
  const sources = new Set(['source', 'current'])
  engine.setSourceGuard(id => sources.has(id))
  engine.setMaterialGuard(() => true)
  engine.recordCorrection({ text: '检查 JSON 文件字段必须保留原始名称', sessionId: 'source',
    turnId: 'save', applicability: 'JSON 文件字段' })
  engine.store.transaction(doc => {
    const template = doc.entries[0]
    doc.entries = Array.from({ length: count }, (_, index) => ({ ...template, id: key(index) }))
  })
  return { engine, root, sources }
}

function finish(engine, at = now) {
  for (let wake = 0; wake < 300; wake += 1) {
    const result = engine.tidyIdle(at, 23)
    if (result.done) return result
  }
  assert.fail('incremental work did not converge')
}

test('current identical rules fold once after tidying; only visible offers receive credit', t => {
  const { engine } = fixture(t)
  const prepare = turnId => engine.prepare({ sessionId: 'current', turnId, prompt })
  assert.equal(prepare('before').offered.length, 2)
  finish(engine)
  const result = prepare('after')
  assert.equal(result.offered.length, 1)
  assert.equal(result.suppressed.length, 1)
  assert.equal(result.bytes, Buffer.byteLength(result.context))
  assert.deepEqual(engine.store.read().receipts.at(-1).offered, result.offered)
  assert.equal(prepare('after').reason, 'same_turn_dedup')
})

test('opening and mid-turn share exact projection, retain warning order and token/byte accounting', t => {
  const { engine } = fixture(t)
  engine.store.transaction(doc => doc.entries.push({ ...doc.entries[0], id: key(9),
    type: 'lesson', status: 'needs_revision', instruction: '检查 JSON 文件字段的旧方法已失败' }))
  finish(engine)
  for (const budget of [resolveRecallBudget({ maxContextTokens: 512 }), resolveRecallBudget({ maxContextBytes: 700 })]) {
    engine.setRecallBudget(budget)
    const args = { sessionId: 'current', turnId: budget.unit, prompt }
    const opened = engine.prepare({ ...args, strategyEligible: true })
    const mid = engine.prepareMidTurnRecall({ ...args, maxBytes: 700, maxTokens: 512,
      maxMethods: 2, maxGuards: 1, onlyUserRules: false })
    for (const selection of [mid, opened]) {
      assert.deepEqual(selection.offered.map(row => row.mode), ['method', 'guard'])
      assert.equal(selection.suppressed.length, 1)
      assert.equal(selection.reservation.bytes, selection.bytes + Buffer.byteLength('\n' + selection.context.split('\n')[1]))
      if (budget.unit !== 'bytes') assert.ok(selection.reservation.contextTokens > selection.contextTokens)
      assert.equal(selection.context.split('\n').at(-1).includes('风险警示'), true)
      assert.equal(selection.bytes, Buffer.byteLength(selection.context))
      if (budget.unit !== 'bytes') {
        assert.equal(selection.contextTokens, estimateRecallTokens(RECALL_INJECTION_PREFIX + selection.context))
      }
    }
    assert.deepEqual(opened.rsiProbe.offered, opened.offered)
    assert.deepEqual(opened.rsiProbe.baselineOffers, opened.offered)
    const again = engine.prepareMidTurnRecall({ ...args, maxBytes: 700, maxTokens: 512,
      maxMethods: 2, maxGuards: 1, excludeOffers: [...opened.offered, ...opened.suppressed] })
    assert.equal(again.offered.length, 0)
  }
})

test('groups retain distinct conditions, projects, environments, versions, exclusions and negation', t => {
  const { engine } = fixture(t, 9)
  engine.store.transaction(doc => {
    const [, , condition, excluded, negated, scope, environment, version, near] = doc.entries
    condition.applicability = '只在 CSV 文件导出时'
    excluded.exclusions = '只读审计'
    negated.instruction += '，不要保留空值'
    scope.originScope = '3'.repeat(64)
    environment.originEnvironment = '4'.repeat(64)
    version.version = 2
    near.instruction += '。'
  })
  finish(engine)
  const rows = engine.statusView().entries
  const group = rows[0].tidy
  assert.deepEqual(rows.slice(0, 2).map(row => row.tidy.exact), [group.exact, group.exact])
  assert.equal(new Set(rows.map(row => row.tidy.exact)).size, rows.length - 1)
  assert.notEqual(rows[2].tidy.family, group.family)
  assert.equal(rows[2].tidy.textFamily, group.textFamily)
  assert.notEqual(rows[5].tidy.textFamily, group.textFamily)
  assert.notEqual(rows[6].tidy.textFamily, group.textFamily)
  assert.equal(rows[4].tidy.family, group.family)
  assert.notEqual(rows[5].tidy.family, group.family)
  assert.notEqual(rows[6].tidy.family, group.family)
  assert.equal(rows[7].version, 2)
})

test('revocation, stale version, corrupt sidecar and refused material recover the original recall', t => {
  const { engine, root, sources } = fixture(t)
  finish(engine)
  const run = turnId => engine.prepare({ sessionId: 'current', turnId, prompt })
  sources.delete('source')
  assert.equal(run('revoked').offered.length, 2)
  sources.add('source')
  engine.setMaterialGuard(text => !text.includes('必须保留原始名称'))
  assert.equal(run('blocked-material').offered.length, 2)
  engine.setMaterialGuard(() => true)
  const page = readdirSync(root).find(name => /^tidy-v1-[a-f0-9]+\.json$/.test(name))
  writeFileSync(join(root, page), '{corrupt')
  assert.equal(run('corrupt-cache').offered.length, 2)
  finish(engine, now + 24 * 3600_000)
  assert.equal(run('repaired').offered.length, 1)
  engine.store.transaction(doc => { doc.entries[0].version = 2 })
  assert.equal(run('old-stamp').offered.length, 2)
  engine.store.transaction(doc => { doc.entries[0].status = 'retired' })
  assert.equal(run('retired').offered.length, 1)
  assert.equal(run('retired-again').suppressed, undefined)
})

test('bounded cursor survives restart, midnight, pause, repeated wake and a missed local day', t => {
  const { engine, root } = fixture(t, 12)
  const manifestPath = join(root, 'memory-v1.json')
  const checkpoint = join(root, 'tidy-v1-progress.json')
  const original = readFileSync(manifestPath)
  const batch = engine.tidyIdle(now, 23)
  assert.equal(batch.done, false)
  assert.ok(batch.pages >= 1 && batch.pages <= 8)
  assert.deepEqual(readFileSync(manifestPath), original)
  const progress = readFileSync(checkpoint)
  engine.busy = true
  assert.equal(engine.tidyIdle(now, 23).pages, 0)
  engine.busy = false
  engine.pause(true)
  assert.equal(engine.tidyIdle(now, 23).pages, 0)
  assert.deepEqual(readFileSync(checkpoint), progress)
  const restarted = new RebuildEngine({ stateRoot: root })
  restarted.setSourceGuard(() => true)
  restarted.pause(false)
  const midnight = new Date(2026, 5, 3, 0, 10).getTime()
  assert.equal(finish(restarted, midnight).day, localDayKey(now))
  const unchanged = readFileSync(checkpoint)
  assert.equal(restarted.tidyIdle(midnight, 23).pages, 0)
  assert.deepEqual(readFileSync(checkpoint), unchanged)
  const late = new Date(2026, 5, 6, 9).getTime()
  assert.deepEqual(restarted.tidyIdle(late, 23), { done: true, pages: 0, day: '2026-06-05' })
})

test('derived write failure leaves the learning manifest usable and retries after recovery', async t => {
  const { engine, root } = fixture(t)
  const { mkdirSync } = await import('node:fs')
  const blocked = join(root, 'tidy-v1-progress.json')
  mkdirSync(blocked)
  const original = readFileSync(engine.store.path)
  assert.equal(engine.tidyIdle(now, 23).deferred, true)
  assert.deepEqual(readFileSync(engine.store.path), original)
  assert.equal(engine.prepare({ sessionId: 'current', turnId: 'normal', prompt }).offered.length, 2)
  const saved = engine.recordCorrection({ text: '遇到缺失标记时保留原始状态', sessionId: 'source', turnId: 'save2' })
  assert.equal(saved.ok, true)
  rmSync(blocked, { recursive: true })
  finish(engine)
  assert.equal(engine.prepare({ sessionId: 'current', turnId: 'healthy', prompt }).offered.length, 1)
})

test('native host wake waits a complete live idle interval after work and after resuming', async t => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const { apply } = await import('./dsh.mjs')
  const root = mkdtempSync(join(tmpdir(), 'mse-idle-host-'))
  const handlers = new Map()
  const api = apply({
    on(name, callback) { handlers.set(name, callback); return () => {} }, effect() {}, provide() {},
    get() {}, reflect: { provide() {} }, plugin() {}, dshHomePath: name => join(root, name),
    workspaceRegistry: { list: () => [{ path: root, sessionIds: ['s'] }] },
    llm: { stream() { throw new Error('unexpected model call') } },
  }, { wakeIntervalMs: 60_000, dailyHour: 23 })
  t.after(() => { api.dispose(); rmSync(root, { recursive: true, force: true }) })
  api.engine.recordCorrection({ text: '检查 JSON 文件时保留字段名称', sessionId: 's', turnId: 'save' })
  const session = { id: 's', header: { cwd: root }, seq: 0, eventAt() {} }
  const send = (type, turn) => handlers.get('session/event')(session, { type, data: { turn, reason: { kind: 'aborted' } } })
  const checkpoint = join(root, 'mse-learning', 'tidy-v1-progress.json')
  const noWork = () => assert.throws(() => readFileSync(checkpoint), { code: 'ENOENT' })
  send('turn/start', 1)
  t.mock.timers.tick(70_000)
  await api.wake()
  noWork()
  send('turn/end', 1)
  t.mock.timers.tick(59_999)
  await api.wake()
  noWork()
  api.pause(true)
  t.mock.timers.tick(60_000)
  await api.wake()
  noWork()
  api.pause(false)
  await api.wake()
  noWork()
  t.mock.timers.tick(60_000)
  await Promise.all([api.wake(), api.wake()])
  assert.equal(JSON.parse(readFileSync(checkpoint)).day, localDayKey(now))
})

test('history comparison needs actual settled offers, reproducible raw bytes and current admitted editions', t => {
  const { engine, sources } = fixture(t)
  const turn = { sessionId: 'current', turnId: 'saved' }
  engine.recordTurnFacts({ ...turn, taskSummary: prompt })
  const before = engine.prepare({ ...turn, prompt })
  engine.complete({ ...turn, outcome: 'unknown' })
  finish(engine)
  const comparison = () => engine.statusView().recall.find(row => row.bytes === before.bytes)?.tidyComparison
  assert.deepEqual(comparison(), { offers: 2, retained: 1, savedBytes: before.bytes / 2 })
  sources.delete('current')
  assert.equal(comparison(), null)
  sources.add('current')
  engine.store.transaction(doc => { doc.entries[0].version++ })
  assert.equal(comparison(), null)
})


test('a stale protected warning or inconsistent projection keeps the entire original selection', t => {
  const { engine } = fixture(t)
  engine.store.transaction(doc => doc.entries.push({ ...doc.entries[0], id: key(9),
    type: 'lesson', status: 'needs_revision' }))
  finish(engine)
  const doc = engine.store.readRecallView(prompt)
  const baseline = selectRecall(doc.entries, { prompt, now })
  assert.deepEqual(baseline.offered.map(row => row.mode), ['method', 'method', 'guard'])
  const get = engine.store.tidyReader(() => true)
  const stale = structuredClone(baseline)
  stale.offered.at(-1).version++
  assert.equal(projectTidySelection(stale, doc.entries, get, { now }), stale)
  const bad = { ...baseline, bytes: baseline.bytes + 1 }
  assert.equal(projectTidySelection(bad, doc.entries, get, { now }), bad)
})

test('registry snapshot is lazy on ordinary foreground turns and shared by both matched offers', t => {
  const { engine } = fixture(t)
  let snapshots = 0
  const allowed = new Set(['source', 'current'])
  engine.setSourceGuard((id, current = allowed) => current.has(id), null, () => { snapshots++; return allowed })
  finish(engine)
  assert.equal(snapshots, 1)
  snapshots = 0
  const unrelated = engine.prepare({ sessionId: 'current', turnId: 'unrelated', prompt: '香草冰淇淋' })
  assert.equal(unrelated.offered.length, 0)
  assert.equal(snapshots, 0)
  engine.prepare({ sessionId: 'current', turnId: 'matched', prompt })
  assert.equal(snapshots, 1)
  snapshots = 0
  engine.statusView()
  assert.equal(snapshots, 1)
})

test('oversized or null optional progress is rebuilt; unsafe paths defer without touching the source', async t => {
  const { engine, root } = fixture(t)
  const { symlinkSync, mkdirSync } = await import('node:fs')
  const progress = join(root, 'tidy-v1-progress.json')
  const source = readFileSync(engine.store.path)
  for (const malformed of ['null', 'x'.repeat(130 * 1024)]) {
    writeFileSync(progress, malformed)
    assert.ok(finish(engine).pages > 0)
    assert.equal(JSON.parse(readFileSync(progress)).day, localDayKey(now))
    assert.ok(source.equals(readFileSync(engine.store.path)))
  }
  rmSync(progress)
  symlinkSync(engine.store.path, progress)
  assert.equal(engine.tidyIdle(now, 23).deferred, true)
  assert.ok(source.equals(readFileSync(engine.store.path)))
  rmSync(progress)
  mkdirSync(progress)
  assert.equal(engine.tidyIdle(now, 23).deferred, true)
  assert.ok(source.equals(readFileSync(engine.store.path)))
})

test('a previously excluded source or material is reconsidered after restart without opening the UI', t => {
  const { engine, root, sources } = fixture(t, 12)
  sources.delete('source')
  finish(engine)
  const restart = new RebuildEngine({ stateRoot: root })
  restart.setSourceGuard(id => sources.has(id))
  sources.add('source')
  restart.setMaterialGuard(() => false)
  finish(restart, now + 24 * 3600_000)
  restart.setMaterialGuard(() => true)
  finish(restart, now + 48 * 3600_000)
  assert.equal(restart.prepare({ sessionId: 'current', turnId: 'permitted-again', prompt }).offered.length, 1)
  assert.equal(finish(restart, now + 72 * 3600_000).pages, 0)
})

test('old guarded receipts lack the frozen warning text required for a historical text estimate', t => {
  const { engine } = fixture(t)
  engine.store.transaction(doc => doc.entries.push({ ...doc.entries[0], id: key(3), type: 'lesson',
    status: 'needs_revision', recurrences: 1 }))
  const turn = { sessionId: 'current', turnId: 'guarded' }
  engine.recordTurnFacts({ ...turn, taskSummary: prompt })
  assert.equal(engine.prepare({ ...turn, prompt }).offered.at(-1).mode, 'guard')
  engine.complete({ ...turn, outcome: 'unknown' })
  engine.store.transaction(doc => { doc.entries.find(row => row.id === key(3)).recurrences = 2 })
  finish(engine)
  assert.equal(engine.statusView().recall[0].tidyComparison, null)
})
