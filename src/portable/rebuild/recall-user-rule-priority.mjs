import { OP, ordinal, run } from './mse-core.mjs'
import { NORMALIZATION_RULE, normalizedView, selectRecall, selectRecallNormalized } from './recall.mjs'

const offerKey = row => `${row.id}\u0000${row.version}\u0000${row.mode ?? 'method'}`

/** Share the turn's comparison without retaining an entry, scope, or admission across turns. */
export function compareRecallWithUserRulePriority(entries, options = {},
  selectBaseline = selectRecall, selectCandidate = selectRecallNormalized) {
  const baseline = selectBaseline(entries, options)
  // The normalizer changes only the log concept. If the normalized query has no log,
  // a change limited to this concept cannot affect relevance, exclusions, or ordering.
  if (!normalizedView(options.prompt).semantic.includes(NORMALIZATION_RULE.conceptId)) {
    return { selection: baseline, candidate: null }
  }
  const candidate = selectCandidate(entries, options)
  const identities = new Map(), data = []
  for (const {offered} of [baseline,candidate]) {
    data.push(offered.length * 4)
    for (const offer of offered) {
      const matches = entry => entry.id === offer.id && entry.version === offer.version
      data.push(ordinal(identities,offerKey(offer)),Number(offer.mode==='guard'),
        Number(entries.find(matches)?.type==='rule'),Number(offer.mode==='method' &&
          entries.some(entry=>matches(entry) && entry.type==='rule' && entry.status==='user_rule')))
    }
  }
  const [accept] = run(OP.priority,data)
  return { selection: accept ? candidate : baseline, candidate }
}

export function selectRecallWithUserRulePriority(entries, options = {}) {
  return compareRecallWithUserRulePriority(entries, options).selection
}
