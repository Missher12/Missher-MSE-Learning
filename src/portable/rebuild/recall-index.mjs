import { run, OP, kernel } from './mse-core.mjs'
import { postingDelta, applyPostings } from './posting-delta.mjs'
/** Conservative recall candidate index. It never scores or admits an entry; recall.mjs remains authoritative. */
import { createHash } from 'node:crypto'
import { ALIAS_GROUPS, analyze } from '../src/recall.mjs'
import { normalizedView } from './recall.mjs'

export const RECALL_INDEX_SHARDS = 256
const featureHash = value => createHash('sha256').update(value).digest('hex')
const shardFor = feature => Number.parseInt(featureHash(feature).slice(0, 2), 16)
const typed = (kind, value) => {
  const full = `${kind}:${value}`
  return full.length <= 128 ? full : `${kind}:~${featureHash(value)}`
}

// An alias ID that is not itself an alias form can also appear as an ordinary word.
// The full scorer can count both occurrences. Legacy postings only record presence,
// so a hit on such a feature must reach the scorer even if it is the only posting.
const aliasForms = new Set(ALIAS_GROUPS.flatMap(group => group.forms))
const aliasLiteralFeatures = new Set(ALIAS_GROUPS.filter(group => !aliasForms.has(group.id))
  .map(group => typed('s', group.id)))

export function entryRecallFeatures(entry) {
  return queryRecallFeatures(`${entry.applicability} ${entry.instruction} ${entry.lesson?.failurePattern ?? ''}`)
}

export function queryRecallFeatures(prompt) {
  const views = [analyze(prompt), normalizedView(prompt)]
  const features = new Set()
  for (const view of views) {
    for (const value of view.semantic) if (!view.weak.has(value)) features.add(typed('s', value))
    for (const value of view.bigrams) features.add(typed('b', value))
    for (const value of view.formats) features.add(typed('f', value))
  }
  return features
}

export function buildRecallIndex(entries) {
  return updateRecallIndex(Array.from({ length: RECALL_INDEX_SHARDS }, () => new Map()),
    (function* () { for (const entry of entries ?? []) yield {id: entry.id, after: entry} })())
}

export function updateRecallIndex(index, changes) {
  const next = [...index]
  const changedShards = new Set()
  const writable = shardIndex => {
    if (!changedShards.has(shardIndex)) {
      const source = index[shardIndex] ?? new Map()
      next[shardIndex] = new Map([...source].map(([key, ids]) => [key, new Set(ids)]))
      changedShards.add(shardIndex)
    }
    return next[shardIndex]
  }
  const shard = feature => writable(shardFor(feature))
  for (const change of changes ?? []) {
    applyPostings(postingDelta(change, entryRecallFeatures), change.id, shard)
  }
  return next
}

export function recallCandidates(index, prompt) {
  return recallCandidatesFromFeatures(queryRecallFeatures(prompt),
    feature => index?.[shardFor(feature)]?.get(feature) ?? [])
}

export function recallCandidatesFromFeatures(features, postingsFor) {
  // Visit every posting once. Memory is proportional to unique IDs, even
  // if the same million IDs occur in hundreds of overlapping feature lists.
  const state = new Map(), strong = [], ids = new Set()
  const { posting_step } = kernel()
  for (const feature of features) {
    const items = postingsFor(feature)
    const kind = feature.startsWith('f:') ? 1 : feature.startsWith('b:') ? 2 :
      feature.startsWith('s:') ? (aliasLiteralFeatures.has(feature) ? 4 : 3) : 0
    if (!kind) continue
    for (const id of items) {
      const next = posting_step(state.get(id) ?? 0, kind)
      if (next & 16) ids.add(id)
      if (next & 32) strong.push(id)
      state.set(id, next)
    }
  }
  for (let start = 0; start < strong.length; start += 32768) {
    const data = new Uint32Array(Math.min(strong.length - start, 32768))
    for (let j = 0; j < data.length; j++) data[j] = state.get(strong[start+j])
    for (const i of run(OP.postings, data)) ids.add(strong[start+i])
  }
  return ids
}

export function serializeRecallShard(shard) {
  return Object.fromEntries([...shard.entries()].sort(([left], [right]) => left.localeCompare(right))
    .map(([feature, ids]) => [feature, [...ids].sort()]))
}

export function parseRecallShard(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('invalid_recall_index')
  const shard = new Map()
  for (const [feature, ids] of Object.entries(value)) {
    if (!/^[sbf]:(?:.{1,127}|~[a-f0-9]{64})$/u.test(feature) || !Array.isArray(ids)
      || ids.some(id => typeof id !== 'string' || !/^mem_[a-f0-9]{24}$/u.test(id))
      || new Set(ids).size !== ids.length) throw new TypeError('invalid_recall_index')
    shard.set(feature, new Set(ids))
  }
  return shard
}

export function recallFeatureShard(feature) { return shardFor(feature) }
