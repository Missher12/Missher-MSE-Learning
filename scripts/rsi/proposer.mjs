/**
 * Offline, deterministic test proposer. Inputs are public probe names and tags.
 * Only evaluate(ids) can reveal observations. Both arms keep the same kind of
 * history and pay for every attempted probe, including repeats. No score here
 * decides deployment or judges a held-out task.
 */
import assert from 'node:assert/strict'

const limits = { probes: 128, width: 32, proposals: 64, combinations: 50000, banks: 16, tags: 32, hits: 128 }
const bounded = (value, max, min = 0) => Number.isSafeInteger(value) && value >= min && value <= max
const name = value => typeof value === 'string' && value.length > 0 && value.length <= 256
const round = value => Math.round(value * 1e6) / 1e6
const union = rows => [...new Set(rows.flatMap(row => row.hits))].sort()

function strings(values, limit) {
  assert.ok(Array.isArray(values) && values.length <= limit)
  assert.ok([...values].every(name))
  return [...new Set(values)].sort()
}

// Fail before charging an evaluation if the search cannot fit its contract.
function schedules(probes, width, count) {
  const all = []
  function next(start, prefix) {
    if (prefix.length === width) {
      assert.ok(all.length < limits.combinations, 'too many probe combinations')
      all.push(prefix)
      return
    }
    const last = probes.length - width + prefix.length
    for (let i = start; i <= last; i++) next(i + 1, [...prefix, probes[i]])
  }
  next(0, [])
  assert.ok(count <= all.length, 'not enough distinct proposals')
  return all
}

// Store only aggregate evidence from the most recent independent banks. No
// probe IDs, fault names or labels cross into the next bank. Repeats inside
// this bank are paid for, but never become additional training examples.
function summarize(probes, history) {
  const byTag = new Map()
  let hits = 0
  let misses = 0
  for (const { id, tags } of probes) {
    const row = history.get(id)
    if (!row) continue
    hits += row.hits.length
    if (!row.hits.length) misses++
    for (const tag of tags) {
      const stat = byTag.get(tag) ?? { tag, count: 0, hits: 0 }
      stat.count++
      stat.hits += row.hits.length
      byTag.set(tag, stat)
    }
  }
  return { count: history.size, misses, hits, distinct: union([...history.values()]).length,
    tags: [...byTag.values()] }
}

function restore(mode, state) {
  if (state == null) return []
  assert.ok(state.version === 1 && state.mode === mode && Array.isArray(state.banks)
    && state.banks.length <= limits.banks, 'incompatible proposal history')
  return Array.from(state.banks, ({ count, misses, hits, distinct, tags }) => {
    assert.ok(bounded(count, limits.probes, 1) && bounded(misses, count)
      && bounded(hits, (count - misses) * limits.hits, count - misses)
      && bounded(distinct, hits, Math.ceil(hits / count)) && Array.isArray(tags)
      && tags.length <= count * limits.tags)
    const seen = new Set()
    const copy = Array.from(tags, row => {
      assert.ok(name(row.tag) && !seen.has(row.tag) && bounded(row.count, count, 1)
        && bounded(row.hits, Math.min(hits, row.count * limits.hits)))
      seen.add(row.tag)
      return { tag: row.tag, count: row.count, hits: row.hits }
    })
    return { count, misses, hits, distinct, tags: copy }
  })
}

// Both arms adjust their estimates for individual tags using the very same
// smoothed history. The adaptive arm additionally revises its proposal rule:
// estimate the value of an unseen probe from independent coverage, and reward
// variety when tests keep catching the same faults. Four prior observations
// limit response to a single lucky hit or miss. Neither term changes the judge.
function proposalRule(mode, banks, probes) {
  let count = 0
  let misses = 0
  let hits = 0
  let distinct = 0
  const tags = new Map()
  for (const bank of banks) {
    count += bank.count
    misses += bank.misses
    hits += bank.hits
    distinct += bank.distinct
    for (const row of bank.tags) {
      const stats = tags.get(row.tag) ?? { count: 0, hits: 0 }
      stats.count += row.count
      stats.hits += row.hits
      tags.set(row.tag, stats)
    }
  }
  const adaptive = mode === 'adaptive'
  const novelty = adaptive ? round(Math.min(3, Math.max(0.25, (distinct + 4) / (count + 4)))) : 1
  const diversity = adaptive ? round((hits - distinct) / (hits + 4)) : 0
  const reason = !adaptive ? 'fixed' : !count ? 'initial'
    : diversity ? 'overlap' : novelty < 1 ? 'low_yield' : novelty > 1 ? 'high_yield' : 'retained'
  const prior = (hits + 4) / (count + 4)
  const estimates = new Map()
  for (const probe of probes) {
    let lift = 0
    for (const tag of probe.tags) {
      const stats = tags.get(tag)
      if (stats) lift += (stats.hits - prior * stats.count) / (stats.count + 4)
    }
    estimates.set(probe.id, Math.max(0.1, novelty + lift / Math.max(1, probe.tags.length)))
  }
  return { estimates, parameters: { count, misses, hits, distinct, novelty, diversity, reason } }
}

// A frequent label (for example a common setup step) should not displace a
// scarce boundary. Use only the current public catalogue, never mutant labels.
function coverageWeights(catalogue) {
  const counts = new Map()
  for (const {tags} of catalogue) for (const t of tags) counts.set(t, (counts.get(t) ?? 0) + 1)
  return new Map([...counts].map(([tag, count]) => [tag, 1 / Math.sqrt(count)]))
}

function coverage(plan, weights) {
  const unique = new Set(plan.flatMap(row => row.tags))
  return round([...unique].reduce((sum, tag) => sum + weights.get(tag), 0))
}

function score(plan, history, rule, explore) {
  const known = new Set()
  const tags = new Set()
  let unseen = 0
  let estimated = 0
  let totalTags = 0
  for (const probe of plan) {
    const row = history.get(probe.id)
    if (row) for (const hit of row.hits) known.add(hit)
    else {
      unseen++
      estimated += rule.estimates.get(probe.id)
    }
    for (const tag of probe.tags) tags.add(tag)
    totalTags += probe.tags.length
  }
  const breadth = totalTags ? tags.size / totalTags : 0
  const yieldScore = round(known.size + estimated + rule.parameters.diversity * breadth)
  return explore ? [coverage(plan, explore), unseen, yieldScore] : [yieldScore, tags.size, unseen]
}

function outranks(left, right) {
  const index = left.findIndex((value, i) => value !== right[i])
  return index >= 0 && left[index] > right[index]
}

/**
 * Run one independent development bank. Pass nextState to the next same-arm
 * bank, never a re-run of the same bank. evaluate must synchronously return
 * exactly one { id, hits: string[] } per requested id, in the requested order.
 * Maximize observed union size in one executed proposal. After overlapping
 * detections, adaptive ties prefer broader coverage. Exact ties keep the first.
 */
export function search(probes, mode, evaluate, budget, initialState) {
  assert.ok(['fixed', 'adaptive'].includes(mode) && typeof evaluate === 'function')
  assert.ok(Array.isArray(probes) && bounded(probes.length, limits.probes, 1))
  const catalogue = Array.from(probes, ({ id, tags }) => {
    assert.ok(name(id))
    return { id, tags: strings(tags, limits.tags) }
  })
  assert.equal(new Set(catalogue.map(row => row.id)).size, catalogue.length, 'duplicate probe')
  const { proposals, probes: width } = budget
  assert.ok(bounded(proposals, limits.proposals, 1) && bounded(width, Math.min(catalogue.length, limits.width), 1))
  const banks = restore(mode, initialState)
  const remaining = schedules(catalogue, width, proposals)
  const history = new Map()
  const attempts = []
  const weights = coverageWeights(catalogue)
  let examinedOverlap = false
  let selected
  for (let trial = 0; trial < proposals; trial++) {
    const observed = history.size ? [...banks, summarize(catalogue, history)] : banks
    const rule = proposalRule(mode, observed, catalogue)
    // Spend at most one existing attempt checking for a blind spot. Require
    // actual overlap, and keep the original two-attempt contract for tiny runs.
    const explore = mode === 'adaptive' && !examinedOverlap && proposals >= 3
      && trial > 0 && rule.parameters.diversity > 0 && weights.size > 1 ? weights : null
    if (explore) examinedOverlap = true
    let best = 0
    let top = score(remaining[0], history, rule, explore)
    // Cold start is deliberately identical. Later plans can use past observations only.
    if (observed.length) {
      for (let i = 1; i < remaining.length; i++) {
        const candidate = score(remaining[i], history, rule, explore)
        if (outranks(candidate, top)) {
          best = i
          top = candidate
        }
      }
    }
    const chosen = remaining.splice(best, 1)[0]
    const ids = chosen.map(probe => probe.id)
    const seenBefore = history.size
    const returned = evaluate([...ids])
    assert.ok(Array.isArray(returned) && returned.length === ids.length, 'incomplete evaluation')
    const observation = ids.map((id, i) => {
      assert.equal(returned[i]?.id, id, 'evaluation out of order')
      const hits = strings(returned[i].hits, limits.hits)
      if (history.has(id)) assert.deepEqual(history.get(id).hits, hits, 'a repeated probe changed')
      const row = { id, hits }
      history.set(id, row)
      return row
    })
    const actual = { trial: trial + 1, ids, detected: union(observation), seenBefore,
      seenAfter: history.size, observation, parameters: rule.parameters,
      coverage: coverage(chosen, weights), exploration: Boolean(explore) }
    attempts.push(actual)
    if (!selected || actual.detected.length > selected.detected.length
      || (examinedOverlap && actual.detected.length === selected.detected.length
        && actual.coverage > selected.coverage)) selected = actual
  }
  const nextState = { version: 1, mode, banks: [...banks, summarize(catalogue, history)].slice(-limits.banks) }
  return { policy: mode, attempts, selected, probeCount: attempts.length * width, nextState }
}
