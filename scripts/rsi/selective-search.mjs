// An offline proposal experiment. No file I/O or access to the held faults.
import assert from 'node:assert/strict'
import { search } from './proposer.mjs'
import { fillGap } from './experience-search.mjs'

export const feature = probe => JSON.stringify([...new Set(probe.tags)].sort())
export const modes = ['reset','history','matched','novelty','selective','rotated']

// A historical field gets one vote. It must predict both acceptance and
// rejection, with no contradictory observation among the already paid probes.
export function compatible(task, archive, paid) {
  const unique = new Map()
  for (const row of archive) {
    if (row.task === task) continue
    if (unique.has(row.task)) assert.deepEqual(unique.get(row.task), row, 'conflicting history')
    unique.set(row.task, row)
  }
  const matched = []
  for (const row of unique.values()) {
    const common = [...paid.keys()].filter(k => Object.hasOwn(row.outcomes,k))
    if (common.length < 6 || new Set(common.map(k => paid.get(k))).size < 2) continue
    if (common.every(k => row.outcomes[k] === paid.get(k)) && row.patterns.length) matched.push(row)
  }
  return matched.length >= 2 ? matched : []
}

// The portfolio contains previously *submitted* tags only. Neither known
// failure labels nor held results from other targets are added to it.
export function select({ task, deck, budget, archive, control, portfolio, evaluate }) {
  assert.ok(modes.includes(control))
  assert.deepEqual(budget,{ proposals:6, probes:3 })
  const byId = new Map(deck.map(p => [p.id,feature(p)]))
  const paid = new Map()
  const charge = ids => evaluate(ids).map(({id,hits,accepted}) => {
    assert.equal(typeof accepted,'boolean')
    const key = byId.get(id)
    if (paid.has(key)) assert.equal(paid.get(key),accepted)
    paid.set(key,accepted)
    return { id, hits }
  })
  const prefix = search(deck,'adaptive',charge,{...budget,proposals:5})
  const match = ['matched','selective','rotated'].includes(control)
  const diversify = ['novelty','selective','rotated'].includes(control)
  const eligible = control === 'reset' ? [] : match ? compatible(task,archive,paid) : archive
  const bank = eligible.filter(r => r.task !== task).map(({task,patterns}) => ({
    task, patterns:diversify ? patterns.filter(p => p.every(tag => !portfolio.has(tag))) : patterns
  }))
  const tags = new Set(byId.values())
  const transfer = bank.some(r => r.patterns.some(p => p.some(k => tags.has(k))))
  const reason = control === 'reset' ? 'reset' : !eligible.length ? 'insufficient' :
    transfer ? 'transfer' : 'covered'
  // Replay the identical prefix into the original planner. Only the sixth
  // proposal is still unpaid. Repeated probes in it are charged in full.
  let index = 0
  const run = fillGap({ task,deck,budget,archive:bank,control:control==='rotated'?'rotated':'history',
    evaluate(ids) {
      const earlier = prefix.attempts[index++]
      if (!earlier) return charge(ids)
      assert.deepEqual(ids,earlier.ids)
      return earlier.observation
    } })
  assert.equal(index,6)
  for (const id of run.selected.ids) portfolio.add(byId.get(id))
  return { ...run, reason, eligible:eligible.length }
}
