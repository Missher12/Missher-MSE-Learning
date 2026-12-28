/**
 * Local, dependency-free term normalization and relevance for bounded recall.
 *
 * Design constraints:
 * - Fully offline and deterministic: no model call, no network, no embeddings.
 * - Conservative: a wrong recall costs context and trust, so every gate must be
 *   justified by a topic-bearing term, not by a lone generic verb.
 * - Stable identifiers: word tokens use the same hash input as schema-1/2
 *   stores, so lessons recorded by an older version keep matching.
 * - Bounded: token sets are capped so the persisted `terms` array keeps its
 *   existing 48-entry storage contract.
 *
 * Recall evidence, weakest to strongest:
 * 1. CJK character bigrams (`字段`, `导出`) confirm a shared substring.
 * 2. Semantic keys are either curated equivalence groups (金额/数额/amount) or
 *    literal words outside those groups.
 * 3. Strong keys are object-like topics; weak keys are generic actions and
 *    filler nouns whose match alone must never trigger a recall.
 */

import { getMethod } from './checks.mjs'

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })

import { kernel, run, OP, textWords, asString, ordinal } from '../rebuild/mse-core.mjs'

function vocabulary() {
  const words = run(OP.dictionary, [])
  let at = 0
  const string = () => {
    const size = words[at++]
    at += size
    return asString(words.subarray(at-size,at))
  }
  const list = () => Array.from({ length: words[at++] }, string)
  const stop = new Set(list()), weak = new Set(list())
  const aliases = Array.from({ length: words[at++] }, () => {
    const id = string(), flags = words[at++]
    return { id, ...(flags & 1 ? { format: true } : {}), ...(flags & 2 ? { weak: true } : {}), forms: list() }
  })
  return [stop, weak, aliases]
}
export const [STOP_WORDS, WEAK_WORDS, ALIAS_GROUPS] = vocabulary()
export const FORMAT_GROUPS = Object.freeze(ALIAS_GROUPS.filter(group => group.format).map(group => group.id))

const cache = new Map()
// Keep recency independent of Map's hash chains. Frequent hits on the same short
// applicability must not create long chains of deleted entries in the table.
const head = {}
head.next = head.prev = head

function unlink(node) {
  node.prev.next = node.next
  node.next.prev = node.prev
}

function touch(node) {
  if (node === head.prev) return
  if (node.prev) unlink(node)
  node.prev = head.prev
  node.next = head
  head.prev.next = node
  head.prev = node
}

let cacheBytes = 0
const CACHE_BYTES_LIMIT = 16 * 1024 * 1024
const CACHE_ITEM_LIMIT = 16_384

// The cache is a memo of a PURE function: which texts it keeps can never change a view. Both
// numbers are the same UTF-8 length as before, measured without building a Uint8Array per string.
function viewCacheWeight(text, view) {
  let bytes = Buffer.byteLength(text, 'utf8') + Buffer.byteLength(view.raw, 'utf8') + 192
  const addStrings = values => {
    for (const value of values) bytes += Buffer.byteLength(value, 'utf8') + 16
  }
  addStrings(view.semantic)
  addStrings(view.bigrams)
  addStrings(view.formats)
  addStrings(view.ambiguousFormats)
  addStrings(view.keys)
  // Sets, arrays, format-mention records, and the map entry itself have bounded per-item cost.
  return bytes + view.semantic.length * 8 + view.bigrams.length * 8
    + view.formatMentions.length * 32
}

function rememberView(text, view) {
  const weight = viewCacheWeight(text, view)
  if (weight > CACHE_BYTES_LIMIT) return view
  const node = { text, view, weight, prev: null, next: null }
  cache.set(text, node)
  touch(node)
  cacheBytes += weight
  while (cache.size > CACHE_ITEM_LIMIT || cacheBytes > CACHE_BYTES_LIMIT) {
    const oldest = head.next
    unlink(oldest)
    cache.delete(oldest.text)
    cacheBytes -= oldest.weight
  }
  return view
}

export function normalizeText(text) {
  const value = text.normalize('NFKC').toLowerCase()
  const units = textWords(value)
  const output = run(OP.normalize,units)
  if (units.length === output.length) {
    let i = 0
    while (i < units.length && units[i] === output[i]) i++
    if (i === units.length) return value
  }
  return asString(output)
}

export function formatMentions(text) {
  return analyze(text).formatMentions.map(m => ({ ...m }))
}

const errors = new WeakSet()
export const hasErrorWord = view => errors.has(view)

// ICU's Han dictionary cannot cross an ASCII space between Han characters.
// Memoize offsets for those independent runs only. Punctuation, Latin text,
// joiners, combining marks, mixed scripts and long lines always use full ICU.
const boundaries = new Map()
function segment(raw) {
  const spans = []
  if (raw.length <= 4096 && raw.includes(' ') && /^[\u4e00-\u9fff ]+$/u.test(raw)) {
    let start = 0
    for (const word of raw.split(' ')) {
      let ranges = boundaries.get(word)
      if (ranges === undefined) {
        ranges = segment(word)
        if (word.length <= 64) {
          if (boundaries.size >= 2048) boundaries.delete(boundaries.keys().next().value)
          boundaries.set(word,ranges)
        }
      }
      for (const offset of ranges) spans.push(start+offset)
      start += word.length+1
    }
    return spans
  }
  for (const part of segmenter.segment(raw)) {
    if (part.isWordLike) spans.push(part.index, part.index + part.segment.length)
  }
  return spans
}

export function analyze(text) {
  const cached = cache.get(text)
  if (cached !== undefined) {
    touch(cached)
    return cached.view
  }
  const raw = normalizeText(text)
  const spans = segment(raw)
  const input = new Uint32Array(1 + raw.length + spans.length)
  input[0] = raw.length
  for (let i=0; i<raw.length; i++) input[i+1] = raw.charCodeAt(i)
  input.set(spans, raw.length+1)
  const data = run(OP.analyze, input)
  const [groups, words, pairs, matches, limit, error] = data
  const semantic = [], keys = [], weak = new Set(), formats = [], bigrams = []
  const formatMentions = [], ambiguousFormats = []
  let at = 6
  for (let i=0; i<groups; i++) {
    const { id } = ALIAS_GROUPS[data[at++]]
    if (data[at++]) weak.add(id)
    if (data[at++]) formats.push(id)
    semantic.push(id)
    keys.push('@' + id)
  }
  for (let i=0; i<words; i++) {
    const term = raw.slice(data[at++], data[at++])
    if (data[at++]) weak.add(term)
    semantic.push(term)
    keys.push(term)
  }
  for (let i=0; i<pairs; i++) {
    const start = data[at++], pair = raw.slice(start, start+2)
    bigrams.push(pair)
    keys.push('§' + pair)
  }
  for (let i=0; i<matches; i++) {
    const { id } = ALIAS_GROUPS[data[at++]], bits = data[at++]
    formatMentions.push({ id, hasPositive: !!(bits & 1), hasNegative: !!(bits & 2),
      negated: bits === 2, ambiguous: bits === 3 })
    if (bits === 3) ambiguousFormats.push(id)
  }
  const view = { raw, semantic, weak, formats, ambiguousFormats, formatMentions, bigrams, keys: keys.slice(0,limit) }
  if (error) errors.add(view)
  return rememberView(text, view)
}

export function relevance(query, lesson) {
  const queryFormats = query.formats ?? [], lessonFormats = lesson.formats ?? []
  const ids = new Map(), data = []
  for (const values of [query.semantic, query.weak, lesson.semantic, lesson.weak,
      query.bigrams, lesson.bigrams, queryFormats, lessonFormats]) {
    data.push(values.length ?? values.size)
    for (const term of values) data.push(ordinal(ids, term))
  }
  const [matched, matchedStrong, matchedWeak, bigramMatches, queries, topics, lessons, weight, strong, ...overlap] =
    run(OP.relevance, data)
  return {
    matched, matchedStrong, matchedWeak, bigramMatches, queryCoverage: queries ? matched / queries : 0,
    strongCoverage: topics ? matchedStrong / topics : 0, lessonCoverage: lessons ? matched / lessons : 0,
    weight, queryFormats, lessonFormats, formatOverlap: overlap.map(i => lessonFormats[i]), lessonHasStrong: !!strong,
  }
}

/** Recall gates. Every threshold is calibrated by `tests/recall.test.mjs`. */
export const GATES = Object.freeze({
  minMatched: 2,
  minStrong: 1,
  minQueryCoverage: 0.45,
  minLessonCoverage: 0.2,
  minWeight: 4,
  shortQueryBigrams: 2,
})

/**
 * Decide whether comparison evidence is strong enough to offer the lesson.
 * @param evidence - result of {@link relevance}.
 * @returns whether the lesson may be offered, plus the gate that refused it.
 */
export function admits(e) {
  const code = kernel().recall_gate(e.matched, e.matchedStrong, e.matchedWeak, e.bigramMatches, e.weight,
    e.queryCoverage, e.lessonCoverage, !!(e.lessonFormats.length && e.queryFormats.length && !e.formatOverlap.length), e.lessonHasStrong)
  return { ok: !code, gate: [null, 'no_overlap', 'format_mismatch', 'weak_only', 'no_topic_term',
    'single_term', 'too_thin', 'query_coverage', 'lesson_coverage'][code] }
}

/**
 * The condition forms this module will act on.
 *
 * Every other condition — free prose, a number, an arbitrary identifier — is `unsupported`,
 * and an unsupported condition makes the lesson **not recallable**. Refusing is the honest
 * answer: this module cannot read the condition, and offering the lesson anyway would mean
 * injecting a rule whose stated scope nobody checked. It is not a claim that the condition is
 * wrong; it is a statement that the plugin will not guess.
 *
 *   - `empty`       — no condition stated.
 *   - `universal`   — the condition says it always applies.
 *   - `format`      — one of the curated format groups (csv, json, …).
 *   - `registered`  — the canonical condition pair of a registered checker method, compared
 *                     against the registry entry so an arbitrary identifier is NOT accepted.
 *   - `unsupported` — everything else.
 */
export const CONDITION_KINDS = Object.freeze(['empty', 'universal', 'format', 'registered', 'unsupported'])

/** Only a whole condition accepted by the Rust grammar can constrain recall. */
export function parseCondition(value, field = 'applicability') {
  const text = typeof value === 'string' ? value.trim() : ''
  const data = textWords(text,1)
  data[0] = Number(field === 'exclusions')
  const [code, ...groups] = run(OP.parse, data)
  const ids = groups.map(i => ALIAS_GROUPS[i].id)
  return { text, kind: ['empty','universal','format','format','unsupported'][code],
    allow: code === 2 ? ids : [], exclude: code === 3 ? ids : [] }
}

/**
 * The registered condition pair for a lesson, or `null` when it is not an exact match.
 *
 * Compatibility is deliberately limited to rows that carry a registered `methodId` **and**
 * whose applicability and exclusions are exactly the registry's. Any other identifier is
 * ordinary text: accepting arbitrary snake_case would let a caller mint a "registered" look
 * for conditions nothing has ever validated.
 * @param lesson - stored row.
 * @returns `{ applicability, exclusions }` for an exact match, else `null`.
 */
export function registeredConditions(lesson) {
  if (typeof lesson?.methodId !== 'string' || lesson.methodId === '') return null
  // An unknown id is simply not a registration; it must not throw here, because the caller is
  // deciding whether a stored row recalls and an unknown method is a reason to refuse, not to fail.
  let method
  try { method = getMethod(lesson.methodId) } catch { return null }
  const applicability = lesson.applicability ?? ''
  const exclusions = lesson.exclusions ?? ''
  return applicability === (method.applicability ?? '') && exclusions === (method.exclusions ?? '')
    ? { applicability, exclusions } : null
}

/**
 * Decide whether a lesson's own conditions admit one query.
 *
 * Exclusions are evaluated first: a stated reason not to apply beats any reason to apply.
 * Only conditions written in a supported form are acted on; a condition this module cannot
 * read refuses the lesson rather than being handed to the model as a guess.
 *
 * @param lesson - stored row with `applicability` and `exclusions`.
 * @param query - `analyze(prompt)` view.
 * @returns `{ ok, gate, detail, verified, kind }` with `gate` from {@link CONDITION_GATES}.
 */
export function conditionVerdict(lesson, query) {
  const registered = registeredConditions(lesson)
  if (registered !== null) {
    // The checker owns these preconditions and validates them when it runs; they are not
    // prose for this module to interpret, so they neither gate nor count as unverified.
    return { ok: true, gate: null, detail: [], verified: true, kind: 'registered' }
  }
  const applicability = parseCondition(lesson?.applicability ?? '', 'applicability')
  const exclusions = parseCondition(lesson?.exclusions ?? '', 'exclusions')
  const positive = new Set((query?.formatMentions ?? []).filter(item => item.hasPositive === true).map(item => item.id))
  const required = applicability.allow
  const excluded = [...exclusions.exclude, ...applicability.exclude]
  const ambiguous = (query?.ambiguousFormats ?? []).filter(id => required.includes(id) || excluded.includes(id))
  const denied = excluded.filter(id => positive.has(id))
  const code = kernel().format_gate(applicability.kind === 'unsupported' || exclusions.kind === 'unsupported',
    ambiguous.length, denied.length, required.length, required.some(id => positive.has(id)),
    applicability.kind === 'format' || exclusions.kind === 'format')
  if (code === 1) return domainConditionVerdict(lesson, query)
    ?? { ok: false, gate: CONDITION_GATES.unclear, detail: [], verified: false, kind: 'unsupported' }
  const { unclear, excluded: veto, notApplicable } = CONDITION_GATES
  return { ok: !code || code === 5, gate: [null,null,unclear,veto,notApplicable,null][code],
    detail: [[],[],ambiguous,denied,required,[]][code], verified: code !== 2,
    kind: ['empty','unsupported','ambiguous','format','format','format'][code] }
}

/**
 * Registered DOMAIN conditions: a closed, operator-visible set of condition sentences whose meaning
 * this module is allowed to decide.
 *
 * The format templates above cover conditions about a data FORMAT (CSV, JSON…). A working method
 * from a development domain instead carries prose like "同一会话切换筛选或快速展开多条经验详情时",
 * which nothing could decide — so every such row refused itself and the candidate could never be
 * used, however well it had been reviewed. Registering the sentence HERE keeps the closed-grammar
 * promise: a sentence is decidable only because it appears verbatim in this table, with the task
 * terms that decide it. Anything else stays `unsupported` and refuses the lesson, so registering a
 * phrase is a deliberate, reviewable act rather than a loosening of the gate.
 *
 * Semantics, in order (exclusions first, exactly as everywhere else):
 *  • `excludeWhen` — any listed task term present means the method must NOT be offered;
 *  • `requireAll`  — every listed term must be present;
 *  • `requireAny`  — at least one listed term must be present when the list is non-empty.
 * The sentences are the ones the domain's own candidates carry, kept verbatim so a stored row can
 * be matched without rewriting the user's text.
 */
export const DOMAIN_CONDITION_PAIRS = Object.freeze([
  Object.freeze({
    // "列表与详情请求应绑定当前会话、筛选条件和请求代次…" — the request-generation method.
    applicability: '同一会话切换筛选或快速展开多条经验详情时',
    exclusions: '同步且没有共享状态的纯函数无需请求代次',
    requireAll: ['会话'],
    requireAny: ['筛选', '详情', '切换'],
    excludeWhen: ['纯函数'],
  }),
  Object.freeze({
    // "后台结算与前台写入共享同一串行化边界…" — the serialisation-boundary method.
    applicability: '后台结算与前台写入并发且任务可能暂停关闭或到期时',
    exclusions: '锁外检查不能替代提交时的生命周期复核',
    requireAll: [],
    requireAny: ['结算', '写入', '并发', '锁'],
    // The exclusion is a statement about the method's own discipline, not a task property, so it
    // contributes no task term: the pair is decidable purely by its applicability.
    excludeWhen: [],
  }),
])

/** The registered pair a stored row matches verbatim, or null. */
export function registeredDomainCondition(lesson) {
  const applicability = typeof lesson?.applicability === 'string' ? lesson.applicability.trim() : ''
  const exclusions = typeof lesson?.exclusions === 'string' ? lesson.exclusions.trim() : ''
  if (applicability === '') return null
  return DOMAIN_CONDITION_PAIRS.find(pair => pair.applicability === applicability
    && (pair.exclusions ?? '') === exclusions) ?? null
}

/** Decide one registered domain pair against a task view. Returns null when no pair matches. */
function domainConditionVerdict(lesson, query) {
  const pair = registeredDomainCondition(lesson)
  if (pair === null) return null
  const terms = new Set(query?.semantic ?? [])
  const excluded = (pair.excludeWhen ?? []).filter(term => terms.has(term))
  if (excluded.length > 0) {
    return { ok: false, gate: CONDITION_GATES.excluded, detail: excluded, verified: true, kind: 'domain' }
  }
  const missing = (pair.requireAll ?? []).filter(term => !terms.has(term))
  const anyOf = pair.requireAny ?? []
  const anyHit = anyOf.length === 0 || anyOf.some(term => terms.has(term))
  if (missing.length > 0 || !anyHit) {
    return { ok: false, gate: CONDITION_GATES.notApplicable,
      detail: missing.length > 0 ? missing : anyOf, verified: true, kind: 'domain' }
  }
  return { ok: true, gate: null, detail: [], verified: true, kind: 'domain' }
}

/** Gate names reported by {@link conditionVerdict}. */
export const CONDITION_GATES = Object.freeze({
  excluded: 'condition_excluded',
  notApplicable: 'condition_not_applicable',
  unclear: 'condition_unclear',
})

/** Human-readable topic keys for diagnostics; never contains the raw prompt. */
export function topicLabels(view, limit = 6) {
  return [...view.semantic.slice(0, limit), ...view.bigrams.slice(0, 4).map(bigram => `…${bigram}…`)].slice(0, limit)
}
