import assert from 'node:assert/strict'
import test from 'node:test'
import { compileExperience, fillGap } from './experience-search.mjs'

const budget = { proposals:6, probes:3 }
const deck = Array.from({length:20}, (_,i) => ({ id:'id'+i, tags:['type','kind'+i] }))
const history = deck.map((probe,i) => ({ task:'first', probe, hits:i > 7 ? ['regression-'+i] : [] }))
const archive = compileExperience(history)
function run(control, data=archive, task='second') {
  const paid = []
  const result = fillGap({ deck, budget, task, archive:data, control,
    evaluate:ids => ids.map(id => {
      paid.push(id)
      return { id, hits:id === 'id0' ? ['dev-a','dev-b'] : ['dev-b'] }
    }) })
  assert.equal(paid.length,18)
  assert.equal(result.probeCount,paid.length)
  assert.equal(result.attempts.length,6)
  assert.equal(new Set(result.attempts.map(a => JSON.stringify([...a.ids].sort()))).size,6)
  assert.ok(result.attempts.includes(result.selected))
  assert.equal(result.selected.detected.length,2)
  return result
}
test('anonymous evidence deduplicates executions and rejects contradictions', () => {
  const duplicate = history.map(r => ({ ...r, probe:{ id:'changed', tags:[...r.probe.tags].reverse() } }))
  assert.deepEqual(compileExperience([...history,...duplicate]),archive)
  assert.ok(!JSON.stringify(archive).includes('regression-'))
  assert.ok(!JSON.stringify(archive).includes('id10'))
  assert.throws(() => compileExperience([...history,{...history[0],hits:['conflict']}]), /conflicting replay/)
})
test('no evidence, a self replay and an unrelated archive all produce the same cold run', () => {
  const cold = run('reset')
  assert.deepEqual(run('history',[]),cold)
  assert.deepEqual(run('history',archive,'first'),cold)
  assert.deepEqual(run('history',compileExperience([{task:'new',probe:{tags:['other']},hits:['x']}])),cold)
})
test('the final slot alone changes and prior credit never beats observed coverage', () => {
  const cold = run('reset'), warm = run('history')
  assert.deepEqual(warm.attempts.slice(0,5),cold.attempts.slice(0,5))
  assert.deepEqual(run('rotated').attempts.slice(0,5),cold.attempts.slice(0,5))
  assert.deepEqual(run('history',[...archive,...archive]),warm)
  assert.ok(warm.selected.ids.includes('id0'))
  assert.equal(warm.adjusted,true)
  assert.equal(warm.selected.trial,6)
  assert.throws(() => fillGap({ deck, budget:{...budget, probes:2}, control:'history', archive }))
})
