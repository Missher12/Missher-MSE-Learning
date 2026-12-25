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
import { analyze } from '../src/recall.mjs'
import { methodNeedsGuard, guardSummary } from './evolution.mjs'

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
const ERROR_SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' })

export const NORMALIZATION_RULE = Object.freeze({
  id: 'whole-word-error-to-existing-log-v1',
  sourceWord: '错误',
  conceptId: 'log',
})

/** The offline-qualified analysis view, shared by the runtime and offline comparator. */
export function normalizedView(text) {
  const view = analyze(text)
  // A view with an asserted format is fixed by the existing applicability rule.
  if (view.formats.length > 0) return view
  const normalized = view.raw
  if (!normalized.includes(NORMALIZATION_RULE.sourceWord)) return view
  for (const term of ERROR_SEGMENTER.segment(normalized)) {
    if (!term.isWordLike || term.segment !== NORMALIZATION_RULE.sourceWord) continue
    return {
      ...view,
      semantic: [...new Set([...view.semantic, NORMALIZATION_RULE.conceptId])],
      keys: [...new Set([...view.keys, `@${NORMALIZATION_RULE.conceptId}`])],
    }
  }
  return view
}

/**
 * Candidates are the non-retired entries visible in this scope (global, or exactly this
 * project/environment), ranked by the SAME tiered relevance the live engine has always used.
 */
function rankWithView(entries, { prompt, scope, environment }, viewOf) {
  const queryView = viewOf(prompt)
  const queryTokens = new Set(queryView.keys)
  const queryBigrams = new Set(queryView.bigrams)
  const queryStrong = new Set(queryView.semantic.filter(term => !queryView.weak.has(term)))
  const candidates = (entries ?? []).filter(entry => entry.status !== 'retired'
    && (entry.visibility === 'global'
      || (entry.originScope === scope && entry.originEnvironment === environment)))
  return candidates.map(entry => {
    // Exclusions are hard refusals; a match on the entry's own exclusion vocabulary ends it.
    if (entry.exclusions !== '' && analyze(entry.exclusions).keys.some(key => queryTokens.has(key))) {
      return { entry, score: 0 }
    }
    // Relevance is judged over the entry's APPLICABILITY and concrete content with the
    // bundle's own tiered recall view: a shared asserted FORMAT carries a recall on its own;
    // otherwise at least TWO strong topic words, or one strong word corroborated by a shared
    // bigram. A lone generic word (bash, 检查, 生成) never carries an unrelated fix.
    const body = viewOf(`${entry.applicability} ${entry.instruction} `
      + `${entry.lesson?.failurePattern ?? ''}`)
    const sharedFormat = body.formats.some(format => queryView.formats.includes(format))
    const strongShared = sharedStrong(body, queryStrong)
    const bigramShared = sharedBigrams(body, queryBigrams)
    const score = sharedFormat ? 3
      : strongShared >= 2 || (strongShared >= 1 && bigramShared >= 1) ? 2 : 0
    if (score === 0) return { entry, score }
    // The SAME tiered relevance, judged SEPARATELY over the declared applicability. An entry
    // whose stated situation matches the task outranks one whose body is only brushed by
    // metadata tokens (paths, versions, tool names) inside a generic rule.
    const appView = viewOf(entry.applicability)
    const appStrong = sharedStrong(appView, queryStrong)
    const appBigram = sharedBigrams(appView, queryBigrams)
    const appMatch = appStrong >= 2 || (appStrong >= 1 && appBigram >= 1)
    // Bounded precision: capped counts keep this a tie-breaker inside the admission gate,
    // never a popularity contest; older-but-relevant still beats newer-but-irrelevant.
    const precision = appStrong * 3 + strongShared + bigramShared + appBigram / 8
    return { entry, score, appMatch, precision }
  }).filter(row => row.score >= 2)
    .sort((left, right) => right.score - left.score
      || Number(right.appMatch) - Number(left.appMatch)
      || right.precision - left.precision
      || (left.entry.type === 'rule' ? -1 : 1) - (right.entry.type === 'rule' ? -1 : 1)
      || right.entry.updatedAt - left.entry.updatedAt
      || (left.entry.id < right.entry.id ? -1 : 1))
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
    const body = guard ? guardSummary(entry, now, { materialAdmit: guardAdmit })
      : entry.type === 'lesson' && entry.lesson
        ? `${entry.instruction}（验收：${entry.lesson.verification.check}→${entry.lesson.verification.expected}）`
        : entry.instruction
    const line = guard ? `\n- 风险警示：${body}`
      : `\n- ${entry.visibility === 'global' ? '经验' : '项目规则'}：${body}`
    const cost = Buffer.byteLength(line, 'utf8')
    if (bytes + cost > maxBytes) continue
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
  const limit = Math.min(maxBytes, DEFAULT_RECALL_MAX_BYTES)
  const ranked = ranker(entries, { prompt, scope, environment })
  const methodRows = ranked.filter(row => !methodNeedsGuard(row.entry, now))
    .map((row, index) => ({ row, index }))
    .sort((left, right) => (left.row.appMatch === true ? 0 : 1)
      - (right.row.appMatch === true ? 0 : 1) || left.index - right.index)
    .map(row => row.row)
  const methods = packRecall(methodRows, { maxBytes: limit, maxEntries: MAX_METHODS_PER_TURN,
    now, guardAdmit })
  const lines = [...methods.lines]
  const offered = [...methods.offered]
  let bytes = methods.bytes
  if (bytes < limit) {
    for (const row of ranked) {
      if (!methodNeedsGuard(row.entry, now)) continue
      const guard = packRecall([row], { maxBytes: limit - bytes, maxEntries: 1,
        now, guardAdmit })
      if (guard.offered.length === 1) {
        lines.push(...guard.lines)
        offered.push(...guard.offered)
        bytes += guard.bytes
        break
      }
    }
  }
  return { ranked, lines, bytes, offered }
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
