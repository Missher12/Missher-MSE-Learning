// A single projection for legacy shards and persistent collection trees.
// Ordinals live for this edit only. Rust decides membership and the order
// of operations. Keys remain in the host for exact comparisons and hashing.
import { OP, run, ordinal } from './mse-core.mjs'

export function postingDelta({before = null, after = null}, features) {
  const a = before === null ? null : features(before)
  const b = after === null ? null : features(after)
  const table = new Map()
  const words = new Uint32Array(2 + (a?.size ?? 0) + (b?.size ?? 0))
  let offset = 0
  for (const side of [a,b]) {
    words[offset++] = side?.size ?? 0
    if (side) for (const k of side) words[offset++] = ordinal(table,k)
  }
  return {keys: [...table.keys()], edits: run(OP.indexdiff,words)}
}

export function applyPostings({keys,edits}, id, writable) {
  for (let i = 0; i < edits.length; i += 2) {
    const feature = keys[edits[i+1]]
    const shard = writable(feature)
    if (edits[i]) {
      const ids = shard.get(feature) ?? new Set()
      ids.add(id)
      shard.set(feature,ids)
    } else {
      const ids = shard.get(feature)
      ids?.delete(id)
      if (ids?.size === 0) shard.delete(feature)
    }
  }
}
