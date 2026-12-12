import test from 'node:test'
import assert from 'node:assert/strict'
import { search } from './proposer.mjs'

const probes = ['a', 'b', 'c', 'd'].map(id => ({ id, tags: [] }))
const budget = { proposals: 2, probes: 2 }
const evaluate = answers => ids => ids.map(id => ({ id, hits: answers[id] ?? [] }))
const modes = ['fixed', 'adaptive']

test('equal probe budgets, same first proposal, different low-yield responses and real counterexamples', () => {
  function compare(answers) {
    const outcomes = modes.map(mode => {
      const calls = []
      const result = search(probes, mode, ids => {
        calls.push([...ids])
        return evaluate(answers)(ids)
      }, budget)
      assert.equal(result.probeCount, 4)
      assert.equal(calls.length, budget.proposals)
      assert.deepEqual(calls, result.attempts.map(row => row.ids))
      assert.deepEqual(calls[0], ['a', 'b'])
      assert.equal(result.attempts[0].parameters.count, 0)
      assert.equal(result.attempts[1].parameters.count, 2)
      assert.equal(result.attempts[1].parameters.misses, 1)
      assert.equal(result.nextState.banks[0].count, new Set(calls.flat()).size)
      return result
    })
    const [fixed, adaptive] = outcomes
    assert.deepEqual(fixed.attempts[1].ids, ['c', 'd'])
    assert.deepEqual(adaptive.attempts[1].ids, ['a', 'c'])
    assert.equal(adaptive.attempts[1].parameters.reason, 'low_yield')
    assert.equal(fixed.attempts[1].parameters.novelty, 1)
    assert.ok(adaptive.attempts[1].parameters.novelty < 1)
    return outcomes.map(result => result.selected.detected)
  }
  assert.deepEqual(compare({ a: ['x'], c: ['y', 'z'] }), [['y', 'z'], ['x', 'y', 'z']])
  assert.deepEqual(compare({ a: ['x'], c: ['y'], d: ['z', 'w'] }), [['w', 'y', 'z'], ['x', 'y']])
})

test('independent prior bank changes subsequent adaptive plans without transferring fault names or IDs', () => {
  const first = [{ id: 'devA', tags: [] }, { id: 'devB', tags: [] }]
  for (const mode of modes) {
    const past = search(first, mode, evaluate({ devA: ['devFault'] }), { probes: 2, proposals: 1 })
    const encoded = JSON.stringify(past.nextState)
    assert.doesNotMatch(encoded, /devA|devB|devFault/u)
    const state = JSON.parse(encoded)
    const fresh = evaluate({ a: ['alpha'], b: ['beta'], c: ['gamma'], d: ['delta'] })
    const cold = search(probes, mode, fresh, budget)
    const warm = search(probes, mode, fresh, budget, state)
    assert.equal(JSON.stringify(state), encoded)
    assert.equal(warm.attempts[0].parameters.count, 2)
    assert.equal(warm.attempts[1].parameters.count, 4)
    assert.deepEqual(cold.attempts[1].ids, ['c', 'd'])
    assert.deepEqual(warm.attempts[1].ids, mode === 'adaptive' ? ['a', 'c'] : ['c', 'd'])
    assert.deepEqual(search(probes, mode, fresh, budget, state), warm)
    assert.equal(warm.nextState.banks.length, 2)
  }
})

test('both arms use historical tags; repeated detections change only the adaptive diversity reward', () => {
  const tagged = [{ id: 'old1', tags: ['common'] }, { id: 'old2', tags: ['common'] }]
  for (const mode of modes) {
    const past = search(tagged, mode, evaluate({ old1: ['x', 'x', 'y'], old2: ['y', 'x'] }),
      { probes: 2, proposals: 1 })
    const next = search([{ id: 'new1', tags: ['else'] }, { id: 'new2', tags: ['common'] }],
      mode, evaluate({}), { probes: 1, proposals: 1 }, past.nextState)
    assert.deepEqual(next.selected.ids, ['new2'])
    assert.equal(next.selected.parameters.distinct, 2)
    assert.equal(next.selected.parameters.hits, 4)
    assert.equal(next.selected.parameters.diversity > 0, mode === 'adaptive')
  }
})

test('only requested observations are read, retained or scored; repeats count once in training', () => {
  const catalogue = probes.map(({ id, tags }) => ({ id, tags, get hits() { throw new Error('leak') } }))
  const charged = []
  const answers = { a: ['x'], b: ['y'], c: ['x'], d: ['z'] }
  const result = search(catalogue, 'adaptive', ids => {
    charged.push([...ids])
    const rows = evaluate(answers)(ids)
    ids[0] = 'modified'
    return rows
  }, { probes: 2, proposals: 6 })
  assert.equal(new Set(charged.map(ids => ids.join(''))).size, 6)
  assert.deepEqual(result.attempts.map(row => row.ids), charged)
  assert.equal(result.probeCount, 12)
  assert.equal(result.nextState.banks[0].count, 4)
  assert.equal(result.nextState.banks[0].hits, 4)
  assert.equal(result.nextState.banks[0].distinct, 3)
  assert.equal(result.selected.trial, 1, 'earliest winning plan retained')
})

test('bounded state, incompatible arms, malformed budgets, mismatched answers and inconsistent repeats', () => {
  let state
  for (let i = 0; i < 20; i++) {
    state = search(probes, 'fixed', evaluate({}), budget, state).nextState
  }
  assert.equal(state.banks.length, 16)
  let calls = 0
  const count = ids => { calls++; return evaluate({})(ids) }
  assert.throws(() => search(probes, 'adaptive', count, budget, state))
  assert.throws(() => search(probes, 'fixed', count, { probes: 2, proposals: 7 }))
  assert.throws(() => search([...probes, probes[0]], 'fixed', count, budget))
  assert.throws(() => search(probes, 'fixed', count, { probes: 0, proposals: 2 }))
  assert.equal(calls, 0)
  assert.throws(() => search(probes, 'adaptive', () => [], budget), /incomplete/u)
  assert.throws(() => search(probes, 'fixed', ids => evaluate({})(ids.reverse()), budget), /out of order/u)
  assert.throws(() => search(probes, 'fixed', ids => {
    calls++
    return ids.map(id => ({ id, hits: [String(calls)] }))
  }, { probes: 2, proposals: 3 }), /repeated probe changed/u)
})

test('one already budgeted attempt checks scarce boundaries when development coverage overlaps',()=>{
  const tags=[['common'],['common'],['ordinary'],['rare-a'],['rare-b'],['rare-c']]
  const catalogue=tags.map((tags,i)=>({id:String(i),tags}))
  const budget={probes:3,proposals:4}
  const outcomes=Object.fromEntries(catalogue.map(r=>[r.id,['broad-fault']]))
  const adaptive=search(catalogue,'adaptive',evaluate(outcomes),budget)
  const fixed=search(catalogue,'fixed',evaluate(outcomes),budget)
  assert.equal(adaptive.probeCount,fixed.probeCount)
  assert.equal(adaptive.attempts.filter(a=>a.exploration).length,1)
  assert.ok(adaptive.selected.coverage>fixed.selected.coverage)
  assert.ok(adaptive.attempts.includes(adaptive.selected))
  assert.equal(adaptive.selected.detected.length,1)
  assert.equal(fixed.selected.trial,1)
  const independent=search(catalogue,'adaptive',ids=>ids.map(id=>({id,hits:[id]})),budget)
  assert.ok(independent.attempts.every(a=>!a.exploration))
})
