import { kernel, OP, run, record, evidenceTask } from '../rebuild/mse-core.mjs'
/**
 * Bounded problem ledger: trusted-host failure observations aggregated into durable,
 * deduplicated problem rows.
 *
 * This module is PURE LOGIC. It never reads or writes a file, never calls a model and never
 * touches the clock on its own; the engine (src/index.mjs) is the only state writer and passes
 * `now` and the owning identity into every state function. The stored shape lives under the
 * optional schema-2 field `state.problemLoop` and is validated by {@link problemLoopValid} each
 * time the state document is validated, so an old document without the field stays an empty
 * read-only view and is never initialised by a read.
 *
 * Why these rules are the way they are:
 *  • The problem key is `owner|scope|environment|kind|taskClass|toolName|failureClass`, i.e.
 *    structured HOST fields only. Raw stderr, commands, paths or whole conversations never enter
 *    the record, and two unrelated tasks can never be aggregated into one method problem by
 *    hashing arbitrary output.
 *  • Cancellation, foreground yields and provider unavailability are availability facts, never
 *    method refutations: they are refused here (see {@link observeInState}) rather than stored as
 *    negative evidence.
 *  • Deduplication is by the host's own stable event identity (a call id), with a bounded
 *    retention window. Replays inside the window are idempotent; a real second execution with a
 *    new call id is a new independent failure. The active window is page-backed and never rotates
 *    live identities due to a total-count cap; only expired identities may be pruned.
 *  • A problem becomes eligible for method reflection only after INDEPENDENT_THRESHOLD distinct
 *    evidence entries, and an attempted reflection is bound to the exact `evidenceRevision` it
 *    saw, so abstention or interruption cannot be re-charged without new evidence.
 *  • A BUDGET or COOLDOWN refusal signs no ticket, so the revision stays attemptable — but the row
 *    is parked for a POSITIVE wait derived from the window that really refused it, and it carries a
 *    bounded source binding (`origin`) of the trusted execution that produced that revision. A host
 *    that recovers the work later must re-confirm that source against live truth; when it cannot,
 *    the row waits with an explicit reason instead of borrowing a route, a project or a default.
 */
import { createHash } from 'node:crypto'
import { check } from './store.mjs'
import {
  capsuleValid, appendCapsuleToRow,
  SENSITIVE_PATTERN, AUTHORITY_PATTERN,
} from './failure-evidence.mjs'

// The screening patterns live in failure-evidence.mjs (the capsule scrubber) and are RE-EXPORTED
// here so the lesson/summary/capsule boundaries share one source of truth and cannot drift.
export { SENSITIVE_PATTERN, AUTHORITY_PATTERN }

/** One field under schema-2 `state.problemLoop`; an absent field is the empty read-only view. */
export const PROBLEM_FORMAT = 1
/** Historical threshold kept for compatibility in diagnostics; format 6 stores this as pages. */
export const PROBLEM_LIMIT = 4096
/** Max recent evidence references kept per problem; eviction is display-only, the cumulative count stays. */
export const EVIDENCE_LIMIT = 16
/** A problem must be seen independently this many times before method reflection may consume budget. */
export const INDEPENDENT_THRESHOLD = 2
/** Historical threshold kept for compatibility in diagnostics; active identities are page-backed. */
export const SEEN_EVENT_LIMIT = 1024
/** How long an event identity stays in the active dedupe window before it may be pruned. */
export const SEEN_EVENT_TTL_MS = 90 * 24 * 60 * 60_000
/** Cumulative count cap: a problem saturates at this many observations instead of growing forever. */
export const PROBLEM_COUNT_CAP = 4096
/** Summary cap for one problem, in UTF-16 chars (240 per design); screened like a lesson. */
export const PROBLEM_SUMMARY_CHARS = 240
/** Cooldown after an abstained reflection before the SAME evidence may be asked again. */
export const ABSTAIN_RETRY_MS = 60 * 60_000
/** Cooldown a budget-skipped problem waits before asking again (mirrors the reflection rate limit). */
export const BUDGET_WAIT_MS = 30 * 60_000
/** Max recoverable rows ONE due-feed window may carry; the host pass is bounded by this. */
export const PROBLEM_FEED_LIMIT = 8
/** Rotation-cursor bound for the due feed (mirrors the automatic-candidate cursor). */
export const PROBLEM_CONSIDER_CURSOR_MAX = 4096
/** Default wait before a source fact that could not be confirmed is re-read. Never zero. */
export const SOURCE_DEFER_MS = 30 * 60_000
/** Longest a host may defer a recoverable problem for a missing/unconfirmable source fact. */
export const PROBLEM_DEFER_MAX_MS = 6 * 60 * 60_000
/** Fixed output contract for newly issued problem-recovery reflections. */
export const PROBLEM_RECOVERY_OUTPUT_POLICY = 'problem-recovery-reflection-v1'
export const PROBLEM_RECOVERY_OUTPUT_TOKENS = 2048
/** The legacy cap accepted only by the explicit, receipt-backed one-time repair entry point. */
export const LEGACY_PROBLEM_RECOVERY_OUTPUT_TOKENS = 384
/**
 * Restricted vocabulary for "a fact this host had to confirm was not there". A host may park a
 * recoverable problem with one of these and a POSITIVE wait; nothing else may be written as a
 * recovery reason, so a status surface cannot be handed free text from a caller.
 *
 * A scope/environment mismatch is deliberately IN this list: a project the source session no longer
 * reports is a WAIT (the operator may restore it), and a wait is what keeps the row in the fair feed
 * instead of turning a drifted prefix into a permanently silent wall.
 */
export const PROBLEM_DEFER_CODES = Object.freeze(['source_unbound', 'source_route_unbound', 'source_unavailable',
  'source_archived', 'source_route_changed', 'source_route_unavailable', 'host_state_unknown',
  'scope_mismatch', 'environment_mismatch', 'recovery_summary_unsafe', 'recovery_refused',
  // Stage 4b capability waits. They are a WAIT for the same reason a missing route is: the host has
  // no provable identity for this source, or no driver whose capability this build has demonstrated,
  // and "wait" keeps the row in the fair feed instead of spending the revision on a guess. They are
  // deliberately distinct so a status surface says WHICH fact is missing.
  'source_reasoning_unavailable', 'source_endpoint_unavailable', 'provider_driver_unsupported',
  'source_capacity'])
/**
 * The plan refusals that are a WAIT rather than a terminal fact for this revision.
 *
 * Everything else `problemRecoveryPlan` can answer (`revision_already_attempted`, `problem_closed`,
 * `problem_unknown`, `problem_foreign`, `reflection_in_flight`, ...) is either impossible for a row
 * the feed already filtered as recoverable or a race with a decision that has already been taken;
 * such a row is skipped WITHOUT a write and never consumes anything.
 */
export const PROBLEM_DEFER_PLAN_CODES = Object.freeze(['source_unbound', 'source_route_unbound',
  'source_unavailable', 'source_route_changed', 'source_route_unavailable',
  'source_reasoning_unavailable', 'source_endpoint_unavailable', 'provider_driver_unsupported',
  'host_state_unknown', 'scope_mismatch', 'environment_mismatch', 'recovery_summary_unsafe'])

export const PROBLEM_KINDS = Object.freeze(['tool_failure', 'task_failure', 'user_correction', 'checker_failure'])
/** The only states a problem row may take. `validated` is deliberately absent: a problem is not a lesson. */
export const PROBLEM_STATES = Object.freeze(['observed', 'eligible', 'reflecting', 'candidate_created',
  'abstained', 'waiting_budget', 'waiting_evidence', 'closed'])
export const PROBLEM_SOURCES = Object.freeze(['host_event', 'direct_user', 'host_checker'])
/**
 * Restricted failure vocabulary. Only these classes may be stored; `cancelled` and
 * `foreground_yield` are recognised so a host can SAY what happened, but they are refused as
 * method evidence (availability statistics are not method refutations).
 */
export const PROBLEM_FAILURE_CLASSES = Object.freeze(['tool_nonzero_exit', 'tool_error_flag', 'tool_timeout',
  'provider_unavailable', 'checker_contract_failure', 'unknown_tool_failure', 'cancelled', 'foreground_yield'])
/** These classes are NOT method evidence and may never be persisted as a problem observation. */
const ledger=(...args)=>record(OP.ledger,args)
export const isAvailabilityClass = failureClass => ledger(10,failureClass)
/** Problem kinds that may consume reflection budget to produce a method candidate. */
export const REFLECTABLE_KINDS = new Set(['tool_failure', 'task_failure', 'checker_failure'])

/**
 * A summary a model may later see: short in CODE POINTS (the "max 240 characters" contract),
 * non-blank, and free of secrets and authority changes. The validator shares the same measure,
 * so a summary that passes screening always passes storage.
 */
export function screenProblemSummary(summary) {
  const hazard = typeof summary==='string' && (SENSITIVE_PATTERN.test(summary)||AUTHORITY_PATTERN.test(summary))
  const safe=ledger(0,summary,hazard)
  check(safe!==null,'unsafe_or_oversized_summary')
  return safe
}

const hash = text => createHash('sha256').update(text).digest('hex')
const isPlainObject = value => value !== null && typeof value === 'object'
  && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype

/** Read-only default; never creates the field. */
export const problemLoopOf = state => state.problemLoop ?? { format: PROBLEM_FORMAT, problems: [], seenEvents: [] }
/** Write-side constructor; only called inside a write transaction. */
export function ensureProblemLoop(state) {
  state.problemLoop ??= { format: PROBLEM_FORMAT, problems: [], seenEvents: [] }
  return state.problemLoop
}

/**
 * The aggregation key. Structured host fields ONLY: owner + scope + environment + kind +
 * taskClass + toolName + the restricted failure class. `null` slots render as the empty string
 * so different absences stay different keys.
 *
 * The OPTIONAL diagnostic signature is the difference between "bash exited non-zero" and a
 * specific cause: a row whose observations carry the same scrubbed-diagnostic signature aggregates
 * into one problem, while two different causes under the same tool/class/task never collapse into
 * one method problem. A signature-less observation (an older record, or a host that captured no
 * diagnostic) renders the empty slot exactly like the pre-signature key, so existing aggregations
 * keep receiving new facts and no history is rewritten or split after the fact.
 */
export function problemKey({ owner, scope, environment, kind, taskClass = null, toolName = null,
  failureClass = null, signature = null }) {
  const tuple=ledger(1,{owner,scope,environment,kind,taskClass,toolName,failureClass,signature})
  check(tuple!==null,'invalid_problem')
  return hash(JSON.stringify(tuple[0]))
}

/**
 * The bounded SOURCE BINDING of one problem revision — which trusted host execution made the
 * evidence that IS this revision attemptable.
 *
 * It is the minimum a separate process needs to resume the work instead of guessing:
 *  • `sessionId` — the host's own session handle. It is NOT the project: the project is only ever
 *    re-derived by asking the trusted directory, so a hash can never be inverted back into a path.
 *  • `turnHash` — the hashed turn identity (never the raw transcript, and never reusable as a
 *    lookup key on its own; it exists so a recovering host can prove it is binding the SAME turn).
 *  • `provider`/`model`/`reasoningEffort` — the route the turn really ran on. A recovered attempt
 *    may only use this frozen route; a session whose route later changed is a DIFFERENT execution
 *    and must wait instead of silently running on the new model.
 *  • `routeId` — OPTIONAL. The digest of the host's full normalized source identity (endpoint,
 *    api mode, the exact reasoning state) once the trusted source ledger has one
 *    (`src/sources.mjs`). The three scalars above cannot tell two dispatches apart when they agree
 *    on provider and model but differ in protocol, endpoint or whether an effort is sent at all;
 *    a ticket bound to this problem can then require the identity it dispatches through to be the
 *    one the evidence was produced under. Absent means "this deployment never published one" —
 *    an old document stays valid, and a gate that needs it says so instead of guessing.
 *  • `at` — when the binding was taken (the observation).
 *
 * No transcript, no command line, no stderr, no credential: `sessionId` is a host handle that the
 * adapter already receives, and the summary stays the screened 240-character one on the row.
 */
export function problemOriginValid(origin) {
  return ledger(3,origin)
}

/**
 * Build the binding a trusted host supplied, or `null` when it named no session.
 *
 * A route is optional here and stays optional in the row: an observation whose turn route was
 * never recorded produces a binding that CANNOT be recovered (the plan says `source_route_unbound`),
 * which is the honest answer — guessing a default model is exactly what this field exists to stop.
 */
export function problemOriginOf(input, fallbackAt) {
  const {sessionId,turnHash,route,routeId}=input
  return ledger(2,{sessionId,turnHash,route,routeId},fallbackAt)
}

/** Validate the complete problem shape, passing independent proof verdicts
 * rather than serializing the same failure capsules a second time. */
export function problemRowValid(row) {
  if(!isPlainObject(row)) return false
  const projected=Array.isArray(row.capsules) ? {...row,capsules:row.capsules.map(capsuleValid)} : row
  return ledger(4,projected)
}

/** Whole-ledger shape validation, run wherever the document is validated. */
export function problemLoopValid(state) {
  if (state.problemLoop === undefined) return true
  const loop = state.problemLoop
  const plain=isPlainObject(loop)
  check(ledger(12,plain,typeof loop?.format==='number'?loop.format:null,
    Array.isArray(loop?.problems),Array.isArray(loop?.seenEvents),plain?Object.keys(loop).slice(0,4):[]),
    'invalid_problem_loop')
  const ids = new Set()
  for (const row of loop.problems) {
    check(problemRowValid(row), 'invalid_problem_loop')
    ids.add(row.id)
  }
  check(kernel().distinct_records(loop.problems.length,ids.size,false),'invalid_problem_loop')
  ids.clear()
  // Send only identity and timestamp, even if a historical row contains
  // extension fields. Bound the bridge independently of the table size.
  for(let i=0;i<loop.seenEvents.length;i+=128){
    const page=loop.seenEvents.slice(i,i+128).map(entry=>{
      if(!isPlainObject(entry))return null
      const id=entry.eventId
      ids.add(id)
      return [typeof id==='string'?id.slice(0,65):null,typeof entry.at==='number'?entry.at:null]
    })
    check(ledger(13,page),'invalid_problem_loop')
  }
  check(kernel().distinct_records(loop.seenEvents.length,ids.size,false),'invalid_problem_loop')
  return true
}

/** Prune expired dedupe identities; called inside the write transaction before an observation. */
function pruneSeenEvents(loop, now) {
  const events=loop.seenEvents
  const times=new Float64Array(events.length+1)
  times[0]=now
  for(let i=0;i<events.length;i++) times[i+1]=events[i].at
  const live=run(OP.active_events,new Uint32Array(times.buffer))
  loop.seenEvents=Array.from(live,i=>events[i])
}

/**
 * Apply one trusted host observation to a state the caller already holds the write lock for.
 *
 * @param state - working state (must already carry problemLoop from ensureProblemLoop).
 * @param now - engine clock.
 * @param input - validated observation: `{ eventId, kind, source, scope, environment, owner,
 *   taskClass, toolName, failureClass, summary, turnHash, routeId?, signature?, failure? }`.
 *   `failure` is an ALREADY-SCREENED capsule (src/failure-evidence.mjs); its `signature` narrows
 *   the aggregation so two different causes under the same class never collapse into one problem.
 * @returns `{ ok, duplicate?, skipped?, id?, problem?, ready? }` — `ready` is true only when
 *   this problem may consume reflection budget right now.
 */
export function observeInState(state, now, input) {
  let loop,row,turnHash,capsule
  const result=evidenceTask(35,[input.failureClass,now],(op,arg)=>{
    switch(op){
      case 1:{
        loop=ensureProblemLoop(state)
        pruneSeenEvents(loop,now)
        const {owner,scope,environment,kind,source,taskClass,toolName,failureClass,summary,eventId}=input
        turnHash=input.turnHash
        return {owner,scope,environment,kind,source,taskClass,toolName,failureClass,summary,
          signature:input.signature??null,eventId,turnHash}
      }
      case 2:{
        const [id,identity]=arg.map(tuple=>hash(JSON.stringify(tuple)))
        return [id,identity,loop.seenEvents.some(r=>r.eventId===identity)]
      }
      case 3:{
        const [id,event]=arg
        loop.seenEvents.push(event)
        const {sessionId,route,routeId}={...input,routeId:input.routeId??null}
        row=loop.problems.find(problem=>problem.id===id)
        return [row!==undefined,{sessionId,route,routeId,turnHash}]
      }
      case 4:{
        if(arg[0]===1){row=arg[1];loop.problems.push(row)}
        else if(arg[0]===2)row.origin=arg[1]
        capsule=input.failure
        return isPlainObject(capsule)?{signature:capsule.signature,failureClass:capsule.failureClass,
          verified:capsuleValid(capsule)}:null
      }
      case 5:{
        if(arg)appendCapsuleToRow(row,capsule)
        const {capsules,...projection}=row
        return projection
      }
      default:throw Error('mse_unexpected_observation')
    }
  })
  check(!result.error,result.error)
  if(!result.patch)return result.result
  Object.assign(row,result.patch)
  return {...result.result,problem:{...row},ready:result.ready}
}

/**
 * Whether this row may EVER be attempted again for the revision it currently holds — time excluded.
 *
 * This is the durable half of the recovery contract, and it is deliberately about the REVISION:
 * `evidenceRevision > attemptedRevision` is the whole rule that makes a ticket consume an attempt.
 * Once a ticket has been signed, `attemptedRevision` equals the revision that was reflected, so the
 * same evidence is never replayable — not after a crash before the send, not across a restart, not
 * across a day boundary, and not after an abstention, a timeout, a cancellation or an unknown
 * usage. Only genuinely NEW independent host evidence advances the revision and buys a new chance.
 */
export function problemRecoverable(row, authorization = row.recoveryRepair ?? null) {
  return problemRecoveryRefusal(row, authorization) === null
}

// Do not send the ledger, diagnostics or prior sessions to a readiness check.
function statusFields(row){
  const {id,kind,state,reason,evidenceRevision,attemptedRevision,ticket,lessonId,nextAttemptAt}=row
  return {id,kind,state,reason,evidenceRevision,attemptedRevision,ticket,lessonId,nextAttemptAt}
}
export function problemRecoveryRefusal(row, authorization = row.recoveryRepair ?? null) {
  return ledger(7,statusFields(row),authorization)
}

/**
 * Whether a problem may consume reflection budget right now.
 *
 * Requires a reflectable kind, the independent-evidence threshold, NEW evidence since the last
 * attempt (`evidenceRevision > attemptedRevision`, so an abstained or interrupted reflection is
 * not re-charged on its own) and an elapsed wait. A `waiting_budget` problem whose cooldown has
 * passed is asked again: the daily/cooldown gate re-reads live budget inside the request.
 */
export function reflectionReady(row, now, authorization = row.recoveryRepair ?? null) {
  return ledger(8,statusFields(row),now,authorization)
}

/** Bind a reflection ticket to the problem INSIDE the same transaction that issued the ticket. */
export function beginReflectionInState(row, now, ticket, authorization = row.recoveryRepair ?? null) {
  const patch=ledger(9,statusFields(row),now,3,ticket,authorization)
  check(patch!==null,'problem_not_reflectable')
  Object.assign(row,patch)
}

/**
 * The reflection gate refused this problem (budget/cooldown): park it with a visible reason.
 *
 * `until` must be the moment the refusal REALLY ends. The gate's cooldown is only half of it: when
 * the rolling 3-per-24h allowance is what refused, the cooldown is usually already in the past and
 * copying it wrote a `nextAttemptAt` in the past — `reflectionReady` then answered "yes" on the very
 * next tick, which is a zero-delay retry over evidence that cannot be charged (audit problem-pump
 * baseline). This function therefore CLAMPS: a park is always a positive wait, so an idle process
 * polls on its own bounded timer instead of spinning.
 */
export function parkProblemInState(row, code, now, until) {
  Object.assign(row,ledger(9,statusFields(row),now,4,String(code??'awaiting_reflection'),until))
}

function settle(row,event,now,code) {
  Object.assign(row,ledger(9,statusFields(row),now,event,code,String(code)))
}

/**
 * A reflection finished without a method: record the attempt so only new evidence re-asks.
 *
 * A settlement that finds NEW evidence that arrived while the reflection was in flight must leave
 * the problem eligible again — the untried revision was never reflected. Without this, a stale
 * result rejection plus an in-flight observation would strand the problem in `abstained` and
 * `reflectionReady` would never revisit it (audit matrix rev2, inflight-new-evidence). The
 * attempted revision is untouched, so already-tried evidence is never re-charged.
 */
export function abstainInState(row, now) {
  settle(row, 0, now)
}

/**
 * A reflection produced a method candidate: link it atomically with the lesson write.
 *
 * The candidate link is kept even when new in-flight evidence leaves the problem eligible for a
 * fresh reflection — the old method stays referenced by the problem (never cleared), and only the
 * newest method may claim the newest revision. Without in-flight evidence it parks in
 * `candidate_created` exactly as before.
 */
export function linkCandidateInState(row, lessonId, version, now) {
  row.lessonId = lessonId
  row.lessonVersion = version
  settle(row, 1, now)
}

/**
 * An interrupted/cancelled reflection: keep the attempted revision, ask again only on new evidence.
 *
 * New evidence that landed mid-flight is untried, so the problem returns to `eligible` (never
 * stranded in `waiting_evidence`); with no new evidence it keeps the original waiting semantics.
 */
export function interruptInState(row, now, code) {
  settle(row, 2, now, code)
}

/** Close a problem (one linked lesson was withdrawn/validated, or the operator closed it). */
export function closeInState(row, now, reason) {
  Object.assign(row,ledger(9,statusFields(row),now,5,String(reason??'closed')))
}

/**
 * Read-only status view of the ledger.
 *
 * Writes nothing, calls no model and never injects lesson text or summaries into a task. The
 * `reason`/`nextAction` fields are what an operator needs to see when nothing is moving.
 */
export function problemStatusView(loop, { now, owner, scope, limit = 20, recoveryAuthorizations = new Map() } = {}) {
  const authorizationFor = row => recoveryAuthorizations.get(row.id) ?? null
  const scoped = loop.problems.filter(row => row.owner === owner
    && (scope === undefined || row.scope === scope))
  const byState = Object.fromEntries(PROBLEM_STATES.map(state => [state, 0]))
  for (const row of scoped) byState[row.state] += 1
  const view = row => {
    const authorization = authorizationFor(row)
    const ready = reflectionReady(row, now, authorization)
    const refusal = problemRecoveryRefusal(row, authorization)
    const nextAction = row.state === 'reflecting' ? 'reflection_in_flight'
      : ready ? 'reflection_ready'
      // A row that is recoverable but parked says WHICH fact it is waiting for and until when,
      // instead of looking like a row that merely needs more evidence.
      : refusal === null && row.nextAttemptAt > now ? `waiting_${row.reason ?? 'retry'}_until_${row.nextAttemptAt}`
      : refusal !== null ? refusal
      : row.state === 'waiting_budget' ? `waiting_budget_until_${row.nextAttemptAt}`
      : row.state === 'observed' || row.state === 'eligible' ? `needs_${INDEPENDENT_THRESHOLD}_independent_observations`
      : row.state === 'candidate_created' ? 'candidate_linked'
      : row.state === 'abstained' ? 'waiting_new_evidence'
      : row.state === 'waiting_evidence' ? 'waiting_new_evidence'
      : row.state === 'closed' ? 'closed'
      : row.state
    return { id: row.id, kind: row.kind, state: row.state, source: row.source, taskClass: row.taskClass,
      toolName: row.toolName, failureClass: row.failureClass,
      evidenceRevision: row.evidenceRevision, attemptedRevision: row.attemptedRevision,
      count: row.count, firstAt: row.firstAt, lastAt: row.lastAt,
      lessonId: row.lessonId, lessonVersion: row.lessonVersion, recoverable: refusal === null, refusal,
      ready, reason: row.reason, nextAction, nextAttemptAt: row.nextAttemptAt,
      recoveryRetry: authorization === null ? null : { policy: authorization.policy,
        priorTicket: authorization.priorTicket, authorizationId: authorization.authorizationId,
        authorizationRef: authorization.authorizationRef,
        status: authorization.state, authorizedAt: authorization.authorizedAt },
      // The binding is reported as BOUNDED FACTS, never as the raw material a model would see: the
      // session handle and the frozen route are what a recovery needs, and the summary is not part
      // of this view at all (a status read must not become a prompt).
      origin: row.origin === undefined || row.origin === null ? null
        : { sessionId: row.origin.sessionId, turnHash: row.origin.turnHash,
          provider: row.origin.provider, model: row.origin.model,
          reasoningEffort: row.origin.reasoningEffort,
          routeId: row.origin.routeId ?? null, at: row.origin.at },
      evidence: row.evidence.slice(-EVIDENCE_LIMIT),
      // COUNTS only: the status surface never becomes a prompt, and capsule text stays out of it.
      capsules: (row.capsules ?? []).length, capsuleDropped: row.capsuleDropped ?? 0 }
  }
  return { ok: true, format: loop.format, total: loop.problems.length, scoped: scoped.length,
    recoverable: scoped.filter(row => problemRecoverable(row, authorizationFor(row))).length,
    due: scoped.filter(row => reflectionReady(row, now, authorizationFor(row))).length,
    dedupeWindow: SEEN_EVENT_TTL_MS, dedupeCapacity: null, dedupeActive: loop.seenEvents.length,
    byState, rows: scoped.slice(-limit).map(view) }
}

/** All problems of one owner that are ready to reflect now; used by the host lifecycle pass. */
export function readyProblems(loop, { now, owner }) {
  return loop.problems.filter(row => row.owner === owner && reflectionReady(row, now))
}

/**
 * Read-only default for the rotation cursor; never creates the field.
 *
 * The cursor is the PERSISTENT FAIRNESS WATERMARK of the due feed: the ranked recoverable rows are
 * walked from wherever the last real pass stopped, so a row that keeps being refused (an archived
 * session, a missing route, a park for the rolling window) can never occupy the whole bounded
 * window for ever, and rows beyond the window are still considered within a bounded number of
 * passes. It is advanced by the real pass only — a read never moves it.
 */
export function problemConsiderOf(state) {
  const cursor = state.problemConsider?.cursor
  return Number.isSafeInteger(cursor) && cursor >= 0 && cursor <= PROBLEM_CONSIDER_CURSOR_MAX ? cursor : 0
}
/** Write-side constructor; only called inside a write transaction. */
export function ensureProblemConsider(state) {
  state.problemConsider ??= { cursor: 0 }
  return state.problemConsider
}
/** Whether the optional rotation record passes its bounded shape rule. */
export function problemConsiderValid(state) {
  if (state.problemConsider === undefined) return true
  const record = state.problemConsider
  return isPlainObject(record) && Object.keys(record).every(key => key === 'cursor')
    && Number.isSafeInteger(record.cursor) && record.cursor >= 0 && record.cursor <= PROBLEM_CONSIDER_CURSOR_MAX
}

/** The recoverable rows of one owner, in the ONE stable ranking the feed rotates over. */
export function rankedRecoverableProblems(loop, owner, recoveryAuthorizations = new Map()) {
  const rows = loop.problems.filter(row => row.owner === owner
    && problemRecoverable(row, recoveryAuthorizations.get(row.id) ?? null))
  const names = new Map([...new Set(rows.map(row => row.id))].sort().map((id,i) => [id,i]))
  const value = new Float64Array(1), words = new Uint32Array(value.buffer)
  const input = []
  for (const row of rows) {
    value[0] = row.nextAttemptAt
    input.push(...words)
    value[0] = row.lastAt
    input.push(...words, names.get(row.id))
  }
  return Array.from(run(OP.problems, input), i => rows[i])
}

/**
 * The bounded due feed one host pass may work on.
 *
 * `rows` is a rotated window over the ranked recoverable rows, so the caller's local checks and its
 * remote source reads are bounded per pass, and no row can starve. Each row says whether it is DUE
 * right now (`due`): a pass may consider a not-yet-due row and must not attempt it — that is what
 * keeps a parked row from becoming a hot scan while still moving the watermark forward.
 */
export function problemFeedView(loop, { now, owner, limit = PROBLEM_FEED_LIMIT, cursor = 0,
  recoveryAuthorizations = new Map() } = {}) {
  const authorizationFor = row => recoveryAuthorizations.get(row.id) ?? null
  const ranked = rankedRecoverableProblems(loop, owner, recoveryAuthorizations)
  const start = ranked.length === 0 ? 0 : Math.max(0, cursor) % ranked.length
  const rotated = ranked.length === 0 ? [] : [...ranked.slice(start), ...ranked.slice(0, start)]
  const rows = rotated.slice(0, limit).map(row => ({
    id: row.id, kind: row.kind, state: row.state, scope: row.scope, environment: row.environment,
    taskClass: row.taskClass, toolName: row.toolName, failureClass: row.failureClass,
    evidenceRevision: row.evidenceRevision, attemptedRevision: row.attemptedRevision, count: row.count,
    firstAt: row.firstAt, lastAt: row.lastAt, reason: row.reason, nextAttemptAt: row.nextAttemptAt,
    due: reflectionReady(row, now, authorizationFor(row)),
    recoveryRetry: authorizationFor(row) === null ? null : {
      policy: authorizationFor(row).policy, priorTicket: authorizationFor(row).priorTicket,
      authorizationId: authorizationFor(row).authorizationId,
      authorizationRef: authorizationFor(row).authorizationRef },
    origin: row.origin === undefined || row.origin === null ? null
      : { sessionId: row.origin.sessionId, turnHash: row.origin.turnHash,
        provider: row.origin.provider, model: row.origin.model, reasoningEffort: row.origin.reasoningEffort,
        routeId: row.origin.routeId ?? null },
  }))
  const upcoming = ranked.reduce((soonest, row) => row.nextAttemptAt > now
    ? Math.min(soonest, row.nextAttemptAt) : soonest, Infinity)
  return { rows, cursor: start, eligible: ranked.length, due: rows.filter(row => row.due).length,
    // Due rows in the WHOLE ranking, not only in the window: a rotated window that happens to start
    // inside the parked segment must still be able to tell that real work is waiting outside it.
    dueTotal: ranked.filter(row => reflectionReady(row, now, authorizationFor(row))).length,
    nextDueAt: Number.isFinite(upcoming) ? upcoming : null, now }
}

export { hash as problemHash }
