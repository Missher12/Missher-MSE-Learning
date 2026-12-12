// The reviewer reconstructs the input catalogue and verifies every paid
// observation, without consulting the proposer to choose or revise any plan.
import assert from 'node:assert/strict'
import { buildDeck } from './contract-cases.mjs'
import { tasks } from './experience-targets.mjs'
import { feedback } from './experience-plan.mjs'

export function review({lock,config,modes,operators,primary}) {
  assert.equal(lock.executions.length,tasks.length*config.seeds.length)
  const distinct = xs => [...new Set(xs)].sort()
  const except = (xs,ys) => xs.filter(x => !ys.includes(x))
  let calls = 0, neutral = 0
  const catalogue = tasks.map(task => {
    const faults = operators(task)
    const matrix = {}
    for (const [tag,input] of Object.entries(task.inputs)) {
      const reference = task.check(structuredClone(input))
      assert.equal(task.check(structuredClone(input)),reference)
      calls += 2
      neutral++
      matrix[tag] = []
      for (const [kind,convert] of Object.entries(faults)) {
        const outcome = task.check(convert(structuredClone(input)))
        if (outcome !== reference) matrix[tag].push(kind)
        calls++
      }
    }
    const detectable = distinct(Object.values(matrix).flat())
    return { name:task.name, kinds:Object.keys(faults), matrix, detectable,
      undetectable:except(Object.keys(faults),detectable) }
  })
  const metrics = ['selected','any']
  const perSeed = config.seeds.map(seed => {
    const cases = tasks.map((task,i) => {
      const matches = lock.executions.filter(x => x.task === task.key && x.seed === seed)
      assert.equal(matches.length,1)
      const [trace] = matches
      const deck = new Map(buildDeck(task,seed).map(p => [p.id,p]))
      const tag = id => deck.get(id).tags[1]
      const labels = ids => distinct(ids.flatMap(id => catalogue[i].matrix[tag(id)]))
      const row = { task:task.name }
      for (const arm of modes) {
        const r = trace[arm]
        assert.equal(r.attempts.length,6)
        assert.deepEqual(r.attempts.slice(0,5),trace.reset.attempts.slice(0,5))
        assert.equal(new Set(r.attempts.map(a => JSON.stringify([...a.ids].sort()))).size,6)
        for (const a of r.attempts) {
          assert.equal(a.ids.length,3)
          assert.equal(new Set(a.ids).size,3)
          const observed = a.ids.map(id => feedback(task,deck.get(id)))
          assert.deepEqual(a.observations,observed)
          assert.equal(a.hits,distinct(observed.flatMap(o => o.hits)).length)
        }
        const pick = r.attempts[r.chosen]
        assert.equal(pick.hits,Math.max(...r.attempts.map(a => a.hits)))
        const all = r.attempts.flatMap(a => a.ids)
        assert.equal(r.charged,all.length)
        row[arm] = { reason:r.reason, eligible:r.eligible, selected:labels(pick.ids), any:labels(all), tags:pick.ids.map(tag), charged:r.charged,
          uniqueProbes:new Set(all).size, dev:pick.hits, programCalls:all.length*3, adjusted:r.adjusted, trainingMs:r.timeMs }
      }
      return row
    })
    const summary = {}
    for (const arm of modes) {
      const sum = key => cases.reduce((n,r) => n+Number(r[arm][key]),0)
      const totals = Object.fromEntries(['charged','uniqueProbes','dev','programCalls','adjusted','trainingMs'].map(k => [k,sum(k)]))
      assert.equal(totals.charged,432)
      for (const k of metrics) {
        const labels = cases.flatMap(r => r[arm][k])
        const types = distinct(labels)
        totals[k] = { count:types.length, sites:labels.length, types }
      }
      summary[arm] = totals
    }
    const delta = {}
    for (const k of metrics) {
      const warm = summary[primary][k], cold = summary.reset[k]
      const diffs = cases.map(r => r[primary][k].length-r.reset[k].length)
      delta[k] = { gain:except(warm.types,cold.types), lost:except(cold.types,warm.types), net:warm.count-cold.count,
        siteDelta:warm.sites-cold.sites, win:diffs.filter(v => v>0).length, loss:diffs.filter(v => v<0).length }
    }
    return { seed, summary, delta, cases }
  })
  const union = {}, mean = {}
  for (const arm of modes) {
    union[arm] = {}
    mean[arm] = {}
    for (const k of metrics) {
      const labels = distinct(perSeed.flatMap(s => s.cases.flatMap(r => r[arm][k].map(v => r.task+'#'+v))))
      const types = distinct(labels.map(l => l.split('#')[1]))
      union[arm][k] = { sites:labels.length, count:types.length, types }
      const avg = metric => perSeed.reduce((n,s) => n+s.summary[arm][k][metric],0)/perSeed.length
      mean[arm][k] = { count:avg('count'), sites:avg('sites') }
    }
  }
  return { calls,neutral,perSeed,union,mean,catalogue,distinct }
}
