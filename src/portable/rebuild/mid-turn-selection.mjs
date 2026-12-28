import { packRanked } from './packing.mjs'
import { compareRecallWithUserRulePriority } from './recall-user-rule-priority.mjs'
import { rankForRecall, rankForRecallNormalized } from './recall.mjs'

function selectPacked(entries, { prompt, scope, environment, maxBytes, maxMethods, maxGuards,
  excludeOffers, now = Date.now(), guardAdmit = null }, ranker) {
  const ranked = ranker(entries, { prompt, scope, environment })
  return packRanked(ranked, 0, maxBytes, maxMethods, maxGuards, excludeOffers, now, guardAdmit)
}

/** Same rank/packing and saved-user-rule protection as first-step recall, with residual slots. */
export function selectMidTurnRecall(entries, options) {
  return compareRecallWithUserRulePriority(entries, options,
    (rows, opts) => selectPacked(rows, opts, rankForRecall),
    (rows, opts) => selectPacked(rows, opts, rankForRecallNormalized)).selection
}
