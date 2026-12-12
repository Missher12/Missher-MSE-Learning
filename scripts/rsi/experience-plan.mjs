import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { hash, tasks as previous, buildDeck } from './contract-cases.mjs'
import { sources, tasks } from './experience-targets.mjs'
import { compileExperience, fillGap } from './experience-search.mjs'

export const modes = ['reset','history','rotated']
export const config = {
  seeds: [8753,13679,29401,37217,52067,71483], budget: { proposals:6, probes:3 }, sources,
  scripts: Object.fromEntries(['experience-plan','experience-search','experience-targets','contract-cases','proposer']
    .map(name => [name,hash(readFileSync(new URL('./'+name+'.mjs',import.meta.url)))]))
}

// Project the paid reset runs from a previous independent experiment only.
// Neither the entire outcome matrix nor any validation data enters the search.
export function archiveFor(directory) {
  const raw = readFileSync(join(directory,'locked.json'))
  const results = readFileSync(join(directory,'scores.json'))
  const lock = JSON.parse(raw), scores = JSON.parse(results)
  assert.equal(scores.locked,hash(raw))
  assert.deepEqual(scores.config,lock.config)
  assert.equal(lock.config.files['contract-cases'],config.scripts['contract-cases'])
  const rows = []
  for (const trace of lock.executions) {
    const task = previous.find(t => t.key === trace.task)
    const byId = new Map(buildDeck(task,trace.seed).map(p => [p.id,p]))
    const matrix = scores.catalogue.find(c => c.name === task.name).matrix
    for (const attempt of trace.reset.attempts) {
      for (const id of attempt.ids) {
        const probe = byId.get(id)
        rows.push({ task:task.key, probe, hits:matrix[probe.tags[1]] })
      }
    }
  }
  const archive = compileExperience(rows)
  const unique = new Set(rows.map(r => JSON.stringify([r.task,r.probe.tags]))).size
  assert.equal(archive.length,24)
  assert.equal(rows.length,2592)
  assert.ok(archive.every(r => tasks.every(t => r.task !== t.key)))
  return { archive, prior:{ trace:hash(raw), scores:hash(results), paid:rows.length, unique,
    signatures:archive.reduce((sum,a) => sum + a.patterns.length,0), sha:hash(JSON.stringify(archive)) } }
}

// Development controls model a stuck reader and a writer that drops its value.
// Every attempt executes the same full validators (including repeats).
export function feedback(task,probe) {
  const input = task.inputs[probe.tags[1]]
  const expected = task.check(structuredClone(input))
  const hits = []
  if (task.check(structuredClone(task.good)) !== expected) hits.push('stale-default')
  if (task.check(structuredClone(task.bad)) !== expected) hits.push('damaged-field')
  return { id:probe.id, hits }
}
export function plan(directory,previousDirectory) {
  const { archive, prior } = archiveFor(previousDirectory)
  mkdirSync(directory,{ recursive:true, mode:0o700 })
  const executions = []
  for (const seed of config.seeds) {
    for (const task of tasks) {
      const deck = buildDeck(task,seed)
      const byId = new Map(deck.map(p => [p.id,p]))
      const row = { seed, task:task.key, name:task.name }
      for (const control of modes) {
        let charged = 0
        const started = performance.now()
        const run = fillGap({ task:task.key, deck:structuredClone(deck), budget:config.budget, archive, control,
          evaluate:ids => ids.map(id => { charged++; return feedback(task,byId.get(id)) }) })
        const timeMs = performance.now() - started
        assert.equal(charged,18)
        assert.equal(run.probeCount,charged)
        assert.ok(run.attempts.includes(run.selected))
        const attempts = run.attempts.map(a => ({ ids:a.ids, hits:a.detected.length, observations:a.observation }))
        row[control] = { attempts, chosen:run.selected.trial-1, adjusted:!!run.adjusted, charged, timeMs }
        assert.deepEqual(attempts.slice(0,5),row.reset.attempts.slice(0,5))
      }
      executions.push(row)
    }
  }
  const raw = JSON.stringify({ config, prior, executions })+'\n'
  writeFileSync(join(directory,'locked.json'),raw,{flag:'wx',mode:0o600})
  return hash(raw)
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(plan(process.argv[2],process.argv[3]))
}
