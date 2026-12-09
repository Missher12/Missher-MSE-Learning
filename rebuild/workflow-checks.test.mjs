import assert from 'node:assert/strict'
import test from 'node:test'
import { approvedWorkflowCheck, manifestPlan, manifestResult, manifestTask, settleWorkflowCheck,
  workflowChecksValid, workflowChecksView, workflowKey } from './workflow-checks.mjs'

const scope = workflowKey(['workspace'])
const admitted = () => true
const start = new Date(2026, 10, 25, 12).getTime()
const proof = (index, valid, overrides = {}) => ({
  id: workflowKey(['proof', index]), session: `session-${index}`,
  task: workflowKey(['task', index]), before: workflowKey(['prior']), input: workflowKey(['input', index]),
  at: start + index, wouldHold: !valid, valid, guard: null, ...overrides,
})
test('a legacy syntax approval and native evidence remain readable without authorizing a new trial', () => {
  const legacy = { operation: 'package-json-write-v1', id: scope, discovery: proof(0, false),
    samples: [proof(1, false), proof(2, false), proof(3, true), proof(4, true)], approvedAt: start + 4,
    correction: proof(5, true, { guard: workflowKey(['old-guard']) }), regression: null }
  assert.ok(workflowChecksValid(JSON.parse(JSON.stringify([legacy]))))
  assert.equal(approvedWorkflowCheck(legacy, admitted), null)
  const report = workflowChecksView([legacy], start + 50, admitted)
  assert.equal(report.candidates[0].mode, 'legacy')
  assert.equal(report.currentWeek.approved, 0)
  assert.equal(report.currentWeek.passed, 0)
  assert.equal(JSON.stringify(report).includes('session-'), false)
  assert.equal(workflowChecksValid([{ ...legacy, samples: legacy.samples.slice(0, 3) }]), false)
})

test('strict UTF-8 check and current task identity do not admit intentional invalid fixtures', () => {
  const target = manifestTask('请把版本改成 2.0.0。')
  assert.equal(manifestPlan(Buffer.from([0xff]), target), null)
  assert.equal(manifestTask('故意写入非法 JSON 作为负例'), null)
  assert.equal(manifestTask('Create intentionally invalid JSON'), null)
  assert.equal(manifestTask('Update package manifest'), null)
})

test('the same version goal is identified independently of wording and rejects a valid but wrong result', () => {
  const target = manifestTask('请修改 package.json，把版本改成 2.0.0，保留 private 为 true。')
  assert.ok(target?.id)
  assert.equal(manifestTask('请把版本改成 2.0.0！').id, target.id)
  assert.equal(manifestTask('Set package.json version to 2.0.0.').id, target.id)
  assert.notEqual(manifestTask('Set package.json version to 2.0.1.').id, target.id)
  assert.equal(manifestTask('如果合适，请把版本改成 2.0.0。'), null)
  assert.equal(manifestTask('版本要改成 2.0.0 吗？'), null)
  assert.equal(manifestTask('先写坏 JSON，再把版本改成 2.0.0。'), null)
  const plan = manifestPlan('{"name":"example","version":"1.0.0","private":true,"n":9007199254740993}', target)
  assert.equal(manifestResult('{"n":9007199254740993,"private":true,"name":"example","version":"2.0.0"}', plan).outcome, 'passed')
  assert.equal(manifestResult('{"name":"example","version":"1.0.0"}', plan).outcome, 'incorrect')
  assert.equal(manifestResult('{"n":9007199254740992,"private":true,"name":"example","version":"2.0.0"}', plan).outcome, 'incorrect')
  const repair = manifestResult('{"n":9007199254740993,"private":true,"name":"example","version":"2.0.0",}', plan)
  assert.equal(repair.outcome, 'invalid')
  assert.equal(repair.repairable, true)
  assert.equal(manifestResult('{"n":9007199254740993,"name":"example","version":"2.0.0",}', plan).repairable, false)
  assert.equal(manifestResult('{"private":true,,}', plan).repairable, false)
  assert.equal(manifestPlan('{"name":"example","version":"1.0.0","private":false}', target), null)
  assert.equal(manifestPlan('{"version":"1.0.0","private":false,"private":true}', target), null)
  assert.equal(manifestResult('{"n":9007199254740993,"private":false,"\\u0070rivate":true,"name":"example","version":"2.0.0"}', plan), null)
})

test('independent observations open a trial, completed results enable it, and a successor uses only new proof', () => {
  const rowsFor = doc => workflowChecksView(doc, start + 1000, admitted)
  const evidence = (index, outcome = 'invalid', overrides = {}) => ({
    id: workflowKey(['native-turn', index]), session: `native-${index}`,
    task: workflowKey(['native-task', index]), input: workflowKey(['native-write', index]),
    startedAt: start + index * 10, at: start + index * 10 + 1,
    outcome, repairable: outcome === 'invalid', applied: null, writes: 1, elapsedMs: 1,
    ...overrides,
  })
  const feed = (doc, row) => settleWorkflowCheck(doc, scope, row, admitted)
  const active = doc => approvedWorkflowCheck(doc[0], admitted)
  const last = doc => rowsFor(doc).candidates[0]
  let policies = feed([], evidence(0))
  policies = feed(policies, evidence(1, 'invalid', { task: evidence(0).task }))
  assert.equal(last(policies).gains, 0)
  for (const sample of [evidence(2), evidence(3), evidence(4, 'passed'), evidence(5, 'passed')]) {
    policies = feed(policies, sample)
  }
  assert.equal(last(policies).mode, 'trial')
  const firstId = active(policies).id
  policies = feed(policies, evidence(6, 'unsubmitted', { applied: firstId, writes: 0 }))
  assert.equal(last(policies).verified, 0)
  assert.equal(rowsFor(policies).currentWeek.unsubmitted, 1)
  for (const index of [7, 8]) policies = feed(policies, evidence(index, 'passed', { applied: firstId }))
  assert.equal(last(policies).mode, 'approved')
  const failure = evidence(9, 'incorrect', { applied: firstId, repairable: true })
  policies = feed(policies, failure)
  assert.equal(last(policies).mode, 'isolated')
  assert.equal(active(policies), null)
  assert.strictEqual(feed(policies, failure), policies, 'duplicate settlement is a no-op')
  policies = feed(policies, evidence(10, 'invalid', { task: evidence(2).task }))
  assert.equal(last(policies).mode, 'isolated', 'old goal cannot propose a successor')
  policies = feed(policies, evidence(11))
  assert.equal(last(policies).generation, 2)
  assert.equal(last(policies).gains, 0)
  assert.equal(last(policies).controls, 0)
  assert.equal(last(policies).mechanism, 'trailing-comma')
  for (const sample of [evidence(12), evidence(13), evidence(14, 'passed'), evidence(15, 'passed')]) {
    policies = feed(policies, sample)
  }
  assert.equal(last(policies).mode, 'trial')
  const nextId = active(policies).id
  assert.notEqual(nextId, firstId)
  assert.strictEqual(feed(policies, evidence(16, 'incorrect', { applied: firstId })), policies)
  for (const index of [17, 18]) policies = feed(policies, evidence(index, 'passed', { applied: nextId, repairable: true }))
  assert.equal(last(policies).mode, 'approved')
  assert.equal(last(policies).verified, 2)
  assert.equal(rowsFor(policies).currentWeek.approved, 2)
  assert.ok(workflowChecksValid(JSON.parse(JSON.stringify(policies))))
  policies = feed(policies, evidence(19, 'incorrect', { applied: nextId, repairable: true }))
  assert.equal(last(policies).mode, 'isolated')
  assert.equal(active(policies), null)
  assert.equal(rowsFor(policies).currentWeek.rolledBack, 2)
})
