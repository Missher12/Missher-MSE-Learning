import { priorTurnEnd } from './improvement-evidence.mjs'
/**
 * mse-rebuild · DSH plugin entry — the thin native wiring, on the released bundle's real
 * contracts (same plugin identity `mse-learning`, upgraded to the slim chain).
 *
 *   ctx.on('agent/pre-step')  — first-step recall and trusted user corrections; later stages use
 *                              the same turn's remaining advice budget.
 *   ctx.tools.guard()        — direct native style/config edits can wait once for a saved rule.
 *   ctx.on('tools/result')    — rc.4 facts: cancelled/timeout/error/exit precedence; development
 *                              checks stay count-only and pending until the session's exact
 *                              tool/result event is durable.
 *   ctx.on('session/event')   — reads active todo stages and validates persisted call/result pairs.
 *                              turn/end credits only
 *                              durable checks and settles reason.kind (aborted → cancelled).
 *   ctx.provide('mseRebuild') + ./remote Remotes — status read face and the human control face.
 *   idle wake — reflection/revision first, then the daily digest at/after local 23:00; persistent
 *              backlog catches up one idle wake at a time. No OS timer, no config system.
 *
 * Correction extraction preserves the explicit and observed source routes; only a candidate
 * with neither may recover its exact historical route from a bounded native session inspection.
 * Every route is frozen with the request and checked at commit, with a hard 60 s deadline and the
 * contract's output byte bound. Pause and dispose never commit.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { canInspect, inspectSource } from './session-observation.mjs'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { FAILURE_LESSON_MAX_BYTES } from '../src/failure-lessons.mjs'
import { usageTokens } from '../adapters/dsh/usage.mjs'
import { RebuildEngine, pathInside, TEMPORARY_SCOPE, REVISION_INTENT,
  structuredWorkOrderBoundary, validateManualRule } from './engine.mjs'
import { RECALL_INJECTION_PREFIX, RECALL_TOKEN_UNIT, resolveRecallBudget } from './recall-budget.mjs'
import { readModel, mseMessageSource, isMseSource } from './llm.mjs'
import { SENSITIVE_PATTERN, AUTHORITY_PATTERN } from '../src/failure-evidence.mjs'
import { runChecker, runDevelopmentChecker } from './checker.mjs'
import { adaptiveTaskFeatures, adaptiveTaskFeatureLabels } from './adaptive-recall.mjs'
import { approvedWorkflowCheck, manifestPlan, manifestResult, manifestTask, MANIFEST_BYTES, MANIFEST_PREFLIGHT,
  settleWorkflowCheck, workflowKey } from './workflow-checks.mjs'
import { noCommit } from './memory.mjs'
import { classifyMidTurnFailure, fileRecallStages, midTurnOperation, midTurnRecallPrompt,
  nativeFileChange, plannedRecallStage } from './mid-turn-recall.mjs'
import { verifyPythonJsonLoader } from './python-verifier.mjs'
import { verifyPythonReceiptContract } from './python-receipt-verifier.mjs'
import { apply as applyRemotes } from './remote.mjs'
import { localDayKey } from './time.mjs'
import { isMemoryStorageError, readBoundedMemoryFileBytes } from './storage.mjs'
import { isAbsolutePath, relativeInside } from './paths.mjs'

export const name = 'mse-learning'
export const inject = ['agents', 'tools', 'llm', 'dshHomePath', 'workspaceRegistry']

const STAGE_RECALL_DEFERRED = 'MSE_STAGE_RECALL_DEFERRED'
import { OP,record,evidenceTask } from './mse-core.mjs'
const mid=(...args)=>record(OP.interlude,args)
const native=(...args)=>record(OP.native,args)
const nativeJob=(input,handler)=>evidenceTask(24,input,handler)

const speechPolicy=(...input)=>record(OP.dialogue,input)
let compiledSpeech
function syntax(){
  if(!compiledSpeech){
    const {patterns,clean,units}=speechPolicy(0)
    const rules=Object.fromEntries(Object.entries(patterns).map(([id,args])=>[id,new RegExp(...args)]))
    compiledSpeech={rules,clean,units}
  }
  return compiledSpeech
}
// The grammar is pinned in the Rust kernel. V8 supplies exactly the
// ECMAScript regular-expression semantics used for historical admissions.
function trustedBody(text){
  const {rules,clean}=syntax()
  let out=String(text)
  for(const [mode,key,arg] of clean){
    const rx=rules[key]
    switch(mode){
      case 'replace':out=out.replace(rx,arg);break
      case 'omitLines':out=out.split('\n').filter(s=>!rx.test(s)&&!rules[arg].test(s)).join('\n');break
      case 'captureUnless':
        out=out.replace(rx,(_,inner)=>inner!==undefined&&!rules[arg].test(inner)?inner:' ')
        break
      default:throw Error('mse_speech_recipe')
    }
  }
  return out
}
function immediateRule(text){
  const {rules}=syntax()
  const found=rules.CORRECTION_PATTERN.exec(trustedBody(text))
  return found===null?null:speechPolicy(1,{lead:found[1],body:found[2],
    temporary:TEMPORARY_SCOPE.test(text),scoped:rules.SCOPED_PATTERN.test(text)})
}
function naturalRule(text,exists){
  const {rules,units}=syntax(),captures=[]
  let used=0
  for(const [phrase]of trustedBody(text).matchAll(rules.CLAUSE_SPLIT)){
    const end=rules.QUESTION_CLAUSE.test(phrase),question=rules.QUESTION_WORDS.test(phrase)
    if(end||question)continue
    captures.push([phrase.slice(0,units),end,question])
    used+=phrase.length
    if(used>=units)break
  }
  const material=speechPolicy(2,captures)
  const revises=material!==''&&REVISION_INTENT.test(material)&&exists(text)
  const flags=Array.from(material.matchAll(rules.CLAUSE_SPLIT),([s])=>[
    rules.CORRECTION_SIGNAL.test(s),rules.CORRECTION_DIRECTIVE.test(s)])
  return speechPolicy(3,flags,revises)?{material,revises}:null
}

const sourceRoutePolicy=(...args)=>record(OP.intake,args)
// Never pass a transcript over the ABI. Only bounded route labels and
// indexed event metadata are needed to prove the first step of a turn.
const sourceLabel=s=>typeof s==='string'?s.slice(0,65):undefined
const sourceNumber=value=>typeof value==='number'?value:undefined
function routeHeaderFields(config){
  return {provider:sourceLabel(config?.provider),model:sourceLabel(config?.model),
    reasoningEffort:sourceLabel(config?.reasoningEffort)}
}
function recoveryEvent(event){
  const type=sourceLabel(event?.type),data=event?.data
  if(type==='request/header')return {type,reason:sourceLabel(data?.reason),config:routeHeaderFields(data?.header?.config)}
  const fact={type,turn:sourceNumber(data?.turn),step:sourceNumber(data?.step)}
  if(type==='assistant/message'){
    const source=data?.message?.source
    fact.source={kind:sourceLabel(source?.kind),provider:sourceLabel(source?.provider),model:sourceLabel(source?.model)}
    fact.interrupted=data?.interrupted===true
  }
  if(type==='turn/end')fact.completed=data?.reason?.kind==='completed'
  return fact
}
function sourceTurnRoutes(session,candidates,signal){
  if(!Array.isArray(candidates)||!sourceRoutePolicy(5,candidates.length)||typeof session?.eventAt!=='function')return []
  const out=evidenceTask(32,{op:2,turns:candidates.map(c=>sourceLabel(c.turnId)),seq:sourceNumber(session.seq)},
    (action,arg)=>{
      signal?.throwIfAborted()
      if(action===7)return null
      if(action!==6)throw Error('mse_recovery_service')
      const [start,count]=arg
      return Array.from({length:count},(_,i)=>recoveryEvent(session.eventAt(start+i)))
    })
  return out.map(([i,route])=>({...candidates[i],route}))
}

const PYTHON_GUIDANCE_EXPLICIT_OPT_OUT = /(?:\b(?:do not|don't|never|skip)\s+(?:run|execute|test|verify|validate|check)\b|(?:不(?:要|用|必|需|需要)?|无需)(?:执行|运行|验收|验证|测试|检查|调用|跑)|(?<!不要)(?<!别)(?:只|仅)(?:解释|说明)(?:原因|背景)?(?:即可|就好)?)/iu
const PYTHON_VERIFIER_RUNTIME_GUIDANCE = '仅在本次任务需要执行或验收这条当前 Python/BOM 方法时，才调用 `mse_verify_python` 一次。纯问答或仅解释时不要调用；用户明确要求不执行、不验收时也不要调用。可先只读定位脚本读取的 JSON `inputPath`，再用当前方法原样的 `verification.check` 和 workspace-relative 路径调用。不要用 bash 重跑原始命令，也不要用 bash 退出码或自行打印的内容代替工具结果。路径不确定或结果为 `unknown` 时按未验证报告，不得称为通过。'
const PYTHON_RECEIPT_RUNTIME_GUIDANCE = '仅在本次任务需要执行或验收这条双入口 receipt 方法时，才调用 `mse_verify_python_receipt` 一次。传入当前方法原样的 `verification.check`，以及从本次明确关联的项目上下文只读定位到的 workspace-relative `projectManifest`；项目身份不清楚时按 unknown 处理。工具只读 manifest 与 receipts，并在宿主 active 插件和 bundle 声明唯一关联时采信实际版本，不猜 expectedVersion，也不把 manifest.version 当已加载版本。按当前方法获授权修复 receipt 时保留 candidateFile 与其它字段；工具只验证，不改脚本、结果或材料来凑通过。它会运行 intake.py 与同目录 counter.py 的原始入口并验证各自实际读取的 receipt。路径不确定或结果为 `unknown` 时按未验证报告。'

const textsOf = message => (message?.content ?? [])
  .filter(part => part?.type === 'text').map(part => part.text ?? '')
const PYTHON_VERIFIER_TOOL = 'mse_verify_python'
const PYTHON_VERIFIER_CHECK = 'python-json-loader-v1'
const PYTHON_RECEIPT_TOOL = 'mse_verify_python_receipt'
const PYTHON_RECEIPT_CHECK = 'python-receipt-contract-v1'

export function apply(ctx, config = {}) {
  const stateRoot = typeof ctx.dshHomePath === 'function'
    ? ctx.dshHomePath('mse-learning')
    : (typeof config.stateRoot === 'string' ? config.stateRoot : null)
  if (typeof stateRoot !== 'string' || stateRoot.length === 0) {
    throw new Error('mse-learning(rebuild): the host must provide dshHomePath')
  }
  const engine = new RebuildEngine({ stateRoot, now: () => Date.now() })
  const rsiTraceRows = []
  const rsiProbeTurns = new Map()
  const traceHash = value => createHash('sha256').update(value).digest('hex')
  const midTurnMessageHash = message => traceHash(JSON.stringify({
    role: message?.role ?? null, source: message?.source ?? null, content: message?.content ?? null,
  }))
  const traceTurnKey = (sessionId, turnId) => traceHash(JSON.stringify([String(sessionId), String(turnId)]))
  const pythonGuidanceByAgent = new WeakMap()
  const pythonGuidanceAgentsByTurn = new Map()
  const clearPythonGuidanceAgent = agent => {
    if (agent === null || typeof agent !== 'object') return
    const current = pythonGuidanceByAgent.get(agent)
    if (current === undefined) return
    pythonGuidanceByAgent.delete(agent)
    const key = traceTurnKey(current.sessionId, current.turnId)
    const agents = pythonGuidanceAgentsByTurn.get(key)
    agents?.delete(agent)
    if (agents?.size === 0) pythonGuidanceAgentsByTurn.delete(key)
  }
  const rememberPythonGuidanceTurn = (agent, sessionId, turnId, prompt, inheritedAllowed = false) => {
    if (agent === null || typeof agent !== 'object' || sessionId === undefined || turnId === undefined) return
    clearPythonGuidanceAgent(agent)
    const hasCurrentPrompt = typeof prompt === 'string' && prompt.trim() !== ''
    const allowed = hasCurrentPrompt
      ? !PYTHON_GUIDANCE_EXPLICIT_OPT_OUT.test(trustedBody(prompt)) : inheritedAllowed === true
    const turnKey = traceTurnKey(sessionId, turnId)
    pythonGuidanceByAgent.set(agent, { sessionId: String(sessionId), turnId: String(turnId), allowed })
    const agents = pythonGuidanceAgentsByTurn.get(turnKey) ?? new Set()
    agents.add(agent)
    pythonGuidanceAgentsByTurn.set(turnKey, agents)
  }
  const clearPythonGuidanceTurn = (sessionId, turnId) => {
    const key = traceTurnKey(sessionId, turnId)
    for (const agent of pythonGuidanceAgentsByTurn.get(key) ?? []) pythonGuidanceByAgent.delete(agent)
    pythonGuidanceAgentsByTurn.delete(key)
  }
  const rsiTraceView = () => ({ processLocal: true, restartClears: true,
    recent: rsiTraceRows.slice().reverse().map(row => ({ ...row })) })
  let runtimeReadReason = null
  let runtimeWriteReason = null
  let staleWorkReconciled = false
  let digestInitialized = false
  const writeWarningCodes = new Set(['capacity', 'lock_busy', 'durability_unconfirmed',
    'state_unavailable', 'transaction_async', 'transaction_reentry',
    'ENOSPC', 'EIO', 'EACCES', 'EROFS'])
  engine.store.onCommit = durability => {
    if (durability === 'confirmed') {
      runtimeWriteReason = null
      runtimeReadReason = null
    } else runtimeWriteReason = 'durability_unconfirmed'
  }
  const noteStorageFailure = (error, reason, operation = 'write') => {
    if (operation === 'write' && writeWarningCodes.has(error.code)) runtimeWriteReason = error.code
    else runtimeReadReason = error.code
    engine.noteCollectionSkip(reason)
  }
  const safeStoreAction = (reason, action, operation = 'write') => {
    try { return action() } catch (error) {
      if (!isMemoryStorageError(error)) throw error
      noteStorageFailure(error, reason, operation)
      return null
    }
  }
  const readRsiStore = () => {
    try { return engine.store.readProbeInputs() } catch (error) {
      if (!isMemoryStorageError(error)) throw error
      return null
    }
  }

  // The SDK assembles the model-facing tool schema before agent/pre-step and refreshes dynamic
  // context after it. Keep this optional runtime capability separate from learned recall; the
  // provider rechecks the exact current-turn offer every time the SDK refreshes the context.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['systemPrompt'], runtimeCtx => {
      const systemPrompt = runtimeCtx?.systemPrompt
      if (typeof systemPrompt?.context !== 'function') return
      const teamOrder = systemPrompt.getContextOrder?.('TEAM_IDENTITY')
      systemPrompt.context({
        name: 'mse-python-verifier-choice',
        order: Number.isFinite(teamOrder) ? teamOrder + 1 : 126,
        text: ({ agent } = {}) => {
          const state = agent === null || typeof agent !== 'object' ? null : pythonGuidanceByAgent.get(agent)
          if (state?.allowed !== true) return ''
          const receiptOffers = safeStoreAction('store_unavailable', () =>
            engine.developmentRelevantOffers({ sessionId: state.sessionId, turnId: state.turnId,
              checkId: PYTHON_RECEIPT_CHECK }), 'read') ?? []
          if (receiptOffers.length === 1) return PYTHON_RECEIPT_RUNTIME_GUIDANCE
          const offers = safeStoreAction('store_unavailable', () =>
            engine.developmentRelevantOffers({ sessionId: state.sessionId, turnId: state.turnId,
              checkId: PYTHON_VERIFIER_CHECK }), 'read') ?? []
          return offers.length === 1 ? PYTHON_VERIFIER_RUNTIME_GUIDANCE : ''
        },
      })
    })
  }
  // Trace only the small, named fields of admitted events. Even an unknown
  // result cannot put an arbitrary message, selector or path into the view.
  const traceFields=({policyId,entryId,version,at})=>({policyId,entryId,version,at})
  const tracePlan=(kind,key,fields)=>record(OP.trace,[kind,key,fields])
  const appendTrace=plan=>{
    if (!plan) return
    const [limit,,rows]=plan
    for(const row of rows){
      row.at??=Date.now()
      rsiTraceRows.push(row)
      if(rsiTraceRows.length>limit) rsiTraceRows.shift()
    }
  }
  const recordRsiTrace=(turnKey,stage,reason,details={})=>{
    if(!rsiProbeTurns.has(turnKey))return
    appendTrace(tracePlan(0,turnKey,{stage,reason,...traceFields(details),result:details.result,outcome:details.outcome}))
  }
  const rememberRsiProbe=probe=>{
    if (!probe) return false
    const key=probe.turnKey
    const plan=tracePlan(1,key,{tracked:rsiProbeTurns.has(key),size:rsiProbeTurns.size,at:probe.at,
      policies:[...(probe.activePolicies??[]),...(probe.shadowPolicies??[]),...(probe.controlPolicies??[])],
      offered:[...(probe.offered??[]),...(probe.baselineOffers??[])].map(e=>({id:e?.id,version:e?.version}))})
    if(!plan)return false
    if(plan[1])rsiProbeTurns.delete(rsiProbeTurns.keys().next().value)
    rsiProbeTurns.set(key,true)
    appendTrace(plan)
    return true
  }
  const recordRsiPending=key=>{
    if(!rsiProbeTurns.has(key))return
    const doc=readRsiStore()
    const probe=doc?.recallStrategy.adaptive.probes.find(r=>r.turnKey===key)
    appendTrace(tracePlan(2,key,{available:doc!==null,
      signals:probe?.pending.map(row=>({...traceFields(row),reason:row.reason}))}))
  }
  const recordRsiSettlement=(key,fallback)=>{
    if(!rsiProbeTurns.has(key))return
    const doc=readRsiStore()
    appendTrace(tracePlan(3,key,{available:doc!==null,fallback,
      stored:doc?.turnFacts.find(row=>row.turnKey===key)?.outcome,
      decisions:doc?.recallStrategy.adaptive.decisions.filter(row=>row.turnKey===key)
        .map(row=>({...traceFields(row),reason:row.reason,result:row.result}))}))
    rsiProbeTurns.delete(key)
  }
  const statusView = () => {
    const view = engine.statusView()
    const withRuntimeFlight = result => running?.kind === 'manual-command'
      ? { ...result, inFlight: [...(Array.isArray(result.inFlight) ? result.inFlight : []),
        { kind: 'manual-command', at: running.at }] }
      : result
    if (view.storage?.available === false) return withRuntimeFlight({ ...view, rsiDiagnostics: rsiTraceView() })
    runtimeReadReason = null // a successful read clears only read-side degradation
    if (view.storage?.available === true && runtimeWriteReason !== null) {
      return withRuntimeFlight({ ...view, storage: { ...view.storage, reason: runtimeWriteReason },
        rsiDiagnostics: rsiTraceView() })
    }
    return withRuntimeFlight({ ...view, rsiDiagnostics: rsiTraceView() })
  }
  const ensureStoreReady = (validateSnapshot = true) => {
    let operation = 'write'
    try {
      if (!staleWorkReconciled) {
        try { engine.abandonStale(); staleWorkReconciled = true }
        catch (error) { if (error?.committed === true) staleWorkReconciled = true; throw error }
      } else if (validateSnapshot) {
        operation = 'read'
        engine.store.assertReadable()
      }
      if (!digestInitialized) {
        operation = 'write'
        try { engine.syncDigest(); digestInitialized = true }
        catch (error) { if (error?.committed === true) digestInitialized = true; throw error }
      }
      runtimeReadReason = null
      return true
    } catch (error) {
      if (!isMemoryStorageError(error)) throw error
      noteStorageFailure(error, 'store_unavailable', operation)
      return false
    }
  }
  // Settings arrive either as plain values (embedded/test host) or as volatile schemastery
  // fields with .get() (the real Cordis config resolution). Both are read the same way.
  const setting = (name, fallback) => {
    const raw = config?.[name]
    const value = typeof raw?.get === 'function' ? raw.get() : raw
    return value === undefined || value === null ? fallback : value
  }
  let dailyHour = 23
  let wakeMs = 10 * 60_000
  let wakeTimer = null
  const refreshSettings = () => {
    const provider = setting('modelProvider', null)
    const model = setting('modelId', null)
    const effort = setting('reasoningEffort', '')
    const mode = setting('improvementMode', 'adaptive')
    engine.improvementMode = ['fixed', 'adaptive', 'paused'].includes(mode) ? mode : 'paused'
    try {
      engine.setRoute(typeof provider === 'string' && provider !== '' && typeof model === 'string'
        && model !== ''
        ? { provider, model, ...(effort === '' ? {} : { reasoningEffort: effort }) }
        : null)
    } catch { engine.setRoute(null) }
    // The settings switch never touches the DURABLE user pause: flipping `enabled` cannot undo a
    // pause a person set from the page, and installing cannot silently enable background work
    // that was switched off before the upgrade.
    // The released bundle's switch name stays loadable: an existing reflectionEnabled:false keeps
    // reflection, revision AND daily summaries off after the upgrade — no calls, no late commits
    // (finishWork/abortWork re-read this at commit). `enabled` and the durable user pause keep
    // their separate, already-fixed semantics.
    engine.setSettingsEnabled(setting('enabled', true) === true
      && setting('reflectionEnabled', true) !== false)
    if (Number.isSafeInteger(setting('dailyHour', null))) dailyHour = setting('dailyHour', 23)
    const interval = setting('wakeIntervalMs', 600_000)
    if (Number.isSafeInteger(interval) && interval >= 60_000 && interval <= 3_600_000 && interval !== wakeMs) {
      wakeMs = interval
      if (wakeTimer !== null) scheduleWake()
    }
    const bytes = setting('maxContextBytes', null)
    const effectiveBytes = Number.isSafeInteger(bytes) && bytes >= 128 && bytes <= 1536 ? bytes : 768
    engine.maxContextBytes = effectiveBytes
    const tokens = setting('maxContextTokens', null)
    engine.setRecallBudget(resolveRecallBudget({ maxContextBytes: effectiveBytes,
      maxContextTokens: Number.isSafeInteger(tokens) ? tokens : null }))
  }
  refreshSettings()
  const disposers = []
  // MSE22-FIX1: bounded per-(session,turn) diagnostic slots fed by the real event stream.
  const diagnosticSlots = new Map()
  let disposed = false
  let running = null // the ONE in-process model slot; freed only after the request exited
  const foregroundTurns = new Map()
  let sessionQuery = null
  let sessionPersistence = null
  let routeRecoveryController = null
  const routeRecoveryAttempted = new Set()
  const turnHasFailure = new Map()
  const MID_TURN_STATE_LIMIT = 128
  const midTurnStates = new Map() // bounded, ephemeral full-turn budget and safe task labels
  const pendingMidTurnResults = new Map() // exact native call/result candidates; never raw output
  const deferredStageCalls = new WeakSet()
  const closedMidTurnKeys = new Set() // replay/cancel/end tombstones prevent budget reinitialization
  const midTurnKey = (sessionId, turnId) => `${sessionId}\u0000${String(turnId)}`
  const dropMidTurnState = key => {
    midTurnStates.delete(key)
    pendingMidTurnResults.delete(key)
  }
  const closeMidTurnState = key => {
    dropMidTurnState(key)
    closedMidTurnKeys.add(key)
    if (closedMidTurnKeys.size > 256) closedMidTurnKeys.delete(closedMidTurnKeys.values().next().value)
  }
  // Turns whose CURRENT material the host cannot permit (explicit outside-file references):
  // no learning side effect at all — not immediate saves, not the queue, not turnFacts, and
  // turn/end must not rebuild facts for them either. Bounded to stay bounded.
  const rejectedTurns = new Set()

  // First start over a legacy lessons-v1.json in the SAME native data directory imports it
  // read-only and idempotently — the person never has to find a hidden import interface.
  const legacyPath = join(stateRoot, 'lessons-v1.json')
  if (existsSync(legacyPath)) {
    try { engine.importOld(readFileSync(legacyPath, 'utf8'), 'startup') } catch { /* source unreadable: skip, file untouched */ }
  }
  ensureStoreReady()

  const sessionIdOf = session => {
    const id = session?.id ?? session?.header?.id
    return typeof id === 'string' && id !== '' ? id : undefined
  }
  const nativeTurnIsActive = (session, turn, startSeq) => {
    if (!Number.isSafeInteger(turn) || !Number.isSafeInteger(startSeq) || startSeq < 0
      || foregroundTurns.get(sessionIdOf(session)) !== String(turn)
      || typeof session?.eventAt !== 'function' || !Number.isSafeInteger(session?.seq)
      || startSeq >= session.seq) return false
    const start = session.eventAt(startSeq)
    return start?.type === 'turn/start' && String(start.data?.turn) === String(turn)
  }
  const nativeTurnStartSeq = (session, turn) => {
    if (!Number.isSafeInteger(turn) || foregroundTurns.get(sessionIdOf(session)) !== String(turn)
      || typeof session?.eventAt !== 'function' || !Number.isSafeInteger(session?.seq)) return null
    let startSeq = -1
    for (let i = session.seq - 1, seen = 0; i >= 0 && seen < 400; i -= 1, seen += 1) {
      const event = session.eventAt(i)
      if (event?.type === 'turn/start' && String(event.data?.turn) === String(turn)) {
        startSeq = i
        break
      }
      if (['turn/end', 'turn/cancel'].includes(event?.type)
        && String(event.data?.turn) === String(turn)) return null
    }
    if (startSeq < 0) return null
    for (let i = startSeq + 1, seen = 0; i < session.seq && seen < 400; i += 1, seen += 1) {
      const event = session.eventAt(i)
      if (String(event?.data?.turn) === String(turn)
        && ['assistant/message', 'assistant/attempt', 'request/header', 'tool/call', 'tool/result']
          .includes(event?.type)) return null
    }
    return startSeq
  }
  // ── workspace collection boundary (rc.4 workspaceRegistry: durable, realpath-canonical) ──
  // ONLY host-confirmed workspaces may produce MSE learning material. A missing or failing
  // registry means UNKNOWN attribution — collection stays conservatively off (readable reason,
  // never a guess). No path is ever hardcoded; nothing is auto-registered for convenience.
  // The platform's REAL temp roots, by realpath identity (mac: /tmp → /private/tmp; the
  // user temp dir under /private/var/folders; /var/tmp). A workspace whose ROOT sits at or
  // under one of these is the user's "not in workspace" scratch group — never learned, even
  // when the host registry lists it and its sessions. Not a name blacklist: real identity,
  // segment-safe; project-internal tmp FILES stay untouched.
  const TEMP_ROOTS = (() => {
    const seen = new Set()
    const candidates = process.platform === 'win32' ? [tmpdir()] : ['/tmp', '/var/tmp', tmpdir()]
    for (const candidate of candidates) {
      try { seen.add(realpathSync(candidate)) } catch { /* platform without this root */ }
    }
    return [...seen]
  })()
  const tempRootReal = real => pathInside(real, TEMP_ROOTS)

  function workspaceRoots() {
    // The service is DECLARED in `inject` (the real wiring). A host that nonetheless has the
    // service missing/inactive must fail CLOSED, not take down the host step:
    // (MSE16: reading it unguarded was exactly the frozen-15 host failure.)
    let registry = null
    try { registry = ctx.workspaceRegistry } catch { return null }
    if (registry === undefined || registry === null || typeof registry.list !== 'function') return null
    try {
      const rows = registry.list()
      if (!Array.isArray(rows)) return null
      const out = rows.map(row => ({
        path: typeof row?.path === 'string' ? row.path : '',
        sessionIds: new Set(Array.isArray(row?.sessionIds) ? row.sessionIds : []),
      })).filter(row => isAbsolutePath(row.path))
      // Valid permission = host-registered MINUS OS-temp roots (realpath identity, segment
      // safe). Dropped roots are counted, never their paths; old queued material from them
      // also loses source permission (this same list feeds the source guard).
      const kept = []
      let tempDropped = 0
      for (const row of out) {
        let real = row.path
        try { real = realpathSync(row.path) } catch { /* missing root: leave as-is */ }
        if (tempRootReal(real)) { tempDropped += 1; continue }
        kept.push(row)
      }
      if (tempDropped > 0) engine.noteCollectionSkip('temp_workspace_excluded', kept.length)
      // The read-only status face shows the REAL registry state — never a fake 0 when the
      // registry itself is unknown.
      engine.workspaceCount = kept.length
      return kept
    } catch {
      engine.workspaceCount = null // unknown is shown as unknown, not as zero workspaces
      return null
    }
  }
  // Nearest EXISTING ancestor's realpath decides containment — symlinks inside a workspace that
  // point outside resolve out; paths that cannot be resolved at all are NOT inside (conservative).
  const realInside = (candidate, roots) => {
    if (!isAbsolutePath(candidate)) return false
    let probe = candidate
    for (let i = 0; i < 8; i += 1) {
      let real = null
      try { real = realpathSync(probe) } catch { probe = dirname(probe); continue }
      return pathInside(real, roots.map(root => root.path))
    }
    return false
  }
  const routeCwdIdentity = (candidate, root) => {
    if (!isAbsolutePath(candidate) || !isAbsolutePath(root?.path)) return null
    try {
      const realCandidate = realpathSync(candidate)
      // The registry path is the declared boundary. Resolving it here would let a replaced
      // symlink root and a child cwd migrate together outside that original authorization.
      return pathInside(realCandidate, [root.path]) ? realCandidate : null
    } catch { return null }
  }
  const attribution = (sessionId, roots) => roots !== null
    && roots.some(root => root.sessionIds.has(sessionId))
  // Explicit outside-file references inside collected TEXT never ride in as learning material.
  const OUTSIDE_TOKEN = /(?:^|[\s"'`=,([])((?:[A-Za-z]:|\\\\|\/)[^\s"'`;|&<>(){}]+)/gu
  const REL_TOKEN = /(?:^|[\s"'`=,([])(\.\.[^\s"'`;|&<>(){}]*|\.[\\/][^\s"'`;|&<>(){}]+)/gu
  const QUOTED_PATH = /(["'`])((?:[A-Za-z]:[\\/]|\\\\|\/)[^\r\n]*?)\1/gu
  /** MSE22: bounded TAIL of the native final assistant text — ≤512 UTF-16 units AND ≤1024 UTF-8
   *  bytes, sliced on code points so a non-BMP character is never split. */
  // Only the final 513 UTF-16 units can contribute. Keep one extra
  // unit for a surrogate pair straddling the 512-unit boundary.
  const boundedDiagnosticTail=text=>native(13,String(text??'').slice(-513))

  /** MSE22-FIX2: for the ASSISTANT_REPORT diagnostic input ONLY, neutralize legitimate standalone
   *  Markdown fence marker lines (language tag included) so ordinary ```json blocks are not
   *  mistaken for an authority/format attack. Fence BODY and every other character stay intact —
   *  quoted content, commands, negations and conditions are never removed. */
  const neutralizeFenceMarkers = text => String(text ?? '')
    .replace(/^[ \t]*`{3,}[A-Za-z0-9_+.-]*[ \t]*$/gmu, '')

  const textMentionsOutside = (text, roots, cwd) => {
    let outside = false
    // Preserve complete quoted paths with spaces when checking, instead of testing a prefix.
    const at = String(text ?? '').replace(QUOTED_PATH, (_whole, _quote, path) => {
      if (!realInside(path, roots)) outside = true
      return ' '
    })
    if (outside) return true
    if (at === '') return false
    for (const token of at.matchAll(OUTSIDE_TOKEN)) {
      if (!realInside(token[1], roots)) return true
    }
    const rel = [...at.matchAll(REL_TOKEN)].map(token => token[1])
    if (rel.length > 0) {
      // A relative file reference is only provable against a known, absolute cwd; with an
      // unverifiable origin, explicit ../ or ./ references are refused (no path guessing).
      if (!isAbsolutePath(cwd)) return true
      for (const token of rel) {
        if (!realInside(join(cwd, token), roots)) return true
      }
    }
    return false
  }
  const cwdOf = session => typeof session?.header?.cwd === 'string' && session.header.cwd.length <= 512
    ? session.header.cwd : null
  // The session's own bounded event index answers "which turn owns this call" — not a guess.
  const turnOfCall = (session, callId) => {
    if (typeof session?.eventAt !== 'function' || !Number.isSafeInteger(session?.seq)) return null
    for (let i = session.seq - 1, seen = 0; i >= 0 && seen < 400; i -= 1, seen += 1) {
      const event = session.eventAt(i)
      if (event?.type === 'tool/call'
        && (event?.data?.callId === callId || event?.data?.rootCallId === callId)) return event.data.turn
    }
    return null
  }

  // CONTEXT-SCOPE-016 FIX1: REAL rc.4 event shapes. A user/message event is FLAT
  // ({role,content,source,id}) and carries NO turn; its turn is owned by the enclosing
  // turn/start…turn/end range. assistant/message is nested ({turn,step,message}). A message whose
  // turn boundary is outside the bounded window is omitted (never a fabricated/null turn).
  // Context is reference material only: user source must be the person, plugin/tool/reasoning/
  // title/quoted log text is not authority. Newlines/fences are preserved so quoted semantics
  // survive; only non-printing controls are normalised.
  const CONTEXT_CONTROL=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu
  const contextText=message=>textsOf(message).join('\n').replace(CONTEXT_CONTROL,' ').trim()
  function conversation(session,op,turn,messages,lastTrusted,roots){
    const before=lastTrusted===undefined||!Array.isArray(messages)?-1:messages.lastIndexOf(lastTrusted)
    const stop=before<0?(Array.isArray(messages)?messages.length:0):before
    const raw=[],ids=new Map(),texts=[]
    function descriptor(m){
      const handle=raw.push(m)-1
      return {handle,role:sourceLabel(m?.role),source:sourceLabel(m?.source?.kind),self:isMseSource(m?.source)}
    }
    const seq=typeof session?.eventAt==='function'?sourceNumber(session?.seq):undefined
    const response=evidenceTask(33,{op,seq,turn:Number(turn),stop},(kind,data)=>{
      switch(kind){
        case 1:return Array.from({length:data[1]},(_,j)=>{
          const event=session.eventAt(data[0]+j),type=sourceLabel(event?.type),d=event?.data
          const header={type,turn:sourceNumber(d?.turn),reason:sourceLabel(d?.reason?.kind)}
          if(op===0&&type==='user/message')Object.assign(header,descriptor(d))
          if(op===0&&type==='assistant/message')Object.assign(header,descriptor(d?.message))
          return header
        })
        case 2:return Array.from({length:data[1]},(_,j)=>{
          const m=messages[data[0]+j]
          return {...descriptor(m),turn:sourceNumber(m?.turn)}
        })
        case 3:{
          const text=contextText(raw[data])
          if(!ids.has(text))ids.set(text,texts.push(text)-1)
          return [ids.get(text),text.length]
        }
        case 4:return !!textMentionsOutside(texts[data],roots,cwdOf(session))
        default:throw Error('mse_context_service')
      }
    })
    if(op===1)return response
    return {items:response.items.map(({role,turn,id,source})=>({role,turn,text:texts[id],source})),reasons:response.reasons}
  }
  const collectCorrectionContext=(session,messages,lastTrusted,turn,roots)=>
    conversation(session,0,turn,messages,lastTrusted,roots)

  const MANUAL_COMMAND_USAGE = '用法：/mse <经验> 直接保存，/mse 从刚结束的任务整理。可在经验前加 --when "适用场景"，全局规则先加 --global。'
  const manualCommandError = reason => ({ kind: 'error', text: `${reason}\n${MANUAL_COMMAND_USAGE}` })
  const manualScopeError=(text,globalScope)=>{
    const {rules}=syntax()
    switch(speechPolicy(4,TEMPORARY_SCOPE.test(text),rules.TEMPORARY_LEAD.test(text),globalScope,
      rules.PROJECT_LEAD.test(text))){
      case 1:return manualCommandError('这条要求只适用于当前任务或工单，未保存为长期规则。')
      case 2:return manualCommandError('内容仅适用于本项目，未保存为全局规则。请去掉 --global 后按本项目保存。')
      default:return null
    }
  }
  const latestCommandTurn=session=>conversation(session,1,0)
  const manualWorkspace = session => {
    const sessionId = sessionIdOf(session)
    const cwd = cwdOf(session)
    if (sessionId === undefined || !isAbsolutePath(cwd)) return null
    const roots = workspaceRoots()
    if (roots === null) return null
    const workspace = roots.find(root => root.sessionIds.has(sessionId) && realInside(cwd, [root]))
    return workspace === undefined ? null : { sessionId, cwd, roots, workspace }
  }
  const manualReceipt = (text, projectKey, sessionId, condition) => {
    let stored
    try {
      if (!ensureStoreReady()) return manualCommandError('学习库当前不可读取或写入；未确认保存结果。')
      const saved = engine.recordCorrection({ text, sessionId, turnId: String(Date.now()),
        projectKey, environmentId: null, source: 'direct_user',
        // Preserve the user's exact source as a recall applicability anchor only when it fits
        // the existing field bound. Long rules remain intact in instruction; never truncate.
        applicability: condition ?? (text.length <= 160 ? text : ''),
        separateApplicability: condition !== null })
      if (saved.ok !== true) {
        if (saved.reason === 'entry_capacity') return manualCommandError('学习库已达到容量上限，未保存。')
        return manualCommandError('学习库拒绝了这条经验，未保存。')
      }
      stored = engine.store.read().entries.find(entry => entry.id === saved.id)
      if (stored === undefined) return manualCommandError('保存结果无法读取，暂不能提供可靠回执。')
      const scope = stored.visibility === 'global' ? '全局' : '本项目'
      const state = stored.status === 'retired' ? '已有相同记录（当前已停用，未修改）'
        : saved.duplicate ? '已存在相同规则，未覆盖' : '已保存用户规则'
      const scene = condition !== null && stored.applicability !== ''
        ? `\n适用场景：${stored.applicability}` : ''
      return { kind: 'success', text: `${state}\n范围：${scope}${scene}\n内容：${stored.instruction}\nID：${stored.id}` }
    } catch (error) {
      if (error?.code === 'invalid_rule') {
        return manualCommandError(condition === null
          ? '经验不符合保存限制，需为 8–240 个字符、最多 480 字节，且不能包含换行、敏感材料或授权信息。未保存。'
          : '经验或适用场景不符合保存限制。经验需为 8–240 个字符且最多 480 字节，适用场景需填非空短句且最多 160 个 UTF-16 单元。两者均不能包含换行、敏感材料或授权信息。未保存。')
      }
      if (isMemoryStorageError(error)) return manualCommandError('学习库当前不可用；未保存。')
      throw error
    }
  }
  // Opt-in experiment, valid only for this plugin instance. No model, no
  // arbitrary code, and no access to prompts or the history of the user.
  let studyReceipt = null
  let budgetReceipt = null
  let budgetProgress = null
  let coldProgress = null
  const budgetActions = ['budget', 'budget archive', 'budget cold', 'budget cold archive']
  // Method research is human-triggered. Never expose a path, script, test
  // input or evaluator through a model tool or the human control channel.
  function experimentRoot() {
    if (typeof ctx.dshHomePath !== 'function') return null
    const path = ctx.dshHomePath('mse-experiments')
    return typeof path === 'string' && resolve(path) === resolve(dirname(stateRoot), 'mse-experiments')
      && resolve(stateRoot) !== resolve(path) ? path : null
  }
  const experiment = async (input, invocation) => {
    const reject = code => ({ ok: false, code })
    if (disposed) return reject('inactive')
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).some(key => !['action', 'expected'].includes(key))) return reject('invalid')
    const { action, expected } = input
    const budgeting = Boolean(invocation) && budgetActions.includes(action)
    if (!budgeting && !['status', 'run', 'step', 'verify', 'rollback', 'restore', 'stop'].includes(action)) return reject('invalid')
    if (action === 'stop') {
      if (running?.method) running.lifetime.abort()
      return { ok: true, stopping: !!running?.method }
    }
    const read = action === 'status'
    if (!read && !invocation && !(Number.isSafeInteger(expected) && expected >= 0)) return reject('invalid')
    if (!read && (running || foregroundTurns.size)) return reject('busy')
    const work = read ? null : { kind: 'manual-command', method: true, stage: 'start',
      at: Date.now(), lifetime: new AbortController() }
    if (work) running = work
    try {
      const root = experimentRoot()
      if (!root) return reject('unavailable')
      // The historical runner inspects its schema with planner calls on
      // first import. A paid validation must have no implicit warm-up.
      const run = budgeting ? null : (await import('./method-runner.mjs')).run
      if (read) {
        const result = await run(root, action)
        return { ok: true, ...result, busy: !!running?.method, stage: running?.method ? running.stage : null }
      }
      const signal = invocation?.signal ? AbortSignal.any([work.lifetime.signal, invocation.signal]) : work.lifetime.signal
      const guard = () => {
        if (disposed || signal.aborted || running !== work || foregroundTurns.size || Date.now() - work.at > 90000)
          throw Error('interrupted')
        refreshSettings()
        if (!engine.settingsEnabled || engine.improvementMode !== 'adaptive' || engine.paused ||
            (invocation && manualWorkspace(invocation.agent.session) === null)) throw Error('inactive')
      }
      guard()
      if (budgeting) {
        work.stage = 'budget'
        const { checkBudget, summarize } = await import('./budget-service.mjs')
        const cold = action === 'budget cold' || action === 'budget cold archive'
        const { receipt, next } = await checkBudget(root, action, { signal, guard, progress: cold ? coldProgress : budgetProgress })
        guard()
        if (cold) coldProgress = next
        else budgetProgress = next
        budgetReceipt = receipt
        return { ok: true, summary: summarize(receipt) }
      }
      const result = await run(root, action, { expected, signal, guard, progress: stage => {
        if (stage === 'saved') studyReceipt = null
        work.stage = stage
      } })
      if (action === 'rollback' || action === 'restore') studyReceipt = null
      return { ok: true, ...result, busy: false, stage: null }
    } catch (e) {
      return reject(['inactive', 'interrupted', 'empty', 'full', 'version-mismatch', 'changed', 'worker', 'missing-screen', 'checked'].includes(e?.message)
        ? e.message : 'evidence')
    } finally {
      if (work && running === work) running = null
    }
  }
  const methodCommand = async (invocation, input) => {
    const action = input === '--rsi' ? 'status' : input.replace(/^--rsi\s+/u, '')
    const result = await experiment({ action }, invocation)
    if (!result.ok) {
      if (result.code === 'checked' && action === 'budget cold') {
        return { kind: 'success', text: '本次已逐一复核全部方法。可用 /mse --rsi budget cold archive 重新检查。' }
      }
      if (result.code === 'checked') return { kind: 'success', text: '本次已检查全部可用方法。可用 /mse --rsi budget archive 重新复核。' }
      const reasons = { busy: '当前有任务，请空闲时再试。', inactive: '请启用自适应且解除暂停。',
        interrupted: '实验已中止，仅保留此前已验证的步骤。', empty: '没有可执行的撤回或恢复。',
        invalid: '可用 /mse --rsi status、step、run、verify、stop、rollback、restore、' + budgetActions.join('、') + '。',
        changed: '实验记录已变更，请重新查看。', 'version-mismatch': '实验与当前方法版本不匹配。',
        'missing-screen': '当前方法缺少可核对的单改记录。', full: '实验记录已满。' }
      return { kind: 'error', text: reasons[result.code] || '无法核验实验记录，已停止。' }
    }
    if (budgetActions.includes(action)) return { kind: 'success', text: result.summary }
    if (action === 'stop') return { kind: 'success', text: result.stopping ? '正在停止实验。' : '当前没有进行中的实验。' }
    const v = result.view
    const summary = ['已保留 ' + v.methods.length + '/' + v.limit + ' 个实验方法，每组 48 题。']
    if (v.after !== null) summary.push('内部检出 ' + v.before + ' → ' + v.after + '。')
    if (result.verification) summary.push('复核通过 ' + result.verification.checks + ' 项，历史回归 ' + result.verification.legacy + ' 项。')
    if (result.busy) summary.push('实验进行中。')
    if (v.stop) summary.push(({ budget: '已达到本轮上限。', 'rolled-back': '已撤回，使用 restore 恢复。',
      'no-gain': '未发现新收益。', 'failed-transfer': '未通过迁移验证。' })[v.stop])
    if (!v.methods.length && !v.stop && !result.busy) summary.push('使用 /mse --rsi run 开始。')
    return { kind: 'success', text: summary.join('') }
  }
  const runStudy = async (invocation, input) => {
    const fail = text => ({ kind: 'error', text })
    const ok = text => ({ kind: 'success', text })
    if (input === '--self-check --status')
      return ok(studyReceipt ? studyReceipt.summary : '当前没有实验方案。')
    if (!['--self-check --research', '--self-check --probe', '--self-check --reset'].includes(input))
      return fail('可使用 /mse --self-check --research、--probe、--status 或 --reset。未写入经验。')
    if (running || foregroundTurns.size) return fail('当前有任务，未开始实验。')
    if (input === '--self-check --reset') {
      studyReceipt = null
      return ok('已清除本次实验结果。')
    }
    const work = { kind: 'manual-command', at: Date.now(), lifetime: new AbortController() }
    running = work
    const guard = () => {
      if (disposed || work.lifetime.signal.aborted || invocation.signal?.aborted || running !== work ||
          foregroundTurns.size || Date.now() - work.at > 15000) throw Error('interrupted')
    }
    const check = () => {
      guard()
      refreshSettings()
      if (!engine.settingsEnabled || engine.improvementMode !== 'adaptive' || engine.paused ||
          manualWorkspace(invocation.agent.session) === null) throw Error('inactive')
    }
    try {
      check()
      const { checkSuite } = await import('./order.mjs')
      check()
      if (input === '--self-check --probe') {
        if (!studyReceipt) return fail('请先完成一次 --research。')
        const result = checkSuite(studyReceipt.report.suite)
        check()
        return result.failures.length ? fail('发现未通过的检查，未采用方案。') : ok('复测 48 项通过，学习库未写入。')
      }
      if (studyReceipt) return ok(studyReceipt.summary)
      const root = experimentRoot()
      const verified = root ? await (await import('./method-runner.mjs')).currentStudy(root, guard)
        : await (await import('./order-review.mjs')).inspect({ guard })
      check()
      studyReceipt = verified
      return ok(verified.summary)
    } catch (error) {
      return fail(error?.message === 'inactive' ? '实验需要启用自适应且未暂停。' : '实验中止，未替换结果。')
    } finally {
      if (running === work) running = null
    }
  }
  const executeManualCommand = async invocation => {
    const session = invocation?.agent?.session
    const turnState = latestCommandTurn(session)
    if (invocation?.signal?.aborted === true) return manualCommandError('命令已取消，未保存。')
    if (turnState?.kind === 'running') return manualCommandError('当前任务尚未结束，未保存。请等任务结束后再运行命令。')
    const source = manualWorkspace(session)
    if (source === null) return manualCommandError('当前会话或项目路径未获宿主确认，无法验证保存范围；未保存。')

    let rawInput = typeof invocation?.rawInput === 'string' ? invocation.rawInput : ''
    // The commands SDK keeps the one separator after `/mse` in rawInput. Remove that
    // delimiter only; any further whitespace belongs to the user's literal rule text.
    if (/^[\t\n\r ]/u.test(rawInput)) rawInput = rawInput.slice(1)
    if (/^--rsi/iu.test(rawInput.trim())) return methodCommand(invocation, rawInput.trim())
    if (/^--self-check(?:\s|$)/u.test(rawInput.trim())) return runStudy(invocation, rawInput.trim())
    let globalScope = false
    if (/^--global(?:[\t\n\r ]|$)/u.test(rawInput)) {
      globalScope = true
      rawInput = rawInput.slice('--global'.length)
      if (/^[\t\n\r ]/u.test(rawInput)) rawInput = rawInput.slice(1)
    }
    let condition = null
    if (/^[\t ]*--when(?:[\t\n\r ]|$)/u.test(rawInput)) {
      const parts = /^[\t ]*--when[\t ]+(?:"([^"\r\n]*)"|“([^”\r\n]*)”|「([^」\r\n]*)」)[\t ]([^\r\n]*)$/u.exec(rawInput)
      if (parts === null || parts[4].trim() === '') {
        return manualCommandError('请给适用场景加引号，并在引号后填写经验正文。未保存。')
      }
      condition = parts[1] ?? parts[2] ?? parts[3]
      rawInput = parts[4]
    }
    let text = rawInput
    if (text.trim() === '') {
      if (turnState?.kind !== 'ended' || !Number.isSafeInteger(turnState.turn)
        || turnState.turn >= Number.MAX_SAFE_INTEGER) {
        const reason = turnState?.kind === 'cancelled'
          ? '最近任务已取消，不能从它整理经验。' : '没有可确认的刚结束任务上下文。'
        return manualCommandError(reason)
      }
      if (running !== null || foregroundTurns.size > 0) {
        return manualCommandError('模型任务槽当前忙碌，未保存；请稍后重试，或使用 /mse <经验> 直接输入。')
      }
      if (!ensureStoreReady()) return manualCommandError('学习库当前不可用，未保存。')
      const collected = collectCorrectionContext(session, undefined, undefined, turnState.turn + 1, source.roots)
      const approved=speechPolicy(5,{reasons:collected.reasons,items:collected.items.map(({role,turn})=>({role,turn}))},turnState.turn)
      if(!Array.isArray(approved)){
        return manualCommandError(approved===1?'最近任务上下文过长，未保存。':'最近任务包含无法验证的来源或项目外材料，未保存。')
      }
      const userContext=approved.map(i=>trustedBody(collected.items[i].text).trim()).filter(Boolean)
      if (userContext.length === 0) return manualCommandError('最近任务没有足够清晰的用户内容可整理，未保存。')
      for (const item of userContext) {
        const refused = manualScopeError(item, globalScope)
        if (refused !== null) return refused
      }
      const route = invocation?.agent?.options
      if (typeof route?.provider !== 'string' || route.provider === ''
        || typeof route?.model !== 'string' || route.model === '') {
        return manualCommandError('当前代理没有可用的模型路由，无法整理最近任务。可使用 /mse <经验> 直接输入。')
      }
      if (disposed || invocation?.signal?.aborted === true) return manualCommandError('命令已取消，未保存。')
      const manualWork = { kind: 'manual-command', at: Date.now(), lifetime: new AbortController() }
      running = manualWork
      routeRecoveryController?.abort()
      try {
        const modelSignals = [manualWork.lifetime.signal, AbortSignal.timeout(60_000)]
        if (invocation?.signal !== undefined) modelSignals.unshift(invocation.signal)
        const request=speechPolicy(6,userContext)
        const answer = await readModel(ctx, { route: { provider: route.provider, model: route.model,
          ...(typeof route.reasoningEffort === 'string' && route.reasoningEffort !== ''
            ? { reasoningEffort: route.reasoningEffort } : {}) },
        ...request,prompt:JSON.stringify(request.prompt),signal:AbortSignal.any(modelSignals) })
        if (disposed) return manualCommandError('插件已卸载，未保存。')
        if (answer.truncated === true || answer.finishKind !== 'stop') {
          return manualCommandError('整理结果被截断或未正常结束，未保存；请使用 /mse <经验> 直接输入。')
        }
        if (invocation?.signal?.aborted === true || manualWork.lifetime.signal.aborted) {
          return manualCommandError('命令已取消，未保存。')
        }
        const afterState = latestCommandTurn(session)
        const afterSource = manualWorkspace(session)
        if(!speechPolicy(8,afterState,turnState.turn,afterSource?.cwd===source.cwd)){
          return manualCommandError('整理期间任务状态或项目来源发生变化，未保存。')
        }
        let composed
        try { composed = JSON.parse(answer.output) } catch { composed = null }
        const proof=userContext.join('\n')
        const verdict=speechPolicy(7,composed,proof)
        if(verdict===1)return manualCommandError('最近任务没有足够清晰、可复用的用户规则，未保存。')
        if(verdict!==0||validateManualRule({userText:proof,evidence:composed.evidence,instruction:composed.text})!==null){
          return manualCommandError('无法从最近任务整理出符合格式的经验，未保存。')
        }
        text = composed.evidence
      } catch (error) {
        if (disposed) return manualCommandError('插件已卸载，未保存。')
        if (isMemoryStorageError(error)) return manualCommandError('学习库当前不可用；未保存。')
        if (error?.code === 'cancelled' || error?.name === 'AbortError') {
          return manualCommandError('命令已取消，未保存。')
        }
        return manualCommandError('整理最近任务失败，未保存。可使用 /mse <经验> 直接输入。')
      } finally {
        if (running === manualWork) running = null
      }
    }
    if (text === '') return manualCommandError('没有提供经验内容。')
    for (const material of condition === null ? [text] : [text, condition]) {
      const refused = manualScopeError(material, globalScope)
      if (refused !== null) return refused
      if (textMentionsOutside(material, source.roots, source.cwd)) {
        return manualCommandError('内容引用了当前项目之外的路径或材料，未保存。')
      }
    }
    if (invocation?.signal?.aborted === true) return manualCommandError('命令已取消，未保存。')
    return manualReceipt(text, globalScope ? null : source.cwd, source.sessionId, condition)
  }

  // Suppressed duplicates still reserve the original slots and IDs, while receipts carry only shown offers.
  const reservedOffers = selection => [...(selection.offered ?? []), ...(selection.suppressed ?? [])]
  const reservedCost = selection => selection.reservation ?? selection
  const allowance=({budget,maxBytes,maxTokens,usedBytes,usedTokens,methodCount,guardCount,offered})=>
    ({budget,maxBytes,maxTokens,usedBytes,usedTokens,methodCount,guardCount,offered})
  const reservation=({ok,bytes,contextTokens,offered,suppressed,reservation})=>
    ({ok,bytes,contextTokens,offered,suppressed,reservation})
  const remainingRecall=(state,pending=[])=>mid(11,allowance(state),
    {unit:engine.recallBudget?.unit,limit:engine.recallBudget?.limit,bytes:engine.maxContextBytes},
    pending.map(reservation))
  const recallFits=(selection,budget)=>mid(12,selection&&reservation(selection),budget,
    typeof selection?.context==='string'?Buffer.byteLength(selection.context,'utf8'):null)
  const selectSupplement = (session, state, prompt, { onlyUserRules = false, reserved = [],
    reportMiss = false } = {}) => {
    const budget = remainingRecall(state, reserved)
    if(!mid(17,budget,!!reportMiss))return null
    const selected = engine.prepareMidTurnRecall({ sessionId: state.sessionId, turnId: state.turnId,
      projectKey: cwdOf(session), prompt, ...budget, onlyUserRules })
    if (recallFits(selected, budget)) return selected
    if (reportMiss) engine.noteCollectionSkip(selected.reason ?? 'mid_turn_recall_budget_rejected')
    return null
  }
  const deliverSupplement = (decision, state, selected, session, step) => {
    if (!recallFits(selected, remainingRecall(state))) return
    if(!mid(15,session?.seq,state.pendingInjections.length))return
    const message = createUserMessage({
      content: [{ type: 'text', text: `${RECALL_INJECTION_PREFIX}${selected.context}` }],
      source: mseMessageSource('instructions') })
    state.pendingInjections.push({ queuedAfterSeq: session.seq, step,
      messageHash: midTurnMessageHash(message),
      offered: selected.offered.map(({ id, version, mode }) => ({ id, version, mode })),
      bytes: selected.bytes,
      ...(Number.isSafeInteger(selected.contextTokens) ? { contextTokens: selected.contextTokens } : {}),
      budget: state.budget === null ? null : { ...state.budget } })
    Object.assign(state,mid(13,allowance(state),reservation(selected)))
    decision.messages = [...decision.messages, message]
  }
  const rememberStage = (state, key) => {
    if(!mid(16,state.checkedStages.has(key),state.checkedStages.size))return false
    state.checkedStages.add(key)
    return true
  }
  const activeStageState = session => {
    const sessionId = sessionIdOf(session)
    const turn = foregroundTurns.get(sessionId)
    if (turn === undefined) return null
    const state = midTurnStates.get(midTurnKey(sessionId, turn))
    return state !== undefined && nativeTurnIsActive(session, Number(turn), state.startSeq) ? state : null
  }
  const confirmMidTurnInjections = (session, event, sessionId) => {
    if (sessionId === undefined || !Number.isSafeInteger(event?.seq)
      || typeof session?.eventAt !== 'function') return
    const persisted = session.eventAt(event.seq)
    if (persisted?.seq !== event.seq || persisted.type !== event.type) return
    const turn = foregroundTurns.get(sessionId)
    if (turn === undefined) return
    const state = midTurnStates.get(midTurnKey(sessionId, turn))
    if (state === undefined || !nativeTurnIsActive(session, Number(turn), state.startSeq)) return
    if (persisted.type === 'user/message') {
      const message = persisted.data
      const source = message?.source
      if (message?.role !== 'user' || source?.kind !== 'plugin:mse-learning'
        || source?.form !== 'instructions' || Object.keys(source).length !== 2) return
      const messageHash = midTurnMessageHash(message)
      const queued = state.pendingInjections.find(row => row.messageSeq === undefined
        && row.queuedAfterSeq < persisted.seq && row.messageHash === messageHash)
      if (queued !== undefined) queued.messageSeq = persisted.seq
      return
    }
    if (!['assistant/message', 'assistant/attempt'].includes(persisted.type)) return
    const { turn: eventTurn, step } = persisted.data ?? {}
    if (eventTurn !== Number(state.turnId) || !Number.isSafeInteger(step)) return
    for (const queued of [...state.pendingInjections]) {
      if (queued.step !== step || !Number.isSafeInteger(queued.messageSeq)
        || queued.messageSeq >= persisted.seq) continue
      const result = safeStoreAction('mid_turn_recall_state_unavailable', () => engine.recordMidTurnInjection({
        sessionId: state.sessionId, turnId: state.turnId, offered: queued.offered,
        step, messageSeq: queued.messageSeq, promptSeq: persisted.seq,
        promptHash: queued.messageHash, bytes: queued.bytes, contextTokens: queued.contextTokens,
        budget: queued.budget,
      }))
      if (result !== null) {
        const index = state.pendingInjections.indexOf(queued)
        if (index >= 0) state.pendingInjections.splice(index, 1)
      }
    }
  }
  const captureActivePlan = (session, todos) => {
    const state = activeStageState(session)
    if (state === null || !Array.isArray(todos)) return
    // A todo/write event replaces the whole plan. Completed or removed stages
    // must stop contributing hints immediately.
    state.plannedStages.clear()
    const roots = workspaceRoots()?.filter(root => root.sessionIds.has(state.sessionId)) ?? []
    const cwd = cwdOf(session)
    if (!realInside(cwd, roots)) return
    for (const item of todos.slice(0, 64)) {
      if (item?.status !== 'in_progress') continue
      const stage = plannedRecallStage(item.content)
      if (stage === null || state.checkedStages.has(stage.key) || SENSITIVE_PATTERN.test(stage.prompt)
        || AUTHORITY_PATTERN.test(stage.prompt) || textMentionsOutside(stage.prompt, roots, cwd)) continue
      state.plannedStages.set(stage.key, stage.prompt)
      if (state.plannedStages.size >= 4) break
    }
  }

  // ── trusted user facts + recall injection ──────────────────────────────────────────────────
  disposers.push(ctx.on('agent/pre-step', async (payload, next) => {
    const session = payload?.agent?.session
    const sessionId = sessionIdOf(session)
    const turn = payload?.turn
    const guideAgent = payload?.agent
    const previousGuide = guideAgent !== null && typeof guideAgent === 'object'
      ? pythonGuidanceByAgent.get(guideAgent) : null
    clearPythonGuidanceAgent(guideAgent)
    const trustedForGuide = (payload?.messages ?? []).filter(message => message?.role === 'user'
      && message?.source?.kind === 'user' && !isMseSource(message.source))
    const guidePrompt = trustedForGuide.length === 0 ? ''
      : textsOf(trustedForGuide[trustedForGuide.length - 1]).join('\n')
    const sameGuideTurn = previousGuide !== undefined && previousGuide !== null
      && String(sessionId) === previousGuide.sessionId && String(turn) === previousGuide.turnId
    if (!disposed) rememberPythonGuidanceTurn(guideAgent, sessionId, turn, guidePrompt,
      sameGuideTurn && previousGuide.allowed)
    const decision = await next(payload)
    try {
    if (disposed || sessionId === undefined || turn === undefined) return decision
    if (payload?.step !== 1) {
      if (!Number.isSafeInteger(payload?.step) || payload.step < 2 || decision?.kind !== 'enter') return decision
      const turnNumber = Number(turn)
      const key = midTurnKey(sessionId, turn)
      const state = midTurnStates.get(key)
      if (state?.manifestTask && guidePrompt !== '') {
        const current = manifestTask(guidePrompt)
        if (current?.id !== state.manifestTask.id || current.private !== state.manifestTask.private) {
          state.manifestTask = null
          state.manifestRun = null
        }
      }
      if (state === undefined || (state.pendingCategories.length === 0 && state.plannedStages.size === 0
        && state.deferredStages.length === 0)) return decision
      if (!ensureStoreReady()) return decision
      const roots = workspaceRoots()
      if (!nativeTurnIsActive(session, turnNumber, state.startSeq)
        || roots === null || !attribution(sessionId, roots)) {
        state.pendingCategories.length = 0
        state.plannedStages.clear()
        state.deferredStages.length = 0
        engine.noteCollectionSkip(roots === null ? 'mid_turn_source_unavailable' : 'mid_turn_source_refused',
          roots?.length ?? 0)
        return decision
      }
      if (state.budget?.unit !== engine.recallBudget?.unit) {
        state.pendingCategories.length = 0
        state.plannedStages.clear()
        state.deferredStages.length = 0
        engine.noteCollectionSkip('mid_turn_budget_unit_changed')
        return decision
      }
      // A dispatched write was paused for this exact selection. Deliver it first,
      // then offer the same turn's result-driven and current-plan reminders.
      for (const { selection } of state.deferredStages.splice(0)) {
        deliverSupplement(decision, state, selection, session, payload.step)
      }
      const triggers = state.pendingCategories.splice(0)
      if (triggers.length > 0) {
        const prompt = midTurnRecallPrompt(state.taskLabels, triggers)
        deliverSupplement(decision, state, selectSupplement(session, state, prompt, { reportMiss: true }),
          session, payload.step)
      }
      for (const [key, prompt] of state.plannedStages) {
        if (rememberStage(state, key)) {
          deliverSupplement(decision, state, selectSupplement(session, state, prompt), session, payload.step)
        }
      }
      state.plannedStages.clear()
      return decision
    }
    if (!Number.isSafeInteger(Number(turn)) || !ensureStoreReady()) return decision
    // Only messages the HOST attributes to the person: role user, source kind user, and never
    // anything MSE or another plugin produced (quoted recall text must not re-learn itself).
    const trusted = (payload?.messages ?? []).filter(message => message?.role === 'user'
      && message?.source?.kind === 'user' && !isMseSource(message.source))
    const userText = trusted.flatMap(textsOf).join('\n')
    // Collection boundary: only host-confirmed workspace sessions produce learning facts.
    // The injection and route plumbing below still run — the boundary constrains MSE's own
    // collection and model inputs, never the host's normal work.
    const wsRoots = workspaceRoots()
    const inWorkspace = attribution(sessionId, wsRoots)
    let taskContext = []
    if (userText !== '' && !inWorkspace) {
      recordRsiTrace(traceTurnKey(sessionId, turn), 'admission', 'source_refused')
      engine.noteCollectionSkip(wsRoots === null ? 'registry_unavailable' : 'session_unattributed',
        wsRoots === null ? 0 : wsRoots.length)
    }
    const agentRoute = payload?.agent?.options
    let routeRecorded = false
    const previous = () => sessionIdOf(session) === sessionId ? priorTurnEnd(session, Number(turn)) : null
    const recordTurnFactsSeparately = () => {
      try {
        engine.recordTurnFacts({ sessionId, turnId: String(turn), taskSummary: userText.slice(0, 200), previous })
      } catch (error) {
        const code = typeof error?.code === 'string' ? error.code : ''
        if (code === 'invalid_memory' || code === 'capacity') {
          engine.noteCollectionSkip('turn_facts_rejected', wsRoots.length)
        } else if (code === 'state_unavailable') {
          engine.noteCollectionSkip('store_unavailable', wsRoots.length)
        } else throw error
      }
    }
    const recordCandidateSafely = options => {
      try { engine.recordCorrectionCandidate(options) } catch (error) {
        const code = typeof error?.code === 'string' ? error.code : ''
        if (code === 'invalid_memory' || code === 'invalid_candidate' || code === 'capacity') {
          engine.noteCollectionSkip('candidate_rejected', wsRoots.length)
        } else if (code === 'state_unavailable') {
          engine.noteCollectionSkip('store_unavailable', wsRoots.length)
        } else throw error
      }
    }
    if (userText !== '' && inWorkspace) {
      // UNIFIED material gate (stage-3b): collected material for THIS turn is screened for
      // explicit outside-file references BEFORE any learning side effect — immediate saves,
      // the candidate queue and turnFacts alike. Refusal is a readable skip reason (no path or
      // content in it); the agent's next step proceeds normally.
      if (textMentionsOutside(userText, wsRoots, cwdOf(session))) {
        recordRsiTrace(traceTurnKey(sessionId, turn), 'admission', 'material_refused')
        engine.noteCollectionSkip('turn_material_outside', wsRoots.length)
        if (rejectedTurns.size > 512) rejectedTurns.clear()
        rejectedTurns.add(`${sessionId}\u0000${String(turn)}`)
        return decision // the agent's normal step is untouched; only collection is refused
      }
    }
    if (userText !== '' && inWorkspace) {
      // ensureStoreReady() already checked this synchronous pre-step. No await or
      // learning write intervenes. Every transaction rereads the store under lock.
      // Reuse the same bounded, end-turn-checked context collector for task disambiguation.
      // The full current turn and each selected historical item have already passed the real
      // workspace/material gate before any lexical feature extraction or adaptive write.
      const ctxCollected = collectCorrectionContext(session, payload?.messages,
        trusted[trusted.length - 1], turn, wsRoots)
      taskContext = ctxCollected.items
      // Only the CURRENT request counts as a correction: the last trusted user message of this
      // turn — never older/history messages, and never a question (「以后谁负责…」 asks, it does
      // not instruct). No new recognition system: one position, one question test.
      const lastText = trusted.length > 0 ? textsOf(trusted[trusted.length - 1]).join('\n') : ''
      // The native user message has no durable "scheduled" or permission provenance. Protect a
      // work order from its full trusted text here, before either the immediate rule path or the
      // 1536-unit candidate material clamp. A clearly separate durable prefix is still handled
      // by the ordinary correction path below.
      const workOrder = structuredWorkOrderBoundary(lastText)
      const learningText = workOrder === null ? lastText : workOrder.independentText
      if (workOrder !== null) {
        recordCandidateSafely({ sessionId, turnId: String(turn), userText: lastText.slice(workOrder.start),
          cwd: cwdOf(session) ?? null })
      }
      let explicitCorrection = workOrder !== null && learningText === ''
      const direct=immediateRule(learningText)
      if(direct){
          const {clause,scoped}=direct
          // EXPECTED admission refusals (the engine's own char/byte/source rules — a long
          // multi-byte clause can exceed 480 UTF-8 bytes) must never escape through the host
          // hook: they become a readable no-immediate-save outcome, the agent's next step
          // returns normally, and other turns are unaffected. Unknown errors still propagate
          // (no blanket catch); the limits and validations stay exactly where they are, and
          // the ordinary bounded candidate path below sees the same material unchanged.
          try {
            engine.recordCorrection({ text: clause, sessionId, turnId: String(turn),
              projectKey:scoped?cwdOf(session):null })
            explicitCorrection = true
          } catch (error) {
            if (error?.code !== 'invalid_rule') throw error
            engine.noteCollectionSkip('immediate_rule_rejected', wsRoots.length)
          }
      }
      if(!explicitCorrection){
        const candidate=naturalRule(learningText,text=>engine.referencesExistingRule(text))
        if(candidate){
          const {material,revises}=candidate
          const messages = payload?.messages ?? []
          const lastUserIndex = messages.lastIndexOf(trusted[trusted.length - 1])
          let assistantBrief = null
          for (let i = lastUserIndex - 1; i >= 0; i -= 1) {
            if (messages[i]?.role === 'assistant') { assistantBrief = textsOf(messages[i]).join('\n'); break }
          }
          // An attributed session quoting/reading an OUTSIDE file may not smuggle its content
          // into the queue: explicit outside path references in the collected material or a
          // brief that cannot be proven inside → conservatively not collected (reason+count
          // only — no path, body or content hash persists).
          const cwdHere = cwdOf(session)
          if (textMentionsOutside(material, wsRoots, cwdHere)
            || (assistantBrief !== null && textMentionsOutside(assistantBrief, wsRoots, cwdHere))) {
            engine.noteCollectionSkip('material_outside_reference', wsRoots.length)
          } else {
            // MSE20: the audit write must never blow up the host turn on an EXPECTED shape
            // rejection (a mismatched producer/validator bound would otherwise throw here). The
            // same limits/validations stay in place: a rejected write becomes a readable skip
            // counter and the agent's next step returns normally. Unknown errors still propagate.
            recordCandidateSafely({ sessionId, turnId: String(turn), userText: material,
              assistantBrief, cwd: cwdHere ?? null, referenceText: revises ? learningText : null,
              context: ctxCollected.items, contextSkip: ctxCollected.reasons })
          }
        }
      }
      if (agentRoute === undefined) recordTurnFactsSeparately()
      else {
        try {
          engine.recordTurnFactsAndRoute({ sessionId, turnId: String(turn),
            taskSummary: userText.slice(0, 200), route: agentRoute, previous })
          routeRecorded = true
        } catch (error) {
          // Keep the old capacity partial-success contract: if facts fit but the route does not,
          // persist facts first, then let the standalone route write refuse at the same bound.
          if (error?.code !== 'capacity' || error?.committed === true) throw error
          recordTurnFactsSeparately()
        }
      }
    }
    // The host-reported route for THIS session becomes the frozen source of background work —
    // recorded with the session, never borrowed across projects, overridable only by settings.
    if (agentRoute !== undefined && !routeRecorded) engine.observeRoute({ sessionId, route: agentRoute })
    if (decision?.kind !== 'enter') return decision
    const prepared = engine.prepare({ sessionId, turnId: String(turn),
      projectKey: cwdOf(session), prompt: userText, taskContext,
      strategyEligible: userText !== '' && inWorkspace })
    if (prepared.offered?.length) engine.receiptSignal(sessionId, turn,
      inWorkspace && !rejectedTurns.has(sessionId + '\u0000' + String(turn)) ? 'running' : 'excluded')
    if (inWorkspace && userText !== '' && prepared.rsiProbe !== undefined) {
      rememberRsiProbe(prepared.rsiProbe)
    }
    const stateKey = midTurnKey(sessionId, turn)
    const midTurnStartSeq = prepared.ok === true && prepared.reason !== 'same_turn_dedup'
      && inWorkspace && userText !== '' && !closedMidTurnKeys.has(stateKey)
      && !midTurnStates.has(stateKey) ? nativeTurnStartSeq(session, Number(turn)) : null
    if (midTurnStartSeq !== null) {
      if (midTurnStates.size >= MID_TURN_STATE_LIMIT) {
        const oldest = midTurnStates.keys().next().value
        if (oldest !== undefined) closeMidTurnState(oldest)
      }
      const taskFeatures = Array.isArray(prepared.rsiProbe?.taskFeatures)
        ? prepared.rsiProbe.taskFeatures : adaptiveTaskFeatures(userText, taskContext)
      const offered = reservedOffers(prepared)
      midTurnStates.set(midTurnKey(sessionId, turn), {
        sessionId, turnId: String(turn), startSeq: midTurnStartSeq,
        manifestTask: manifestTask(guidePrompt),
        taskFeatures, taskLabels: adaptiveTaskFeatureLabels(taskFeatures),
        budget: prepared.budget ?? null,
        maxBytes: prepared.budget?.unit === 'bytes' ? prepared.budget.limit
          : Math.min(768, engine.maxContextBytes), usedBytes: reservedCost(prepared).bytes ?? 0,
        maxTokens: prepared.budget?.unit === RECALL_TOKEN_UNIT ? prepared.budget.limit : 0,
        usedTokens: prepared.budget?.unit === RECALL_TOKEN_UNIT ? reservedCost(prepared).contextTokens ?? 0 : 0,
        offered: offered.map(({ id, version, mode }) => ({ id, version, mode })),
        methodCount: offered.filter(row => row.mode !== 'guard').length,
        guardCount: offered.filter(row => row.mode === 'guard').length,
        failureScheduled: false, failurePendingCallId: null,
        operationCounts: new Map(), operationEvents: new Set(), operationTriggered: new Set(),
        pendingCategories: [], checkedStages: new Set(), plannedStages: new Map(), deferredStages: [],
        pendingInjections: [],
      })
    }
    if (prepared.context !== '') {
      decision.messages = [...decision.messages, createUserMessage({
        content: [{ type: 'text',
          text: `${RECALL_INJECTION_PREFIX}${prepared.context}` }],
        source: mseMessageSource('instructions') })]
    }
    return decision
    } catch (error) {
      if (!isMemoryStorageError(error)) throw error
      noteStorageFailure(error, 'store_unavailable')
      return decision
    }
  }))

  // ── native file facts → real checker on the PROJECT's JSON artifacts (not the data dir) ─────
  // The host's own `fs/observed` hook fires for write/edit/str_replace_editor mutations. A JSON
  // file that landed under the session's REAL cwd queues an objective parse check, collected
  // before the turn settles and bound ONLY to the receipt's JSON-relevant injected versions.
  const jsonWrites = new Map()      // exec.token → {sessionId, turnId, file, cwd, callId}
  const pendingChecks = new Map()   // `${sessionId}\u0000${turnId}` → [{file, cwd, callId}]
  const pendingDevelopmentChecks = new Map() // turn key → bounded checks; credit requires persisted tool/result
  const pythonVerifierProofs = new Map() // exec.token → private, current-turn objective result
  const pythonReceiptVerifierProofs = new Map() // exec.token → private, current-turn paired-entry receipt result
  let pythonExecutionRuntime = null
  let pluginManager = null
  // Optional host services: missing sandbox/subprocess support disables only this verifier.
  if (typeof ctx.inject === 'function') {
    const sessionQueryFiber = ctx.inject(['sessionQuery', 'sessionPersistence'], runtimeCtx => {
      const query = runtimeCtx?.sessionQuery
      const persistence = runtimeCtx?.sessionPersistence
      if (!canInspect(query) || typeof persistence?.stat !== 'function') return
      sessionQuery = query
      sessionPersistence = persistence
      runtimeCtx.effect?.(() => () => {
        if (sessionQuery !== query) return
        sessionQuery = null
        sessionPersistence = null
        routeRecoveryController?.abort()
      }, 'mse-learning.sessionQuery')
    })
    if (typeof sessionQueryFiber?.dispose === 'function') disposers.push(() => sessionQueryFiber.dispose())
    ctx.inject(['sandbox', 'subprocess'], runtimeCtx => {
      pythonExecutionRuntime = { sandbox: runtimeCtx.sandbox, subprocess: runtimeCtx.subprocess }
    })
    ctx.inject(['pluginManager'], runtimeCtx => { pluginManager = runtimeCtx?.pluginManager ?? null })
  }
  const pairedDevelopmentCapacity = (map, key, callId) => {
    const rows = map.get(key) ?? []
    return native(5,{has:map.has(key),size:map.size,length:rows.length,duplicate:rows.some(r=>r.callId===callId)})
  }
  // Queued OLD material (candidates, failure problems, daily facts) is re-checked against the
  // CURRENT host attribution before any provider dispatch: unverified sources keep history,
  // never ship, never loop, never block later legitimate corrections.
  engine.setSourceGuard((id, roots = workspaceRoots()) => attribution(id, roots),
    () => (workspaceRoots() ?? []).flatMap(root => [...root.sessionIds]), workspaceRoots)
  engine.setMaterialGuard((text, rowCwd, roots = workspaceRoots()) => {
    if (roots === null) return false
    return !textMentionsOutside(text, roots, isAbsolutePath(rowCwd) ? rowCwd : null)
  })

  async function recoverPendingCorrectionRoutes() {
    const query = sessionQuery
    const persistence = sessionPersistence
    if (!canInspect(query) || typeof persistence?.stat !== 'function') return
    const candidates = engine.pendingCorrectionRouteSources(routeRecoveryAttempted)
    const sessionId = candidates[0]?.sessionId
    if (sessionId === undefined) return
    const roots = workspaceRoots()
    if (roots === null) return
    const selected = candidates.filter(candidate => candidate.sessionId === sessionId)
    const markAttempted = () => {
      routeRecoveryAttempted.add(sessionId)
      if (routeRecoveryAttempted.size > 16) routeRecoveryAttempted.delete(routeRecoveryAttempted.values().next().value)
    }
    const rootFor = currentRoots => currentRoots.find(row => row.sessionIds.has(sessionId)
      && selected.some(candidate => routeCwdIdentity(candidate.cwd, row) !== null))
    const root = rootFor(roots)
    if (root === undefined) {
      if (roots.some(row => row.sessionIds.has(sessionId))) markAttempted()
      return
    }
    const controller = new AbortController()
    routeRecoveryController = controller
    const currentRoots = () => {
      if (controller.signal.aborted || disposed || running !== null || foregroundTurns.size > 0) return null
      refreshSettings()
      const fresh = workspaceRoots()
      if (engine.paused || engine.settingsEnabled !== true || fresh === null
        || !engine.pendingCorrectionRouteSources(routeRecoveryAttempted)
          .some(candidate => candidate.sessionId === sessionId)) return null
      return fresh
    }
    try {
      let snapshot
      let statCompleted = false
      try {
        snapshot = await persistence.stat(sessionId, { signal: controller.signal })
        statCompleted = true
      } catch { statCompleted = !controller.signal.aborted }
      const afterStatRoots = currentRoots()
      if (afterStatRoots === null) return
      const statRoot = rootFor(afterStatRoots)
      if (statRoot === undefined) {
        if (afterStatRoots.some(row => row.sessionIds.has(sessionId))) markAttempted()
        return
      }
      const statCwd = typeof snapshot?.header?.cwd === 'string' ? snapshot.header.cwd : null
      const statCwdIdentity = statCwd === null ? null : routeCwdIdentity(statCwd, statRoot)
      const bound = statCwdIdentity === null ? [] : selected.filter(candidate =>
        routeCwdIdentity(candidate.cwd, statRoot) === statCwdIdentity)
      const bounded=sourceRoutePolicy(3,{complete:statCompleted,sizeBytes:sourceNumber(snapshot?.sizeBytes),
        eventCount:snapshot?.eventCount===undefined?undefined:sourceNumber(snapshot.eventCount)??null,
        same:snapshot?.header?.id===sessionId,bound:bound.length>0})
      if (!bounded) {
        markAttempted()
        return
      }
      let recovered = []
      let completedInspection = false
      try {
        recovered = await inspectSource(query, sessionId, session => {
          const cwd = cwdOf(session)
          const cwdIdentity = routeCwdIdentity(cwd, statRoot)
          if (sessionIdOf(session) !== sessionId || cwdIdentity === null || cwdIdentity !== statCwdIdentity) return []
          const sessionCandidates = bound.filter(candidate =>
            routeCwdIdentity(candidate.cwd, statRoot) === cwdIdentity)
          return sourceTurnRoutes(session, sessionCandidates, controller.signal)
            .map(record => ({ ...record, sourceCwdIdentity: cwdIdentity }))
        }, controller.signal, bounded)
        completedInspection = true
      } catch { completedInspection = !controller.signal.aborted }
      const freshRoots = currentRoots()
      if (freshRoots === null) return
      const freshRoot = rootFor(freshRoots)
      if (freshRoot === undefined) {
        if (freshRoots.some(row => row.sessionIds.has(sessionId))) markAttempted()
        return
      }
      const stillRegistered = recovered.filter(record => freshRoots.some(row =>
        row.sessionIds.has(record.sessionId)
        && routeCwdIdentity(record.cwd, row) === record.sourceCwdIdentity))
      if (stillRegistered.length > 0) engine.recordCorrectionSourceRoutes(stillRegistered)
      if (completedInspection) markAttempted()
    } finally {
      if (routeRecoveryController === controller) routeRecoveryController = null
    }
  }

  disposers.push(ctx.on('fs/observed', (target, observation, exec) => {
    if (disposed || typeof exec?.token !== 'symbol' || jsonWrites.has(exec.token)) return
    const session = exec.agent?.session
    const sessionId = sessionIdOf(session)
    if (sessionId !== undefined) {
      const fsRoots = workspaceRoots()
      if (!attribution(sessionId, fsRoots)) {
        engine.noteCollectionSkip(fsRoots === null ? 'registry_unavailable' : 'session_unattributed',
          fsRoots === null ? 0 : fsRoots.length)
        return
      }
    }
    const cwd = session?.header?.cwd
    const rel = nativeFileChange(exec)?.path ?? null
    // Real write/edit calls commonly carry ABSOLUTE paths: normalize absolute/relative under the
    // session's trusted cwd into one controlled relative target; outside cwd stays refused.
    let relTarget = rel
    if (isAbsolutePath(rel)) relTarget = relativeInside(rel, cwd)
    if (sessionId === undefined || !isAbsolutePath(cwd) || typeof relTarget !== 'string'
      || observation?.kind !== 'present' || !relTarget.toLowerCase().endsWith('.json')
      || relTarget.includes('..') || jsonWrites.size >= 32) return
    relTarget = relTarget.replace(/^[.][\\/]/, '')
    const writeCall = callEventLocationOf(exec.rootCallId ?? exec.callId, session)
    const turn = turnOfCall(session, exec.rootCallId ?? exec.callId)
    if (turn === null || writeCall === null) return
    jsonWrites.set(exec.token, { sessionId, turnId: String(turn), file: relTarget, cwd,
      callId: exec.rootCallId ?? exec.callId, callSeq: writeCall.seq })
  }))

  // ── trusted tool facts (rc.4 result shape; precedence cancelled→timeout→error→exit) ─────────
  const callEventLocationOf = (callId, session) => {
    if (typeof session?.eventAt !== 'function' || !Number.isSafeInteger(session?.seq)) return null
    for (let i = session.seq - 1, seen = 0; i >= 0 && seen < 400; i -= 1, seen += 1) {
      const event = session.eventAt(i)
      if (event?.type === 'tool/call'
        && event?.data?.callId === callId) return { event, seq: i }
    }
    return null
  }
  const callEventOf = (exec, session) => callEventLocationOf(
    exec.rootCallId ?? exec.callId, session)?.event ?? null

  const manifestHash = value => createHash('sha256').update(value).digest('hex')
  const readManifest = (file, roots, cwd) => {
    try {
      const bytes = readBoundedMemoryFileBytes(file, MANIFEST_BYTES)
      const text = bytes.toString('utf8')
      return Buffer.from(text).equals(bytes) && !textMentionsOutside(text, roots, cwd) ? text : null
    }
    catch { return null }
  }
  const manifestScope = (file, cwd, owner) => {
    const realCwd = routeCwdIdentity(cwd, owner)
    try {
      return realCwd !== null && relativeInside(realpathSync(file), realCwd) === 'package.json'
        ? workflowKey(['scope', owner.path, realCwd]) : null
    } catch { return null }
  }
  const preflightManifest = (exec, state, located, change, file, owner, roots, cwd) => {
    if (exec.name !== 'write' || !state.manifestTask || !engine.settingsEnabled
      || relativeInside(file, cwd) !== 'package.json' || change.text.length > MANIFEST_BYTES
      || typeof exec.token !== 'symbol') return
    const call = located.event.data
    if (!Number.isSafeInteger(call.step) || typeof call.callId !== 'string') return
    let args = call.arguments
    if (typeof args === 'string') {
      if (args.length > MANIFEST_BYTES * 3) return
      try { args = JSON.parse(args) } catch { return }
    }
    if (args?.file_path !== change.path || args?.content !== change.text
      || textMentionsOutside(change.text, roots, cwd)) return
    const scope = manifestScope(file, cwd, owner)
    if (scope === null) return
    const snapshot = safeStoreAction('store_unavailable', () => engine.store.workflowCheck(scope), 'read')
    if (snapshot === null || snapshot.paused) {
      if (state.manifestRun) state.manifestRun.uncertain = true
      return
    }
    const before = readManifest(file, roots, cwd)
    if (before === null) {
      if (state.manifestRun) state.manifestRun.uncertain = true
      return
    }
    if (!state.manifestRun) {
      const plan = manifestPlan(before, state.manifestTask)
      if (plan === null) return
      state.manifestRun = { scope, file, cwd, owner: owner.path, plan, startedAt: Date.now(),
        id: workflowKey(['turn', scope, state.sessionId, state.turnId, state.startSeq]), attempts: new Map() }
    }
    const run = state.manifestRun
    if (run.scope !== scope || run.uncertain || run.attempts.has(call.callId)) return
    const proposal = manifestResult(change.text, run.plan)
    if (proposal === null || run.attempts.size >= 8) {
      run.uncertain = true
      return
    }
    const attempt = { token: exec.token, proposal, before: manifestHash(before),
      step: call.step, callSeq: located.seq, applied: null, confirmed: false }
    run.attempts.set(call.callId, attempt)
    const request={outcome:proposal.outcome,before:attempt.before,initial:run.plan.hash,hold:run.holdStep,step:call.step}
    if(!native(18,request))return
    const policy = approvedWorkflowCheck(snapshot.policy, id => owner.sessionIds.has(id),
      { id: run.id, session: state.sessionId, task: state.manifestTask.id, input: proposal.hash })
    const used=[...midTurnStates.values()].some(other=>other!==state&&other.manifestRun?.scope===scope
      &&other.manifestRun.holdStep!==undefined)
    if(!native(19,{...request,used},proposal,policy&&{mechanism:policy.mechanism,enabledAt:policy.enabledAt}))return
    run.holdStep = call.step
    attempt.applied = policy.id
    const instruction = policy.mechanism === 'trailing-comma'
      ? '已核对去掉单个尾逗号即可保留目标版本和原字段。只去掉闭合括号前多余的逗号后重试。'
      : '拟写入的 package.json 无法解析，请修正 JSON 后重试。'
    return { reason: `MSE 暂缓了这次项目清单写入。${instruction} 目标版本为 ${state.manifestTask.target}，保留其余字段。`,
      info: { code: MANIFEST_PREFLIGHT } }
  }

  if (typeof ctx.tools?.guard === 'function') disposers.push(ctx.tools.guard(exec => {
    if (disposed || exec?.signal?.aborted || exec?.parent !== undefined) return
    const change = nativeFileChange(exec)
    if (change === null || change.path.length === 0 || change.path.length > 512
      || /[\u0000-\u001f]/u.test(change.path)) return
    const stages = fileRecallStages(change)
    if (stages.length === 0) return
    const session = exec.agent?.session
    const state = activeStageState(session)
    if (state === null) return
    const located = callEventLocationOf(exec.rootCallId ?? exec.callId, session)
    const call = located?.event?.data
    if (call?.name !== exec.name || String(call?.turn) !== state.turnId) return
    const cwd = cwdOf(session)
    if (!isAbsolutePath(cwd)) return
    const target = isAbsolutePath(change.path) ? change.path : resolve(cwd, change.path)
    const rel = relativeInside(target, cwd)
    if (rel === null || rel === '') return
    const roots = workspaceRoots()
    const owner = roots?.find(root => {
      if (!root.sessionIds.has(state.sessionId)) return false
      const realCwd = routeCwdIdentity(cwd, root)
      return realCwd !== null && realInside(target, [{ path: realCwd }])
    })
    if (owner === undefined) return
    const preflight = preflightManifest(exec, state, located, change, target, owner, roots, cwd)
    if (preflight !== undefined) return preflight

    const defer = () => {
      deferredStageCalls.add(exec)
      return { reason: 'MSE 有适用于这一步的已保存规则。请先参考下一步收到的经验，再按本轮用户要求继续。',
        info: { code: STAGE_RECALL_DEFERRED } }
    }
    // Parallel writes to the same stage wait for the same reminder. Distinct
    // stages reserve from the same budget until the next request is admitted.
    const pending = state.deferredStages.find(row => stages.some(stage => row.keys.includes(stage.key)))
    if (pending !== undefined && recallFits(pending.selection, remainingRecall(state))) return defer()
    const fresh = stages.filter(stage => rememberStage(state, stage.key))
    if (fresh.length === 0) return
    const selection = selectSupplement(session, state, fresh.map(stage => stage.prompt).join(' '), {
      onlyUserRules: true, reserved: state.deferredStages.map(row => row.selection),
    })
    if (selection === null) return
    state.deferredStages.push({ keys: fresh.map(stage => stage.key), selection })
    return defer()
  }))

  const developmentCallOf = (exec, session, sessionId) => {
    const callId = exec?.rootCallId ?? exec?.callId
    if(!native(8,exec?.name,callId))return null
    const located = callEventLocationOf(callId, session)
    const callEvent = located?.event
    if (callEvent?.data?.callId !== callId || callEvent.data.name !== exec.name) return null
    const turn = turnOfCall(session, callId)
    const step = callEvent.data.step
    let args = callEvent.data.arguments
    if (typeof args === 'string') {
      try { args = JSON.parse(args) } catch { return null }
    }
    const plain=args!=null&&typeof args==='object'&&Object.getPrototypeOf(args)===Object.prototype
    if(!native(9,{name:exec.name,turn,logged:callEvent.data.turn,step,active:foregroundTurns.get(sessionId)===String(turn),
      plain,command:typeof args?.command==='string',inputPath:typeof args?.inputPath==='string',
      projectManifest:typeof args?.projectManifest==='string',exact:plain&&Object.keys(args).length===2
        &&Object.hasOwn(args,'command')&&Object.hasOwn(args,'projectManifest')}))return null
    return { callId, toolName: exec.name, turnId: String(turn), step, callSeq: located.seq,
      command: args.command, ...(typeof args.inputPath === 'string' ? { inputPath: args.inputPath } : {}),
      ...(typeof args.projectManifest === 'string' ? { projectManifest: args.projectManifest } : {}) }
  }
  const queueMidTurnResult=candidate=>{
    if(!native(3,candidate))return false
    const stateKey=midTurnKey(candidate.sessionId,candidate.turnId),rows=pendingMidTurnResults.get(stateKey)??[]
    const existing=rows.findIndex(row=>row.callId===candidate.callId)
    const action=native(4,{same:midTurnStates.get(stateKey)?.startSeq===candidate.startSeq,prior:rows[existing]?.kind,
      kind:candidate.kind,has:pendingMidTurnResults.has(stateKey),size:pendingMidTurnResults.size,length:rows.length})
    if(action===2)rows[existing]=candidate
    if(action===3){rows.push(candidate);pendingMidTurnResults.set(stateKey,rows)}
    return action!==0
  }
  const pythonUnknown = reason => ({ status: 'unknown', reason })
  if (typeof ctx.tools?.register === 'function') disposers.push(ctx.tools.register({
    name: PYTHON_VERIFIER_TOOL,
    description: 'Use only for a currently recalled MSE method whose exact verification check is a direct python/python3 JSON or UTF-8 BOM loader script. Pass the exact stored verification command and the workspace-relative JSON input path read by that script. This tool checks that exactly one current method version is offered, then runs one frozen copy under the host native read-only file sandbox and checks the parsed output against the original JSON. It is not a general Python runner.',
    parameters: {
      command: { type: 'string', required: true,
        description: 'The exact direct Python command stored in the currently recalled method, unchanged.' },
      inputPath: { type: 'string', required: true,
        description: 'The workspace-relative .json input path that the script reads.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, required: ['status', 'reason'], properties: {
        status: { type: 'string', enum: ['pass', 'fail', 'unknown'] },
        reason: { type: 'string' },
      } },
      render: (_args, value) => [{ type: 'text', text: `Python JSON check: ${value.status} (${value.reason})` }],
    },
    async execute(args, exec) {
      const session = exec?.agent?.session
      const sessionId = sessionIdOf(session)
      if (sessionId === undefined || typeof exec?.token !== 'symbol') {
        return pythonUnknown('call_unbound')
      }
      const call = developmentCallOf(exec, session, sessionId)
      if (call === null || call.toolName !== PYTHON_VERIFIER_TOOL || call.command !== args.command
        || call.inputPath !== args.inputPath) return pythonUnknown('stale_call')
      const roots = workspaceRoots()
      const cwd = cwdOf(session)
      if (roots === null || !attribution(sessionId, roots) || !isAbsolutePath(cwd)
        || !pathInside(cwd, roots.map(root => root.path))) return pythonUnknown('workspace_unavailable')
      const offers = safeStoreAction('checker_state_unavailable', () =>
        engine.developmentRelevantOffers({ sessionId, turnId: call.turnId, command: call.command,
          callSeq: call.callSeq }), 'read') ?? []
      if (offers.length !== 1) return pythonUnknown('no_unique_offer')
      const key = `${sessionId}\u0000${call.turnId}`
      if (!pairedDevelopmentCapacity(pendingDevelopmentChecks, key, call.callId)) {
        return pythonUnknown('check_capacity')
      }
      const runtime = pythonExecutionRuntime
      if (runtime === null) return pythonUnknown('execution_unavailable')

      const checked = await verifyPythonJsonLoader({ command: call.command, inputPath: call.inputPath,
        workspaceRoot: cwd, workspaceRoots: roots, subprocess: runtime.subprocess,
        sandbox: runtime.sandbox, session, signal: exec.signal,
        sourceAdmit: () => {
          const currentRoots = workspaceRoots()
          return currentRoots !== null && attribution(sessionId, currentRoots)
            && realInside(cwd, currentRoots)
        },
        materialAdmit: material => {
          const currentRoots = workspaceRoots()
          return currentRoots !== null && !textMentionsOutside(material, currentRoots, cwd)
        } })
      if (!['pass', 'fail'].includes(checked.status) || checked.summary === undefined) {
        return pythonUnknown(checked.reason ?? 'unknown')
      }
      while (pythonVerifierProofs.size >= 64) pythonVerifierProofs.delete(pythonVerifierProofs.keys().next().value)
      pythonVerifierProofs.set(exec.token, { sessionId, turnId: call.turnId, callId: call.callId,
        toolName: PYTHON_VERIFIER_TOOL, callSeq: call.callSeq, step: call.step,
        command: call.command, inputPath: call.inputPath,
        checkId: PYTHON_VERIFIER_CHECK, entryId: offers[0].id, entryVersion: offers[0].version, status: checked.status,
        reason: checked.reason, summary: checked.summary })
      return { status: checked.status, reason: checked.reason }
    },
  }))

  if (typeof ctx.tools?.register === 'function') disposers.push(ctx.tools.register({
    name: PYTHON_RECEIPT_TOOL,
    description: 'Use only for a currently recalled source-backed method that requires both Python receipt entrypoints. Pass its exact verification command and the workspace-relative project manifest identified from the task context. The tool reads only the manifest name, resolves the loaded version from the unique active-plugin/bundle-row binding, and runs both frozen entrypoints in the native read-only sandbox. It is not a general Python runner.',
    parameters: {
      command: { type: 'string', required: true,
        description: 'The exact intake.py verification command stored in the current method.' },
      projectManifest: { type: 'string', required: true,
        description: 'The workspace-relative package.json path explicitly associated with the target project in the current task context.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, required: ['status', 'reason'], properties: {
        status: { type: 'string', enum: ['pass', 'fail', 'unknown'] },
        reason: { type: 'string' },
      } },
      render: (_args, value) => [{ type: 'text', text: `Python receipt check: ${value.status} (${value.reason})` }],
    },
    async execute(args, exec) {
      const session = exec?.agent?.session
      const sessionId = sessionIdOf(session)
      if (sessionId === undefined || typeof exec?.token !== 'symbol') return pythonUnknown('call_unbound')
      const call = developmentCallOf(exec, session, sessionId)
      if (call === null || call.toolName !== PYTHON_RECEIPT_TOOL || call.command !== args.command
        || call.projectManifest !== args.projectManifest) return pythonUnknown('stale_call')
      const roots = workspaceRoots()
      const cwd = cwdOf(session)
      if (roots === null || !attribution(sessionId, roots) || !isAbsolutePath(cwd)
        || !pathInside(cwd, roots.map(root => root.path))) return pythonUnknown('workspace_unavailable')
      const offers = safeStoreAction('checker_state_unavailable', () => engine.developmentRelevantOffers({
        sessionId, turnId: call.turnId, checkId: PYTHON_RECEIPT_CHECK, command: call.command,
        callSeq: call.callSeq,
      }), 'read') ?? []
      if (offers.length !== 1) return pythonUnknown('no_unique_offer')
      const key = `${sessionId}\u0000${call.turnId}`
      if (!pairedDevelopmentCapacity(pendingDevelopmentChecks, key, call.callId)) {
        return pythonUnknown('check_capacity')
      }
      const runtime = pythonExecutionRuntime
      if (runtime === null || pluginManager === null) return pythonUnknown('execution_unavailable')
      const checked = await verifyPythonReceiptContract({ command: call.command,
        projectManifest: call.projectManifest, workspaceRoot: cwd, workspaceRoots: roots,
        pluginManager, subprocess: runtime.subprocess, sandbox: runtime.sandbox,
        session, signal: exec.signal,
        sourceAdmit: () => {
          const currentRoots = workspaceRoots()
          return currentRoots !== null && attribution(sessionId, currentRoots) && realInside(cwd, currentRoots)
        },
        materialAdmit: material => {
          const currentRoots = workspaceRoots()
          return currentRoots !== null && !textMentionsOutside(material, currentRoots, cwd)
        } })
      if (!['pass', 'fail'].includes(checked.status) || checked.summary === undefined) {
        return pythonUnknown(checked.reason ?? 'unknown')
      }
      while (pythonReceiptVerifierProofs.size >= 64) {
        pythonReceiptVerifierProofs.delete(pythonReceiptVerifierProofs.keys().next().value)
      }
      pythonReceiptVerifierProofs.set(exec.token, { sessionId, turnId: call.turnId, callId: call.callId,
        toolName: PYTHON_RECEIPT_TOOL, callSeq: call.callSeq, step: call.step,
        command: call.command, projectManifest: call.projectManifest,
        checkId: PYTHON_RECEIPT_CHECK, entryId: offers[0].id, entryVersion: offers[0].version, status: checked.status,
        reason: checked.reason, summary: checked.summary })
      return { status: checked.status, reason: checked.reason }
    },
  }))

  const observeManifestResult = (exec, result) => {
    if (exec?.name !== 'write') return false
    const state = activeStageState(exec.agent?.session)
    const run = state?.manifestRun
    const attempt = run?.attempts.get(exec.rootCallId ?? exec.callId)
    if (attempt === undefined || attempt.token !== exec.token || exec.signal?.aborted) return false
    if (attempt.applied !== null) {
      attempt.confirmed=native(20,{error:result?.isError,code:result?.error?.info?.code})
      return attempt.confirmed
    }
    const value = result?.value
    if (result?.isError !== false || value?.operation !== 'update' || value.cancelled === true
      || value.aborted === true || !jsonWrites.has(exec.token)
      || relativeInside(value.path, run.file) !== '' || typeof value.before !== 'string'
      || typeof value.after !== 'string' || value.before.length > MANIFEST_BYTES
      || value.after.length > MANIFEST_BYTES) return false
    const roots = workspaceRoots()
    const owner = roots?.find(row => row.path === run.owner && row.sessionIds.has(state.sessionId))
    if (owner === undefined || manifestScope(run.file, run.cwd, owner) !== run.scope
      || textMentionsOutside(value.before, roots, run.cwd)
      || textMentionsOutside(value.after, roots, run.cwd)) return false
    const after = readManifest(run.file, roots, run.cwd)
    attempt.confirmed=after!==null&&native(21,{before:manifestHash(value.before),after:manifestHash(value.after),
      final:manifestHash(after),original:attempt.before,proposal:attempt.proposal.hash})
    return false
  }

  disposers.push(ctx.on('tools/result', (exec, result) => {
    if (deferredStageCalls.delete(exec) && result?.isError === true
      && result.error?.info?.code === STAGE_RECALL_DEFERRED) return
    if (observeManifestResult(exec, result)) return
    const earlySession = exec?.agent?.session
    const earlyId = sessionIdOf(earlySession)
    if (earlyId !== undefined) {
      const atRoots = workspaceRoots()
      if (!attribution(earlyId, atRoots)) {
        const earlyTurn = turnOfCall(earlySession, exec.rootCallId ?? exec.callId)
        if (Number.isSafeInteger(earlyTurn)) {
          recordRsiTrace(traceTurnKey(earlyId, earlyTurn), 'tool_result', 'source_refused')
        }
        // Every learning side effect of this handler — cancellation counters, JSON-write/checker
        // plumbing, failure capsules — requires a host-confirmed source session.
        engine.noteCollectionSkip(atRoots === null ? 'registry_unavailable' : 'session_unattributed',
          atRoots === null ? 0 : atRoots.length)
        jsonWrites.delete(exec?.token)
        return
      }
    }
    if (earlyId !== undefined) {
      const proof = exec?.name === PYTHON_VERIFIER_TOOL ? pythonVerifierProofs.get(exec?.token)
        : exec?.name === PYTHON_RECEIPT_TOOL ? pythonReceiptVerifierProofs.get(exec?.token) : undefined
      if (proof !== undefined) {
        if (proof.toolName === PYTHON_VERIFIER_TOOL) pythonVerifierProofs.delete(exec.token)
        if (proof.toolName === PYTHON_RECEIPT_TOOL) pythonReceiptVerifierProofs.delete(exec.token)
      }
      const call = developmentCallOf(exec, earlySession, earlyId)
      if(proof!==undefined&&call!==null&&native(10,call,{callId:proof.callId,toolName:proof.toolName,
        turnId:proof.turnId,callSeq:proof.callSeq,step:proof.step,command:proof.command,
        inputPath:proof.inputPath,projectManifest:proof.projectManifest,sessionId:proof.sessionId,
        status:proof.status,reason:proof.reason},{session:earlyId,error:result?.isError,
        status:result?.value?.status,reason:result?.value?.reason})){
        if (proof.status === 'pass') {
          const key = midTurnKey(earlyId, proof.turnId)
          const state = midTurnStates.get(key)
          const operation = state === undefined ? null : midTurnOperation(proof.checkId, state.taskFeatures)
          if (operation !== null) {
            queueMidTurnResult({ kind: 'operation', sessionId: earlyId, turnId: proof.turnId,
              turn: Number(proof.turnId), callId: proof.callId, toolName: proof.toolName,
              callSeq: proof.callSeq, startSeq: state.startSeq, step: proof.step, isError: false,
              category: operation.category })
          }
        }
        const roots = workspaceRoots()
        const offers = roots === null ? [] : safeStoreAction('checker_state_unavailable', () =>
          engine.developmentRelevantOffers({ sessionId: earlyId, turnId: proof.turnId,
            checkId: proof.checkId, command: proof.command, callSeq: proof.callSeq }), 'read') ?? []
        if (roots !== null && attribution(earlyId, roots)
          &&native(11,offers,{entryId:proof.entryId,entryVersion:proof.entryVersion})
          && pairedDevelopmentCapacity(pendingDevelopmentChecks, `${earlyId}\u0000${proof.turnId}`,
            proof.callId)) {
          const key = `${earlyId}\u0000${proof.turnId}`
          if (!pendingDevelopmentChecks.has(key)) pendingDevelopmentChecks.set(key, [])
          pendingDevelopmentChecks.get(key).push({ callId: proof.callId, toolName: proof.toolName ?? PYTHON_VERIFIER_TOOL,
            callSeq: proof.callSeq, step: proof.step, persisted: false, isError: false,
            command: proof.command, ...(proof.inputPath === undefined ? {} : { inputPath: proof.inputPath }),
            ...(proof.projectManifest === undefined ? {} : { projectManifest: proof.projectManifest }),
            checkId: proof.checkId, passed: proof.status === 'pass', summary: proof.summary,
            entryId: proof.entryId, entryVersion: proof.entryVersion })
        }
      }
      if (call !== null && call.toolName !== PYTHON_VERIFIER_TOOL && call.toolName !== PYTHON_RECEIPT_TOOL) {
        const roots = workspaceRoots()
        const value = result?.value
        const stdout = value?.stdout?.text
        const stderr = value?.stderr?.text
        const completeOutput=native(7,{strict:true,out:typeof stdout==='string'?stdout.length:null,
          err:typeof stderr==='string'?stderr.length:null,truncatedOut:value?.stdout?.truncated,
          truncatedErr:value?.stderr?.truncated,message:String(result?.error?.message??'').length})
        if (roots === null) {
          engine.noteCollectionSkip('registry_unavailable', 0)
        } else if (completeOutput && realInside(value?.cwd, roots)
          && !textMentionsOutside(call.command, roots, cwdOf(earlySession))
          && !textMentionsOutside(`${stdout}\n${stderr}\n${result?.error?.message ?? ''}`, roots, null)) {
          const checked = runDevelopmentChecker({ command: call.command, result })
          if (checked.status === 'pass' && result?.isError !== true) {
            const key = midTurnKey(earlyId, call.turnId)
            const state = midTurnStates.get(key)
            const operation = state === undefined ? null : midTurnOperation(checked.checkId, state.taskFeatures)
            if (operation !== null) {
              queueMidTurnResult({ kind: 'operation', sessionId: earlyId, turnId: call.turnId,
                turn: Number(call.turnId), callId: call.callId, toolName: call.toolName,
                callSeq: call.callSeq, startSeq: state.startSeq, step: call.step, isError: false,
                category: operation.category })
            }
          }
          if (checked.checkId !== null && ['pass', 'fail'].includes(checked.status)) {
            const key = `${earlyId}\u0000${call.turnId}`
            const offers = safeStoreAction('checker_state_unavailable', () =>
              engine.developmentRelevantOffers({ sessionId: earlyId, turnId: call.turnId,
                command: call.command, callSeq: call.callSeq }), 'read') ?? []
            if (offers.length === 1 && pairedDevelopmentCapacity(pendingDevelopmentChecks, key,
              call.callId)) {
              if (!pendingDevelopmentChecks.has(key)) pendingDevelopmentChecks.set(key, [])
              pendingDevelopmentChecks.get(key).push({ callId: call.callId, toolName: call.toolName, callSeq: call.callSeq,
                step: call.step, persisted: false, isError: result?.isError === true, command: call.command,
                checkId: checked.checkId,
                passed: checked.status === 'pass', summary: checked.evidence,
                entryId: offers[0].id, entryVersion: offers[0].version })
            }
          }
        } else if (!completeOutput) {
          engine.noteCollectionSkip('development_check_incomplete_output')
        } else {
          engine.noteCollectionSkip('development_check_material_refused', roots.length)
        }
      }
    }
    const write = jsonWrites.get(exec?.token)
    if (write !== undefined) {
      jsonWrites.delete(exec.token)
      if (result?.isError !== true) {
        const key = `${write.sessionId}\u0000${write.turnId}`
        if (!pendingChecks.has(key)) pendingChecks.set(key, [])
        pendingChecks.get(key).push({ file: write.file, cwd: write.cwd, callId: write.callId,
          callSeq: write.callSeq })
      }
    }
    const session = exec?.agent?.session
    const sessionId = sessionIdOf(session)
    if (sessionId === undefined) return
    const turn = turnOfCall(session, exec.rootCallId ?? exec.callId)
    const rsiTurnKey = Number.isSafeInteger(turn) ? traceTurnKey(sessionId, turn) : null
    const turnId = String(turn ?? '?')
    const failureCode=native(2,{signal:exec.signal?.aborted,cancelled:result.value?.cancelled,
      aborted:result.value?.aborted,error:result.isError,code:result.error?.info?.code,
      timedOut:result.value?.timedOut,exit:result.value?.exitCode})
    if(failureCode==='cancelled'){
      const cancellation = safeStoreAction('tool_state_unavailable', () =>
        engine.recordCancellation({ sessionId, turnId, callId: exec.callId }))
      if (rsiTurnKey !== null) recordRsiTrace(rsiTurnKey, 'tool_result',
        cancellation === null ? 'storage_unavailable' : 'cancelled', { outcome: 'cancelled' })
      return
    }
    if (failureCode === null) {
      if (rsiTurnKey !== null) recordRsiTrace(rsiTurnKey, 'tool_result', 'no_failure')
      return
    }
    // Boundary for tool material (before any capsule side effect): structured arguments are
    // serialized (a non-string argument is never treated as an empty command); absolute AND
    // relative path forms are realpath-checked against the registered workspaces; explicit
    // outside paths appearing in the failure OUTPUT screen the capsule too. Unprovable source
    // stays uncollected; skips record reason+count only — never a path, body or content hash.
    const toolRoots = workspaceRoots()
    if (toolRoots === null) {
      engine.noteCollectionSkip('registry_unavailable', 0)
      if (rsiTurnKey !== null) recordRsiTrace(rsiTurnKey, 'tool_result', 'source_refused')
      return
    }
    const callEvent = callEventOf(exec, session)
    const rawArgs = callEvent?.data?.arguments
    const commandText = typeof rawArgs === 'string' ? rawArgs
      : (rawArgs === undefined || rawArgs === null ? '' : JSON.stringify(rawArgs))
    if (textMentionsOutside(commandText, toolRoots, cwdOf(session))) {
      engine.noteCollectionSkip('tool_material_outside', toolRoots.length)
      if (rsiTurnKey !== null) recordRsiTrace(rsiTurnKey, 'tool_result', 'material_refused')
      return
    }
    const stdout = typeof result.value?.stdout?.text === 'string' ? result.value.stdout.text : ''
    const stderr = typeof result.value?.stderr?.text === 'string' ? result.value.stderr.text : ''
    const errorText = typeof result.error?.message === 'string' ? result.error.message : ''
    if(!native(7,{strict:false,out:stdout.length,err:stderr.length,message:errorText.length,
      truncatedOut:result.value?.stdout?.truncated,truncatedErr:result.value?.stderr?.truncated})){
      engine.noteCollectionSkip('tool_output_incomplete')
      if (rsiTurnKey !== null) recordRsiTrace(rsiTurnKey, 'tool_result', 'output_incomplete')
      return
    }
    const outputText = `${stdout}\n${stderr}\n${errorText}`
    if (textMentionsOutside(outputText, toolRoots, null)) {
      engine.noteCollectionSkip('tool_output_outside', toolRoots.length)
      if (rsiTurnKey !== null) recordRsiTrace(rsiTurnKey, 'tool_result', 'material_refused')
      return
    }
    turnHasFailure.set(`${sessionId}\u0000${turnId}`, true)
    const callId = exec.rootCallId ?? exec.callId
    const located = callEventLocationOf(callId, session)
    const observed = safeStoreAction('tool_state_unavailable', () => engine.observeToolFailure({ sessionId, turnId,
      projectKey: cwdOf(session), callId: exec.callId, toolName: exec.name, failureCode,
      exitCode: result.value?.exitCode ?? null, stdout, stderr,
      error: errorText === '' ? null : errorText, command: commandText === '' ? null : commandText,
      callSeq: located?.seq ?? null }))
    if (observed?.ok === true && observed.duplicate !== true) {
      const key = midTurnKey(sessionId, turnId)
      const state = midTurnStates.get(key)
      const nativeCall = located?.event
      const category = classifyMidTurnFailure(failureCode, outputText)
      if (state !== undefined && !state.failureScheduled && state.failurePendingCallId === null
        && category !== null && nativeCall?.type === 'tool/call'
        && nativeCall.data?.callId === callId && nativeCall.data?.turn === Number(turn)
        && Number.isSafeInteger(nativeCall.data?.step) && nativeTurnIsActive(session, Number(turn), state.startSeq)
        && queueMidTurnResult({ kind: 'failure', sessionId, turnId, turn: Number(turn), callId,
          toolName: nativeCall.data?.name, callSeq: located.seq, startSeq: state.startSeq,
          step: nativeCall.data.step,
          isError: result?.isError === true, category: category.category })) {
        state.failurePendingCallId = callId
      }
    }
    if (rsiTurnKey !== null) {
      if (observed === null) recordRsiTrace(rsiTurnKey, 'tool_result', 'storage_unavailable')
      else if (observed.ok === true && observed.duplicate === true) {
        recordRsiTrace(rsiTurnKey, 'tool_result', 'failure_duplicate')
      } else if (observed.ok === true) {
        recordRsiTrace(rsiTurnKey, 'tool_result', 'failure_admitted')
        recordRsiPending(rsiTurnKey)
      } else recordRsiTrace(rsiTurnKey, 'tool_result', 'failure_rejected')
    }
  }))

  // ── turn facts and settlement (persistent identity; idempotent) ────────────────────────────
  /** MSE22-FIX1: incremental SAME-TURN diagnostic collection over the REAL session/event stream.
   *  Called for every event BEFORE any turn/end early return. turn/start opens a bounded slot;
   *  assistant/message qualifies only when its own data.turn matches the observed start, its seq
   *  is after it, role is assistant, source is the real model, and text is non-empty; a refused
   *  text clears the pending clue. turn/end consumes the clue and then clears the slot for ANY
   *  outcome (cancelled/mismatch/attribution failure included). */
  const ingestDiagnosticEvent = (sessionId, session, event) => {
    const type = event?.type
    const seq = event?.seq
    const turn = event?.data?.turn
    if (sessionId === undefined || (type !== 'turn/start' && type !== 'assistant/message'
      && type !== 'turn/end')) return
    const key = `${sessionId}\u0000${String(turn)}`
    try {
      if (type === 'turn/start') {
        if(!native(17,diagnosticSlots.size)) {
          engine.noteCollectionSkip('diagnostic_slot_full', workspaceRoots()?.length ?? 0)
          return
        }
        diagnosticSlots.set(key, { startSeq: Number.isSafeInteger(seq) ? seq : -1, text: null, seq: -1 })
        return
      }
      if (type === 'assistant/message') {
        const slot = diagnosticSlots.get(key)
        if(slot===undefined||!native(14,seq,slot.startSeq))return
        const message = event?.data?.message
        const source = message?.source
        const parts = Array.isArray(message?.content)
          ? message.content.filter(part => part?.type === 'text' && typeof part.text === 'string')
            .map(part => part.text) : []
        const text = parts.join('\n').trim()
        if(!native(15,message?.role,source?.kind,text!==''))return
        // Existing workspace/material and sensitive screens stay on the COMPLETE original text.
        // Only the authority screen reads a format-neutralized view (standalone fence markers
        // removed, body retained): a real ignore/system/permission-bypass fragment inside a fence
        // still matches and is refused.
        const roots = workspaceRoots()
        const clean = roots !== null && !textMentionsOutside(text, roots, cwdOf(session))
          && !SENSITIVE_PATTERN.test(text) && !AUTHORITY_PATTERN.test(neutralizeFenceMarkers(text))
        if (!clean) { slot.text = null; return }
        const bounded = boundedDiagnosticTail(text)
        if (bounded === '') { slot.text = null; return }
        slot.text = bounded
        slot.seq = seq
        return
      }
      // turn/end: consume ONCE, then clear regardless of outcome.
      const slot = diagnosticSlots.get(key)
      diagnosticSlots.delete(key)
      if(!native(16,slot?.text,event?.data?.reason?.kind))return
      const roots = workspaceRoots()
      if (roots === null || !attribution(sessionId, roots)) return
      engine.recordTurnFacts({ sessionId, turnId: String(turn), taskSummary: '',
        diagnostic: { text: slot.text, seq: slot.seq, at: Date.now() } })
    } catch (error) {
      // An observation must never break the host's turn/end.
      const code = typeof error?.code === 'string' ? error.code : ''
      engine.noteCollectionSkip(code === 'capacity' || code === 'invalid_memory'
        ? 'diagnostic_rejected' : 'diagnostic_observer_failed',
        workspaceRoots()?.length ?? 0)
    }
  }

  // The host calls tools/result before BatchSettlement.commit appends session tool/result.
  // Keep only the bounded count-only observation until that exact durable event appears.
  const nativeToolResultParts = message => Array.isArray(message?.content)
    ? message.content.filter(part => part?.type === 'tool-result') : []
  const resultHead=message=>{
    const parts=nativeToolResultParts(message),single=parts.length===1
    const part=single?parts[0]:message
    return {single,role:message?.role,source:message?.source?.kind,sourceId:message?.source?.callId,
      toolCallId:part?.toolCallId,error:part?.isError}
  }
  const persistedToolCallId=message=>native(1,resultHead(message))
  const parents=v=>v===undefined?undefined:Array.isArray(v)&&v.length===1?v:null
  const loggedHead=e=>({type:e?.type,turn:e?.data?.turn,step:e?.data?.step,sources:parents(e?.sourceEventSeqs),
    message:e?.type==='tool/result'?resultHead(e.data?.message):null})
  const settleManifestTurn=(session,end,state)=>{
    const run=state?.manifestRun
    if(!engine.settingsEnabled||!state?.manifestTask||!run?.attempts.size||!Number.isSafeInteger(end.seq))return
    const logged=session.eventAt(end.seq)
    if(!native(22,{seq:end.seq,reason:end.data?.reason?.kind,turn:end.data?.turn,
      type:logged?.type,logged:logged?.data?.turn,end:logged?.data?.reason?.kind}))return
    const rows=[]
    for(let seq=end.seq-1;seq>state.startSeq&&end.seq-seq<=400;seq--){
      const row=session.eventAt(seq)
      if(row?.type!=='tool/result'||row.data?.turn!==end.data.turn)continue
      const callId=persistedToolCallId(row.data.message)
      const a=run.attempts.get(callId)
      if(!a)continue
      const {before,callSeq,step,applied,confirmed,proposal}=a
      rows.push({...loggedHead(row),seq,callId,attempt:{before,callSeq,step,applied,confirmed,proposal}})
    }
    let owner
    const evidence=nativeJob({op:1,rows,turn:end.data.turn,start:state.startSeq,hold:run.holdStep,initial:run.plan.hash,
      uncertain:!!run.uncertain,id:run.id,session:state.sessionId,task:state.manifestTask.id,startedAt:run.startedAt},
      op=>{
        if(op===8)return Date.now()
        if(op!==7)throw Error('mse_unexpected_manifest_request')
        const roots=workspaceRoots()
        owner=roots?.find(r=>r.path===run.owner&&r.sessionIds.has(state.sessionId))
        if(owner===undefined||manifestScope(run.file,run.cwd,owner)!==run.scope)return null
        const text=readManifest(run.file,roots,run.cwd)
        return text===null?null:manifestHash(text)
      })
    if(evidence===null)return
    safeStoreAction('store_unavailable', () => engine.store.transactionRecall('', doc => {
      if (doc.controls.userPaused) return noCommit(false)
      const previous = doc.workflowChecks ?? []
      const next = settleWorkflowCheck(previous, run.scope, evidence, id => owner.sessionIds.has(id))
      if (next === previous) return noCommit(false)
      doc.workflowChecks = next
      return true
    }))
  }
  const persistedToolText = message => {
    const parts = nativeToolResultParts(message)
    const blocks = parts.length === 1 && Array.isArray(parts[0].content) ? parts[0].content
      : Array.isArray(message?.content) ? message.content : []
    return blocks.filter(part => part?.type === 'text' && typeof part.text === 'string')
      .map(part => part.text).join('\n')
  }
  function durableDelivery(session,event,sessionId,duringTurn){
    if(event?.type!=='tool/result'||sessionId===undefined||typeof event.data?.turn!=='number')return null
    const {turn,step,message}=event.data
    const key=midTurnKey(sessionId,turn)
    const rows=(duringTurn?pendingMidTurnResults:pendingDevelopmentChecks).get(key)
    if(!rows?.length)return null
    let row,rowIndex,call,roots,screen
    const outcome=nativeJob({op:3,mid:duringTurn,turn,step,foreground:foregroundTurns.get(sessionId)===String(turn),
      head:resultHead(message),rows:rows.map(({callId,step,turn,persisted})=>({callId,step,turn,persisted}))},
      (op,data)=>{
        switch(op){
          case 11:{
            rowIndex=data
            row=rows[data]
            call=session?.eventAt?.(row.callSeq)
            return {turn,step,seq:event.seq,callId:row.callId,toolName:row.toolName,callSeq:row.callSeq,
              error:row.isError,message:resultHead(message),
              call:{type:call?.type,callId:call?.data?.callId,toolName:call?.data?.name,
                turn:call?.data?.turn,step:call?.data?.step}}
          }
          case 13:{
            let args=call?.data?.arguments
            if(typeof args==='string'){try{args=JSON.parse(args)}catch{return null}}
            return [row.checkId,row.command===args?.command,row.inputPath===args?.inputPath,
              row.projectManifest===args?.projectManifest]
          }
          case 12:return !!nativeTurnIsActive(session,turn,row.startSeq)
          case 20:return typeof session?.eventAt==='function'?session.seq:null
          case 6:{
            const e=session.eventAt(data)
            return {...loggedHead(e),same:e===event}
          }
          case 14:roots=workspaceRoots();return roots!==null
          case 15:return !!attribution(sessionId,roots)
          case 16:{
            const output=persistedToolText(message),error=String(event.data?.error?.message??'')
            screen=output+'\n'+error
            return [output.length,error.length]
          }
          case 17:return !textMentionsOutside(screen,roots,null)
          case 18:return !SENSITIVE_PATTERN.test(screen)
          case 19:return !AUTHORITY_PATTERN.test(neutralizeFenceMarkers(screen))
          default:throw Error('mse_durable_result_request')
        }
      })
    return outcome===null?null:{row,rowIndex,key,rows,roots,outcome}
  }
  const capturePersistedDevelopmentResult=(session,event,sessionId)=>{
    const delivery=durableDelivery(session,event,sessionId,false)
    if(!delivery)return
    const {row,roots,outcome:[ok,value]}=delivery
    if(ok){
      row.persisted=true
      row.resultSeq=value
    }else if(value==='development_check_incomplete_output')engine.noteCollectionSkip(value)
    else if(value)engine.noteCollectionSkip(value,roots?.length??0)
  }
  const capturePersistedMidTurnResult=(session,event,sessionId)=>{
    const delivery=durableDelivery(session,event,sessionId,true)
    if(!delivery)return
    const {key,rows,rowIndex,row,outcome:[ok]}=delivery
    const rejectCandidate = () => {
      rows.splice(rowIndex, 1)
      if (rows.length === 0) pendingMidTurnResults.delete(key)
      const state = midTurnStates.get(key)
      if (row.kind === 'failure' && state?.failurePendingCallId === row.callId) {
        state.failurePendingCallId = null
      }
    }
    if(!ok){rejectCandidate();return}
    rows.splice(rowIndex, 1)
    if (rows.length === 0) pendingMidTurnResults.delete(key)
    const state = midTurnStates.get(key)
    if (state === undefined) return
    const out=mid(14,{category:row.category,kind:row.kind,callId:row.callId,pendingId:state.failurePendingCallId,
      pending:state.pendingCategories,scheduled:state.failureScheduled,events:state.operationEvents.size,
      seen:state.operationEvents.has(row.callId),triggered:state.operationTriggered.has(row.category),
      count:state.operationCounts.get(row.category)})
    if(out===null)return
    state.pendingCategories=out.pending
    if(out.failure){
      state.failurePendingCallId=null
      state.failureScheduled=true
    }else{
      state.operationEvents.add(row.callId)
      if(out.trim)state.operationEvents.delete(state.operationEvents.values().next().value)
      state.operationCounts.set(row.category,out.count)
      if(out.trigger)state.operationTriggered.add(row.category)
    }
  }

  disposers.push(ctx.on('session/event', (session, event) => {
    const sessionId = sessionIdOf(session)
    const workflowState = event?.type === 'turn/end'
      ? midTurnStates.get(midTurnKey(sessionId, event.data?.turn)) : undefined
    if (event?.type === 'turn/start' || event?.type === 'turn/end' || event?.type === 'turn/cancel') {
      engine.idleSince = Date.now()
    }
    confirmMidTurnInjections(session, event, sessionId)
    if (!disposed && event?.type === 'todo/write') captureActivePlan(session, event.data?.todos)
    if (sessionId !== undefined && (event?.type === 'turn/end' || event?.type === 'turn/cancel')
      && event.data?.turn !== undefined) clearPythonGuidanceTurn(sessionId, event.data.turn)
    capturePersistedDevelopmentResult(session, event, sessionId)
    capturePersistedMidTurnResult(session, event, sessionId)
    ingestDiagnosticEvent(sessionId, session, event)
    if (event?.type === 'turn/start' && sessionId !== undefined
      && Number.isSafeInteger(event.data?.turn)) {
      const turnId = String(event.data.turn)
      const previousTurn = foregroundTurns.get(sessionId)
      if (previousTurn !== undefined && previousTurn !== turnId) {
        engine.receiptSignal(sessionId, previousTurn, 'interrupted')
        closeMidTurnState(midTurnKey(sessionId, previousTurn))
      } else if (previousTurn === turnId) {
        closeMidTurnState(midTurnKey(sessionId, turnId))
      }
      if (running?.method) running.lifetime.abort()
      foregroundTurns.set(sessionId, String(event.data.turn))
      routeRecoveryController?.abort()
    }
    if ((event?.type === 'turn/end' || event?.type === 'turn/cancel') && sessionId !== undefined
      && Number.isSafeInteger(event.data?.turn)) {
      const key = midTurnKey(sessionId, event.data.turn)
      closeMidTurnState(key)
      if (event.type === 'turn/cancel' && foregroundTurns.get(sessionId) === String(event.data.turn)) {
        foregroundTurns.delete(sessionId)
      }
      if (event.type === 'turn/cancel') {
        engine.receiptSignal(sessionId, event.data.turn, 'interrupted')
        return
      }
    }
    if (event?.type !== 'turn/end' || sessionId === undefined) return
    const turn = event?.data?.turn
    if (turn === undefined) return
    const rsiTurnKey = Number.isSafeInteger(turn) ? traceTurnKey(sessionId, turn) : null
    if (foregroundTurns.get(sessionId) === String(turn)) foregroundTurns.delete(sessionId)
    {
      const endRoots = workspaceRoots()
      if (!attribution(sessionId, endRoots)) {
        engine.receiptSignal(sessionId, turn, 'excluded')
        if (rsiTurnKey !== null) {
          recordRsiTrace(rsiTurnKey, 'settled', 'source_refused', { outcome: 'unknown' })
          rsiProbeTurns.delete(rsiTurnKey)
        }
        // complete()/checker results would REBUILD persistent facts — refused for sources the
        // host does not confirm; bookkeeping maps drop the keys, the host's turn stays intact.
        engine.noteCollectionSkip(endRoots === null ? 'registry_unavailable' : 'session_unattributed',
          endRoots === null ? 0 : endRoots.length)
        const dropKey = `${sessionId}\u0000${String(turn)}`
        turnHasFailure.delete(dropKey)
        pendingChecks.delete(dropKey)
        pendingDevelopmentChecks.delete(dropKey)
        return
      }
    }
    if (rejectedTurns.delete(`${sessionId}\u0000${String(turn)}`)) {
      engine.receiptSignal(sessionId, turn, 'excluded')
      if (rsiTurnKey !== null) {
        recordRsiTrace(rsiTurnKey, 'settled', 'material_refused', { outcome: 'unknown' })
        rsiProbeTurns.delete(rsiTurnKey)
      }
      // Material for this turn was refused pre-persistence; settlement must not rebuild it.
      const dropKey = `${sessionId}\u0000${String(turn)}`
      turnHasFailure.delete(dropKey)
      pendingChecks.delete(dropKey)
      pendingDevelopmentChecks.delete(dropKey)
      return
    }
    const reason = event?.data?.reason?.kind
    settleManifestTurn(session, event, workflowState)
    const key = `${sessionId}\u0000${String(turn)}`
    const failed = turnHasFailure.get(key) === true
    turnHasFailure.delete(key)
    // Real checker collection BEFORE settlement: parse the project's actual artifact, bind the
    // result to the JSON-relevant injected version only, and settle the turn on OBJECTIVE facts.
    // An exit-0 with no applicable checker stays UNKNOWN — never a fake verified.
    const checks = pendingChecks.get(key) ?? []
    pendingChecks.delete(key)
    const developmentChecks=pendingDevelopmentChecks.get(key)??[]
    let report
    const context={sessionId,turnId:String(turn)}
    const {outcome,evidence}=nativeJob({op:2,reason,failed,files:checks.length,
      checks:developmentChecks.map(({persisted,checkId,passed,summary,entryId,entryVersion})=>
        ({persisted,checkId,passed,reason:summary?.reason,entryId,entryVersion}))},(op,data)=>{
        switch(op){
          case 1:{
            const {checkId,command,callSeq}=developmentChecks[data]
            return safeStoreAction('checker_state_unavailable',()=>
              engine.developmentRelevantOffers({...context,checkId,command,callSeq}),'read')??[]
          }
          case 2:{
            const [index,nativeResult]=data,c=developmentChecks[index]
            safeStoreAction('checker_state_unavailable',()=>engine.recordCheck({...context,
              checkId:c.checkId,passed:c.passed,evidence:c.summary,summary:c.summary,entryId:c.entryId,
              entryVersion:c.entryVersion,sourceRequired:true,sourceCallSeq:c.callSeq,
              ...(nativeResult?{nativeResult:{callSeq:c.callSeq,resultSeq:c.resultSeq,command:c.command}}:{}),
              eventId:'development-check:'+c.callId}))
            return
          }
          case 3:{
            const c=checks[data]
            report=runChecker('json-file-parses-v1',{file:c.file,root:c.cwd})
            return {status:report.status,reason:report.reason}
          }
          case 4:return safeStoreAction('checker_state_unavailable',()=>
            engine.jsonRelevantOffers({...context,callSeq:checks[data].callSeq}),'read')??[]
          case 5:{
            const [index,entryId,entryVersion,passed]=data,c=checks[index]
            safeStoreAction('checker_state_unavailable',()=>engine.recordCheck({...context,
              checkId:report.checkId,passed,evidence:{reason:report.reason,bytes:report.bytes??null,file:c.file},
              entryId,entryVersion,sourceCallSeq:c.callSeq,eventId:'fs-check:'+c.callId+':'+c.file}))
            return
          }
          case 9:pendingDevelopmentChecks.delete(key);return
          case 10:return checks[data].file
          default:throw Error('mse_unexpected_verdict')
        }
      })
    const completed=safeStoreAction('turn_state_unavailable',()=>engine.complete({...context,outcome,evidence}))
    if (!completed?.ok) engine.receiptSignal(sessionId, turn, 'interrupted')
    const digest = safeStoreAction('turn_digest_sync_unavailable', () => engine.syncDigest())
    if (rsiTurnKey !== null && rsiProbeTurns.has(rsiTurnKey)) {
      if (completed === null) {
        recordRsiTrace(rsiTurnKey, 'settled', 'storage_unavailable', { outcome })
        rsiProbeTurns.delete(rsiTurnKey)
      } else recordRsiSettlement(rsiTurnKey, outcome)
    }
    // Soon-after-source-turn processing over the SAME running slot: wake() holds when busy or
    // paused; the candidate stays a persistent todo until the next idle chance — no new timer.
    if (reason !== 'aborted') void wake(digest)
  }))

  disposers.push(ctx.on('session/disposed', session => {
    /* facts stay; only live turns drop */
    const gone = sessionIdOf(session)
    if (gone === undefined) return
    if (foregroundTurns.has(gone)) {
      engine.receiptSignal(gone, foregroundTurns.get(gone), 'interrupted')
      foregroundTurns.delete(gone)
    }
    for (const key of [...diagnosticSlots.keys()]) {
      if (key.startsWith(`${gone}\u0000`)) diagnosticSlots.delete(key)
    }
    for (const key of [...pendingDevelopmentChecks.keys()]) {
      if (key.startsWith(`${gone}\u0000`)) pendingDevelopmentChecks.delete(key)
    }
    for (const key of [...midTurnStates.keys()]) {
      if (key.startsWith(`${gone}\u0000`)) closeMidTurnState(key)
    }
    for (const key of [...pendingMidTurnResults.keys()]) {
      if (key.startsWith(`${gone}\u0000`)) closeMidTurnState(key)
    }
  }))

  // ── one background slot over a frozen source-bound route ───────────────────────────────────
  async function runBackground(prepared) {
    const lifetime = new AbortController()
    running = { kind: 'background', at: Date.now(), ticket: prepared.ticket, lifetime }
    try {
      engine.markDispatched(prepared.ticket) // audit marks dispatch BEFORE the wire is touched
      const answer = await readModel(ctx, { route: prepared.request.route, system: prepared.request.system,
        prompt: prepared.request.text, maxTokens: prepared.request.maxTokens,
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(60_000)]),
        pluginForm: 'reflection', outputLimitBytes: FAILURE_LESSON_MAX_BYTES })
      refreshSettings() // the switches and route are re-read AT COMMIT, not only at dispatch
      if (disposed) {
        engine.abortWork({ ticket: prepared.ticket, failure: 'disposed', usage: answer.usage,
          outputBytes: answer.outputBytes ?? null, finishKind: answer.finishKind ?? null })
        return
      }
      // `length`/`max-tokens` is TRUNCATION, not success: it closes known-cost and arms exactly
      // one automatic retry through the material gate.
      if (answer.truncated === true) {
        engine.abortWork({ ticket: prepared.ticket, failure: 'truncated', usage: answer.usage,
          outputBytes: answer.outputBytes ?? null, finishKind: answer.finishKind ?? null })
        return
      }
      let parsed = null
      try { parsed = JSON.parse(answer.output) } catch { parsed = null }
      if (parsed === null) {
        engine.abortWork({ ticket: prepared.ticket, failure: 'model_unparseable', usage: answer.usage,
          outputBytes: answer.outputBytes ?? null, finishKind: answer.finishKind ?? null })
      } else {
        engine.finishWork({ ticket: prepared.ticket, result: parsed, usage: answer.usage,
          outputBytes: answer.outputBytes ?? null, finishKind: answer.finishKind ?? null })
      }
    } catch (error) {
      if (isMemoryStorageError(error)) {
        noteStorageFailure(error, 'background_state_unavailable')
        return // the provider result is never replayed or blindly aborted after a storage failure
      }
      // Failures carry the REAL measured fields (or nothing) — never a total masquerading as output.
      const raw = error?.usage
      const usage = raw !== undefined && raw !== null ? {
        input: Number.isSafeInteger(raw.inputTokens) ? raw.inputTokens : null,
        output: Number.isSafeInteger(raw.outputTokens) ? raw.outputTokens : null,
        cached: Number.isSafeInteger(raw.cacheReadTokens) ? raw.cacheReadTokens : null,
        cacheWrite: Number.isSafeInteger(raw.cacheWriteTokens) ? raw.cacheWriteTokens : null,
        reasoning: Number.isSafeInteger(raw.reasoningTokens) ? raw.reasoningTokens : null,
        total: usageTokens(raw) } : null
      safeStoreAction('background_state_unavailable', () => engine.abortWork({ ticket: prepared.ticket,
        failure: error?.code ?? 'model_failed', usage,
        outputBytes: error?.outputBytes ?? null, finishKind: error?.finishKind ?? null }))
    } finally {
      running = null
    }
  }

  // One joined slot: a caller that arrives while work is in flight WAITS for it instead of
  // skipping — the turn-end kick and the idle timer then observe the same settled state the
  // host would, and never stack duplicate calls or race past the audit.
  let wakeRun = null
  async function wake(recentDigest = null) {
    if (disposed) return
    if (wakeRun !== null) { await wakeRun; return }
    wakeRun = wakeNow(recentDigest).catch(error => {
      if (disposed) return
      const code = typeof error?.code === 'string' && /^[a-z_]{1,48}$/u.test(error.code)
        ? error.code : 'unexpected'
      if (isMemoryStorageError(error)) {
        noteStorageFailure(error, 'wake_state_unavailable')
        return
      }
      // This path is also called without await from a host observer. Keep scheduler defects
      // observable without letting a rejected promise terminate the entire DSH host.
      try { engine.store.transaction(doc => { doc.digest.waitReason = `background_error_${code}`; return true }) }
      catch { /* A broken/full store may itself refuse the diagnostic; keep the original file. */ }
      try { ctx.logger?.warn?.(`mse-learning background scheduling failed (${code})`) } catch { /* logging is optional */ }
    }).finally(() => { wakeRun = null })
    await wakeRun
  }

  async function wakeNow(recentDigest) {
    if (disposed || running !== null) return
    refreshSettings() // volatile settings are live: a route change takes effect at the next wake
    engine.busy = foregroundTurns.size > 0
    // A turn-end kick can reuse the digest it just validated in this synchronous stack.
    // Timer wakes validate through syncDigest, including the current request projection.
    const readyDigest = staleWorkReconciled && digestInitialized ? recentDigest : null
    if (!ensureStoreReady(false)) return
    const digest = readyDigest ?? safeStoreAction('wake_state_unavailable', () => engine.syncDigest())
    if (digest === null || engine.busy || digest.paused) return
    // Registry unknown → fail CLOSED for all background dispatch (no sweep that would mark
    // rows revoked, no request/hash, no provider). Readable wait reason only; a later wake
    // with the registry back continues with the SAME pending rows.
    if (workspaceRoots() === null) {
      engine.noteCollectionSkip('registry_unavailable')
      return
    }
    // Queued OLD candidates are re-verified against CURRENT attribution before any dispatch:
    // a source the host no longer confirms is refused once, readably (kept, never looped).
    // Only publish the last effective wait after route recovery and the digest
    // pass. A blocked correction and a blocked day must not alternate writes.
    let workWait = null
    const onBlocked = (reason, previous) => { workWait = { reason, previous } }
    if (digest.hasWorkInputs) {
      const work = engine.beginWork({ sweepUnverified: true, onBlocked })
      if (work !== null) { await runBackground(work); return }
    }
    await recoverPendingCorrectionRoutes()
    if (disposed || running !== null || foregroundTurns.size > 0) return
    refreshSettings()
    engine.busy = foregroundTurns.size > 0
    if (engine.busy || engine.paused || engine.settingsEnabled !== true) return
    const freshRoots = workspaceRoots()
    if (freshRoots === null) {
      engine.noteCollectionSkip('registry_unavailable')
      return
    }
    // Recheck after the await. An empty, validated queue needs no copy of the entry catalog.
    const schedule = engine.store.readScheduleInputs()
    workWait = null
    if (schedule.hasWorkInputs) {
      const work = engine.beginWork({ sweepUnverified: true, onBlocked })
      if (work !== null) { await runBackground(work); return }
    }
    const now = Date.now()
    const days = !engine.hasRoute(schedule.routes) ? [] : new Date(now).getHours() >= dailyHour
      ? [localDayKey(now), ...schedule.backlog] : schedule.backlog
    const started = engine.beginScheduledReviews(days, workWait)
    if (started?.ticket) { await runBackground(started); return }
    // One synchronous bounded slice, last in this joined wake. The next slice must win idle again.
    if (now - engine.idleSince >= wakeMs) engine.tidyIdle(now, dailyHour)
  }

  function scheduleWake() {
    if (wakeTimer !== null) clearInterval(wakeTimer)
    wakeTimer = setInterval(() => { void wake().catch(() => {}) }, wakeMs)
    wakeTimer.unref?.()
  }
  scheduleWake()
  disposers.push(() => { clearInterval(wakeTimer); wakeTimer = null })
  disposers.push(ctx.on('loader/volatile-update', () => {
    if (!disposed) refreshSettings()
  }))

  if (typeof ctx.inject === 'function') {
    const commandFiber = ctx.inject(['commands'], commandCtx => commandCtx.commands.register({
      definitionId: '@missher/dsh-mse-learning',
      name: 'mse',
      description: '保存一条长期用户规则，或从刚结束的任务中整理一条。',
      input: { hint: '[--global] [--when "适用场景"] [经验内容]' },
      recordInput: false,
      handler: async (...args) => {
        engine.idleSince = Date.now()
        try { return await executeManualCommand(...args) }
        finally { engine.idleSince = Date.now() }
      },
    }))
    if (typeof commandFiber?.dispose === 'function') disposers.push(() => commandFiber.dispose())
  }

  // ── host surfaces: core service + typed Remotes (the released registration pattern) ────────
  if (typeof ctx.provide === 'function') {
    ctx.provide('mseRebuild', { engine, stateRoot, experiment,
      studyReceipt: () => structuredClone(studyReceipt),
      budgetReceipt: () => structuredClone(budgetReceipt),
      statusView,
      allowRetry: ticket => engine.allowRetry(ticket) })
  }
  if (typeof ctx.plugin === 'function') {
    try { applyRemotes(ctx) } catch { /* the host declined the Remote registration; the chain
      itself keeps running and the status stays reachable through the core service */ }
  }

  const api = { engine, wake, status: statusView, pause: value => {
    const paused = value === true
    if (paused) routeRecoveryController?.abort()
    return engine.pause(paused)
  },
    dispose() {
      disposed = true
      routeRecoveryController?.abort()
      diagnosticSlots.clear()
      rsiTraceRows.length = 0
      rsiProbeTurns.clear()
      running?.lifetime.abort()
      for (const stop of disposers.splice(0)) { try { stop() } catch { /* already gone */ } }
    } }
  if (typeof ctx.effect === 'function') ctx.effect(() => api.dispose)
  return api
}

export default { name, inject, apply }
