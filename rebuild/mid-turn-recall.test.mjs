import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Session } from '@deepseek-ai/dsh-session'
import { Context } from '@deepseek-ai/cordis'
import { createToolResultMessage } from '@deepseek-ai/dsh-llm'
import { RebuildEngine } from './engine.mjs'
import { validateDoc } from './memory.mjs'
import { MID_TURN_FAILURE_FIXTURE_IDS, MID_TURN_OPERATION_FIXTURE_IDS,
  classifyMidTurnFailure, midTurnOperation } from './mid-turn-recall.mjs'
import bundle from './root.mjs'
import { RECALL_TOKEN_UNIT } from './recall-budget.mjs'

const probes = join(dirname(fileURLToPath(import.meta.url)), '.probes-mid-turn')
mkdirSync(probes, { recursive: true })
const root = () => mkdtempSync(join(probes, 'run-'))
const workRoot = root()
test.after(() => rmSync(probes, { recursive: true, force: true }))

async function mountRegistryMirror(ctx, rows) {
  const { Service } = await import('@deepseek-ai/cordis')
  class WorkspaceRegistryMirror extends Service {
    constructor(c) { super(c, 'workspaceRegistry') }
    list() { return rows }
  }
  await ctx.plugin(WorkspaceRegistryMirror)
}

function lesson({ id, instruction, applicability, failurePattern, check }) {
  const evidenceId = 'd'.repeat(64)
  return { id: `mem_${id}`, type: 'lesson', status: 'pending', instruction, applicability,
    exclusions: '', visibility: 'global', originScope: 'a'.repeat(64),
    originEnvironment: 'b'.repeat(64), originSession: null,
    lesson: { problemId: 'c'.repeat(64), evidenceIds: [evidenceId], failurePattern,
      repairSteps: ['复现问题', '按结果修复'], verification: { check, expected: '通过' } },
    problemSignature: null, version: 1, parentVersion: null, superseded: null,
    injected: 0, recurrences: 0, createdAt: 1, updatedAt: 1, lastInjectedAt: null,
    evidenceHash: null, factDigest: null, digestDay: null, importedFrom: null,
    sourceDigest: null }
}

test('R23 native rc.4 failure recalls one matching lesson before the next entered request', async () => {
  const fixture = JSON.parse(readFileSync(new URL('../tests/fixtures/native-a3-diagnostic.json', import.meta.url), 'utf8'))
  const id = 'mse-mid-turn-native'
  const dir = root()
  const session = Session.create(id, undefined, { ...Session.create(id).header, cwd: dir })
  const ctx = new Context().root
  ctx.provide('agents', {})
  ctx.provide('tools', {})
  ctx.provide('llm', { async * stream() { throw new Error('unexpected provider call') } })
  ctx.provide('dshHomePath', name => join(workRoot, name))
  await mountRegistryMirror(ctx, [{ path: realpathSync(dir), sessionIds: [id] }])
  const fiber = ctx.registry.plugin(bundle, {})
  await fiber
  try {
    const engine = ctx.get('mseRebuild').engine
    const midTurnQueries = []
    const midTurnTokens = []
    const prepareMidTurnRecall = engine.prepareMidTurnRecall.bind(engine)
    engine.prepareMidTurnRecall = options => {
      midTurnQueries.push(options)
      const selected = prepareMidTurnRecall(options)
      midTurnTokens.push(selected.contextTokens ?? 0)
      return selected
    }
    const base = lesson({ id: '111111111111111111111111',
      instruction: '运行 Node 测试前先确认测试范围，再根据失败结果定位断言',
      applicability: '运行 Node 测试时', failurePattern: '测试断言失败', check: 'node --test' })
    const json = lesson({ id: '222222222222222222222222',
      instruction: '解析 JSON 前先检查并删除尾随逗号，再用 JSON.parse 验收',
      applicability: '解析 JSON 文件出现语法错误时', failurePattern: 'JSONDecodeError 尾随逗号',
      check: 'JSON.parse' })
    engine.store.transaction(doc => { doc.entries.push(base, json); return true })
    const emit = (type, ...args) => ctx.emit(type, ...args)
    const send = async (step, messages) => {
      const decision = await ctx.waterfall('agent/pre-step', { agent: { session }, step, turn: 1, messages },
        async () => ({ kind: 'enter', messages }))
      if (decision?.kind === 'enter') {
        await emit('session/event', session, session.append('step/start', { turn: 1, step }))
        for (const message of decision.messages) {
          await emit('session/event', session, session.append('user/message', message, { surfaceOp: 'append' }))
        }
      }
      return decision
    }
    const user = { id: 'native-user-1', role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: '请更新 README 并运行 Node 测试，整理失败项' }] }
    await emit('session/event', session, session.append('turn/start', { turn: 1 }))
    const first = await send(1, [user])
    assert.ok(first.messages.some(message => message?.content?.some(part =>
      part?.type === 'text' && part.text.includes('运行 Node 测试前'))))
    assert.ok(!first.messages.some(message => message?.content?.some(part =>
      part?.type === 'text' && part.text.includes('删除尾随逗号'))),
    'the first-step selection must not already contain the failure-specific method')
    const receiptBefore = structuredClone(engine.store.read().receipts.at(-1))
    assert.equal(receiptBefore.budgetUnit, RECALL_TOKEN_UNIT)
    assert.equal(receiptBefore.budgetLimit, 512)
    assert.ok(receiptBefore.contextTokens <= 512)
    const turnKey = receiptBefore.turnKey
    assert.ok(receiptBefore.offered.some(row => row.id === base.id))
    assert.ok(!receiptBefore.offered.some(row => row.id === json.id))

    const args = JSON.stringify({ command: 'python3 scripts/check_json.py' })
    await emit('session/event', session, session.append('assistant/message', { turn: 1, step: 1,
      message: { role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture-model' },
        content: [{ type: 'tool-call', id: 'failure-1', name: 'bash', arguments: args }] } },
    { surfaceOp: 'append' }))
    await emit('session/event', session, session.append('tool/call', { turn: 1, step: 1,
      callId: 'failure-1', name: 'bash', arguments: args }))
    const result = { isError: false, value: { exitCode: 1, cwd: dir,
      stdout: { text: '', truncated: false }, stderr: { text: fixture.text, truncated: false } } }
    await emit('tools/result', { agent: { session }, callId: 'failure-1', rootCallId: 'failure-1',
      name: 'bash', signal: new AbortController().signal }, result)
    assert.equal(engine.store.read().turnFacts.find(row => row.sessionId === id)?.failures, 1,
      'the rc.4 tools/result reached the existing admitted-failure path')
    const nativeResult = session.append('tool/result', { turn: 1, step: 1,
      message: createToolResultMessage({ callId: 'failure-1', isError: false,
        content: [{ type: 'text', text: 'Process failed with exit code 1.' }] }) }, { surfaceOp: 'append' })
    await emit('session/event', session, nativeResult)
    const receiptAfterFailure = structuredClone(engine.store.read().receipts.at(-1))
    assert.deepEqual(receiptAfterFailure.offered, receiptBefore.offered,
      'the failure remains attributed to the pre-tool offer set')

    const second = await send(2, [user])
    assert.equal(midTurnQueries.length, 1, 'one exact persisted failure queues one local query')
    assert.ok(!midTurnQueries[0].prompt.includes(fixture.text)
      && !midTurnQueries[0].prompt.includes('python3 scripts/check_json.py'),
    'the retrieval query contains only fixed diagnostic/task labels')
    assert.ok(second.messages.some(message => message?.content?.some(part =>
      part?.type === 'text' && part.text.includes('删除尾随逗号'))),
    'the matching lesson should be available before the next entered model request')
    assert.ok(receiptBefore.contextTokens + midTurnTokens[0] <= 512,
      'the failure follow-up includes its own message prefix in the shared turn estimate')
    assert.deepEqual(engine.store.read().receipts.at(-1), receiptAfterFailure,
      'mid-turn recall must not change receipt outcome or efficacy attribution')
    assert.equal(engine.store.read().entries.find(row => row.id === json.id).injected, 0,
      'adding advice to the local decision is not counted before the host admits the model request')
    const probe = engine.store.read().recallStrategy.adaptive.probes.find(row => row.turnKey === turnKey)
    assert.ok(probe, 'the first step created the ordinary RRSI probe')
    assert.equal(probe.offered.some(row => row.id === json.id), false,
    'the later lesson cannot be added to the earlier RRSI sample')

    const passText = '✔ actual assertion (1ms)\nℹ tests 1\nℹ suites 0\nℹ pass 1\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 2\n'
    const pass = { isError: false, value: { kind: 'foreground', cwd: dir, exitCode: 0,
      signal: null, timedOut: false, aborted: false, timeoutMs: 60_000,
      stdout: { text: passText, truncated: false }, stderr: { text: '', truncated: false } } }
    const check = async (step, callId) => {
      const checkArgs = JSON.stringify({ command: 'node --test checks.test.mjs' })
      const assistant = session.append('assistant/message', { turn: 1, step, message: {
        role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture-model' },
        content: [{ type: 'tool-call', id: callId, name: 'bash', arguments: checkArgs }],
      } }, { surfaceOp: 'append' })
      await emit('session/event', session, assistant)
      const call = session.append('tool/call', { turn: 1, step, callId, name: 'bash', arguments: checkArgs })
      await emit('session/event', session, call)
      await emit('tools/result', { agent: { session }, callId, rootCallId: callId,
        name: 'bash', signal: new AbortController().signal }, pass)
      const resultEvent = session.append('tool/result', { turn: 1, step,
        message: createToolResultMessage({ callId, isError: false,
          content: [{ type: 'text', text: passText }] }) }, { surfaceOp: 'append' })
      await emit('session/event', session, resultEvent)
    }
    await check(2, 'repeat-after-failure-1')
    assert.equal(engine.store.read().entries.find(row => row.id === json.id).injected, 1,
      'the persisted user/message and same-step assistant settlement confirm actual prompt delivery')
    const supplemental = engine.store.read().midTurnReceipts.find(row => row.turnKey === turnKey)
    assert.ok(supplemental?.offered.some(row => row.id === json.id && row.version === 1))
    assert.ok(supplemental.messageSeq < supplemental.promptSeq)
    const thirdStep = await send(3, [user])
    assert.equal(midTurnQueries.length, 1, 'one successful stage is not a repetition')
    await check(3, 'repeat-after-failure-2')
    engine.setRecallBudget({ unit: RECALL_TOKEN_UNIT, limit: 128 })
    await send(4, [user])
    assert.equal(midTurnQueries.length, 2,
      'a later distinct repeated operation still gets its own query after the failure query')
    assert.ok(midTurnQueries[1].prompt.includes('suite validation stage'))
    assert.equal(midTurnQueries[1].maxTokens, 0, 'the lower live token ceiling is enforced cumulatively')
    assert.ok(engine.statusView().collection.skipped.some(row => row.reason === '本回合召回预算已用完'),
      'an exhausted budget returns a readable local reason')
    assert.ok(thirdStep.kind === 'enter')
  } finally { fiber.dispose() }
})

function engineWithMidTurnMethod(sessionId, { openingReceipt = false } = {}) {
  const stateRoot = root()
  const engine = new RebuildEngine({ stateRoot, now: () => 1_800_000_000_000 })
  engine.setSourceGuard(id => id === sessionId, () => [sessionId])
  const failure = { toolName: 'bash', failureCode: 'tool_nonzero_exit', exitCode: 1,
    stderr: 'Error: JSON parser rejected a trailing comma', command: 'python3 scripts/check_json.py ./bad.json' }
  const seeded = engine.observeToolFailure({ sessionId, turnId: '1', projectKey: null,
    callId: 'pre-prompt-trigger', ...failure, callSeq: 10 })
  const problem = engine.store.read().problemLoop.problems.find(row => row.id === seeded.id)
  const entry = lesson({ id: '999999999999999999999999',
    instruction: '解析 JSON 前先删除尾随逗号，再运行 JSON.parse 验收',
    applicability: 'JSON 解析失败时', failurePattern: 'JSON parser rejected a trailing comma',
    check: 'JSON.parse' })
  entry.lesson.problemId = seeded.id
  entry.problemSignature = problem.signature
  engine.store.transaction(doc => { doc.entries.push(entry); return true })
  if (openingReceipt) engine.prepare({ sessionId, turnId: '1', projectKey: null,
    prompt: '修复 JSON 解析错误' })
  return { root: stateRoot, engine, entry, failure }
}

const confirmMidTurnMethod = (engine, sessionId, entry) => engine.recordMidTurnInjection({
  sessionId, turnId: '1', offered: [{ id: entry.id, version: entry.version, mode: 'method' }],
  step: 2, messageSeq: 20, promptSeq: 21, promptHash: 'a'.repeat(64), bytes: 100,
  contextTokens: 30, budget: { unit: RECALL_TOKEN_UNIT, limit: 512 },
})

test('mid-turn objective checks require a post-prompt call sequence and work without an opening receipt', () => {
  const sessionId = 'mse-midturn-check-attribution'
  const { root: stateRoot, engine, entry } = engineWithMidTurnMethod(sessionId)
  try {
    const recorded = confirmMidTurnMethod(engine, sessionId, entry)
    assert.equal(recorded.ok, true)
    assert.equal(engine.store.read().receipts.length, 0, 'the supplemental ledger stays separate')
    assert.equal(engine.jsonRelevantOffers({ sessionId, turnId: '1', callSeq: 10 }).length, 0,
      'the failure that triggered the later prompt is before its prompt sequence')
    assert.deepEqual(engine.jsonRelevantOffers({ sessionId, turnId: '1', callSeq: 30 }),
      [{ id: entry.id, version: 1 }])

    const beforeEarlyCheck = structuredClone(engine.store.read().entries.find(row => row.id === entry.id).methodStats)
    const early = engine.recordCheck({ checkId: 'json-file-parses-v1', passed: true,
      sessionId, turnId: '1', entryId: entry.id, entryVersion: 1, sourceCallSeq: 10,
      eventId: 'midturn-pre-prompt-check' })
    assert.equal(early.code, 'version_not_injected_this_turn')
    assert.deepEqual(engine.store.read().entries.find(row => row.id === entry.id).methodStats, beforeEarlyCheck,
      'a pre-prompt check cannot change objective feedback')

    const checked = engine.recordCheck({ checkId: 'json-file-parses-v1', passed: true,
      sessionId, turnId: '1', entryId: entry.id, entryVersion: 1, sourceCallSeq: 30,
      eventId: 'midturn-post-prompt-check' })
    assert.equal(checked.outcome, 'check_passed')
    const doc = engine.store.read()
    assert.equal(doc.entries.find(row => row.id === entry.id).methodStats.checkPasses, 1)
    assert.ok(doc.midTurnReceipts[0].methodFeedback.some(row => row.kind === 'check_pass'))
    assert.doesNotThrow(() => validateDoc(doc))
  } finally { rmSync(stateRoot, { recursive: true, force: true }) }
})

test('a pre-prompt trigger failure is not a recurrence; later same-turn failure is rolled back on cancellation', () => {
  const sessionId = 'mse-midturn-cancel-attribution'
  const { root: stateRoot, engine, entry, failure } = engineWithMidTurnMethod(sessionId)
  try {
    confirmMidTurnMethod(engine, sessionId, entry)
    assert.equal(engine.store.read().entries.find(row => row.id === entry.id).recurrences, 0,
      'the earlier trigger failure does not get replayed as an injected-version failure')
    engine.observeToolFailure({ sessionId, turnId: '1', projectKey: null,
      callId: 'post-prompt-recurrence', ...failure, callSeq: 30 })
    assert.equal(engine.store.read().entries.find(row => row.id === entry.id).recurrences, 1)
    engine.complete({ sessionId, turnId: '1', outcome: 'cancelled', evidence: 'cancelled turn' })
    const doc = engine.store.read()
    assert.equal(doc.entries.find(row => row.id === entry.id).recurrences, 0)
    assert.equal(doc.entries.find(row => row.id === entry.id).status, 'pending')
    assert.equal(doc.midTurnReceipts[0].methodFeedback[0].voided, true)
    assert.doesNotThrow(() => validateDoc(doc))
  } finally { rmSync(stateRoot, { recursive: true, force: true }) }
})

test('a late cancellation cannot undo an already settled failed turn, with or without an opening receipt', () => {
  for (const openingReceipt of [false, true]) {
    const sessionId = `mse-midturn-late-cancel-${openingReceipt}`
    const { root: stateRoot, engine, entry, failure } = engineWithMidTurnMethod(sessionId,
      { openingReceipt })
    try {
      confirmMidTurnMethod(engine, sessionId, entry)
      engine.observeToolFailure({ sessionId, turnId: '1', projectKey: null,
        callId: `settled-failure-${openingReceipt}`, ...failure, callSeq: 30 })
      assert.equal(engine.store.read().entries.find(row => row.id === entry.id).recurrences, 1)
      engine.complete({ sessionId, turnId: '1', outcome: 'failed', evidence: 'failed first' })
      const late = engine.complete({ sessionId, turnId: '1', outcome: 'cancelled', evidence: 'late cancel' })
      const doc = engine.store.read()
      assert.equal(doc.turnFacts.find(row => row.turnKey === doc.midTurnReceipts[0].turnKey).outcome,
        'failed', 'the first terminal outcome remains authoritative')
      assert.equal(doc.entries.find(row => row.id === entry.id).recurrences, 1,
        'a late cancellation cannot roll back an already charged recurrence')
      const feedback = [...(doc.receipts.find(row => row.turnKey === doc.midTurnReceipts[0].turnKey)
        ?.methodFeedback ?? []), ...(doc.midTurnReceipts[0].methodFeedback ?? [])]
      assert.ok(feedback.some(row => row.kind === 'recurrence' && row.voided !== true),
        'the original failure evidence remains live')
      if (openingReceipt) assert.equal(late.duplicate, true)
    } finally { rmSync(stateRoot, { recursive: true, force: true }) }
  }
})

async function makeNativeHost(sessionIds, config = {}) {
  const dir = root()
  const stateRoot = root()
  const sessions = new Map(sessionIds.map(id => [id,
    Session.create(id, undefined, { ...Session.create(id).header, cwd: dir })]))
  const ctx = new Context().root
  ctx.provide('agents', {})
  const toolGuards = []
  ctx.provide('tools', { guard(handler) {
    toolGuards.push(handler)
    return () => toolGuards.splice(toolGuards.indexOf(handler), 1)
  } })
  ctx.provide('llm', { async * stream() { throw new Error('unexpected provider call') } })
  ctx.provide('dshHomePath', name => join(stateRoot, name))
  await mountRegistryMirror(ctx, [{ path: realpathSync(dir), sessionIds }])
  const fiber = ctx.registry.plugin(bundle, config)
  await fiber
  const emit = (type, ...args) => ctx.emit(type, ...args)
  const enter = async (session, turn, step, messages) => {
    const decision = await ctx.waterfall('agent/pre-step',
      { agent: { session }, turn, step, messages }, async () => ({ kind: 'enter', messages }))
    if (decision?.kind === 'enter') {
      await emit('session/event', session, session.append('step/start', { turn, step }))
      for (const message of decision.messages) {
        await emit('session/event', session, session.append('user/message', message, { surfaceOp: 'append' }))
      }
    }
    return decision
  }
  const settlePrompt = async (session, turn, step) => {
    const event = session.append('assistant/attempt', { turn, step })
    await emit('session/event', session, event)
  }
  const start = async (session, turn, text) => {
    await emit('session/event', session, session.append('turn/start', { turn }))
    const message = { id: `${session.id}-user-${turn}`, role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text }] }
    return { message, decision: await enter(session, turn, 1, [message]) }
  }
  const nativeTool = async (session, { turn, step, callId, command, result, resultText = 'completed',
    persisted = true, resultCallId = callId, resultStep = step }) => {
    const args = JSON.stringify({ command })
    const assistant = session.append('assistant/message', { turn, step, message: {
      role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture-model' },
      content: [{ type: 'tool-call', id: callId, name: 'bash', arguments: args }],
    } }, { surfaceOp: 'append' })
    await emit('session/event', session, assistant)
    const call = session.append('tool/call', { turn, step, callId, name: 'bash', arguments: args })
    await emit('session/event', session, call)
    await emit('tools/result', { agent: { session }, callId, rootCallId: callId,
      name: 'bash', signal: new AbortController().signal }, result)
    if (!persisted) return null
    const nativeResult = session.append('tool/result', { turn, step: resultStep,
      message: createToolResultMessage({ callId: resultCallId, isError: result?.isError === true,
        content: [{ type: 'text', text: resultText }] }) }, { surfaceOp: 'append' })
    await emit('session/event', session, nativeResult)
    return nativeResult
  }
  const proposeEdit = async (session, { turn, step, callId, path, fileText, name = 'str_replace_editor' }) => {
    const args = name === 'write' ? { file_path: path, content: fileText }
      : { command: 'create', path, file_text: fileText }
    await emit('session/event', session, session.append('tool/call', {
      turn, step, callId, name, arguments: JSON.stringify(args),
    }))
    const exec = { name, callId, rootCallId: callId, token: Symbol(callId),
      arguments: args, agent: { session }, signal: new AbortController().signal }
    for (const handler of toolGuards) {
      const denial = handler(exec)
      if (denial !== undefined) return { exec, denial }
    }
    return { exec, denial: undefined }
  }
  return { dir, sessions, ctx, fiber, engine: ctx.get('mseRebuild').engine, emit, enter, settlePrompt, start,
    nativeTool, proposeEdit }
}

test('manifest outcomes drive independent trials and a narrower second generation after regression', async () => {
  const ids = ['discover', 'duplicate', 'gain-a', 'gain-b', 'control-a', 'control-b', 'unsubmitted',
    'fix-a', 'fix-b', 'regress', 'fallback', 'new-discovery', 'new-gain-a', 'new-gain-b', 'new-control-a',
    'new-control-b', 'outside-mechanism', 'new-fix-a', 'new-fix-b', 'new-regress', 'after-both',
    'abort', 'unlogged', 'intentional', 'pause']
  const host = await makeNativeHost(ids.map(id => `mse-manifest-${id}`))
  const file = join(host.dir, 'package.json')
  const initial = '{"name":"mse-manifest-fixture","version":"1.0.0","private":true}'
  const version = id => `2.0.${ids.indexOf(id)}`
  const valid = id => JSON.stringify({ ...JSON.parse(initial), version: version(id) })
  const malformed = id => `${valid(id).slice(0, -1)},}`
  const task = id => `请把版本改成 ${version(id)}，保留 private。`
  const guarded = 'MSE_MANIFEST_PREFLIGHT'
  const reasons = new Map()
  const run = async (id, updates, { cancelled = false, persisted = true, prompt = task(id), before = initial } = {}) => {
    writeFileSync(file, before)
    const session = host.sessions.get(`mse-manifest-${id}`)
    await host.start(session, 1, prompt)
    const outcomes = []
    for (let i = 0; i < updates.length; i += 1) {
      const step = i + 1
      const callId = `${id}-${step}`
      const { exec, denial } = await host.proposeEdit(session, {
        turn: 1, step, callId, path: file, fileText: updates[i], name: 'write',
      })
      if (denial === undefined) {
        const previous = readFileSync(file, 'utf8')
        writeFileSync(file, updates[i])
        await host.emit('fs/observed', { path: file }, { kind: 'present' }, exec)
        await host.emit('tools/result', exec, { isError: false, value: {
          path: file, operation: 'update', before: previous, after: updates[i],
        } })
      } else {
        assert.equal(readFileSync(file, 'utf8'), before, 'the denied invocation never mutated the file')
        reasons.set(id, denial.reason)
        await host.emit('tools/result', exec, { isError: true, error: { info: denial.info } })
      }
      if (persisted) await host.emit('session/event', session, session.append('tool/result', {
        turn: 1, step, message: createToolResultMessage({ callId, isError: denial !== undefined,
          content: [{ type: 'text', text: denial?.reason ?? 'File written' }] }),
      }, { surfaceOp: 'append' }))
      outcomes.push(denial?.info?.code ?? null)
    }
    await host.emit('session/event', session, session.append('turn/end', {
      turn: 1, reason: { kind: cancelled ? 'aborted' : 'completed' },
    }))
    return outcomes
  }
  const view = () => host.engine.statusView().workflowChecks
  const candidate = () => view()?.candidates[0]
  try {
    await run('abort', [malformed('aborted')], { cancelled: true })
    await run('unlogged', [malformed('unlogged')], { persisted: false })
    assert.equal(candidate(), undefined, 'cancelled and unmatched writes cannot propose a policy')
    assert.deepEqual(await run('discover', [malformed('discover')]), [null])
    assert.equal(candidate()?.mode, 'observing', 'the first objective fault discovers the check')
    assert.equal(candidate().gains, 0, 'the discovery evidence is held out')
    await run('duplicate', [malformed('discover') + '\n'], { prompt: `Set package.json version to ${version('discover')}!` })
    assert.equal(candidate().gains, 0)
    await run('gain-a', [malformed('gain-a')])
    await run('gain-b', [malformed('gain-b')])
    assert.equal(candidate().gains, 2)
    assert.equal(candidate().mode, 'observing', 'there are still no independent valid controls')
    await run('control-a', [valid('control-a')])
    await run('control-b', [valid('control-b')])
    assert.equal(candidate().mode, 'trial')

    assert.deepEqual(await run('intentional', [malformed('intentional')], {
      prompt: '故意写入非法 JSON 用来测试工具错误处理',
    }), [null])
    host.engine.pause(true)
    assert.deepEqual(await run('pause', [malformed('paused')]), [null])
    host.engine.pause(false)
    assert.deepEqual(await run('unsubmitted', [malformed('unsubmitted')]), [guarded])
    assert.equal(candidate().verified, 0)
    assert.equal(view().currentWeek.unsubmitted, 1)
    for (const id of ['fix-a', 'fix-b']) {
      assert.deepEqual(await run(id, [malformed(id), valid(id)]), [guarded, null])
      assert.equal(readFileSync(file, 'utf8'), valid(id))
    }
    assert.equal(candidate().mode, 'approved')
    assert.equal(candidate().verified, 2)

    const wrong = '{"name":"mse-manifest-fixture","version":"1.0.0"}'
    assert.deepEqual(await run('regress', [malformed('regress'), wrong]), [guarded, null])
    assert.equal(candidate().mode, 'isolated')
    assert.deepEqual(await run('fallback', ['{"name":']), [null])
    assert.equal(candidate().mode, 'isolated')
    assert.equal(view().currentWeek.compared, 2, 'parseable wrong work is a regression, never counted as success')
    await run('new-discovery', [malformed('new-discovery')])
    assert.equal(candidate().generation, 2)
    assert.equal(candidate().mode, 'observing')
    assert.equal(candidate().gains, 0)
    for (const id of ['new-gain-a', 'new-gain-b']) await run(id, [malformed(id)])
    for (const id of ['new-control-a', 'new-control-b']) await run(id, [valid(id)])
    assert.equal(candidate().mode, 'trial')
    assert.deepEqual(await run('outside-mechanism', ['{"version":']), [null])
    for (const id of ['new-fix-a', 'new-fix-b']) {
      assert.deepEqual(await run(id, [malformed(id), valid(id)]), [guarded, null])
      assert.match(reasons.get(id), /尾逗号/u)
      assert.match(reasons.get(id), new RegExp(version(id).replaceAll('.', '\\.')))
    }
    assert.equal(candidate().mode, 'approved')
    assert.equal(view().currentWeek.approved, 2)
    assert.deepEqual(await run('new-regress', [malformed('new-regress'), wrong]), [guarded, null])
    assert.equal(candidate().mode, 'isolated')
    assert.deepEqual(await run('after-both', [malformed('after-both')]), [null])
    assert.equal(view().currentWeek.rolledBack, 2)
  } finally { host.fiber.dispose() }
})

const includesAdvice = (decision, text) => decision.messages.some(message => message.content?.some(part =>
  part.type === 'text' && part.text.includes(text)))

test('an active todo recalls the relevant experience before the next model step', async () => {
  const id = 'mse-active-stage'
  const host = await makeNativeHost([id])
  try {
    const session = host.sessions.get(id)
    const rule = '发布插件前分别核对安装包版本和实际安装版本。'
    assert.ok(host.engine.recordCorrection({ sessionId: id, turnId: 'saved', projectKey: host.dir,
      text: rule }).ok)
    const { decision: first } = await host.start(session, 1, '整理一下这个仓库')
    assert.equal(includesAdvice(first, rule), false)
    const update = status => host.emit('session/event', session, session.append('todo/write', { todos: [
      { status, content: '发布插件前核对安装包版本和实际安装版本' },
    ] }))
    await update('pending')
    assert.equal(includesAdvice(await host.enter(session, 1, 2, []), rule), false)
    await update('in_progress')
    assert.equal(includesAdvice(await host.enter(session, 1, 3, []), rule), true)
    await update('in_progress')
    assert.equal(includesAdvice(await host.enter(session, 1, 4, []), rule), false)
  } finally { host.fiber.dispose() }
})

test('a direct style edit waits for its saved rule without counting the reminder as a failure', async () => {
  const id = 'mse-style-stage'
  const host = await makeNativeHost([id])
  try {
    const session = host.sessions.get(id)
    const rule = '禁止使用紫色渐变。'
    assert.ok(host.engine.recordCorrection({ sessionId: id, turnId: 'saved', projectKey: host.dir,
      text: rule }).ok)
    const { decision: first } = await host.start(session, 1, '开发一个新的设置页面')
    assert.equal(includesAdvice(first, rule), false, 'the general request does not already recall the rule')
    const path = join(host.dir, 'settings.css')
    const content = '.panel { background: linear-gradient(135deg, violet, white); }'
    const { exec, denial } = await host.proposeEdit(session, { turn: 1, step: 1, callId: 'first-style-write',
      path, fileText: content })
    assert.equal(denial?.info?.code, 'MSE_STAGE_RECALL_DEFERRED')
    await host.emit('tools/result', exec, { isError: true, error: { message: denial.reason, info: denial.info } })
    const parallel = await host.proposeEdit(session, { turn: 1, step: 1, callId: 'parallel-style-write',
      path: join(host.dir, 'button.css'), fileText: content })
    assert.equal(parallel.denial?.info?.code, 'MSE_STAGE_RECALL_DEFERRED')
    await host.emit('tools/result', parallel.exec, { isError: true,
      error: { message: parallel.denial.reason, info: parallel.denial.info } })
    assert.equal(host.engine.store.read().turnFacts.find(row => row.sessionId === id)?.failures, 0)
    const next = await host.enter(session, 1, 2, [])
    assert.equal(includesAdvice(next, rule), true, 'the model sees the rule before it can retry')
    await host.settlePrompt(session, 1, 2)
    assert.equal(host.engine.store.read().entries.find(entry => entry.instruction === rule).injected, 1)
    const retry = await host.proposeEdit(session, { turn: 1, step: 2, callId: 'next-style-write',
      path, fileText: content })
    assert.equal(retry.denial, undefined, 'a historic rule is a one-time reminder, even if this edit is intentional')
    assert.equal(includesAdvice(await host.enter(session, 1, 3, []), rule), false)
  } finally { host.fiber.dispose() }
})

test('configuration reminders use the owning project and step budget', async () => {
  const id = 'mse-config-stage'
  const host = await makeNativeHost([id])
  try {
    const session = host.sessions.get(id)
    const saved = '编辑项目配置文件时必须保留已有自定义参数。'
    const foreign = '项目配置文件必须生成隔壁项目的参数。'
    for (const [text, projectKey] of [[saved, host.dir], [foreign, join(host.dir, 'another-project')]]) {
      assert.ok(host.engine.recordCorrection({ sessionId: id, turnId: 'saved', text, projectKey }).ok)
    }
    const { decision: first } = await host.start(session, 1, '把手头的工作接着完成')
    assert.equal(includesAdvice(first, saved), false)
    const edit = (callId, path) => host.proposeEdit(session, { turn: 1, step: 1, callId, path,
      fileText: '{ "compilerOptions": { "strict": true } }' })
    assert.equal((await edit('foreign-edit', join(workRoot, 'tsconfig.json'))).denial, undefined)
    const local = await edit('local-edit', join(host.dir, 'tsconfig.json'))
    assert.equal(local.denial?.info?.code, 'MSE_STAGE_RECALL_DEFERRED')
    const next = await host.enter(session, 1, 2, [])
    assert.ok(includesAdvice(next, saved))
    assert.equal(includesAdvice(next, foreign), false)
  } finally { host.fiber.dispose() }
})

test('a full method budget never holds a write for advice that cannot be delivered', async () => {
  const id = 'mse-stage-full-budget'
  const host = await makeNativeHost([id])
  try {
    const session = host.sessions.get(id)
    for (const text of ['运行 Node 测试前确认本轮只验证涉及的测试套件。',
      'Node 测试输出用原始断言结果，不用总结来代替。',
      '禁止使用紫色渐变。']) {
      assert.ok(host.engine.recordCorrection({ sessionId: id, turnId: 'saved', projectKey: host.dir, text }).ok)
    }
    await host.start(session, 1, '继续处理 Node 测试套件与断言结果')
    assert.equal(host.engine.store.read().receipts.at(-1)?.offered.filter(row => row.mode === 'method').length, 2)
    const edit = await host.proposeEdit(session, { turn: 1, step: 1, callId: 'no-room-to-remind',
      path: join(host.dir, 'button.css'), fileText: '.btn { background: linear-gradient(purple, white); }' })
    assert.equal(edit.denial, undefined)
    assert.equal(includesAdvice(await host.enter(session, 1, 2, []), '禁止使用紫色渐变。'), false)
  } finally { host.fiber.dispose() }
})

test('public diagnostic fixture categories are closed and do not invent a JSON cause', () => {
  const categories = JSON.parse(readFileSync(
    new URL('../tests/fixtures/mid-turn-recall-categories.json', import.meta.url), 'utf8'))
  assert.deepEqual(MID_TURN_FAILURE_FIXTURE_IDS, categories.failure_categories)
  assert.deepEqual(MID_TURN_OPERATION_FIXTURE_IDS, categories.operation_check_ids)
  const native = JSON.parse(readFileSync(
    new URL('../tests/fixtures/native-a3-diagnostic.json', import.meta.url), 'utf8'))
  assert.equal(classifyMidTurnFailure('tool_nonzero_exit', native.text)?.category, 'json_trailing_comma')
  assert.equal(classifyMidTurnFailure('tool_error_flag', 'JSONDecodeError: Unterminated string')?.category,
    'json_parse_error')
  assert.equal(classifyMidTurnFailure('tool_nonzero_exit', 'JSONDecodeError token=fixture-secret'), null,
    'sensitive diagnostic text yields no query class')
  assert.equal(midTurnOperation('bash', ['test']), null, 'a generic shell command is not an operation class')
  assert.equal(midTurnOperation('node-test-runner-spec-v1', ['doc']), null,
    'the test stage must match the frozen task feature')
  assert.equal(midTurnOperation('node-test-runner-spec-v1', ['test'])?.category, 'test_stage')
})

test('read-only mid-turn selector keeps a project rule local to its project and environment', () => {
  const engine = new RebuildEngine({ stateRoot: root() })
  engine.setSourceGuard(() => true)
  engine.setMaterialGuard(() => true)
  const saved = engine.recordCorrection({ text: '修改 JSON 配置前先检查语法并保留现有字段',
    sessionId: 'scope-session', turnId: 'saved', projectKey: '/repo/project-a' })
  assert.equal(saved.ok, true)
  const shared = { sessionId: 'scope-session', turnId: 'active', prompt: 'JSON configuration parse syntax',
    maxBytes: 768, maxMethods: 2, maxGuards: 1 }
  const same = engine.prepareMidTurnRecall({ ...shared, projectKey: '/repo/project-a' })
  assert.equal(same.ok, true)
  assert.ok(same.context.includes('保留现有字段'), 'the same project can recall its saved rule')
  const other = engine.prepareMidTurnRecall({ ...shared, projectKey: '/repo/project-b' })
  assert.equal(other.ok, true)
  assert.equal(other.offered.length, 0, 'the project rule cannot leak into another project')
})

test('a second objectively repeated test stage queues one query and can use the remaining method slot', async () => {
  const id = 'mse-midturn-repeat-native'
  const host = await makeNativeHost([id])
  try {
    const session = host.sessions.get(id)
    const base = lesson({ id: '333333333333333333333333',
      instruction: '运行 Node 测试时先查看失败断言，再整理具体修复办法',
      applicability: '运行 Node 测试时', failurePattern: '测试断言失败', check: 'node --test checks.test.mjs' })
    const repeated = lesson({ id: '444444444444444444444444',
      instruction: 'After two consecutive suite validation passes, verify stage completion and report the result',
      applicability: 'suite validation stage', failurePattern: 'suite validation passed twice',
      check: 'node --test checks.test.mjs' })
    host.engine.store.transaction(doc => { doc.entries.push(base, repeated); return true })
    const queries = []
    const selectionTokens = []
    const originalPrepare = host.engine.prepareMidTurnRecall.bind(host.engine)
    host.engine.prepareMidTurnRecall = options => {
      queries.push(options)
      const selected = originalPrepare(options)
      selectionTokens.push(selected.contextTokens ?? 0)
      return selected
    }
    const { message, decision: first } = await host.start(session, 3,
      '请更新 README 并运行 Node 测试，整理失败项')
    const offeredText = decision => decision.messages.flatMap(item => item?.content ?? [])
      .filter(part => part.type === 'text').map(part => part.text).join('\n')
    assert.ok(offeredText(first).includes('查看失败断言'))
    assert.ok(!offeredText(first).includes('two consecutive suite validation passes'),
      'the repeat-only method is not included before the repeated stage exists')
    const receiptBefore = structuredClone(host.engine.store.read().receipts.at(-1))
    const passText = '✔ actual assertion (1ms)\nℹ tests 1\nℹ suites 0\nℹ pass 1\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 2\n'
    const pass = { isError: false, value: { kind: 'foreground', cwd: host.dir, exitCode: 0,
      signal: null, timedOut: false, aborted: false, timeoutMs: 60_000,
      stdout: { text: passText, truncated: false }, stderr: { text: '', truncated: false } } }
    await host.nativeTool(session, { turn: 3, step: 1, callId: 'test-stage-1',
      command: 'node --test checks.test.mjs', result: pass, resultText: passText })
    const second = await host.enter(session, 3, 2, [message])
    assert.equal(queries.length, 0, 'one check is not a repeated operation')
    await host.nativeTool(session, { turn: 3, step: 2, callId: 'test-stage-2',
      command: 'node --test checks.test.mjs', result: pass, resultText: passText })
    const third = await host.enter(session, 3, 3, [message])
    assert.equal(queries.length, 1, 'the second durable check queues one read-only query')
    assert.ok(queries[0].prompt.includes('suite validation'))
    assert.ok(!queries[0].prompt.includes('checks.test.mjs') && !queries[0].prompt.includes(passText),
      'operation retrieval uses only fixed task/category labels')
    assert.ok(offeredText(third).includes('two consecutive suite validation passes'),
      'the repeat-specific lesson is recalled at the next model step')
    await host.settlePrompt(session, 3, 3)
    assert.ok(receiptBefore.contextTokens + selectionTokens[0] <= 512,
      'the repeated-operation follow-up consumes only the remaining turn budget')
    assert.deepEqual(host.engine.store.read().receipts.at(-1), receiptBefore,
      'the later query does not rewrite the first request receipt')
    assert.equal(host.engine.store.read().entries.find(row => row.id === repeated.id).injected, 1)
    await host.nativeTool(session, { turn: 3, step: 3, callId: 'test-stage-3',
      command: 'node --test checks.test.mjs', result: pass, resultText: passText })
    await host.enter(session, 3, 4, [message])
    assert.equal(queries.length, 1, 'the same normalized operation class triggers at most once per turn')
    assert.ok(second.kind === 'enter')
  } finally { host.fiber.dispose() }
})

test('mid-turn setting changes across budget units skip the queued recall without throwing', async () => {
  const fixture = JSON.parse(readFileSync(
    new URL('../tests/fixtures/native-a3-diagnostic.json', import.meta.url), 'utf8'))
  const id = 'mse-midturn-budget-switch'
  const host = await makeNativeHost([id])
  try {
    const session = host.sessions.get(id)
    const { message } = await host.start(session, 91, '请更新 README 并检查 JSON 解析错误')
    let recallCalls = 0
    const original = host.engine.prepareMidTurnRecall.bind(host.engine)
    host.engine.prepareMidTurnRecall = options => { recallCalls += 1; return original(options) }
    host.engine.setRecallBudget({ unit: 'bytes', limit: 512 })
    const failed = { isError: false, value: { exitCode: 1, cwd: host.dir,
      stdout: { text: '', truncated: false }, stderr: { text: fixture.text, truncated: false } } }
    await host.nativeTool(session, { turn: 91, step: 1, callId: 'budget-switch-failure',
      command: 'python3 scripts/check_json.py', result: failed, resultText: 'Process failed with exit code 1.' })
    const next = await host.enter(session, 91, 2, [message])
    assert.equal(recallCalls, 0, 'a token-budget turn never passes old bytes into the new byte selector')
    assert.ok(host.engine.statusView().collection.skipped.some(row =>
      row.reason === 'mid_turn_budget_unit_changed'))
    assert.equal(next.kind, 'enter')
  } finally { host.fiber.dispose() }
})

test('failure recall requires an exact durable pair, refuses outside material, and releases a rejected reservation', async () => {
  const id = 'mse-midturn-pair-native'
  const host = await makeNativeHost([id])
  try {
    const session = host.sessions.get(id)
    const json = lesson({ id: '555555555555555555555555',
      instruction: '解析 JSON 前先检查并删除尾随逗号，再用 JSON.parse 验收',
      applicability: '解析 JSON 文件出现语法错误时', failurePattern: 'JSONDecodeError 尾随逗号',
      check: 'JSON.parse' })
    host.engine.store.transaction(doc => { doc.entries.push(json); return true })
    const queries = []
    const originalPrepare = host.engine.prepareMidTurnRecall.bind(host.engine)
    host.engine.prepareMidTurnRecall = options => {
      queries.push(options)
      return originalPrepare(options)
    }
    const fixture = JSON.parse(readFileSync(new URL('../tests/fixtures/native-a3-diagnostic.json', import.meta.url), 'utf8'))
    const { message } = await host.start(session, 7, '请更新 README 并运行 Node 测试，整理失败项')
    const failure = { isError: false, value: { exitCode: 1, cwd: host.dir,
      stdout: { text: '', truncated: false }, stderr: { text: fixture.text, truncated: false } } }

    await host.nativeTool(session, { turn: 7, step: 1, callId: 'not-yet-durable',
      command: 'python3 scripts/check_json.py', result: failure, persisted: false })
    await host.enter(session, 7, 2, [message])
    assert.equal(queries.length, 0, 'an in-memory failure without a durable native result cannot trigger recall')

    const wrongStep = session.append('tool/result', { turn: 7, step: 2,
      message: createToolResultMessage({ callId: 'not-yet-durable', isError: false,
        content: [{ type: 'text', text: 'Process failed with exit code 1.' }] }) }, { surfaceOp: 'append' })
    await host.emit('session/event', session, wrongStep)
    assert.equal(queries.length, 0, 'a result logged under a different step does not pair with the failure')

    const refusedMaterial = session.append('tool/result', { turn: 7, step: 1,
      message: createToolResultMessage({ callId: 'not-yet-durable', isError: false,
        content: [{ type: 'text', text: 'Diagnostic references /etc/passwd' }] }) }, { surfaceOp: 'append' })
    await host.emit('session/event', session, refusedMaterial)

    await host.nativeTool(session, { turn: 7, step: 2, callId: 'eligible-after-refusal',
      command: 'python3 scripts/check_json.py', result: failure })
    const recovered = await host.enter(session, 7, 3, [message])
    assert.equal(queries.length, 1, 'a rejected durable candidate releases the once-per-turn reservation')
    assert.ok(recovered.messages.some(item => item?.content?.some(part =>
      part?.type === 'text' && part.text.includes('删除尾随逗号'))))
  } finally { host.fiber.dispose() }
})

test('a real turn start stays valid after more than 400 same-turn step events', async () => {
  const id = 'mse-midturn-long-native'
  const host = await makeNativeHost([id])
  try {
    const session = host.sessions.get(id)
    const json = lesson({ id: '777777777777777777777777',
      instruction: '解析 JSON 前先检查并删除尾随逗号，再用 JSON.parse 验收',
      applicability: '解析 JSON 文件出现语法错误时', failurePattern: 'JSONDecodeError 尾随逗号',
      check: 'JSON.parse' })
    host.engine.store.transaction(doc => { doc.entries.push(json); return true })
    const queries = []
    const originalPrepare = host.engine.prepareMidTurnRecall.bind(host.engine)
    host.engine.prepareMidTurnRecall = options => {
      queries.push(options)
      return originalPrepare(options)
    }
    const fixture = JSON.parse(readFileSync(new URL('../tests/fixtures/native-a3-diagnostic.json', import.meta.url), 'utf8'))
    const { message } = await host.start(session, 9, '请更新 README 并运行 Node 测试，整理失败项')
    for (let step = 2; step <= 201; step += 1) {
      for (const type of ['step/start', 'step/end']) {
        await host.emit('session/event', session, session.append(type, { turn: 9, step }))
      }
    }
    await host.emit('session/event', session, session.append('step/start', { turn: 9, step: 202 }))
    assert.ok(session.seq > 400, 'the native event log exceeds the former active-turn lookback')
    const failure = { isError: false, value: { exitCode: 1, cwd: host.dir,
      stdout: { text: '', truncated: false }, stderr: { text: fixture.text, truncated: false } } }
    await host.nativeTool(session, { turn: 9, step: 202, callId: 'late-turn-failure',
      command: 'python3 scripts/check_json.py', result: failure })
    const next = await host.enter(session, 9, 203, [message])
    assert.equal(queries.length, 1, 'the stored turn/start sequence validates the same live turn without a tail scan')
    assert.ok(next.messages.some(item => item?.content?.some(part =>
      part?.type === 'text' && part.text.includes('删除尾随逗号'))))
  } finally { host.fiber.dispose() }
})

test('cancellation closes pending state and parallel sessions keep their triggers isolated', async () => {
  const cancelledId = 'mse-midturn-cancel-native'
  const firstId = 'mse-midturn-isolated-a'
  const secondId = 'mse-midturn-isolated-b'
  const host = await makeNativeHost([cancelledId, firstId, secondId])
  try {
    const json = lesson({ id: '666666666666666666666666',
      instruction: '解析 JSON 前先检查并删除尾随逗号，再用 JSON.parse 验收',
      applicability: '解析 JSON 文件出现语法错误时', failurePattern: 'JSONDecodeError 尾随逗号',
      check: 'JSON.parse' })
    host.engine.store.transaction(doc => { doc.entries.push(json); return true })
    const queries = []
    const originalPrepare = host.engine.prepareMidTurnRecall.bind(host.engine)
    host.engine.prepareMidTurnRecall = options => {
      queries.push(options)
      return originalPrepare(options)
    }
    const fixture = JSON.parse(readFileSync(new URL('../tests/fixtures/native-a3-diagnostic.json', import.meta.url), 'utf8'))
    const failure = { isError: false, value: { exitCode: 1, cwd: host.dir,
      stdout: { text: '', truncated: false }, stderr: { text: fixture.text, truncated: false } } }
    const cancelled = host.sessions.get(cancelledId)
    const cancelledStart = await host.start(cancelled, 1, '请更新 README 并运行 Node 测试，整理失败项')
    await host.nativeTool(cancelled, { turn: 1, step: 1, callId: 'cancelled-failure',
      command: 'python3 scripts/check_json.py', result: failure, persisted: false })
    await host.emit('session/event', cancelled, cancelled.append('turn/cancel', { turn: 1 }))
    const lateResult = cancelled.append('tool/result', { turn: 1, step: 1,
      message: createToolResultMessage({ callId: 'cancelled-failure', isError: false,
        content: [{ type: 'text', text: 'Process failed with exit code 1.' }] }) }, { surfaceOp: 'append' })
    await host.emit('session/event', cancelled, lateResult)
    await host.enter(cancelled, 1, 2, [cancelledStart.message])
    assert.equal(queries.length, 0, 'cancellation closes pending and late-persisted failure candidates')

    const first = host.sessions.get(firstId)
    const second = host.sessions.get(secondId)
    const firstStart = await host.start(first, 4, '请更新 README 并运行 Node 测试，整理失败项')
    const secondStart = await host.start(second, 4, '请更新 README 并运行 Node 测试，整理失败项')
    await host.nativeTool(first, { turn: 4, step: 1, callId: 'session-a-failure',
      command: 'python3 scripts/check_json.py', result: failure })
    await host.enter(second, 4, 2, [secondStart.message])
    assert.equal(queries.length, 0, 'session A cannot trigger a query in session B')
    const firstNext = await host.enter(first, 4, 2, [firstStart.message])
    assert.equal(queries.length, 1, 'session A can consume only its own paired trigger')
    assert.ok(firstNext.messages.some(item => item?.content?.some(part =>
      part?.type === 'text' && part.text.includes('删除尾随逗号'))))
    await host.nativeTool(second, { turn: 4, step: 2, callId: 'session-b-failure',
      command: 'python3 scripts/check_json.py', result: failure })
    await host.enter(second, 4, 3, [secondStart.message])
    assert.equal(queries.length, 2, 'session B can recall only after its own durable failure pair')
  } finally { host.fiber.dispose() }
})


test('an equivalent opening reserves its original budget before a later native todo guard', async () => {
  const prompt = '检查 JSON 文件字段'
  const instruction = '检查 JSON 文件字段时要求核对字段名称和顺序，导入和导出都要逐项核对，验收前请和原始数据比对'
  const configs = [{ maxContextBytes: 322, maxContextTokens: null }, { maxContextTokens: 162 }]
  for (const config of configs) {
    const id = 'tidy-native-budget'
    const host = await makeNativeHost([id], config)
    try {
      const { engine } = host
      const session = host.sessions.get(id)
      const saved = engine.recordCorrection({ sessionId: id, turnId: 'saved', text: instruction, applicability: prompt })
      engine.store.transaction(doc => {
        const rule = doc.entries.find(row => row.id === saved.id)
        doc.entries.push({ ...rule, id: 'mem_' + '7'.repeat(24) },
          { ...rule, id: 'mem_' + '8'.repeat(24), type: 'lesson', status: 'needs_revision',
            instruction: '检查 JSON 文件字段的旧方法已经失败', recurrences: 1 })
      })
      const original = engine.prepare({ sessionId: id, turnId: 'baseline', prompt })
      assert.equal(original.offered.length, 2)
      assert.equal(engine.tidyIdle(Date.now(), 0).done, true)
      let remaining
      const select = engine.prepareMidTurnRecall.bind(engine)
      engine.prepareMidTurnRecall = options => { remaining = options; return select(options) }
      const { decision } = await host.start(session, 1, prompt)
      assert.equal(decision.messages.flatMap(message => message.content ?? []).filter(part =>
        part.type === 'text' && part.text.includes(instruction)).length, 1)
      const receipt = engine.store.read().receipts.at(-1)
      assert.equal(receipt.offered.length, 1)
      await host.emit('session/event', session, session.append('todo/write', { todos: [{ status: 'in_progress', content: prompt }] }))
      const next = await host.enter(session, 1, 2, [])
      assert.equal(includesAdvice(next, '风险警示'), false)
      const tokenMode = config.maxContextTokens !== null
      const limit = tokenMode ? config.maxContextTokens : config.maxContextBytes
      const field = tokenMode ? 'maxTokens' : 'maxBytes'
      const cost = tokenMode ? 'contextTokens' : 'bytes'
      assert.equal(remaining[field], limit - original[cost], 'actual native next-step selection receives the old residual limit')
      const hypothetical = select({ ...remaining, [field]: limit - receipt[cost] })
      assert.equal(hypothetical.offered.at(0)?.mode, 'guard', 'charging only the shortened output would add a warning')
    } finally { host.fiber.dispose() }
  }
})
