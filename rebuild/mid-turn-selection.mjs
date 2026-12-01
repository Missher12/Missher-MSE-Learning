import { compareRecallWithUserRulePriority } from './recall-user-rule-priority.mjs'
import { packRecall, rankForRecall, rankForRecallNormalized,
  MAX_GUARDS_PER_TURN, MAX_METHODS_PER_TURN } from './recall.mjs'
import { methodNeedsGuard } from './evolution.mjs'

const versionKey = row => `${row.id}\u0000${row.version}`

function selectPacked(entries, { prompt, scope, environment, maxBytes, maxMethods, maxGuards,
  excludeOffers, now, guardAdmit }, ranker) {
  const limit = Math.min(768, maxBytes)
  const excluded = new Set(excludeOffers.map(versionKey))
  const ranked = ranker(entries, { prompt, scope, environment })
    .filter(row => !excluded.has(versionKey({ id: row.entry.id, version: row.entry.version })))
  const methodRows = ranked.filter(row => !methodNeedsGuard(row.entry, now))
    .map((row, index) => ({ row, index }))
    .sort((left, right) => (left.row.appMatch === true ? 0 : 1)
      - (right.row.appMatch === true ? 0 : 1) || left.index - right.index)
    .map(item => item.row)
  const methods = packRecall(methodRows, { maxBytes: limit, maxEntries: Math.min(maxMethods,
    MAX_METHODS_PER_TURN), now, guardAdmit })
  const lines = [...methods.lines]
  const offered = [...methods.offered]
  let bytes = methods.bytes
  if (maxGuards > 0 && bytes < limit) {
    for (const row of ranked) {
      if (!methodNeedsGuard(row.entry, now)) continue
      const guard = packRecall([row], { maxBytes: limit - bytes,
        maxEntries: Math.min(maxGuards, MAX_GUARDS_PER_TURN), now, guardAdmit })
      if (guard.offered.length === 1) {
        lines.push(...guard.lines)
        offered.push(...guard.offered)
        bytes += guard.bytes
        break
      }
    }
  }
  return { lines, bytes, offered }
}

/** Same rank/packing and saved-user-rule protection as first-step recall, with residual slots. */
export function selectMidTurnRecall(entries, options) {
  return compareRecallWithUserRulePriority(entries, options,
    (rows, opts) => selectPacked(rows, opts, rankForRecall),
    (rows, opts) => selectPacked(rows, opts, rankForRecallNormalized)).selection
}
