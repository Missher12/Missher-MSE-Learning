import assert from 'node:assert/strict'
import test from 'node:test'
import { approvedWorkflowCheck, manifestPlan, manifestResult, manifestTask, settleWorkflowCheck,
  workflowChecksValid, workflowKey } from './workflow-checks.mjs'

test('manifest verification distinguishes version, all other fields, exact numbers and ambiguous keys', () => {
  const target = manifestTask('请把版本改成 2.0.0。')
  assert.equal(target.id, manifestTask('Set package.json version to 2.0.0.').id)
  for (let i = 0; i < 256; i++) {
    const value = (9007199254740993n + BigInt(i) * 4n).toString()
    const fields = [`"name":"case-${i}"`, '"private":true',
      `"config":{"value":${value},"list":[${i},"值🙂"]}`, '"scripts":{"build":"node build.mjs"}']
    const original = `{${fields.join(',')},"version":"1.0.0"}`
    const plan = manifestPlan(original, target)
    assert.ok(plan)
    const correct = `{"version":"2.0.0",${[...fields].reverse().join(',')}}`
    assert.equal(manifestResult(correct, plan).outcome, 'passed')
    for (const wrong of [
      correct.replace('2.0.0', '2.0.1'),
      correct.replace(value, (BigInt(value) - 1n).toString()),
      correct.replace('[', '[null,'),
      correct.replace('"scripts":{"build":"node build.mjs"},', ''),
    ]) {
      assert.equal(manifestResult(wrong, plan).outcome, 'incorrect')
    }
    const ambiguous = correct.replace('"private":true', String.raw`"private":false,"\u0070rivate":true`)
    assert.equal(manifestResult(ambiguous, plan), null)
    const trailing = correct.slice(0, -1) + ',}'
    assert.equal(manifestResult(trailing, plan).repairable, true)
    assert.equal(manifestResult(trailing.replace('2.0.0', '2.0.1'), plan).repairable, false)
  }
})

const scope = workflowKey(['property workspace'])
const admitted = () => true
const start = Date.UTC(2026, 0, 10, 12)
function evidence(index, outcome = 'invalid', applied = null, patch = {}) {
  const startedAt = start + 10 * index
  return { id: workflowKey(['id', index]), task: workflowKey(['goal', index]),
    input: workflowKey(['body', index]), session: `session-${index}`, startedAt,
    at: startedAt + 1, elapsedMs: 1, outcome, repairable: applied !== null || outcome === 'invalid',
    applied, writes: outcome === 'unsubmitted' ? 0 : 1, ...patch }
}
const settle = (state, row) => settleWorkflowCheck(state, scope, row, admitted)
const guardFor = (state, permit = admitted) => approvedWorkflowCheck(state[0], permit)

function qualified(state, index) {
  const schedule = ['invalid', 'invalid', 'invalid', 'passed', 'passed']
  return schedule.reduce((doc, outcome, offset) => settle(doc, evidence(index + offset, outcome)), state)
}

test('guard discovery requires independent results in all 16 first-four replay orders', () => {
  const discovery = evidence(0)
  const observed = settle([], discovery)
  for (const field of ['id', 'task', 'session', 'input']) {
    for (const outcome of ['invalid', 'passed']) {
      const repeated = evidence(1, outcome, null, { [field]: discovery[field] })
      assert.equal(settle(observed, repeated)[0].rounds[0].samples.length, 0)
    }
  }
  for (let mask = 0; mask < 16; mask++) {
    let state = observed
    let passes = 0
    for (let i = 0; i < 4; i++) {
      const passed = Boolean(mask & (1 << i))
      passes += Number(passed)
      state = settle(state, evidence(i + 1, passed ? 'passed' : 'invalid'))
      assert.ok(workflowChecksValid(state))
      assert.equal(guardFor(state) !== null, i === 3 && passes === 2)
    }
    if (passes === 2) {
      assert.equal(guardFor(state).enabledAt, null)
      assert.equal(guardFor(state, id => id !== discovery.session), null)
    }
  }
})

test('both guard generations obey the trial model for every four-result sequence', () => {
  const ready = qualified([], 0)
  const initialId = guardFor(ready).id
  const retired = settle(ready, evidence(10, 'incorrect', initialId))
  const successor = qualified(retired, 20)
  assert.equal(guardFor(retired), null)
  assert.notEqual(guardFor(successor).id, initialId)
  assert.strictEqual(settle(successor, evidence(40, 'passed', initialId)), successor)
  const outcomes = ['passed', 'unknown', 'unsubmitted', 'incorrect']
  for (const initial of [ready, successor]) {
    const id = guardFor(initial).id
    for (let word = 0; word < 4 ** 4; word++) {
      let state = initial
      let mode = 'trial'
      let passes = 0
      for (let position = 0; position < 4; position++) {
        const outcome = outcomes[Math.floor(word / 4 ** position) % 4]
        const row = evidence(50 + position, outcome, id)
        state = settle(state, row)
        assert.ok(workflowChecksValid(state))
        assert.strictEqual(settle(state, row), state, 'a replay of the latest proof is a no-op')
        if (mode !== 'retired' && outcome === 'incorrect') mode = 'retired'
        if (mode === 'trial') {
          passes += Number(outcome === 'passed')
          if (passes === 2) mode = 'enabled'
          else if (position === 3) mode = 'retired'
        }
        const active = guardFor(state)
        assert.equal(active === null ? 'retired' : active.enabledAt === null ? 'trial' : 'enabled', mode,
          `sequence ${word}, position ${position}, generation ${initial[0].rounds.length}`)
      }
    }
  }
})

test('ordinary event deduplication is bounded after the recent window rotates', () => {
  const first = evidence(0, 'passed')
  let state = settle([], first)
  assert.strictEqual(settle(state, first), state)
  for (let i = 1; i <= 16; i++) state = settle(state, evidence(i, 'passed'))
  assert.equal(state[0].rounds.length, 0)
  const replayed = settle(state, first)
  assert.equal(replayed[0].days[0].opportunities, 18)
  assert.equal(replayed[0].rounds.length, 0, 'metric replay cannot become independent guard evidence')
})
