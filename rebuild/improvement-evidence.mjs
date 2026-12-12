/** Projections and a closed set of digest strategies. Never evaluate text as code.
 * A failed request keeps its original material (including facts and their order).
 * A compact retry changes only the system contract. Its receipt links the two tickets.
 */
import { createHash } from 'node:crypto'
import { planSelfImprovement } from './self-improve.mjs'

const key = name => createHash('sha256').update('mse/digest/v1/' + name).digest('hex')
export const strategies = Object.freeze({ first: key('half-1'), second: key('half-2'),
  compact: key('short-retry') })
export const splitAttempt = row => row?.kind === 'digest'
  && [strategies.first, strategies.second].includes(row.methodFingerprint)
const truncated = row => ['truncated', 'output_too_large', 'needs_compaction'].includes(row?.terminal)
const paid = row => row?.usage?.known === true && Number.isSafeInteger(row.usage.total)
const targetOf = row => row.outputBytes === 0 ? 'digest_empty' : 'digest_partial'

// Rebuild the choice from bounded, ordered receipts. A compact retry is
// evidence about one material, never a second independent failure. No extra
// request, timer or learning-store field is needed to reconsider a strategy.
export function batchExperience(requests, routeId, maxTokens, load) {
  const recent = []
  for (let i = requests.length - 1; i >= 0 && recent.length < 256; i--) {
    const row = requests[i]
    if (row.kind === 'digest' && row.settled === true) recent.push(row)
  }
  recent.reverse()
  const pending = new Map()
  const ordinary = new Map()
  const tickets = new Set()
  const repeated = new Set()
  const consumed = new Set()
  let result = 'untried'
  let mixed = false
  let recovery = null
  for (const row of recent) {
    if (tickets.has(row.ticket)) repeated.add(row.ticket)
    tickets.add(row.ticket)
  }
  const comparable = r => routeId && r.routeId === routeId && r.maxTokens === maxTokens
    && Number.isSafeInteger(maxTokens) && maxTokens > 0 && r.ticket && !repeated.has(r.ticket)
    && r.material && r.digestDay && Number.isSafeInteger(r.dispatchedAt)
    && r.dispatchedAt >= 0 && paid(r) && r.usage.total >= 0
    && Number.isSafeInteger(r.outputBytes) && r.outputBytes >= 0
    && (truncated(r) || (r.terminal === 'committed' && r.outputBytes > 0))
  for (const row of recent) {
    if (row.terminal === 'stale_unsent') continue
    if (row.routeId === routeId) recovery = null
    if (splitAttempt(row)) {
      const previous = pending.get(row.digestDay)
      pending.delete(row.digestDay)
      if (!comparable(row) || row.retryOf != null || consumed.has(row.material)) continue
      consumed.add(row.material)
      if (row.methodFingerprint === strategies.first) {
        pending.set(row.digestDay, row)
        continue
      }
      if (!previous) continue
      const misses = Number(truncated(previous)) + Number(truncated(row))
      if (misses === 2 || (misses === 1 && mixed)) {
        // Both sizes may have hit a temporary outage. Returning to 64
        // immediately would drop work on a route that only recovered to 32.
        result = 'watch'
        mixed = false
      } else {
        mixed = misses === 1
        result = mixed ? 'mixed' : 'confirmed'
      }
      continue
    }
    if (row.retryOf == null) pending.delete(row.digestDay)
    if (!comparable(row)) continue
    const previous = ordinary.get(row.material)
    if (row.retryOf != null) {
      if (previous && previous.ticket === row.retryOf && row.digestDay === previous.digestDay
        && row.terminal === 'committed') ordinary.set(row.material, row)
      continue
    }
    if (row.methodFingerprint != null || consumed.has(row.material)) continue
    consumed.add(row.material)
    ordinary.set(row.material, row)
    // The first fresh ordinary request after a setback is the only
    // recovery witness. Never send a separate probe to get one.
    if (result === 'watch') {
      if (row.terminal === 'committed') recovery = row
      result = 'untried'
    }
  }
  const window = [...ordinary.values()].slice(-8)
  const failures = new Set(window.filter(truncated).map(row => row.material))
  const successes = window.length - failures.size
  const supported = failures.size >= 2 && failures.size > successes
  // Light projections omit digestKeys. Fetch at most the one relevant
  // settled payload and require the same request, material and keys.
  if (supported && recovery) {
    const row = recovery.digestKeys ? recovery : load?.(recovery.ticket)
    const keys = row?.digestKeys
    if (row?.ticket === recovery.ticket && row.material === recovery.material
      && row.digestDay === recovery.digestDay && row.requestHash === recovery.requestHash
      && Array.isArray(keys) && keys.length > 32 && keys.length < 64
      && new Set(keys).size === keys.length) result = 'reconsider'
  }
  const split = supported && result !== 'reconsider'
  const reason = !supported ? 'ordinary' : result === 'untried' ? 'trial' : result
  return { split, reason, failures: failures.size, successes }
}

/** Never make a new material key by slicing a batch that has been attempted.
 * Use at most two 32-fact calls instead of one 64-fact call and a retry. Neither
 * half can retry automatically. A new batch needs at least two independent recent
 * truncations on its actual route. The ledger, not a timer, survives restart. */
export function chooseDigestBatch({ facts, day, requests, load, gates, mode, routeId, routeForBatch, limit, getEvidence, maxTokens = 4096 }) {
  const prior = requests.filter(row => row.kind === 'digest' && row.digestDay === day)
  const fresh = new Map(facts.map(f => [f.key, f]))
  const seen = new Set()
  let wait = null
  let retry = null
  let evidence
  let halfOpen = false
  let legacy = false
  for (const meta of prior) {
    if (meta.terminal === 'stale_unsent') continue
    if (meta.methodFingerprint === strategies.first) halfOpen = true
    if (meta.methodFingerprint === strategies.second) halfOpen = false
    const row = meta.digestKeys ? meta : load(meta.ticket)
    if (!row?.digestKeys?.length) { legacy = true; continue }
    const matching = row.digestKeys.filter(id => fresh.has(id))
    if (!matching.length) continue
    const gate = gates.find(item => item.key === meta.material)
    const held = gate?.unknownCost || !paid(meta)
    // A human grant is scoped to its chosen ticket, even after automatic
    // retries were used up. Unknown charges are always a hard stop.
    const manual = gate?.manualAllowed === true && gate.ticket === meta.ticket
    const eligible = !held && (manual || (!splitAttempt(row) && gate?.attempts < 2
      && !gate.manualAllowed && gate.autoRetryAllowed && mode !== 'paused'))
    for (const id of matching) seen.add(id)
    if (held) wait = 'unknown_cost_never_auto_replayed'
    else wait ??= gate?.attempts >= 2 || splitAttempt(row) ? 'material_exhausted' : 'same_material_needs_audited_retry'
    if (eligible && matching.length === row.digestKeys.length && matching.length <= limit
      && (!retry || manual)) {
      if (!manual && mode === 'adaptive') {
        evidence ??= getEvidence?.() ?? digestEvidence(requests)
        if (evidence.holds(meta)) {
          if (wait !== 'unknown_cost_never_auto_replayed') wait = 'retry_low_yield'
          continue
        }
      }
      retry = { batch: matching.map(id => fresh.get(id)), previous: meta, manual }
    }
  }
  const latestTicket = prior.at(-1)?.ticket ?? null
  if (retry) return { ...retry, latestTicket }
  const remaining = facts.filter(row => !seen.has(row.key)).slice(0, limit)
  if (!remaining.length) return { batch: [], wait, latestTicket }
  if (halfOpen) return { batch: remaining.slice(0,32), fingerprint: strategies.second, latestTicket }
  if (mode === 'adaptive' && !legacy && remaining.length === 64) {
    if (routeForBatch) routeId = routeForBatch(remaining.slice(0,32))
    if (routeId && (!routeForBatch || routeForBatch(remaining.slice(32)) === routeId)) {
      const choice = batchExperience(requests, routeId, maxTokens, load)
      if (choice.reason === 'reconsider') return { batch: remaining, latestTicket, splitRoute: routeId }
      if (choice.split) return { batch: remaining.slice(0,32), fingerprint: strategies.first, latestTicket,
        splitRoute: routeId }
    }
  }
  return { batch: remaining, latestTicket }
}

export function digestEvidence(requests) {
  const rows = requests.filter(r => r.kind === 'digest' && r.settled).slice(-256)
  const materials = new Map()
  // Only independent, verifiable pairs count. A route or a different kind of
  // truncation has its own history. A later known success releases that route.
  const failures = new Map()
  const retryKey = row => row.routeId + '/' + targetOf(row)
  const holds = row => row?.kind === 'digest' && truncated(row) && row.outputBytes != null
    && (failures.get(retryKey(row))?.size ?? 0) >= 2
  const observations = []
  const feedback = []
  const history = []
  const summary = { attempts: rows.length, committed: 0, truncated: 0, empty: 0,
    retries: 0, recovered: 0, split: 0, repeats: 0, repeatSuccess: 0, cost: 0, unpriced: 0 }
  for (const row of rows) {
    const prior = materials.get(row.material)
    if (paid(row)) summary.cost += row.usage.total
    else summary.unpriced++
    if (splitAttempt(row)) summary.split++
    if (row.terminal === 'committed') {
      summary.committed++
      if (paid(row) && row.dispatchedAt != null && row.routeId && row.outputBytes > 0) {
        failures.delete(row.routeId + '/digest_empty')
        failures.delete(row.routeId + '/digest_partial')
      }
    }
    if (truncated(row)) {
      summary.truncated++
      if (row.outputBytes === 0) summary.empty++
    }
    if (prior && truncated(prior) && row.routeId === prior.routeId && prior.requestHash === row.requestHash) {
      summary.repeats++
      if (row.terminal === 'committed') summary.repeatSuccess++
    }
    if (row.methodFingerprint === strategies.compact && prior && prior.ticket === row.retryOf
      && prior.routeId === row.routeId && prior.requestHash !== row.requestHash && truncated(prior)) {
      summary.retries++
      const verified = paid(row) && paid(prior) && row.dispatchedAt != null && prior.dispatchedAt != null
        && row.maxTokens <= prior.maxTokens && (row.terminal === 'committed' || truncated(row))
      const result = !verified ? 'unknown' : row.terminal === 'committed' ? 'improved' : 'unchanged'
      if (result === 'improved') summary.recovered++
      if (result === 'unchanged' && row.routeId && prior.outputBytes != null
        && row.outputBytes != null && row.material && row.digestDay === prior.digestDay) {
        const key = retryKey(prior)
        const ids = failures.get(key) ?? new Set()
        ids.add(row.material)
        failures.set(key, ids)
      }
      feedback.push({ id: row.material, target: targetOf(prior), action: 'compact_retry',
        verified, result, cost: paid(row) ? row.usage.total : null })
    }
    materials.set(row.material, row)
    if (truncated(row) || splitAttempt(row) || row.methodFingerprint === strategies.compact) {
      history.push({ at: row.at, action: splitAttempt(row) ? 'split' :
        row.methodFingerprint === strategies.compact ? 'compact' : 'initial',
        outcome: truncated(row) ? targetOf(row) : row.terminal === 'committed' ? 'committed' : 'unknown',
        cost: paid(row) ? row.usage.total : null })
    }
  }
  for (const row of materials.values()) {
    if (truncated(row) && row.outputBytes != null) observations.push({ id: row.material,
      target: targetOf(row), outcome: 'gap', cost: paid(row) ? row.usage.total : null })
  }
  // Evaluated as metadata only. Neither route IDs nor material IDs leave the engine.
  return { summary, observations, feedback, holds, history: history.slice(-8).reverse() }
}

export function improvementView({ requests, load, decisions, receipts, facts, mode, live, now,
  evidence = digestEvidence(requests), gates = [] }) {
  const { summary, observations, feedback, history } = evidence
  const gateByKey = new Map(gates.map(g => [g.key,g]))
  const limits = { exhausted: 0, unknown: 0, deferred: 0 }
  for (const observation of observations) {
    const gate = gateByKey.get(observation.id)
    if (gate?.unknownCost) limits.unknown++
    else if (gate?.manualAllowed) continue
    else if (gate?.attempts >= 2) limits.exhausted++
  }
  if (mode === 'adaptive') {
    const deferred = new Set()
    for (const row of requests.slice(-256)) {
      const gate = gateByKey.get(row.material)
      if (gate?.autoRetryAllowed && !gate.manualAllowed && !gate.unknownCost && evidence.holds(row)) {
        deferred.add(row.material)
      }
    }
    limits.deferred = deferred.size
  }
  const gaps = { ambiguous_native_failure: 'attribution', insufficient_safe_features: 'safe_features' }
  for (const row of decisions) {
    const target = gaps[row.reason]
    if (typeof target === 'string') observations.push({ id: row.turnKey, target, outcome: 'gap' })
  }
  const states = { settled: 0, running: 0, excluded: 0, interrupted: 0, missing: 0, historical: 0 }
  for (const row of receipts) {
    const fact = facts.get(row.turnKey)
    let status
    if (row.settled) status = 'settled'
    else if (live.has(row.turnKey)) status = live.get(row.turnKey)
    else if (!fact) status = 'historical'
    else if (fact.outcome != null || now - row.at >= 86400000) status = 'missing'
    else status = 'interrupted'
    states[status]++
    if (status === 'missing') observations.push({ id: row.turnKey, target: 'receipt', outcome: 'gap' })
  }
  const plan = planSelfImprovement({ observations, feedback, mode })
  // Only aggregate counts and the reason are visible. No raw route, material
  // or ticket identifier is exposed by the status endpoint.
  const latest = mode === 'adaptive' && requests.findLast(r => r.kind === 'digest'
    && r.settled && r.routeId && r.dispatchedAt != null)
  const batchChoice = latest ? batchExperience(requests, latest.routeId, latest.maxTokens, load) : null
  return { ...plan, digest: summary, limits, history, receipts: states, batchChoice }
}

/** An exact, unique durable problem id AND signature can distinguish a collision
 * with a signature-only match. Never guess among multiple exact matches. */
export function distinguishFailures(matches, problemId, signature) {
  if (matches.length < 2 || !problemId || !signature) return matches
  const direct = matches.filter(entry => entry.lesson?.problemId === problemId)
  return direct.length === 1 && direct[0].problemSignature === signature ? direct : matches
}

/** Inspect just the preceding native turn. Only an unambiguous persisted pair
 * qualifies. Interrupted/missing ends cannot be recovered by elapsed time. */
export function priorTurnEnd(session, turn) {
  if (!Number.isSafeInteger(session?.seq) || typeof session?.eventAt !== 'function'
    || !Number.isSafeInteger(turn) || turn < 1) return null
  let end = null
  try {
    for (let i = session.seq - 1; i >= Math.max(0, session.seq - 512); --i) {
      const { type, data } = session.eventAt(i) ?? {}
      if (!['turn/start', 'turn/end', 'turn/cancel'].includes(type)) continue
      if (!Number.isSafeInteger(data?.turn) || data.turn > turn) return null
      if (data.turn === turn && !end) continue
      if (type === 'turn/end') {
        if (end || !['completed','aborted'].includes(data.reason?.kind)) return null
        end = { turnId: String(data.turn), outcome: data.reason.kind === 'aborted' ? 'cancelled' : 'unknown' }
      } else if (!end || end.turnId !== String(data.turn)) return null
      else if (type === 'turn/start') return end
      else if (end.outcome !== 'cancelled') return null
    }
  } catch { return null }
  return null
}
