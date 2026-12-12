// Exercise the real schemastery implementation with one changed declaration
// per mutant. Matching errors in multiple settings count as a single class.
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Config } from '../../rebuild/config.mjs'
import { buildDeck, hash } from './contract-cases.mjs'
import { source,sourceURL,config,arms,settings,taskFor,outcome,observe,previous } from './settings-plan.mjs'

const [out,digest] = process.argv.slice(2)
const bytes = readFileSync(join(out,'locked.json'))
assert.equal(hash(bytes),digest)
const lock = JSON.parse(bytes)
assert.deepEqual(config,lock.config)
assert.deepEqual(previous(),lock.evidence)
assert.equal(lock.runs.length,config.seeds.length*settings.length)
const distinct = values => [...new Set(values)].sort()
const difference = (left,right) => left.filter(k => !right.includes(k))
async function compile(body) {
  const code = body.replace(/from '([^']+)'/gu,(_,path) =>
    'from '+JSON.stringify(path.startsWith('.') ? new URL(path,sourceURL).href : import.meta.resolve(path)))
  return (await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))).Config
}
function variants({line,lo,hi}) {
  const edits = []
  const edit = (kind,rx,replacement) => {
    const changed = line.replace(rx,replacement)
    assert.notEqual(changed,line)
    const body = source.replace(line,changed)
    assert.notEqual(body,source)
    edits.push({kind,body,sha:hash(body)})
  }
  for (const [rx,bound,sign,n] of [[/\.min\([^)]+\)/u,'min',1,lo],[/\.max\([^)]+\)/u,'max',-1,hi]]) {
    edit('lost-bound',rx,'')
    edit('contract-interval',rx,'.'+bound+'('+(n+sign*2)+')')
    edit('expand-interval',rx,'.'+bound+'('+(n-sign*2)+')')
  }
  edit('lost-step',/\.step\(1\)/u,'')
  edit('coarse-increment',/\.step\(1\)/u,'.step(2)')
  edit('fractional-increment',/\.step\(1\)/u,'.step(0.5)')
  edit('missing-default',/\.default\([^)]+\)/u,'')
  edit('default-from-range',/\.default\([^)]+\)/u,'.default('+lo+')')
  edit('static-setting',/\.volatile\(\)/u,'')
  return edits
}
let calls=0,neutral=0
const identity = await compile(source)
const catalogue = []
for (const item of settings) {
  const task = taskFor(item)
  const mutations = await Promise.all(variants(item).map(async ({kind,body,sha}) => ({kind,sha,schema:await compile(body)})))
  assert.equal(new Set(mutations.map(m => m.sha)).size,mutations.length)
  const matrix = {}
  for (const [tag,input] of Object.entries(task.inputs)) {
    const ref = outcome(Config,item.name,input)
    assert.deepEqual(outcome(identity,item.name,input),ref)
    neutral++
    const hits = []
    mutations.forEach(({schema},index) => {
      if (!isDeepStrictEqual(outcome(schema,item.name,input),ref)) hits.push(index)
    })
    matrix[tag] = hits
    calls += mutations.length+2
  }
  const detectable = distinct(Object.values(matrix).flat())
  catalogue.push({ name:item.name, matrix, detectable, edits:mutations.map(({kind,sha}) => ({kind,sha})) })
}
const perSeed = config.seeds.map(seed => {
  const byArm = {}
  for (const arm of arms) {
    const runs = settings.map((item,index) => {
      const rows = lock.runs.filter(r => r.name === item.name && r.seed === seed)
      assert.equal(rows.length,1)
      const [row] = rows, current = row[arm]
      const task = taskFor(item)
      const probes = new Map(buildDeck(task,seed).map(p => [p.id,p]))
      const tag = id => probes.get(id).tags[1]
      assert.deepEqual(current.attempts.slice(0,5),row.reset.attempts.slice(0,5))
      assert.equal(current.paid,18)
      assert.equal(current.attempts.length,6)
      assert.equal(new Set(current.attempts.map(a => JSON.stringify([...a.ids].sort()))).size,6)
      for (const attempt of current.attempts) {
        assert.equal(attempt.ids.length,3)
        assert.equal(new Set(attempt.ids).size,3)
        const verified = attempt.ids.map(id => observe(task,probes.get(id)))
        assert.deepEqual(attempt.observations,verified)
        assert.equal(attempt.hits,new Set(verified.flatMap(r => r.hits)).size)
      }
      const best = current.attempts[current.chosen]
      assert.equal(best.hits,Math.max(...current.attempts.map(a => a.hits)))
      const collect = ids => {
        const entries = distinct(ids.flatMap(id => catalogue[index].matrix[tag(id)]))
        return { entries, kinds:distinct(entries.map(i => catalogue[index].edits[i].kind)) }
      }
      const all = current.attempts.flatMap(a => a.ids)
      return { name:item.name, selected:collect(best.ids), any:collect(all), tags:best.ids.map(tag), unique:new Set(all).size,
        paid:current.paid, ms:current.ms, dev:best.hits }
    })
    const sum = k => runs.reduce((n,r) => n+r[k],0)
    const summary = { paid:sum('paid'), unique:sum('unique'), ms:sum('ms'), dev:sum('dev') }
    assert.equal(summary.paid,54)
    for (const key of ['selected','any']) {
      const types = distinct(runs.flatMap(r => r[key].kinds))
      summary[key] = { count:types.length, types, sites:runs.reduce((n,r) => n+r[key].entries.length,0) }
    }
    byArm[arm] = { summary, runs }
  }
  const warm=byArm.history.summary.selected, cold=byArm.reset.summary.selected
  const delta = { net:warm.count-cold.count, sites:warm.sites-cold.sites,
    gain:difference(warm.types,cold.types), lost:difference(cold.types,warm.types) }
  return { seed, byArm, delta }
})
const means = {}
for (const arm of arms) {
  const mean = k => perSeed.reduce((n,r) => n+r.byArm[arm].summary.selected[k],0)/perSeed.length
  means[arm] = { count:mean('count'), sites:mean('sites') }
}
const win = row => row.delta.net > 0 && row.delta.sites >= 0
const wins = perSeed.filter(win).length
const verdict = { primary:win(perSeed[0]), wins, means, repeatable:win(perSeed[0]) && wins>=4
  && ['count','sites'].every(k => means.history[k] > means.rotated[k]) }
const results = { digest, config, score:hash(readFileSync(new URL(import.meta.url))), verdict, calls, neutral, catalogue, perSeed }
writeFileSync(join(out,'scores.json'),JSON.stringify(results,null,2)+'\n',{flag:'wx',mode:0o600})
console.log(JSON.stringify(verdict))
for (const row of perSeed) console.log(row.seed,...arms.map(arm => {
  const r = row.byArm[arm].summary
  return [arm,r.selected.count,r.selected.sites,r.any.count,r.any.sites].join(' ')
}),JSON.stringify(row.delta))
