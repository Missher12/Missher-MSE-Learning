import { kernel, OP, textWords, run, record } from './mse-core.mjs'
/** Token estimate and bounded line packing for the DSH Memory recall budget. */
import { compareRecallWithUserRulePriority } from './recall-user-rule-priority.mjs'
import { injectionPrefix, packRanked } from './packing.mjs'
import { MAX_GUARDS_PER_TURN, MAX_METHODS_PER_TURN,
  rankForRecall, rankForRecallNormalized }
  from './recall.mjs'
import { MAX_RECALL_TOKEN_BUDGET, MIN_RECALL_TOKEN_BUDGET } from './recall-budget-constants.mjs'

export { MAX_RECALL_TOKEN_BUDGET, MIN_RECALL_TOKEN_BUDGET } from './recall-budget-constants.mjs'

export const RECALL_TOKEN_UNIT = 'dsh-memory-estimated-tokens-v1'
export const DEFAULT_RECALL_TOKENS = 512
export const MAX_RECALL_LINE_BYTES = 5120
export const RECALL_INJECTION_PREFIX = injectionPrefix

export function estimateRecallTokens(text) {
  const [cjk, other] = run(OP.cardinality, textWords(String(text ?? '')))
  return kernel().estimate_tokens(cjk, other)
}

export function resolveRecallBudget({ maxContextBytes = 768, maxContextTokens = null } = {}) {
  const int = value => Number.isSafeInteger(value) && value >= 0 && value <= 0x7fffffff ? value : -1
  const limit = kernel().recall_budget(int(maxContextBytes), int(maxContextTokens))
  return limit < 0 ? { unit: 'bytes', limit: -limit } : { unit: RECALL_TOKEN_UNIT, limit }
}

/** Missing profile means the historical production ceiling of 768 UTF-8 bytes. */
export function sameRecallBudget(left, right) {
  const project=v=>({budget:v?.budget,unit:v?.unit,limit:v?.limit})
  return record(OP.detection,[6,project(left),project(right)])
}

function selectPacked(ranked, { maxTokens, maxMethods = MAX_METHODS_PER_TURN,
  maxGuards = MAX_GUARDS_PER_TURN, excludeOffers = [], now = Date.now(), guardAdmit = null } = {}) {
  return packRanked(ranked ?? [], 1, maxTokens, maxMethods, maxGuards, excludeOffers, now, guardAdmit)
}

export function selectRecallByTokens(entries, options = {}) {
  const ranked = (options.ranker ?? rankForRecall)(entries, options)
  return { ranked, ...selectPacked(ranked, options) }
}

export function compareRecallWithUserRulePriorityByTokens(entries, options = {}) {
  return compareRecallWithUserRulePriority(entries, options, selectRecallByTokens,
    (rows, opts) => selectRecallByTokens(rows, { ...opts, ranker: rankForRecallNormalized }))
}

/** Residual same-turn selection uses this profile while preserving the frozen ranking rules. */
export function selectMidTurnRecallByTokens(entries, options = {}) {
  return compareRecallWithUserRulePriorityByTokens(entries, options).selection
}
