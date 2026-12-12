// Narrow transfer from verified numeric examples in the existing config suite.
// Only the relative probe roles and past decisions cross between settings.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { Config } from '../../rebuild/config.mjs'
import { hash, buildDeck } from './contract-cases.mjs'
import { search } from './proposer.mjs'

export const sourceURL = new URL('../../rebuild/config.mjs',import.meta.url)
export const source = readFileSync(sourceURL,'utf8')
const tests = readFileSync(new URL('../../rebuild/recall-token-budget.test.mjs',import.meta.url),'utf8')
const suite = tests.slice(tests.indexOf("test('the settings schema accepts integer Token"),tests.indexOf("test('1537 Token budget"))
export const settings = [...source.matchAll(/^\s+(\w+): z\.number\(\)\.min\(([\d_]+)\)\.max\(([\d_]+)\)\.step\(1\)\.default\(([^)]+)\)\.volatile\(\)/gmu)]
  .map(([line,name,lo,hi]) => ({ name, line:line.trim(), lo:Number(lo.replaceAll('_','')), hi:Number(hi.replaceAll('_','')) }))
assert.equal(settings.length,3)
export const arms = ['reset','history','rotated','manual']
export const config = { seeds:[41,43,47,53,59,61], source:hash(source), tests:hash(tests), suite:hash(suite),
  files:['settings-plan','contract-cases','proposer'].map(file => hash(readFileSync(new URL(file+'.mjs',import.meta.url)))) }

export function outcome(schema, field, value) {
  try {
    const property = schema({ [field]:structuredClone(value) })[field]
    return { accepted:true, live:typeof property?.get === 'function', value:property?.get ? property.get() : property }
  } catch (e) {
    if (!(e instanceof Error)) throw e
    return { accepted:false }
  }
}
function role(value,lo,hi) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value === lo) return 'minimum'
  if (value === hi) return 'maximum'
  if (value === lo-1) return 'before'
  if (value === hi+1) return 'after'
  if (!Number.isInteger(value)) return 'fraction'
  return value > lo && value < hi ? 'inside' : 'outside'
}
export function previous() {
  const groups = [...suite.matchAll(/for \(const value of (\[[\d, .]+\])\) \{\s*assert\.(doesNotThrow|throws)\(/gu)]
  assert.equal(groups.length,2)
  const cases = groups.flatMap(([,raw,kind]) => JSON.parse(raw).map(x => [x,kind === 'doesNotThrow']))
  const kept = Number(suite.match(/assert\.equal\(Config\(\{ maxContextTokens: (\d+) \}\)\.maxContextTokens\.get\(\), \1,/u)[1])
  cases.push([kept,true])
  const valid = cases.filter(([,ok]) => ok).map(([value]) => value)
  const lo = Math.min(...valid), hi = Math.max(...valid)
  return cases.map(([value,accepted]) => {
    const result = outcome(Config,'maxContextTokens',value)
    assert.equal(result.accepted,accepted)
    if (accepted) assert.equal(result.value,value)
    return { tag:role(value,lo,hi), accepted }
  })
}
export function taskFor({ name,lo,hi }) {
  const values = { minimum:lo, maximum:hi, before:lo-1, after:hi+1, fraction:lo+0.5,
    inside:Math.floor((lo+hi)/2), successor:lo+1, predecessor:hi-1, negative:-42, zero:0, one:1,
    large:2**31, wide:2**53, small:Number.MIN_VALUE, absent:undefined, nil:null, infinite:Infinity,
    digits:String(lo), decimal:String(hi)+'.5', blank:'', yes:true, no:false, nan:NaN,
    object:{}, array:[lo], emptyArray:[], far:hi*3, below:lo-10, zeroText:'0' }
  const inputs = {}
  for (const [tag,value] of Object.entries(values)) {
    if (!Object.values(inputs).some(v => isDeepStrictEqual(value,v))) inputs[tag] = value
  }
  return { name, key:hash('setting:'+name), inputs, domain:'integer' }
}
export function observe(task,probe) {
  const valid = outcome(Config,task.name,task.inputs[probe.tags[1]]).accepted
  return { id:probe.id, hits:[valid ? 'stuck-closed' : 'stuck-open'] }
}

// Balance the accepted and rejected roles over separate targets. Never give
// up the highest already observed score or use an unexecuted proposal.
export function propose(task,deck,arm,evidence,used) {
  const probes = new Map(deck.map(p => [p.id,p]))
  const tag = id => probes.get(id).tags[1]
  const keys = deck.map(p => tag(p.id)).sort()
  const rotate = k => keys[(keys.indexOf(k)+Math.floor(keys.length/2))%keys.length]
  const tags = arm === 'manual' ? ['minimum','maximum','fraction'] : evidence.map(row => row.tag)
  const signals = new Set(arm === 'rotated' ? tags.map(rotate) : arm === 'reset' ? [] : tags)
  const predicted = new Map(arm === 'manual' || arm === 'reset' ? [] :
    evidence.map(r => [arm === 'rotated' ? rotate(r.tag) : r.tag,r.accepted]))
  let paid = 0
  const evaluate = ids => ids.map(id => { paid++; return observe(task,probes.get(id)) })
  const adaptive = search(deck,'adaptive',evaluate,{ proposals:signals.size ? 5 : 6, probes:3 })
  const attempts = adaptive.attempts.map(a => ({ids:a.ids, observations:a.observation, hits:a.detected.length}))
  let chosen = adaptive.selected.trial-1
  if (signals.size) {
    const known = new Map(attempts.flatMap(a => a.observations.map(o => [o.id,o.hits[0]])))
    const value = ids => ids.reduce((sum,id) => sum + (signals.has(tag(id)) ? 1/(1+(used.get(tag(id))??0)) : 0),0)
    const order = ids => JSON.stringify([...ids].sort())
    const taken = new Set(attempts.map(a => order(a.ids)))
    const options = deck.filter(p => signals.has(tag(p.id)))
    let best, top = -1
    for (let i=0;i<options.length;i++) for (let j=i+1;j<options.length;j++) for (let k=j+1;k<options.length;k++) {
      const ids = [options[i].id,options[j].id,options[k].id]
      if (taken.has(order(ids))) continue
      const seen = new Set(ids.map(id => known.get(id)).filter(Boolean)).size
      const both = new Set(ids.map(id => predicted.get(tag(id)))).size === 2
      const score = value(ids) + (both ? 1 : 0) + seen/100
      if (score > top) { best=ids; top=score }
    }
    if (best) {
      const observations = evaluate(best)
      attempts.push({ ids:best, observations, hits:new Set(observations.flatMap(o => o.hits)).size })
    } else {
      // If the entire nominated set was already tried, spend the final
      // opportunity on the first untried consecutive triple.
      const ids = deck.map((_,i) => deck.slice(i,i+3).map(p => p.id))
        .find(ids => ids.length===3 && !taken.has(order(ids)))
      const observations = evaluate(ids)
      attempts.push({ids,observations,hits:new Set(observations.flatMap(o => o.hits)).size})
    }
    for (const [i,a] of attempts.entries()) {
      const incumbent = attempts[chosen]
      if (a.hits > incumbent.hits || (a.hits === incumbent.hits && value(a.ids) > value(incumbent.ids))) chosen=i
    }
  }
  assert.equal(paid,18)
  for (const id of attempts[chosen].ids) used.set(tag(id),(used.get(tag(id))??0)+1)
  return { attempts, chosen, paid }
}
export function plan(directory) {
  const evidence = previous()
  assert.equal(evidence.length,6)
  const runs = []
  for (const seed of config.seeds) {
    const usage = Object.fromEntries(arms.map(arm => [arm,new Map()]))
    const order = settings.map(taskFor).sort((a,b) => hash(seed+a.key).localeCompare(hash(seed+b.key)))
    for (const task of order) {
      const deck = buildDeck(task,seed)
      const run = { seed, name:task.name }
      for (const arm of arms) {
        const start = performance.now()
        run[arm] = propose(task,deck,arm,evidence,usage[arm])
        run[arm].ms = performance.now()-start
        assert.deepEqual(run[arm].attempts.slice(0,5),run.reset.attempts.slice(0,5))
      }
      runs.push(run)
    }
  }
  mkdirSync(directory,{recursive:true,mode:0o700})
  const raw = JSON.stringify({config,evidence,runs})+'\n'
  writeFileSync(join(directory,'locked.json'),raw,{flag:'wx',mode:0o600})
  return hash(raw)
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) console.log(plan(process.argv[2]))
