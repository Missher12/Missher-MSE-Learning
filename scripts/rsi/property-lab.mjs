/**
 * Stand-alone, synthetic property runner. No paths, expressions, external fixtures
 * or evaluator callbacks are accepted. Run in its own process for rename injection.
 */
import assert from 'node:assert/strict'
import fs, { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { RebuildEngine, structuredWorkOrderBoundary } from '../../rebuild/engine.mjs'
import { MemoryStore, ROLLBACK } from '../../rebuild/memory.mjs'
import { pathInside } from '../../rebuild/paths.mjs'
import { selectRecall } from '../../rebuild/recall.mjs'

// The three historical regressions define generator dimensions, not outcomes.
// IDs enumerate a fixed cross-product, independent of selection order or timing.
const methods = ['transactionRecall', 'transaction', 'transactionWithoutRequests']
const stops = ['rollback', 'throw', 'decline', 'rename', 'async']
const fields = ['batch', 'nested_object', 'nested_array']
const topics = ['turbine glacier', 'ceramic pigment', 'marigold trellis', 'saffron orchestra']
const size = methods.length * stops.length * fields.length
const integer = (n, lo, hi) => assert.ok(Number.isSafeInteger(n) && n >= lo && n <= hi, 'invalid lab parameters')

function generate(seed, id) {
  integer(seed, 0, 0xffffffff)
  integer(id, 0, size - 1)
  let state = (seed ^ Math.imul(id + 1, 0x9e3779b1)) >>> 0
  const draw = n => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor(state * n / 2 ** 32)
  }
  const pool = [...topics]
  const pick = () => pool.splice(draw(pool.length), 1)[0]
  return { seed, id, method: methods[id % methods.length],
    stop: stops[Math.floor(id / methods.length) % stops.length],
    field: fields[Math.floor(id / (methods.length * stops.length))],
    old: pick(), next: pick(), control: pick(), filler: draw(251), unc: Boolean(draw(2)), tie: draw(2 ** 32) }
}

function features({ method, stop, field }) {
  return [method, stop, field, method + '/' + stop, method + '/' + field, stop + '/' + field]
}

// Cover untried methods, failures, nested fields and pairings. On a real failure,
// first try a neighbour differing by exactly one factor. Never re-charge an ID.
export function proposeProperties(seed, budget, history = []) {
  integer(budget, 1, size)
  assert.ok(Array.isArray(history) && history.length + budget <= size)
  const pool = new Map(Array.from({ length: size }, (_, id) => [id, generate(seed, id)]))
  const covered = new Set()
  const failures = []
  for (const row of history) {
    const item = pool.get(row.id)
    assert.ok(item && row.seed === seed && typeof row.ok === 'boolean')
    pool.delete(row.id)
    if (!row.ok) failures.push(item)
    else for (const key of features(item)) covered.add(key)
  }
  const plan = []
  while (plan.length < budget) {
    const ranked = [...pool.values()].map(item => {
      const missing = features(item).filter(key => !covered.has(key))
      const near = failures.find(prior => ['method', 'stop', 'field']
        .filter(key => item[key] !== prior[key]).length === 1)
      return { ...item, missing, neighbourOf: near?.id ?? null,
        priority: (near ? 10 : 0) + missing.length }
    }).sort((a, b) => b.priority - a.priority || b.tie - a.tie || a.id - b.id)
    const chosen = ranked[0]
    pool.delete(chosen.id)
    for (const key of features(chosen)) covered.add(key)
    plan.push(chosen)
  }
  return plan
}

function historicalControls(p) {
  const body = 'TASK-' + (100 + p.id) + ' 实施取舍：验收候选版本。' + '补充阶段说明。'.repeat(p.filler)
  const end = '最终消息 WORK_DONE 或 WORK_BLOCKED'
  const text = '以后填写项目配置时一律保留文件原有字段。'
  assert.deepEqual(structuredWorkOrderBoundary(body + end), { start: 0, independentText: '' })
  assert.equal(structuredWorkOrderBoundary(body + '\n> ' + end), null)
  assert.equal(structuredWorkOrderBoundary(body + end + '\n\n另外，' + text).independentText, text)
  const root = p.unc ? '//Server/Share/TeamX' : 'C:/Work/项目😀'
  const encode = path => path.toLowerCase().replaceAll('/', '\\')
  assert.equal(pathInside(encode(root + '/sub/配置.json'), [root]), true)
  assert.equal(pathInside(encode(root + '-sibling/sub/配置.json'), [root]), false)
  assert.equal(pathInside(encode(root + '/../配置.json'), [root]), false)
}

function injectRename(writer, run) {
  const original = fs.renameSync
  try {
    fs.renameSync = (from, to) => {
      if (to === writer.path) throw Object.assign(new Error('synthetic manifest failure'), { code: 'EIO' })
      return original(from, to)
    }
    syncBuiltinESMExports()
    assert.throws(run, { code: 'EIO' })
  } finally {
    fs.renameSync = original
    syncBuiltinESMExports()
  }
  assert.equal(writer.lastCommitDurability, 'not_committed')
}

function update(entry, probe, value) {
  entry.instruction = probe.next
  const meta = entry.importedFrom
  if (probe.field === 'batch') meta.batch = value
  if (probe.field === 'nested_object') meta.history.child.marker = value
  if (probe.field === 'nested_array') meta.history.rows[0].marker = value
}

export async function replayProperty(seed, id) {
  const p = generate(seed, id)
  const started = performance.now()
  const root = mkdtempSync(join(tmpdir(), 'mse-property-lab-'))
  const result = { ...p, ok: false, reads: 0, stages: [], counterexample: null }
  let stage = 'historical_controls'
  try {
    historicalControls(p)
    result.stages.push(stage)
    stage = 'fixture'
    const engine = new RebuildEngine({ stateRoot: root })
    const writer = engine.store
    const open = () => new MemoryStore({ stateRoot: root })
    const observer = open()
    const recorded = engine.recordCorrection({ text: '归档 JSON 配置时保留原始字段顺序',
      sessionId: 'lab', turnId: '1' })
    assert.equal(recorded.ok, true)
    writer.transaction(doc => {
      const first = doc.entries[0]
      Object.assign(first, { instruction: p.old, applicability: '', exclusions: '',
        importedFrom: { sourceDigest: 'a'.repeat(64), batch: 'original',
          history: { child: { marker: 'original' }, rows: [{ marker: 'original' }] } } })
      doc.entries.push({ ...structuredClone(first), id: 'mem_' + 'e'.repeat(24), instruction: p.control })
    })
    const held = observer.read()
    const heldIndex = observer.readRecallView(p.old)
    const saved = structuredClone(held.entries)
    const subject = saved.find(row => row.instruction === p.old)
    const before = readFileSync(writer.path)
    const check = (reader, expected) => {
      assert.deepEqual(reader.read().entries, expected)
      for (const prompt of [p.old, p.next, p.control]) {
        const rows = reader.readRecallView(prompt).entries
        const matches = expected.filter(row => row.instruction === prompt)
        assert.deepEqual(rows, matches)
        const selected = selectRecall(rows, { prompt, scope: subject.originScope, environment: subject.originEnvironment })
        assert.deepEqual(selected.offered.map(row => row.id), matches.map(row => row.id))
        result.reads++
      }
    }
    const verify = (label, after = null) => {
      stage = label + '/manifest'
      if (after) assert.notDeepEqual(readFileSync(writer.path), before)
      else assert.deepEqual(readFileSync(writer.path), before)
      stage = label + '/held'
      assert.deepEqual(held.entries, saved)
      assert.deepEqual(heldIndex.entries, [subject])
      stage = label + '/warm'
      check(observer, after ?? saved)
      stage = label + '/new'
      check(open(), after ?? saved)
      result.stages.push(label)
    }
    verify('before')
    const run = fn => p.method === 'transactionRecall' ? writer.transactionRecall(p.old, fn) : writer[p.method](fn)
    const change = (doc, value) => {
      assert.equal(doc.entries.length, p.method === 'transactionRecall' ? 1 : 2)
      const entry = doc.entries.find(row => row.id === subject.id)
      update(entry, p, value)
      return entry
    }
    let pending
    const attempt = () => run(doc => {
      const entry = change(doc, 'withdrawn')
      verify('inside')
      stage = 'abort/' + p.stop
      if (p.stop === 'rollback') return ROLLBACK
      if (p.stop === 'throw') throw Object.assign(new Error('synthetic throw'), { code: 'LAB_THROW' })
      if (p.stop === 'decline') doc.controls.userPaused = 'invalid'
      if (p.stop === 'async') {
        pending = Promise.resolve().then(() => update(entry, p, 'later'))
        return pending
      }
    })
    stage = 'attempt'
    if (p.stop === 'rename') injectRename(writer, attempt)
    else if (p.stop === 'rollback') assert.deepEqual(attempt(), { ok: false, rolledBack: true })
    else assert.throws(attempt, { code: { throw: 'LAB_THROW', decline: 'invalid_memory', async: 'transaction_async' }[p.stop] })
    assert.ok(result.stages.includes('inside'))
    verify('aborted')
    if (pending) {
      await pending
      verify('late')
    }
    stage = 'healthy_commit'
    const expected = structuredClone(saved)
    update(expected.find(row => row.id === subject.id), p, 'committed')
    run(doc => { change(doc, 'committed') })
    assert.equal(writer.lastCommitDurability, 'confirmed')
    verify('committed', expected)
    result.ok = true
  } catch (error) {
    result.counterexample = { stage, code: error.code ?? error.name, operator: error.operator ?? null,
      message: String(error.message).replaceAll(root, '<temp>').slice(0, 700),
      replay: 'node scripts/rsi/property-lab.mjs --case ' + seed + ' ' + id }
  } finally {
    rmSync(root, { recursive: true, force: true })
    result.elapsedMs = Math.round((performance.now() - started) * 1000) / 1000
  }
  return result
}

export async function runPropertyLab(options = {}) {
  assert.ok(Object.keys(options).every(key => ['seed', 'budget', 'rounds'].includes(key)))
  const { seed = 20261212, budget = 8, rounds = 2 } = options
  integer(budget, 1, size)
  integer(rounds, 1, Math.floor(size / budget))
  const history = []
  const batches = []
  for (let i = 0; i < rounds; i++) {
    const plan = proposeProperties(seed, budget, history)
    const results = []
    for (const item of plan) results.push(await replayProperty(seed, item.id))
    history.push(...results)
    const covered = new Set(history.filter(row => row.ok).flatMap(features))
    batches.push({ round: i + 1, plan, results, covered: [...covered].sort(),
      elapsedMs: Math.round(results.reduce((n, row) => n + row.elapsedMs, 0) * 1000) / 1000 })
  }
  return { seed, budget, rounds, batches, executed: history.length,
    failed: history.filter(row => !row.ok).length }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const single = args[0] === '--case'
  if (single) args.shift()
  assert.ok((single ? args.length === 2 : args.length <= 3) && args.every(arg => /^\d{1,10}$/u.test(arg)))
  const [seed, budget, rounds] = args.map(Number)
  const result = single ? await replayProperty(seed, budget) : await runPropertyLab({ seed, budget, rounds })
  console.log(JSON.stringify(result, null, 2))
  if (single ? !result.ok : result.failed > 0) process.exitCode = 1
}
