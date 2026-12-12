import assert from 'node:assert/strict'
import test from 'node:test'
import { planSelfImprovement } from './self-improve.mjs'

const gap = (id, target = 'digest_empty') => ({ id, target, outcome: 'gap' })
const trial = (id, result, extra = {}) => ({
  id, target: 'digest_empty', action: 'compact_retry', verified: true, result, ...extra,
})
const observations = [gap('one')]
const weight = view => view.policy.actions.find(row => row.action === 'compact_retry').weight

test('one objective, deterministic ordering, and explicit checks for every diagnostic', () => {
  assert.equal(planSelfImprovement().status, 'waiting')
  const goals = {
    digest_empty: 'compact_retry', digest_partial: 'compact_retry', attribution: 'isolate_turn',
    safe_features: 'replay_allowlist', receipt: 'pair_receipt',
  }
  for (const [target, action] of Object.entries(goals)) {
    const result = planSelfImprovement({ observations: [gap('row', target)] })
    assert.equal(result.status, 'proposed')
    assert.equal(result.proposal.target, target)
    assert.equal(result.proposal.action, action)
    assert.equal(result.nextEvidence, result.proposal.nextEvidence)
    for (const key of ['title', 'check', 'counterexample', 'plan', 'nextEvidence']) {
      assert.ok(result.proposal[key].length > 4)
    }
  }
  const evidence = [...observations, gap('two', 'receipt'), { ...gap('third'), outcome: 'unknown' }]
  assert.equal(planSelfImprovement({ observations: evidence }).proposal.target, 'digest_empty')
  evidence.push({ ...gap('fourth'), outcome: 'counterexample' })
  const result = planSelfImprovement({ observations: evidence })
  assert.equal(result.proposal.target, 'receipt')
  assert.equal(result.failures[0].counterexamples, 1)
  assert.equal(result.failures[0].unknown, 1)
  assert.equal(result.failures[0].cost, null)
  assert.equal(result.failures[0].unmeasured, 3)
})

test('one vote per execution, conflicting outcomes abstain and conflicting costs stay unknown', () => {
  const good = { ...gap('one'), cost: 50 }
  const data = {
    observations: [good, good, { ...good, cost: 4 }, gap('two'), { ...gap('two'), outcome: 'ok' },
      { ...gap('three'), cost: 0 }, { ...gap('four'), cost: -1 }],
    feedback: [trial('a', 'improved'), trial('a', 'improved'), trial('b', 'improved'), trial('b', 'unchanged')],
  }
  const before = structuredClone(data)
  const result = planSelfImprovement(data)
  assert.deepEqual(result.stats, { executions: 3, feedback: 1, duplicates: 5, conflicts: 2, invalid: 0, trimmed: 0 })
  assert.equal(result.proposal.gaps, 3)
  assert.equal(result.failures[0].cost, 0)
  assert.equal(result.failures[0].unmeasured, 2)
  assert.equal(result.policy.actions[0].improved, 1)
  assert.deepEqual(data, before)
  assert.deepEqual(planSelfImprovement(data), result)
})

test('historical trials change subsequent proposals, fixed and paused retain their evidence', () => {
  const feedback = [trial('a', 'unchanged', { cost: 1000 })]
  const learned = planSelfImprovement({ observations, feedback })
  assert.equal(learned.proposal.action, 'replay_budget')
  assert.equal(learned.policy.changed, true)
  assert.ok(weight(learned) < 1)
  const fixed = planSelfImprovement({ observations, feedback, mode: 'fixed' })
  assert.equal(fixed.proposal.action, 'compact_retry')
  assert.equal(fixed.policy.changed, false)
  assert.equal(fixed.policy.actions[0].unchanged, 1)
  for (const mode of ['paused', 'unexpected']) {
    const paused = planSelfImprovement({ observations, feedback, mode })
    assert.equal(paused.status, 'paused')
    assert.equal(paused.proposal, null)
    assert.equal(paused.stats.feedback, 1)
  }
  assert.deepEqual(planSelfImprovement({ observations, feedback }), learned)
  const more = [...feedback, trial('b', 'improved'), trial('c', 'improved')]
  const updated = planSelfImprovement({ observations, feedback: more })
  assert.equal(updated.proposal.action, 'compact_retry')
  assert.ok(weight(updated) > 1)
  assert.equal(updated.policy.actions[0].cost, 1000)
  assert.equal(updated.policy.actions[0].unmeasured, 2)
})

test('cost dampens a verified preference without silently treating unknown results as evidence', () => {
  const view = (...feedback) => planSelfImprovement({ observations, feedback })
  const cheap = trial('t', 'improved', { cost: 0 })
  const costly = trial('t', 'improved', { cost: 10000 })
  assert.ok(weight(view(cheap)) > weight(view(costly)))
  const unknown = trial('u', 'improved', { verified: false })
  assert.equal(weight(view(unknown)), 1)
  assert.equal(weight(view(costly, unknown)), weight(view(costly)))
  assert.equal(view(unknown).policy.actions[0].unknown, 1)
  assert.equal(view(trial('x', 'unknown')).policy.changed, false)
})

test('verified regressions veto proposals even with duplicate conflicts and after fallback', () => {
  for (const mode of ['adaptive', 'fixed']) {
    const feedback = [trial('t', 'improved'), trial('t', 'regressed'), trial('another', 'improved')]
    const result = planSelfImprovement({ mode, observations, feedback })
    assert.deepEqual(result.failures[0].blockedActions, ['compact_retry'])
    assert.equal(result.proposal.action, 'replay_budget')
    assert.equal(result.stats.conflicts, 1)
    feedback.push(trial('s', 'regressed', { action: 'replay_budget' }))
    const all = planSelfImprovement({ mode, observations, feedback })
    assert.equal(all.status, 'blocked')
    assert.equal(all.proposal, null)
    const other = planSelfImprovement({ mode, observations: [...observations, gap('r', 'receipt')], feedback })
    assert.equal(other.proposal.target, 'receipt')
  }
})

test('strict metadata projection and bounded windows do not read or return private material', () => {
  const row = { ...gap('/private/secret'), get prompt() { throw new Error('do not access') } }
  const result = planSelfImprovement({
    observations: [row, null, { ...gap('bad'), target: '__proto__' }, gap('x'.repeat(129))],
    feedback: [trial('private', 'improved', { action: 'exec' }), trial('private', 'unknown')],
  })
  assert.equal(result.stats.invalid, 4)
  assert.doesNotMatch(JSON.stringify(result), /private|secret|__proto__/u)
  const lots = Array.from({ length: 300 }, (_, i) => gap(String(i), 'receipt'))
  const bounded = planSelfImprovement({ observations: lots, feedback: new Array(300).fill(null) })
  assert.equal(bounded.stats.trimmed, 88)
  assert.equal(bounded.stats.invalid, 256)
  assert.equal(bounded.proposal.gaps, 256)
  assert.equal(planSelfImprovement({ observations: null, feedback: {} }).status, 'waiting')
})
