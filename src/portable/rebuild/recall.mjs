import { OP, run, kernel, textWords, textFields, asString } from './mse-core.mjs'
/**
 * mse-rebuild recall (EVOLUTION016) — the PURE relevance/selection algorithm that already lived
 * inside engine.prepare, mechanically extracted with no rule change:
 *
 *   rankForRecall  — candidate scope filter + the bundle's tiered relevance + deterministic order
 *   packRecall     — the historical 2-entry / 768-byte line packing, including guard warnings
 *   recallSelection— historical rank + pack, kept unchanged for replay/old evidence
 *   selectRecall   — production 0.16.1 policy: up to 2 methods + at most 1 guard, total ≤3 / 768 B
 *   replayRecall   — offline developer replay over frozen cases; NO store, NO model, NO clock
 *
 * Both `rankForRecall` and `recallSelection` are deterministic functions of their inputs; the CLI
 * (scripts/replay-recall.mjs) never reads or writes the live learning library.
 */
import { analyze, hasErrorWord } from '../src/recall.mjs'
import { methodNeedsGuard, guardSummary } from './evolution.mjs'
import { packRanked } from './packing.mjs'

export const DEFAULT_RECALL_MAX_ENTRIES = 2
export const DEFAULT_RECALL_MAX_BYTES = 768
// 0.16.1 production policy: guard warnings have their own one-entry slot, methods keep 2 slots.
export const MAX_METHODS_PER_TURN = 2
export const MAX_GUARDS_PER_TURN = 1
export const MAX_RECALL_TOTAL = 3

// analyze() emits unique bigrams. Semantic terms may repeat (alias and literal).
// Stop at the precision caps, which are above the admission thresholds.
function sharedBigrams(view, queryBigrams) {
  let count = 0
  for (const term of view.bigrams) if (queryBigrams.has(term) && ++count === 8) break
  return count
}

function sharedStrong(view, queryStrong) {
  let count = 0
  for (const term of view.semantic) {
    if (queryStrong.has(term) && !view.weak.has(term) && ++count === 5) break
  }
  return count
}
export const NORMALIZATION_RULE = Object.freeze({
  id: 'whole-word-error-to-existing-log-v1',
  sourceWord: '错误',
  conceptId: 'log',
})

/** The offline-qualified analysis view, shared by the runtime and offline comparator. */
export function normalizedView(text) {
  const view = analyze(text)
  if (hasErrorWord(view)) return {
    ...view,
    semantic: [...new Set([...view.semantic, NORMALIZATION_RULE.conceptId])],
    keys: [...new Set([...view.keys, '@' + NORMALIZATION_RULE.conceptId])],
  }
  return view
}

/**
 * Candidates are the non-retired entries visible in this scope (global, or exactly this
 * project/environment), ranked by the SAME tiered relevance the live engine has always used.
 */
function mergeRanks(a, b) {
  const { merge_left } = kernel()
  const rows = new Array(a.length + b.length)
  let i = 0, j = 0
  while (i < a.length && j < b.length) {
    const x = a[i], y = b[j]
    const left = merge_left(x.score, x.appMatch, x.precision * 8, x.entry.type === 'rule', x.entry.updatedAt,
      y.score, y.appMatch, y.precision * 8, y.entry.type === 'rule', y.entry.updatedAt,
      x.entry.id === y.entry.id ? 0 : x.entry.id < y.entry.id ? -1 : 1)
    rows[i+j] = left ? a[i++] : b[j++]
  }
  while (i < a.length) rows[i+j] = a[i++]
  while (j < b.length) rows[i+j] = b[j++]
  return rows
}
// Only a score projection. Indexing, rendering and exclusion checks always
// see the complete text. The ASCII space isolates the last ICU word. A
// non-alias, non-weak word absent from the query cannot add a matching
// semantic position, bigram or format, or displace any preceding word.
function scoringView(text, query, viewOf) {
  const end = text.trimEnd()
  const i = end.lastIndexOf(' ')
  if (i > 0 && i + 1 < end.length && end.length - i <= 65) {
    const tail = end.slice(i+1)
    if (!query.has(tail) && run(OP.tail, textWords(tail))[0]) return viewOf(end.slice(0,i))
  }
  return viewOf(text)
}
function rankWithView(entries, options, viewOf) {
  if (entries?.length > 8192) {
    const mid = entries.length >>> 1
    return mergeRanks(rankWithView(entries.slice(0, mid), options, viewOf),
      rankWithView(entries.slice(mid), options, viewOf))
  }
  const { prompt, scope, environment } = options
  const queryView = viewOf(prompt)
  const queryTokens = new Set(queryView.keys)
  const queryBigrams = new Set(queryView.bigrams)
  const queryStrong = new Set(queryView.semantic.filter(term => !queryView.weak.has(term)))
  const rows = entries ?? []
  // ICU word boundaries are UTF-16 offsets. Rust owns the dictionaries.
  // Rust consumes compact features and returns indices of the original objects.
  const data = new Uint32Array(rows.length * 7 + rows.reduce((sum, e) => sum + String(e.id).length, 0))
  const clock = new Float64Array(1), words = new Uint32Array(clock.buffer)
  const { visible } = kernel()
  let at = 0
  for (let i = 0; i < rows.length; i++) {
    const entry = rows[i]
    const local = entry.originScope === scope && entry.originEnvironment === environment
    let flags = Number(entry.status === 'retired') | (Number(entry.visibility === 'global') << 1)
      | (Number(local) << 2) | (Number(entry.type === 'rule') << 5)
    if (!visible(flags)) continue
    if (entry.exclusions !== '' && analyze(entry.exclusions).keys.some(key => queryTokens.has(key))) continue
    const body = scoringView('' + entry.applicability + ' ' + entry.instruction + ' ' + (entry.lesson?.failurePattern ?? ''), queryStrong, viewOf)
    if (body.formats.some(f => queryView.formats.includes(f))) flags |= 16
    const app = viewOf(entry.applicability)
    data[at++] = i
    data[at++] = flags
    data[at++] = sharedStrong(body, queryStrong) | sharedBigrams(body, queryBigrams) << 8
    data[at++] = sharedStrong(app, queryStrong) | sharedBigrams(app, queryBigrams) << 8
    clock[0] = entry.updatedAt
    data[at++] = words[0]
    data[at++] = words[1]
    const id = String(entry.id)
    data[at++] = id.length
    for (let j = 0; j < id.length; j++) data[at++] = id.charCodeAt(j)
  }
  const order = run(OP.rank, data.subarray(0, at))
  const ranked = []
  for (let i = 0; i < order.length; i += 4) ranked.push({entry: rows[order[i]], score: order[i+1],
    appMatch: Boolean(order[i+2]), precision: order[i+3] / 8})
  return ranked
}

export function rankForRecall(entries, options) {
  return rankWithView(entries, options, analyze)
}

/** Candidate analyzer wired through the exact production ranking implementation. */
export function rankForRecallNormalized(entries, options) {
  return rankWithView(entries, options, normalizedView)
}

/**
 * The existing packing rule (2 entries / 768 B, guard warnings inside the same cap). Extracted
 * verbatim so the frozen replay can compare bytes exactly.
 */
export function packRecall(ranked, { maxBytes = DEFAULT_RECALL_MAX_BYTES,
  maxEntries = DEFAULT_RECALL_MAX_ENTRIES, now = Date.now(), guardAdmit = null } = {}) {
  const lines = []
  let bytes = 0
  const offered = []
  for (const { entry } of ranked ?? []) {
    if (offered.length >= maxEntries) break
    // EVOLUTION016: a current edition that already failed under real use is a WARNING, not a
    // recommended method — no old repair steps are replayed.
    const guard = methodNeedsGuard(entry, now)
    const lesson = !guard && entry.type === 'lesson' && entry.lesson
    const flags = Number(guard) | (Number(entry.visibility === 'global')<<1) | (Number(!!lesson)<<2)
    const fields = [guard ? guardSummary(entry, now, { materialAdmit: guardAdmit }) : String(entry.instruction)]
    if (lesson) fields.push(String(lesson.verification.check),String(lesson.verification.expected))
    const line = asString(run(OP.render, textFields(fields,[flags])))
    const cost = Buffer.byteLength(line, 'utf8')
    if (kernel().next_offer(bytes, cost, maxBytes, offered.length, maxEntries) !== 1) continue
    bytes += cost
    offered.push({ id: entry.id, version: entry.version, mode: guard ? 'guard' : 'method' })
    lines.push(line)
  }
  return { lines, bytes, offered }
}

export function recallSelection(entries, options) {
  const ranked = rankForRecall(entries, options)
  return { ranked, ...packRecall(ranked, options) }
}

/**
 * Production 0.16.1 selection. The first two slots are METHODS only, in the already-approved
 * applicability-first order (same appMatch partition as v2); a guard never consumes a method
 * slot. After the method pack, the first guard in original rank order that fits the remaining
 * bytes is appended, at most one. The hard byte ceiling is min(caller limit, 768), so an older
 * configured maxContextBytes > 768 still LOADS but cannot raise the new ceiling. The historical
 * `recallSelection`/`packRecall` above are unchanged and remain the offline replay baseline.
 */
function selectWithRanker(entries, { prompt, scope, environment, maxBytes = DEFAULT_RECALL_MAX_BYTES,
  now = Date.now(), guardAdmit = null } = {}, ranker) {
  const ranked = ranker(entries, { prompt, scope, environment })
  return { ranked, ...packRanked(ranked, 0, maxBytes, MAX_METHODS_PER_TURN,
    MAX_GUARDS_PER_TURN, [], now, guardAdmit) }
}

export function selectRecall(entries, options = {}) {
  return selectWithRanker(entries, options, rankForRecall)
}

/** The single implementation used by offline qualification and the runtime candidate probe. */
export function selectRecallNormalized(entries, options = {}) {
  return selectWithRanker(entries, options, rankForRecallNormalized)
}

// Runtime-facing name emphasizes the only qualified normalization rule.
export const selectRecallErrorLog = selectRecallNormalized

/**
 * Offline developer replay. `cases` are frozen, hand-labelled cases; `ranker(entries, ctx)` returns
 * the same {offered,bytes} shape. Only labelled cases are scored — an unlabelled case is listed and
 * its bytes are still reported, but it can never be counted as "correct". Bytes never offset a
 * critical regression: miss and falseOffer are reported separately and summed critically.
 */
export function replayRecall(cases, ranker) {
  const report = { cases: [], miss: 0, falseOffer: 0, criticalRegressions: 0, bytes: 0,
    labelled: 0, unlabelled: 0, unlabelledCases: [] }
  for (const testCase of cases ?? []) {
    const expected = testCase.expect ?? {}
    const relevant = Array.isArray(expected.relevant) ? expected.relevant : []
    const excluded = Array.isArray(expected.excluded) ? expected.excluded : []
    const labelled = relevant.length > 0 || excluded.length > 0
    const selection = ranker(testCase.entries ?? [], {
      prompt: testCase.prompt, scope: testCase.scope, environment: testCase.environment })
    const selected = (selection.offered ?? []).map(offer => offer.id)
    const missed = relevant.filter(id => !selected.includes(id))
    const wrong = selected.filter(id => excluded.includes(id))
    report.bytes += selection.bytes ?? 0
    if (labelled) {
      report.labelled += 1
      report.miss += missed.length
      report.falseOffer += wrong.length
      report.criticalRegressions += missed.length + wrong.length
    } else {
      report.unlabelled += 1
      report.unlabelledCases.push(testCase.id)
    }
    report.cases.push({ id: testCase.id, labelled, selected, bytes: selection.bytes ?? 0,
      miss: missed, falseOffer: wrong })
  }
  return report
}
