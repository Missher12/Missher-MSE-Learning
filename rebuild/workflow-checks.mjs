import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { MAX_STORE_BYTES } from '../src/store.mjs'
import { localDayKey } from './time.mjs'

const LEGACY = 'package-json-write-v1'
const WORKFLOW = 'package-json-version-v2'
export const MANIFEST_PREFLIGHT = 'MSE_MANIFEST_PREFLIGHT'
export const MANIFEST_BYTES = 256 * 1024
const POLICY_LIMIT = 256
const SCOPE_RESERVE = 20 * 1024
const REQUIRED = 2
const TRIAL_LIMIT = 4
const METRIC_DAYS = 14
const RECENT_LIMIT = 16
const sha = value => createHash('sha256').update(value).digest('hex')
const key = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)
const count = value => Number.isSafeInteger(value) && value >= 0
const at = value => count(value) && value <= 8.64e15
const source = value => typeof value === 'string' && /^[a-z0-9_-]{1,128}$/iu.test(value)
const shape = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(name => Object.hasOwn(value, name))
const independentOf = (row, others) => others.every(other => row.id !== other.id
  && row.session !== other.session && row.task !== other.task && row.input !== other.input)
const size = value => Buffer.byteLength(JSON.stringify(value))

export const workflowKey = parts => sha(JSON.stringify([WORKFLOW, ...parts]))

// Only an explicit current version request supplies a machine-checkable objective.
// The same target has the same identity in all accepted formulations and sessions.
const version = '(?<version>\\d+\\.\\d+\\.\\d+(?:-[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*)?(?:\\+[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*)?)'
const chinese = new RegExp('^(?:请\\s*)?(?:(?:修改|更新)\\s*`?package\\.json`?\\s*,\\s*)?'
  + '(?:把\\s*|将\\s*)?(?:(?:项目|清单|包)\\s*)?(?:版本(?:号)?|version)\\s*'
  + `(?:改(?:为|成|到)|更新(?:为|至|到)|升(?:级)?(?:为|到|至)|设(?:置)?为)\\s*v?${version}`
  + '(?:\\s*[,;]\\s*(?:保留\\s*(?:private(?:\\s*为\\s*(?<private>true|false))?|(?:原有|其他|其余)(?:字段|设置|配置))|'
  + '其余(?:字段|设置|配置)?(?:保持不变|不变)))?\\s*(?:[。.!~]|\\.{3})?$', 'iu')
const english = new RegExp('^(?:please\\s+)?(?:set|change|bump|update)\\s+(?:the\\s+)?'
  + `(?:\x60?package\\.json\x60?\\s+)?version\\s+to\\s+v?${version}`
  + '(?:\\s*[,;]\\s*(?:keep|preserve)\\s+(?:private(?:\\s+(?:as|at)\\s+(?<private>true|false))?|(?:all\\s+)?other\\s+(?:fields|settings)))?'
  + '\\s*(?:[。.!~]|\\.{3})?$', 'iu')

export function manifestTask(text) {
  if (typeof text !== 'string' || text.length > 8192 || /[\r\n]/u.test(text)) return null
  const current = text.normalize('NFKC').replace(/\s+/gu, ' ').trim()
  const match = chinese.exec(current) ?? english.exec(current)
  if (match === null || match.groups.version.length > 128) return null
  const { version: target, private: privacy } = match.groups
  return { id: workflowKey(['version', target]), target,
    private: privacy === undefined ? null : privacy.toLowerCase() === 'true' }
}

function manifestText(input) {
  if (!(typeof input === 'string' || Buffer.isBuffer(input))
    || Buffer.byteLength(input) > MANIFEST_BYTES) return null
  const text = typeof input === 'string' ? input : input.toString('utf8')
  return Buffer.isBuffer(input) && !Buffer.from(text).equals(input) ? null : text
}

// Preserve exact number tokens so changes past Number's precision cannot look unchanged.
class JsonNumber {
  constructor(text) { this.text = text }
}
const UNVERIFIED = Symbol('ambiguous manifest')
function uniqueKeys(text) {
  const scopes = []
  for (const token of text.matchAll(/("(?:\\.|[^"\\])*")(\s*:)?|[{}\[\]]/gsu)) {
    if (token[0] === '{') scopes.push(new Set())
    else if (token[0] === '[') scopes.push(null)
    else if (token[0] === '}' || token[0] === ']') scopes.pop()
    else if (token[2] !== undefined) {
      const name = JSON.parse(token[1])
      const keys = scopes.at(-1)
      if (!keys || keys.has(name)) return false
      keys.add(name)
    }
  }
  return true
}
function parse(text) {
  try {
    const parsed = JSON.parse(text, (_, value, context) => typeof value === 'number'
      ? new JsonNumber(context.source) : value)
    return uniqueKeys(text) ? parsed : UNVERIFIED
  } catch (error) { return error instanceof SyntaxError ? undefined : UNVERIFIED }
}
const same = (left, right) => {
  try { return isDeepStrictEqual(left, right) }
  catch { return false }
}

export function manifestPlan(input, task) {
  const text = manifestText(input)
  if (text === null || task === null) return null
  const original = parse(text)
  if (original === null || typeof original !== 'object' || Array.isArray(original)
    || typeof original.version !== 'string' || original.version === task.target
    || task.private !== null && original.private !== task.private) return null
  return { hash: sha(input), expected: { ...original, version: task.target } }
}

function verifiedCommaRepair(text, expected) {
  const tokens = text.matchAll(/"(?:\\.|[^"\\])*"|,\s*(?=[}\]])/gsu)
  let comma = -1
  for (const token of tokens) {
    if (!token[0].startsWith(',')) continue
    if (comma !== -1) return false
    comma = token.index
  }
  return comma !== -1 && same(parse(text.slice(0, comma) + text.slice(comma + 1)), expected)
}

export function manifestResult(input, plan) {
  const text = manifestText(input)
  if (text === null) return null
  const parsed = parse(text)
  if (parsed === UNVERIFIED) return null
  return { hash: sha(input), outcome: parsed === undefined ? 'invalid'
    : same(parsed, plan.expected) ? 'passed' : 'incorrect',
  repairable: parsed === undefined && verifiedCommaRepair(text, plan.expected) }
}

// Version 1 is a read-only record. Its syntax labels cannot authorize interventions or
// count as objective success in the new workflow.
const legacyProof = row => shape(row, ['id', 'session', 'task', 'before', 'input', 'at', 'wouldHold', 'valid', 'guard'])
  && key(row.id) && source(row.session) && key(row.task) && key(row.before) && key(row.input)
  && row.before !== row.input && at(row.at) && typeof row.wouldHold === 'boolean'
  && typeof row.valid === 'boolean' && (row.guard === null || key(row.guard))
function legacyValid(row) {
  if (!shape(row, ['id', 'operation', 'discovery', 'samples', 'approvedAt', 'correction', 'regression'])
    || !key(row.id) || row.operation !== LEGACY || !legacyProof(row.discovery)
    || row.discovery.guard !== null || row.discovery.valid || !row.discovery.wouldHold
    || !Array.isArray(row.samples) || row.samples.length > 4
    || !(row.approvedAt === null || at(row.approvedAt))) return false
  const seen = [row.discovery]
  for (const sample of row.samples) {
    if (!legacyProof(sample) || sample.guard !== null || sample.at < seen.at(-1).at
      || !independentOf(sample, seen)) return false
    seen.push(sample)
  }
  if (row.approvedAt !== null && (row.approvedAt !== seen.at(-1).at || row.samples.length !== 4
    || row.samples.filter(sample => sample.valid && !sample.wouldHold).length !== REQUIRED
    || row.samples.filter(sample => !sample.valid && sample.wouldHold).length !== REQUIRED)) return false
  const applied = (proof, valid) => proof === null || (row.approvedAt !== null && legacyProof(proof)
    && proof.guard !== null && proof.valid === valid && proof.wouldHold !== valid
    && proof.at >= row.approvedAt && !seen.some(item => item.id === proof.id))
  return applied(row.correction, true) && applied(row.regression, false)
    && (row.correction === null || row.regression === null || row.regression.at >= row.correction.at)
}

const outcomes = ['passed', 'invalid', 'incorrect', 'unsubmitted', 'unknown']
const isFailure = proof => proof.outcome === 'invalid' || proof.outcome === 'incorrect'
const proofValid = row => shape(row, ['id', 'session', 'task', 'input', 'startedAt', 'at',
  'outcome', 'repairable', 'applied', 'writes', 'elapsedMs'])
  && key(row.id) && source(row.session) && key(row.task) && key(row.input)
  && at(row.startedAt) && at(row.at) && row.at >= row.startedAt && row.elapsedMs === row.at - row.startedAt
  && outcomes.includes(row.outcome) && typeof row.repairable === 'boolean'
  && (row.applied === null || key(row.applied)) && count(row.writes) && row.writes <= 8
  && (row.writes > 0 || row.outcome === 'unknown' || row.outcome === 'unsubmitted')
  && (!row.repairable || row.outcome === 'invalid' || row.applied !== null)
  && (row.outcome !== 'unsubmitted' || row.applied !== null && row.writes === 0)
const gainsFor = (round, proof) => proof.outcome === 'invalid'
  && (round.mechanism === 'syntax' || proof.repairable)
const qualifies = round => round.samples.length === REQUIRED * 2
const verified = round => round.trials.filter(proof => proof.outcome === 'passed')
const roundId = (scope, mechanism) => workflowKey(['generation', scope, mechanism])
const appliedAfter = (round, proof) => proof.applied === round.id && qualifies(round)
  && proof.startedAt >= round.samples.at(-1).at && (round.mechanism === 'syntax' || proof.repairable)
const roundProofs = round => [round.discovery, ...round.samples, ...round.trials,
  ...(round.retired === null ? [] : [round.retired.proof])]
const history = record => record.rounds.flatMap(roundProofs)

const metrics = () => ({ opportunities: 0, passed: 0, failed: 0, unsubmitted: 0, unknown: 0,
  guarded: 0, compared: 0, writes: 0, elapsedMs: 0 })
const metricKeys = Object.keys(metrics())
const dayValid = row => shape(row, ['day', ...metricKeys]) && /^\d{4}-\d{2}-\d{2}$/u.test(row.day)
  && metricKeys.every(name => count(row[name]))
  && row.opportunities === row.passed + row.failed + row.unsubmitted + row.unknown
  && row.guarded <= row.opportunities && row.compared <= Math.min(row.guarded, row.passed)

function roundValid(round, record, previous, history) {
  const next = previous === undefined ? 'syntax' : 'trailing-comma'
  if (!shape(round, ['id', 'mechanism', 'parent', 'discovery', 'samples', 'trials', 'enabledAt', 'retired'])
    || round.mechanism !== next || round.id !== roundId(record.id, next)
    || round.parent !== (previous?.id ?? null) || previous !== undefined && previous.retired === null
    || !proofValid(round.discovery) || round.discovery.applied !== null || !gainsFor(round, round.discovery)
    || !independentOf(round.discovery, history)
    || previous !== undefined && round.discovery.startedAt < previous.retired.proof.at
    || !Array.isArray(round.samples) || round.samples.length > REQUIRED * 2
    || !Array.isArray(round.trials) || round.trials.length > TRIAL_LIMIT) return false
  const seen = [...history, round.discovery]
  let wins = 0, controls = 0
  for (const sample of round.samples) {
    if (!proofValid(sample) || sample.applied !== null || !independentOf(sample, seen)
      || sample.startedAt < seen.at(-1).at) return false
    if (gainsFor(round, sample)) wins += 1
    else if (sample.outcome === 'passed') controls += 1
    else return false
    if (wins > REQUIRED || controls > REQUIRED) return false
    seen.push(sample)
  }
  let passes = 0
  for (const proof of round.trials) {
    if (!proofValid(proof) || !appliedAfter(round, proof) || isFailure(proof)
      || !independentOf(proof, seen) || proof.at < seen.at(-1).at || passes >= REQUIRED) return false
    if (proof.outcome === 'passed') passes += 1
    seen.push(proof)
  }
  if (round.enabledAt !== (passes === REQUIRED ? round.trials.at(-1).at : null)) return false
  if (round.retired === null) return round.enabledAt !== null || round.trials.length < TRIAL_LIMIT
  const stop = round.retired
  if (!shape(stop, ['reason', 'proof']) || !proofValid(stop.proof) || !appliedAfter(round, stop.proof)) return false
  if (stop.reason === 'trial_incomplete') return passes < REQUIRED && round.trials.length === TRIAL_LIMIT
    && isDeepStrictEqual(stop.proof, round.trials.at(-1))
  return stop.reason === 'regression' && isFailure(stop.proof) && stop.proof.at >= seen.at(-1).at
    && !seen.some(row => row.id === stop.proof.id)
}

function workflowValid(record) {
  if (!shape(record, ['operation', 'id', 'rounds', 'days', 'recent']) || record.operation !== WORKFLOW
    || !key(record.id) || !Array.isArray(record.rounds) || record.rounds.length > 2
    || !Array.isArray(record.days) || record.days.length > METRIC_DAYS || !record.days.every(dayValid)
    || record.days.some((row, index) => index > 0 && row.day <= record.days[index - 1].day)
    || !Array.isArray(record.recent) || record.recent.length > RECENT_LIMIT || !record.recent.every(key)
    || new Set(record.recent).size !== record.recent.length || size(record) > SCOPE_RESERVE) return false
  const previousProofs = []
  for (let index = 0; index < record.rounds.length; index += 1) {
    const round = record.rounds[index]
    if (!roundValid(round, record, record.rounds[index - 1], previousProofs)) return false
    previousProofs.push(...roundProofs(round))
  }
  return true
}

export function workflowChecksValid(value) {
  return Array.isArray(value) && value.length <= POLICY_LIMIT
    && value.every(row => row?.operation === WORKFLOW ? workflowValid(row) : legacyValid(row))
    && new Set(value.map(row => row.id)).size === value.length
}

const sourcesCurrent = (round, admitted) => [round.discovery, ...round.samples, ...verified(round)]
  .every(proof => admitted(proof.session))

export function approvedWorkflowCheck(record, admitted, opportunity) {
  const round = record?.operation === WORKFLOW ? record.rounds.at(-1) : undefined
  if (round === undefined || round.retired !== null || !qualifies(round) || !sourcesCurrent(round, admitted)) return null
  if (round.enabledAt === null && opportunity !== undefined && !independentOf(opportunity, history(record))) return null
  return round
}

function withMetrics(record, proof) {
  const day = localDayKey(proof.at)
  const sameDay = record.days.find(row => row.day === day)
  const activity = { day, ...(sameDay ?? metrics()) }
  activity.opportunities += 1
  activity.writes += proof.writes
  activity.elapsedMs += proof.elapsedMs
  if (proof.applied !== null) activity.guarded += 1
  if (isFailure(proof)) activity.failed += 1
  else activity[proof.outcome] += 1
  if (proof.applied !== null && proof.outcome === 'passed') activity.compared += 1
  return { ...record, days: [...record.days.filter(row => row.day !== day), activity]
    .sort((a, b) => a.day.localeCompare(b.day)).slice(-METRIC_DAYS),
  recent: [...record.recent, proof.id].slice(-RECENT_LIMIT) }
}

function settleRound(record, proof, admitted) {
  const round = record.rounds.at(-1)
  const previousProofs = history(record)
  if (proof.applied !== null) {
    const active = approvedWorkflowCheck(record, admitted, proof)
    if (active === null || !appliedAfter(active, proof)) return null
    if (isFailure(proof)) return { ...round, retired: { reason: 'regression', proof } }
    if (round.enabledAt !== null) return round
    const trials = [...round.trials, proof]
    if (trials.filter(row => row.outcome === 'passed').length === REQUIRED) {
      return { ...round, trials, enabledAt: proof.at }
    }
    return { ...round, trials, retired: trials.length < TRIAL_LIMIT ? null : { reason: 'trial_incomplete', proof } }
  }
  if (!independentOf(proof, previousProofs)) return round
  if (round === undefined || round.retired !== null) {
    const canFollow = round === undefined || (round.mechanism === 'syntax' && proof.repairable
      && proof.startedAt >= round.retired.proof.at)
    if (proof.outcome !== 'invalid' || !canFollow) return round
    const mechanism = round === undefined ? 'syntax' : 'trailing-comma'
    return { id: roundId(record.id, mechanism), mechanism, parent: round?.id ?? null,
      discovery: proof, samples: [], trials: [], enabledAt: null, retired: null }
  }
  if (qualifies(round) || !sourcesCurrent(round, admitted)
    || proof.startedAt < (round.samples.at(-1) ?? round.discovery).at) return round
  const gain = gainsFor(round, proof)
  const enough = round.samples.filter(row => gain ? gainsFor(round, row) : row.outcome === 'passed').length >= REQUIRED
  if (enough || !gain && proof.outcome !== 'passed') return round
  return { ...round, samples: [...round.samples, proof] }
}

/** Both policy state and its outcome counters are committed in the same storage transaction. */
export function settleWorkflowCheck(policies, scope, proof, admitted) {
  if (!key(scope) || !proofValid(proof) || !admitted(proof.session)) return policies
  const stored = policies.find(row => row.id === scope)
  if (stored !== undefined && stored.operation !== WORKFLOW) return policies
  if (stored === undefined && (proof.applied !== null || policies.length >= POLICY_LIMIT
    || policies.reduce((sum, row) => sum + (row.operation === WORKFLOW ? SCOPE_RESERVE : size(row)) + 1,
      SCOPE_RESERVE + 2) > MAX_STORE_BYTES)) return policies
  const record = stored ?? { operation: WORKFLOW, id: scope, rounds: [], days: [], recent: [] }
  if (record.recent.includes(proof.id) || history(record).some(row => row.id === proof.id)) return policies
  const round = settleRound(record, proof, admitted)
  if (round === null) return policies
  const updated = withMetrics(record, proof)
  if (round !== undefined && round !== record.rounds.at(-1)) {
    updated.rounds = round.parent === record.rounds.at(-1)?.id ? [...record.rounds, round]
      : record.rounds.length === 0 ? [round] : [...record.rounds.slice(0, -1), round]
  }
  if (!workflowValid(updated)) return policies
  return stored === undefined ? [...policies, updated] : policies.map(row => row === stored ? updated : row)
}

export function workflowChecksView(policies = [], now, admitted) {
  const week = new Date(now)
  week.setDate(week.getDate() - ((week.getDay() + 6) % 7))
  const currentStart = localDayKey(week)
  week.setDate(week.getDate() - 7)
  const previousStart = localDayKey(week)
  const totals = () => ({ discovered: 0, trial: 0, approved: 0, rolledBack: 0, ...metrics() })
  const currentWeek = totals(), previousWeek = totals()
  const bucket = day => day >= currentStart ? currentWeek : day >= previousStart ? previousWeek : null
  const add = (name, time) => {
    if (time === null || time > now) return
    const target = bucket(localDayKey(time))
    if (target !== null) target[name] += 1
  }
  const candidates = []
  for (const record of policies) {
    if (record.operation === LEGACY) {
      candidates.push({ id: record.id.slice(0, 12), mode: 'legacy', at: record.regression?.at
        ?? record.correction?.at ?? record.approvedAt ?? record.discovery.at })
      continue
    }
    for (const day of record.days) {
      const target = bucket(day.day)
      if (target !== null && day.day <= localDayKey(now)) {
        for (const name of metricKeys) target[name] += day[name]
      }
    }
    for (const [index, round] of record.rounds.entries()) {
      add('discovered', round.discovery.at)
      add('trial', qualifies(round) ? round.samples.at(-1).at : null)
      add('approved', round.enabledAt)
      add('rolledBack', round.retired?.proof.at ?? null)
      candidates.push({ id: round.id.slice(0, 12), generation: index + 1, mechanism: round.mechanism,
        mode: round.retired !== null ? 'isolated' : round.enabledAt !== null ? 'approved'
          : qualifies(round) ? 'trial' : 'observing',
        sourceAdmitted: sourcesCurrent(round, admitted),
        gains: round.samples.filter(proof => gainsFor(round, proof)).length,
        controls: round.samples.filter(proof => proof.outcome === 'passed').length,
        verified: verified(round).length, approvedAt: round.enabledAt,
        rolledBackAt: round.retired?.proof.at ?? null, reason: round.retired?.reason ?? null,
        at: round.retired?.proof.at ?? round.trials.at(-1)?.at ?? round.samples.at(-1)?.at ?? round.discovery.at })
    }
  }
  return { candidates: candidates.sort((a, b) => b.at - a.at || (b.generation ?? 0) - (a.generation ?? 0))
    .slice(0, 8).map(({ at, ...row }) => row), currentWeek, previousWeek }
}
