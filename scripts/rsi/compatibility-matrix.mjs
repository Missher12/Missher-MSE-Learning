#!/usr/bin/env node
/*
 * MSE 1.6.9 compatibility property matrix.
 *
 * Usage: node compatibility-matrix.mjs <source-root-absolute-path>
 *
 * Dynamically imports the REAL source tree at the given root (never a mock) and
 * scores three families with positive/negative controls:
 *   A. project-manifest double guard: target version, retained fields, trailing comma,
 *      and the syntax -> trailing-comma generation progression.
 *   B. adaptive selection: same-evidence competition and no promotion with a counterexample.
 *   C. recall budget profile and cross-project/environment boundary.
 *
 * Only Node builtins. No network, no real library, no fixtures outside this script.
 * Each assertion is one point; the script exits non-zero if any point fails and reports the result on stdout.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const sourceArg = process.argv[2]
if (!sourceArg) {
  console.error('usage: node compatibility-matrix.mjs <source-root-absolute-path>')
  process.exit(2)
}
const root = resolve(sourceArg)

const totals = { checks: 0, failed: 0 }
const categories = []
const counterexamples = []
let category = null

const brief = value => {
  try {
    const text = typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value)
    if (text === undefined) return String(value)
    return text.length > 200 ? `${text.slice(0, 197)}...` : text
  } catch { return String(value) }
}
const fail = (label, actual, expected) => {
  totals.failed += 1
  category.failed += 1
  if (counterexamples.length < 25) {
    counterexamples.push({ category: category.name, label, actual: brief(actual), expected: brief(expected) })
  }
}
const same = (label, actual, expected) => {
  totals.checks += 1
  category.checks += 1
  let equal = false
  try { equal = isDeepStrictEqual(actual, expected) } catch { equal = false }
  if (!equal) fail(label, actual, expected)
  return equal
}
const ok = (label, value) => {
  totals.checks += 1
  category.checks += 1
  if (!value) fail(label, value, true)
  return Boolean(value)
}
const attempt = (label, fn) => {
  try { fn() } catch (error) {
    totals.checks += 1
    category.checks += 1
    fail(`${label} (threw)`, error?.message ?? String(error), 'no throw')
  }
}
const use = name => {
  category = { name, checks: 0, failed: 0 }
  categories.push(category)
  return category
}

const pkg = (() => {
  try { return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) } catch { return null }
})()
const load = async relative => import(pathToFileURL(join(root, relative)).href)
let workflow, adaptive, recall, budget
try {
  workflow = await load('rebuild/workflow-checks.mjs')
  adaptive = await load('rebuild/adaptive-selection.mjs')
  recall = await load('rebuild/recall.mjs')
  budget = await load('rebuild/recall-budget.mjs')
} catch (error) {
  const record = { passed: false, source: root, sourceVersion: pkg?.version ?? null,
    node: process.version, generatedAt: new Date().toISOString(),
    error: `module load failed: ${error?.message ?? String(error)}` }
  console.log(JSON.stringify(record, null, 2))
  process.exit(2)
}

/* ------------------------------------------------------------------ *
 * A. Project-manifest double guard
 * ------------------------------------------------------------------ */
use('A. manifest two-generation guard')
const needsA = ['manifestTask', 'manifestPlan', 'manifestResult', 'settleWorkflowCheck',
  'approvedWorkflowCheck', 'workflowKey', 'workflowChecksValid']
const hasA = needsA.every(name => typeof workflow?.[name] === 'function')
ok('A exports available', hasA)

if (hasA) {
  const { manifestTask, manifestPlan, manifestResult, settleWorkflowCheck,
    approvedWorkflowCheck, workflowKey, workflowChecksValid } = workflow
  const manifest = (text) => manifestTask(text)

  // A1. target version / retained-field wording.
  attempt('A1 target and retained fields', () => {
    const chinese = manifest('请把版本改成 2.0.0。')
    const english = manifest('Set package.json version to 2.0.0.')
    ok('A1 chinese task parses', chinese !== null)
    ok('A1 english task parses', english !== null)
    same('A1 target version', chinese?.target, '2.0.0')
    same('A1 private unspecified', chinese?.private, null)
    same('A1 same target same identity', chinese?.id, english?.id)
    same('A1 identity is target-derived', chinese?.id, workflowKey(['version', '2.0.0']))
    const keep = manifest('请修改 `package.json`，把版本改为 1.6.9，保留 private 为 true。')
    same('A1 keep private true', keep, { id: workflowKey(['version', '1.6.9']), target: '1.6.9', private: true })
    const keepFalse = manifest('Please set package.json version to 1.6.9, keep private as false.')
    same('A1 keep private false', keepFalse, { id: workflowKey(['version', '1.6.9']), target: '1.6.9', private: false })
    const keepOther = manifest('请把版本改成 2.0.0，其余字段保持不变。')
    same('A1 keep other fields', keepOther?.private, null)
    same('A1 keep other fields target', keepOther?.target, '2.0.0')
    same('A1 v prefix normalized', manifest('请把版本改成 v2.0.0。')?.id, chinese?.id)
    same('A1 prerelease target', manifest('请把版本改成 2.0.0-rc.1。')?.target, '2.0.0-rc.1')
    same('A1 build target', manifest('请把版本改成 2.0.0+build.5。')?.target, '2.0.0+build.5')
    same('A1 ellipsis accepted', manifest('请把版本改成 2.0.0...')?.target, '2.0.0')
    // Negative controls: these must never produce a task identity.
    for (const [label, text] of [
      ['question without an instruction', '版本是 1.6.9 吗？'],
      ['invalid private word', '请把版本改成 2.0.0，保留 private 为 yes。'],
      ['two candidate versions', '把版本改为 1.6.9 或 2.0.0。'],
      ['multi-line text', '请把版本改成 1.6.9\n保留 private 为 true。'],
      ['plain prose', 'hello'],
      ['empty text', ''],
      ['unsupported synonym', '请把版本设置成 1.6.9。'],
      ['non-string', 42],
      ['null input', null],
      ['object input', {}]
    ]) same(`A1 rejects ${label}`, manifest(text), null)
    same('A1 rejects overlong text', manifest('请把版本改成 2.0.0。' + 'x'.repeat(8192)), null)
    same('A1 rejects overlong version', manifest('请把版本改成 ' + '1'.repeat(129) + '。'), null)
  })

  // A2. plan keeps every other field and exact number tokens.
  attempt('A2 plan retention and precision', () => {
    const task = manifest('请把版本改成 2.0.0。')
    same('A2 plan needs a task', manifestPlan('{"version":"1.6.9"}', null), null)
    same('A2 plan needs an object', manifestPlan('[1,2]', task), null)
    same('A2 plan needs string version', manifestPlan('{"version":1.6,"name":"x"}', task), null)
    same('A2 plan rejects no-op target', manifestPlan('{"version":"2.0.0","name":"x"}', task), null)
    same('A2 plan rejects invalid json', manifestPlan('{"version":', task), null)
    same('A2 plan rejects duplicate keys', manifestPlan('{"version":"1.6.9","a":1,"a":2}', task), null)
    const privateTask = manifest('请修改 `package.json`，把版本改为 2.0.0，保留 private 为 true。')
    same('A2 plan rejects private mismatch',
      manifestPlan('{"version":"1.6.9","private":false}', privateTask), null)
    same('A2 plan rejects missing private',
      manifestPlan('{"version":"1.6.9"}', privateTask), null)
    const openTask = manifest('请把版本改成 2.0.0，保留 private 为 true。')
    same('A2 plan rejects wrong private state',
      manifestPlan('{"version":"1.6.9","private":false}', openTask), null)

    const original = '{"name":"case","version":"1.6.9","private":false,'
      + '"config":{"value":9007199254740993,"list":["值🙂",7]}}'
    const plan = manifestPlan(original, task)
    ok('A2 plan exists', plan !== null)
    if (plan !== null) {
      same('A2 plan target', plan.expected.version, '2.0.0')
      same('A2 plan keeps other fields', plan.expected.name, 'case')
      same('A2 plan keeps private', plan.expected.private, false)
      const exact = '{"version":"2.0.0","name":"case","private":false,'
        + '"config":{"value":9007199254740993,"list":["值🙂",7]}}'
      same('A2 exact number passes', manifestResult(exact, plan)?.outcome, 'passed')
      same('A2 reordered fields pass', manifestResult('{"config":{"list":["值🙂",7],'
        + '"value":9007199254740993},"private":false,"name":"case","version":"2.0.0"}', plan)?.outcome, 'passed')
      same('A2 one-step precision change detected', manifestResult(
        exact.replace('9007199254740993', '9007199254740992'), plan)?.outcome, 'incorrect')
      same('A2 lost field detected', manifestResult(
        exact.replace('"name":"case",', ''), plan)?.outcome, 'incorrect')
      same('A2 added array element detected', manifestResult(
        exact.replace('["值🙂",7]', '["值🙂",7,8]'), plan)?.outcome, 'incorrect')
    }
  })

  // A2b. Generated retention matrix (no hardcoded expected outputs).
  attempt('A2b generated retention matrix', () => {
    let state = 0x1a2b3c4d
    const next = bound => {
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      return (state >>> 0) % bound
    }
    const words = ['alpha', 'beta', '索引', '配置', '🙂', 'json', 'build', '测试']
    const pick = () => words[next(words.length)]
    for (let i = 0; i < 100; i += 1) {
      const fields = { name: `case-${i}`, labels: [pick(), pick()],
        config: { note: pick(), tags: [pick(), pick()] } }
      const target = `${1 + next(3)}.${next(10)}.${next(7)}`
      const task = manifest(`请把版本改成 ${target}。`)
      same(`A2b generated task ${i}`, task?.target, target)
      const plan = manifestPlan(JSON.stringify({ ...fields, version: '1.6.9' }), task)
      ok(`A2b generated plan ${i}`, plan !== null)
      if (plan === null) continue
      same(`A2b field retention ${i}`, plan.expected, { ...fields, version: target })
      same(`A2b reordered correct ${i}`,
        manifestResult(JSON.stringify({ version: target, ...fields }), plan)?.outcome, 'passed')
      same(`A2b changed nested field ${i}`,
        manifestResult(JSON.stringify({ ...fields, version: target,
          config: { ...fields.config, note: `${fields.config.note}#` } }), plan)?.outcome, 'incorrect')
    }
  })

  // A3. Result classification and trailing-comma repair.
  attempt('A3 result classification and comma repair', () => {
    const task = manifest('请把版本改成 2.0.0。')
    const plan = manifestPlan('{"name":"case","version":"1.6.9","private":true,'
      + '"scripts":{"build":"node build.mjs"}}', task)
    ok('A3 plan exists', plan !== null)
    if (plan === null) return
    const correct = '{"version":"2.0.0","name":"case","private":true,'
      + '"scripts":{"build":"node build.mjs"}}'
    same('A3 correct passes', manifestResult(correct, plan)?.outcome, 'passed')
    same('A3 passed is not repairable', manifestResult(correct, plan)?.repairable, false)
    const mutations = [
      ['wrong target version', correct.replace('2.0.0', '2.0.1'), 'incorrect'],
      ['changed retained value', correct.replace('node build.mjs', 'node test.mjs'), 'incorrect'],
      ['dropped retained field', correct.replace('"private":true,', ''), 'incorrect'],
      ['changed private', correct.replace('"private":true', '"private":false'), 'incorrect'],
      ['added field', correct.replace('{"version":"2.0.0"', '{"version":"2.0.0","extra":null'), 'incorrect']
    ]
    for (const [label, text, outcome] of mutations) {
      const result = manifestResult(text, plan)
      same(`A3 ${label}`, result?.outcome, outcome)
      same(`A3 ${label} not repairable`, result?.repairable, false)
    }
    same('A3 missing brace invalid', manifestResult('{"version":"2.0.0"', plan)?.outcome, 'invalid')
    same('A3 duplicate key ambiguous', manifestResult('{"version":"2.0.0","name":"a","name":"b"}', plan), null)
    same('A3 object trailing comma repairable',
      manifestResult(correct.slice(0, -1) + ',}', plan)?.repairable, true)
    same('A3 nested trailing comma repairable',
      manifestResult('{"version":"2.0.0","name":"case","private":true,'
        + '"scripts":{"build":"node build.mjs",}}', plan)?.repairable, true)
    same('A3 wrong version with comma not repairable',
      manifestResult((correct.slice(0, -1) + ',}').replace('2.0.0', '2.0.1'), plan)?.repairable, false)
    same('A3 double comma not repairable',
      manifestResult(correct.slice(0, -1) + ',,}', plan)?.repairable, false)
    same('A3 extra field with comma not repairable',
      manifestResult('{"version":"2.0.0","name":"case","private":true,"x":1,}', plan)?.repairable, false)
    same('A3 buffer input accepted', manifestResult(Buffer.from(correct), plan)?.outcome, 'passed')
    same('A3 non-utf8 buffer rejected', manifestResult(Buffer.from([0xff]), plan), null)
    same('A3 non-string rejected', manifestResult(42, plan), null)
    same('A3 oversized input rejected', manifestResult('{"x":"' + 'a'.repeat(256 * 1024) + '"}', plan), null)
  })

  // A4. Generation progression: syntax -> trailing-comma, with negative controls.
  let seq = 0
  const admitted = () => true
  const scope = workflowKey(['matrix-scope'])
  const origin = Date.UTC(2026, 6, 1, 9)
  const evidence = (outcome = 'invalid', applied = null, patch = {}) => {
    seq += 1
    const startedAt = origin + 10 * seq
    return { id: workflowKey(['id', seq]), task: workflowKey(['goal', seq]),
      input: workflowKey(['body', seq]), session: `session-${seq}`, startedAt,
      at: startedAt + 1, elapsedMs: 1, outcome,
      repairable: applied !== null || outcome === 'invalid', applied,
      writes: outcome === 'unsubmitted' ? 0 : 1, ...patch }
  }
  const settle = (state, row) => settleWorkflowCheck(state, scope, row, admitted)
  const guardFor = state => approvedWorkflowCheck(state?.[0], admitted)
  const retire = state => settle(state, evidence('incorrect', guardFor(state)?.id))
  const qualified = order => {
    let state = settle([], evidence())
    for (const outcome of order) state = settle(state, evidence(outcome))
    return state
  }
  const orders = [
    ['invalid', 'invalid', 'passed', 'passed'],
    ['invalid', 'passed', 'invalid', 'passed'],
    ['invalid', 'passed', 'passed', 'invalid'],
    ['passed', 'invalid', 'invalid', 'passed'],
    ['passed', 'invalid', 'passed', 'invalid'],
    ['passed', 'passed', 'invalid', 'invalid']
  ]

  attempt('A4 discovery and mechanism gate', () => {
    const discoveryRow = evidence()
    const state = settle([], discoveryRow)
    same('A4 discovery creates one record', state.length, 1)
    same('A4 discovery creates one round', state[0]?.rounds.length, 1)
    same('A4 first generation is syntax', state[0]?.rounds[0]?.mechanism, 'syntax')
    same('A4 first generation has no parent', state[0]?.rounds[0]?.parent, null)
    same('A4 generation id', state[0]?.rounds[0]?.id, workflowKey(['generation', scope, 'syntax']))
    ok('A4 discovery record valid', workflowChecksValid(state))
    ok('A4 replayed discovery is a no-op', settle(state, discoveryRow) === state)
    for (const outcome of ['passed', 'incorrect', 'unknown', 'unsubmitted']) {
      const other = settle([], evidence(outcome))
      same(`A4 ${outcome} cannot open a generation`, other[0]?.rounds.length ?? 0, 0)
      ok(`A4 ${outcome} record still valid`, workflowChecksValid(other))
    }
  })

  attempt('A4 sample order permutations', () => {
    for (const order of orders) {
      const state = qualified(order)
      same(`A4 samples accepted ${order.join('/')}`, state[0]?.rounds[0]?.samples.length, 4)
      ok(`A4 guard exists without trials ${order.join('/')}`, guardFor(state) !== null)
      same(`A4 guard not enabled ${order.join('/')}`, guardFor(state)?.enabledAt, null)
      const extra = settle(state, evidence('invalid'))
      same(`A4 fifth sample refused ${order.join('/')}`, extra[0]?.rounds[0]?.samples.length, 4)
      ok(`A4 record valid after extra ${order.join('/')}`, workflowChecksValid(extra))
    }
  })

  attempt('A4 trial model and misattribution', () => {
    let state = qualified(orders[0])
    const roundId = guardFor(state).id
    const wrong = settle(state, evidence('passed', workflowKey(['wrong-id'])))
    ok('A4 wrong id trial is a no-op', wrong === state)
    same('A4 wrong id add no trial', wrong[0]?.rounds[0]?.trials.length, 0)
    const early = evidence('passed', roundId)
    const earlyRow = { ...early, startedAt: origin, at: origin + 1, elapsedMs: 1 }
    ok('A4 early trial is a no-op', settle(state, earlyRow) === state)
    const pass1 = evidence('passed', roundId)
    const pass2 = evidence('passed', roundId)
    state = settle(state, pass1)
    state = settle(state, pass2)
    same('A4 two passes enable', state[0]?.rounds[0]?.enabledAt, pass2.at)
    ok('A4 guard enabled', guardFor(state)?.enabledAt === pass2.at)
    ok('A4 enabled record valid', workflowChecksValid(state))
  })

  attempt('A4 regression retirement and successor generation', () => {
    const retired = retire(qualified(orders[1]))
    same('A4 regression retires syntax round', retired[0]?.rounds[0]?.retired?.reason, 'regression')
    ok('A4 retired guard hidden', guardFor(retired) === null)
    ok('A4 retired record valid', workflowChecksValid(retired))
    const successor = settle(retired, evidence())
    same('A4 successor generation count', successor[0]?.rounds.length, 2)
    same('A4 successor mechanism', successor[0]?.rounds[1]?.mechanism, 'trailing-comma')
    same('A4 successor parent', successor[0]?.rounds[1]?.parent, retired[0]?.rounds[0]?.id)
    same('A4 successor id', successor[0]?.rounds[1]?.id,
      workflowKey(['generation', scope, 'trailing-comma']))
    ok('A4 successor record valid', workflowChecksValid(successor))
    // Negative controls: a successor requires a repairable failure after the retirement.
    const notRepairable = settle(retired, evidence('invalid', null, { repairable: false }))
    same('A4 non-repairable failure cannot succeed a generation',
      notRepairable[0]?.rounds.length, 1)
    const retiredAt = retired[0].rounds[0].retired.proof.at
    const before = settle(retired, { ...evidence(), startedAt: retiredAt - 1000,
      at: retiredAt - 999, elapsedMs: 1 })
    same('A4 failure before retirement cannot succeed a generation', before[0]?.rounds.length, 1)
    const replayed = settle(successor, retired[0].rounds[0].discovery)
    ok('A4 replayed old proof is a no-op', replayed === successor)
  })

  attempt('A4 trailing-comma generation and third-generation refusal', () => {
    let state = retire(qualified(orders[2]))
    state = settle(state, evidence())
    same('A4 second generation exists', state[0]?.rounds.length, 2)
    same('A4 non-repairable sample refused', (() => {
      const next = settle(state, evidence('invalid', null, { repairable: false }))
      return next[0]?.rounds[1]?.samples.length
    })(), 0)
    state = settle(state, evidence('invalid'))
    same('A4 repairable gain accepted', state[0]?.rounds[1]?.samples.length, 1)
    for (const outcome of ['passed', 'invalid', 'passed']) state = settle(state, evidence(outcome))
    same('A4 trailing samples reach four', state[0]?.rounds[1]?.samples.length, 4)
    ok('A4 trailing guard exists', guardFor(state) !== null)
    same('A4 trailing guard not enabled', guardFor(state)?.enabledAt, null)
    const retired = retire(state)
    same('A4 trailing round retired', retired[0]?.rounds[1]?.retired?.reason, 'regression')
    const third = settle(retired, evidence())
    same('A4 a third generation is refused', third[0]?.rounds.length, 2)
    ok('A4 no third-generation guard', guardFor(third) === null)
    ok('A4 records stay valid', workflowChecksValid(third))
  })

  attempt('A4 forged records rejected', () => {
    const state = qualified(orders[3])
    const forgedMechanism = structuredClone(state)
    forgedMechanism[0].rounds[0].mechanism = 'trailing-comma'
    ok('A4 wrong mechanism rejected', workflowChecksValid(forgedMechanism) === false)
    const forgedEnabled = structuredClone(state)
    forgedEnabled[0].rounds[0].enabledAt = 123
    ok('A4 premature enabledAt rejected', workflowChecksValid(forgedEnabled) === false)
    const forgedDuplicate = structuredClone(state)
    forgedDuplicate[0].rounds[0].samples[1] = forgedDuplicate[0].rounds[0].samples[0]
    ok('A4 duplicate sample rejected', workflowChecksValid(forgedDuplicate) === false)
    const forgedId = structuredClone(state)
    forgedId[0].rounds[0].id = workflowKey(['forged'])
    ok('A4 forged round id rejected', workflowChecksValid(forgedId) === false)
  })
}

/* ------------------------------------------------------------------ *
 * B. Adaptive selection: same evidence, counterexample never promotes
 * ------------------------------------------------------------------ */
use('B. adaptive selection competition')
const needsB = ['judge', 'selectRound']
const hasB = needsB.every(name => typeof adaptive?.[name] === 'function')
ok('B exports available', hasB)

if (hasB) {
  const { judge, selectRound } = adaptive
  const sharedKeys = ['evidence-a', 'evidence-b', 'evidence-c']
  const candidate = (id, options = {}) => {
    const { mode = 'candidate', hits = 5, falseOffers = 0, gains = 2, controls = 2,
      regressions = 0, incomplete = 0, evidence = sharedKeys, features = ['topic'] } = options
    return { id, policy: { mode, features, excludedFeatures: [] },
      replay: { evidenceKeys: evidence, independentGains: gains, independentControls: controls,
        regressions, incomplete, candidate: { hits, misses: 1, falseOffers } } }
  }

  attempt('B1 judge gates', () => {
    same('B1 admissible replay', judge(candidate('p1'))?.admissible, true)
    same('B1 admissible reason', judge(candidate('p1'))?.reason, 'strict_gain')
    same('B1 incumbent retained', judge(candidate('p1', { mode: 'approved' }), { incumbent: true })?.reason,
      'incumbent_retained')
    for (const [label, row, reason] of [
      ['regression counterexample', candidate('p1', { regressions: 1 }), 'offer_or_objective_regression'],
      ['incomplete replay', candidate('p1', { incomplete: 1 }), 'incomplete_replay'],
      ['one gain', candidate('p1', { gains: 1 }), 'need_two_independent_gains'],
      ['one control', candidate('p1', { controls: 1 }), 'need_two_independent_controls'],
      ['incomparable evidence', candidate('p1'), 'incomparable_evidence']
    ]) {
      const decision = label === 'incomparable evidence'
        ? judge(row, { comparable: false })
        : judge(row)
      same(`B1 ${label} inadmissible`, decision?.admissible, false)
      same(`B1 ${label} reason`, decision?.reason, reason)
    }
    for (const [label, row] of [
      ['missing replay', { id: 'p1', policy: { mode: 'candidate' } }],
      ['missing stats', { ...candidate('p1'), replay: { ...candidate('p1').replay, candidate: null } }],
      ['negative hits', candidate('p1', { hits: -1 })],
      ['non-string id', { ...candidate('p1'), id: 7 }]
    ]) {
      const decision = judge(row)
      same(`B1 ${label} inadmissible`, decision?.admissible, false)
      same(`B1 ${label} reason`, decision?.reason, 'incomplete_replay')
    }
  })

  attempt('B2 same-evidence competition', () => {
    const incumbent = candidate('inc', { mode: 'approved', hits: 5, falseOffers: 1 })
    const betterHits = selectRound([incumbent, candidate('chal', { hits: 6, falseOffers: 1 })])
    same('B2 strict hit gain promotes', betterHits?.winnerId, 'chal')
    same('B2 strict hit gain reason', betterHits?.reason, 'strict_gain')
    const betterFalse = selectRound([incumbent, candidate('chal', { hits: 5, falseOffers: 0 })])
    same('B2 fewer false offers promotes', betterFalse?.winnerId, 'chal')
    same('B2 fewer false offers reason', betterFalse?.reason, 'strict_gain')
    const tie = selectRound([incumbent, candidate('chal', { hits: 5, falseOffers: 1 })])
    same('B2 exact tie retains incumbent', tie?.winnerId, 'inc')
    same('B2 exact tie reason', tie?.reason, 'incumbent_retained')
    const specific = selectRound([incumbent,
      candidate('chal', { hits: 5, falseOffers: 1, features: ['topic', 'extra'] })])
    same('B2 specificity alone cannot promote', specific?.winnerId, 'inc')
    same('B2 specificity alone reason', specific?.reason, 'incumbent_retained')
    const orderFree = selectRound([candidate('a', { evidence: ['k1', 'k2'] }),
      candidate('b', { evidence: ['k2', 'k1'], hits: 9 })])
    same('B2 evidence set order is irrelevant', orderFree?.winnerId, 'b')
    const incomparable = selectRound([incumbent, candidate('chal', { hits: 99, evidence: ['z'] })])
    same('B2 different evidence retains incumbent', incomparable?.winnerId, 'inc')
    same('B2 different evidence reason', incomparable?.reason, 'incomparable_evidence')
    const malformed = selectRound([incumbent, candidate('chal', { hits: 99, evidence: [] })])
    same('B2 missing evidence is incomparable', malformed?.reason, 'incomparable_evidence')
    const nonString = selectRound([incumbent,
      candidate('chal', { hits: 99, evidence: ['ok', 3] })])
    same('B2 non-string evidence keys are incomparable', nonString?.reason, 'incomparable_evidence')
  })

  attempt('B2b counterexamples never promote', () => {
    const incumbent = candidate('inc', { mode: 'approved', hits: 5 })
    const counterexample = selectRound([incumbent,
      candidate('chal', { hits: 99, regressions: 1 })])
    same('B2b regression counterexample blocked', counterexample?.winnerId, 'inc')
    same('B2b regression counterexample reason', counterexample?.reason, 'incumbent_retained')
    const incomplete = selectRound([incumbent, candidate('chal', { hits: 99, incomplete: 1 })])
    same('B2b incomplete replay blocked', incomplete?.winnerId, 'inc')
    const weakGain = selectRound([incumbent,
      candidate('chal', { hits: 99, gains: 1, controls: 1 })])
    same('B2b weak evidence blocked', weakGain?.winnerId, 'inc')
    const fresh = selectRound([candidate('a', { hits: 1, regressions: 2 }),
      candidate('b', { hits: 2, incomplete: 1 })])
    same('B2b no admissible candidate', fresh?.winnerId, null)
    same('B2b no admissible reason', fresh?.reason, 'no_admissible_candidate')
    const badIncumbent = selectRound([candidate('inc', { mode: 'approved', hits: 5, regressions: 1 }),
      candidate('chal', { hits: 6 })])
    same('B2b bad incumbent is not silently replaced', badIncumbent?.winnerId, 'inc')
    same('B2b bad incumbent reason', badIncumbent?.reason, 'incumbent_retained')
  })

  attempt('B2c fresh competition and deterministic ties', () => {
    const best = selectRound([candidate('a', { hits: 4 }), candidate('b', { hits: 9 }),
      candidate('c', { hits: 7 })])
    same('B2c highest hits wins', best?.winnerId, 'b')
    const tieBreak = selectRound([candidate('b', { hits: 5, falseOffers: 1 }),
      candidate('a', { hits: 5, falseOffers: 1 })])
    same('B2c id breaks exact tie', tieBreak?.winnerId, 'a')
    const specificity = selectRound([candidate('a', { hits: 5 }),
      candidate('b', { hits: 5, features: ['x', 'y'] })])
    same('B2c specificity breaks hit tie', specificity?.winnerId, 'b')
  })

  attempt('B3 generated competition oracle', () => {
    let state = 0x51f15e5d
    const next = bound => {
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      return (state >>> 0) % bound
    }
    const make = (id, mode) => candidate(id, { mode,
      hits: next(9), falseOffers: next(3), gains: next(4), controls: next(4),
      regressions: next(3) === 0 ? 1 + next(2) : 0, incomplete: next(6) === 0 ? 1 : 0 })
    const sortKey = row => ({ hits: row.replay.candidate.hits,
      falseOffers: row.replay.candidate.falseOffers,
      specificity: row.policy.features.length })
    for (let trial = 0; trial < 300; trial += 1) {
      const incumbent = make('inc', 'approved')
      const challenger = make('chal', 'candidate')
      const result = selectRound([incumbent, challenger])
      const options = { comparable: true, incumbent: true }
      const incDecision = judge(incumbent, options)
      const chalDecision = judge(challenger, { comparable: true, incumbent: false })
      let expected
      if (incDecision.admissible && chalDecision.admissible) {
        const inc = sortKey(incumbent), chal = sortKey(challenger)
        expected = chal.hits > inc.hits || (chal.hits === inc.hits && chal.falseOffers < inc.falseOffers)
          ? 'chal' : 'inc'
      } else expected = 'inc'
      same(`B3 generated winner ${trial}`, result?.winnerId, expected)
      const decisions = new Map((result?.decisions ?? []).map(row => [row.policyId, row]))
      const winnerDecision = decisions.get(result?.winnerId)
      ok(`B3 winner never inadmissible ${trial}`,
        result?.winnerId === 'inc'
          ? result?.reason === 'incumbent_retained' && result?.winnerId === 'inc'
          : winnerDecision?.admissible === true)
      if (incDecision.admissible && chalDecision.admissible) {
        same(`B3 generated reason ${trial}`, result?.reason,
          expected === 'chal' ? 'strict_gain' : 'incumbent_retained')
      }
    }
  })
}

/* ------------------------------------------------------------------ *
 * C. Recall budget profile and cross-project boundary
 * ------------------------------------------------------------------ */
use('C. recall budget and project boundary')
const needsC = ['selectRecall', 'rankForRecall', 'packRecall'].every(name => typeof recall?.[name] === 'function')
  && ['estimateRecallTokens', 'resolveRecallBudget', 'sameRecallBudget', 'selectRecallByTokens']
    .every(name => typeof budget?.[name] === 'function')
ok('C exports available', needsC)

if (needsC) {
  const { selectRecall, rankForRecall, packRecall } = recall
  const { estimateRecallTokens, resolveRecallBudget, sameRecallBudget,
    selectRecallByTokens, DEFAULT_RECALL_TOKENS, RECALL_TOKEN_UNIT, RECALL_INJECTION_PREFIX,
    MIN_RECALL_TOKEN_BUDGET, MAX_RECALL_TOKEN_BUDGET } = budget

  const scopeA = 'a'.repeat(64)
  const scopeB = 'c'.repeat(64)
  const envA = 'b'.repeat(64)
  const envB = 'd'.repeat(64)
  const prompt = '索引超时清理配置'
  let entrySeq = 0
  const entry = (patch = {}) => {
    entrySeq += 1
    return { id: `mem_${entrySeq.toString(16).padStart(24, '0')}`, status: 'user_rule',
      type: 'rule', version: 1, instruction: `${prompt} 的修复方法`, applicability: prompt,
      exclusions: '', visibility: 'scoped', originScope: scopeA, originEnvironment: envA,
      lesson: null, updatedAt: entrySeq, ...patch }
  }

  attempt('C1 token estimate property', () => {
    const isCjk = code => code >= 0x3400 && code <= 0x4dbf
      || code >= 0x4e00 && code <= 0x9fff
      || code >= 0xf900 && code <= 0xfaff
      || code >= 0x3040 && code <= 0x30ff
      || code >= 0xac00 && code <= 0xd7af
    const oracle = text => {
      let cjk = 0, other = 0
      for (const character of String(text ?? '')) {
        if (isCjk(character.codePointAt(0))) cjk += 1
        else other += 1
      }
      return Math.ceil(cjk + other * 0.3)
    }
    same('C1 empty text', estimateRecallTokens(''), 0)
    same('C1 missing text', estimateRecallTokens(null), 0)
    same('C1 number text', estimateRecallTokens(123), 1)
    same('C1 lone surrogate pair is one code point', estimateRecallTokens('🙂'), 1)
    same('C1 ascii counts three tenths each', estimateRecallTokens('abcd'), 2)
    let state = 0x7f4a7c15
    const next = bound => {
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      return (state >>> 0) % bound
    }
    const alphabet = ['a', 'Z', '索', '引', '配', '置', 'あ', '한', 'Ａ', '🙂', ' ', '\n']
    for (let trial = 0; trial < 300; trial += 1) {
      let text = ''
      const length = next(40)
      for (let i = 0; i < length; i += 1) text += alphabet[next(alphabet.length)]
      same(`C1 estimated ${trial}`, estimateRecallTokens(text), oracle(text))
    }
  })

  attempt('C2 budget profile resolution', () => {
    const token = limit => ({ unit: RECALL_TOKEN_UNIT, limit })
    const expected = ({ maxContextBytes = 768, maxContextTokens = null } = {}) => {
      if (Number.isSafeInteger(maxContextTokens) && maxContextTokens >= MIN_RECALL_TOKEN_BUDGET
        && maxContextTokens <= MAX_RECALL_TOKEN_BUDGET) return token(maxContextTokens)
      if (Number.isSafeInteger(maxContextBytes) && maxContextBytes >= 128 && maxContextBytes < 768) {
        return { unit: 'bytes', limit: maxContextBytes }
      }
      return token(DEFAULT_RECALL_TOKENS)
    }
    for (let bytes = 0; bytes <= 1600; bytes += 1) {
      same(`C2 bytes ${bytes}`, resolveRecallBudget({ maxContextBytes: bytes }), expected({ maxContextBytes: bytes }))
    }
    for (const tokens of [null, undefined, 0, 1, 127, 128, 129, 512, 768, 1024, 16383, 16384,
      16385, -1, 2.5, '512', Number.MAX_SAFE_INTEGER]) {
      same(`C2 tokens ${String(tokens)}`, resolveRecallBudget({ maxContextTokens: tokens }),
        expected({ maxContextTokens: tokens }))
    }
    same('C2 token profile has priority', resolveRecallBudget({ maxContextBytes: 512, maxContextTokens: 1024 }),
      token(1024))
    same('C2 out-of-range token falls back to bytes',
      resolveRecallBudget({ maxContextBytes: 512, maxContextTokens: 127 }), { unit: 'bytes', limit: 512 })
    same('C2 768 bytes keeps token default',
      resolveRecallBudget({ maxContextBytes: 768 }), token(DEFAULT_RECALL_TOKENS))
    same('C2 missing profile means 768 bytes', sameRecallBudget({}, {}), true)
    same('C2 missing equals explicit 768', sameRecallBudget({}, { unit: 'bytes', limit: 768 }), true)
    same('C2 budget wrapper accepted',
      sameRecallBudget({ budget: { unit: 'bytes', limit: 512 } }, { unit: 'bytes', limit: 512 }), true)
    same('C2 different limit differs', sameRecallBudget({ unit: 'bytes', limit: 512 }, {}), false)
    same('C2 different unit differs',
      sameRecallBudget(token(512), { unit: 'bytes', limit: 512 }), false)
    same('C2 token equality', sameRecallBudget(token(1024), { budget: token(1024) }), true)
  })

  attempt('C3 project and environment boundary', () => {
    const rank = entries => rankForRecall(entries, { prompt, scope: scopeA, environment: envA })
    const served = entries => selectRecall(entries, { prompt, scope: scopeA, environment: envA,
      maxBytes: 768, now: 5000 })
    const sameScope = entry()
    same('C3 same project is relevant', rank([sameScope]).length, 1)
    same('C3 same project is offered', served([sameScope]).offered.length, 1)
    const otherProject = entry({ originScope: scopeB })
    same('C3 other project is refused', rank([otherProject]).length, 0)
    same('C3 other project is never offered', served([otherProject]).offered.length, 0)
    same('C3 other environment is refused', rank([entry({ originEnvironment: envB })]).length, 0)
    same('C3 other environment is never offered', served([entry({ originEnvironment: envB })]).offered.length, 0)
    const global = entry({ visibility: 'global', originScope: scopeB, originEnvironment: envB })
    const globalServed = served([global])
    same('C3 global entry crosses project', globalServed.offered.length, 1)
    ok('C3 global entry is labelled global', globalServed.lines[0]?.includes('经验'))
    ok('C3 project entry is labelled project', served([sameScope]).lines[0]?.includes('项目规则'))
    same('C3 retired entry is refused', rank([entry({ status: 'retired' })]).length, 0)
    same('C3 exclusion vocabulary is a hard refusal',
      rank([entry({ exclusions: prompt })]).length, 0)
    same('C3 unrelated prompt offers nothing',
      rank([entry({ instruction: '今天天气很好', applicability: '天气预报' })]).length, 0)
    // The cross-project lookalike must never leak, even though its content is identical.
    const twin = entry({ originScope: scopeB })
    const twins = served([sameScope, twin])
    same('C3 lookalike twin not offered', twins.offered.length, 1)
    same('C3 offered id is the in-project entry', twins.offered[0]?.id, sameScope.id)
  })

  attempt('C3b budget caps and token accounting', () => {
    const row = entry()
    const rankOne = rankForRecall([row], { prompt, scope: scopeA, environment: envA })
    same('C3b tiny byte cap packs nothing', packRecall(rankOne, { maxBytes: 10 }).offered.length, 0)
    same('C3b normal byte cap packs the entry', packRecall(rankOne, { maxBytes: 768 }).offered.length, 1)
    const long = entry({ instruction: `${prompt} ` + '细节'.repeat(600), applicability: prompt })
    const longRank = rankForRecall([long], { prompt, scope: scopeA, environment: envA })
    same('C3b overlong line refused at the cap', packRecall(longRank, { maxBytes: 768 }).offered.length, 0)
    same('C3b overlong line refused even with a larger configured cap',
      selectRecall([long], { prompt, scope: scopeA, environment: envA, maxBytes: 9999, now: 5000 }).offered.length, 0)
    const tiny = selectRecallByTokens([row], { prompt, maxTokens: 1, scope: scopeA,
      environment: envA, now: 5000 })
    same('C3b tiny token budget packs nothing', tiny.offered.length, 0)
    const normal = selectRecallByTokens([row], { prompt, maxTokens: 512, scope: scopeA,
      environment: envA, now: 5000 })
    same('C3b normal token budget packs the entry', normal.offered.length, 1)
    ok('C3b token accounting stays within budget', normal.contextTokens <= 512)
    same('C3b context tokens match the packed prefix', normal.contextTokens,
      normal.lines.length === 0 ? 0 : estimateRecallTokens(`${RECALL_INJECTION_PREFIX}${normal.lines.join('')}`))
  })

  attempt('C3c generated boundary matrix', () => {
    let state = 0x2545f491
    const next = bound => {
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      return (state >>> 0) % bound
    }
    for (let trial = 0; trial < 200; trial += 1) {
      const entries = Array.from({ length: 3 + next(5) }, () => {
        const visibility = next(3) === 0 ? 'global' : 'scoped'
        const relevant = next(4) !== 0
        return entry({ visibility,
          status: next(6) === 0 ? 'retired' : 'user_rule',
          originScope: next(2) === 0 ? scopeA : scopeB,
          originEnvironment: next(2) === 0 ? envA : envB,
          instruction: relevant ? `${prompt} 的修复方法` : '今天天气很好',
          applicability: relevant ? prompt : '天气预报' })
      })
      const result = selectRecall(entries, { prompt, scope: scopeA, environment: envA,
        maxBytes: 768, now: 5000 })
      const byId = new Map(entries.map(row => [row.id, row]))
      const allowed = entries.filter(row => row.status !== 'retired'
        && (row.visibility === 'global'
          || (row.originScope === scopeA && row.originEnvironment === envA)))
      const allowedIds = new Set(allowed.map(row => row.id))
      ok(`C3c offers stay inside the boundary ${trial}`,
        result.offered.every(row => allowedIds.has(row.id)))
      ok(`C3c no retired offer ${trial}`,
        result.offered.every(row => byId.get(row.id)?.status !== 'retired'))
      ok(`C3c method cap ${trial}`, result.offered.length <= 2)
      const relevantAllowed = allowed.some(row => row.instruction.includes(prompt))
      if (relevantAllowed) {
        ok(`C3c relevant in-project entry is offered ${trial}`, result.offered.length >= 1)
      }
    }
  })
}

/* ------------------------------------------------------------------ */
const record = {
  script: 'compatibility-matrix.mjs',
  source: root,
  sourceVersion: pkg?.version ?? null,
  node: process.version,
  generatedAt: new Date().toISOString(),
  passed: totals.failed === 0,
  totals,
  categories,
  counterexamples
}
console.log(JSON.stringify(record, null, 2))
process.exit(totals.failed === 0 ? 0 : 1)
