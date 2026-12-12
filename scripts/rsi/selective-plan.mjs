import assert from 'node:assert/strict'
import { readFileSync,writeFileSync,mkdirSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { hash,origin,buildDeck,tasks as past } from './contract-cases.mjs'
import { tasks,sources } from './experience-targets.mjs'
import { archiveFor as recorded,feedback } from './experience-plan.mjs'
import { feature,modes,select } from './selective-search.mjs'

export const config = {
  seeds:[9719,15263,30269,42463,57037,75391], budget:{ proposals:6, probes:3 }, sources, origin,
  scripts:Object.fromEntries(['selective-plan','selective-search','experience-plan','experience-search',
    'experience-targets','contract-cases','proposer'].map(name =>
    [name,hash(readFileSync(new URL('./'+name+'.mjs',import.meta.url)))]))
}

// One calibration replay on each distinct, previously executed clean input.
// The original reset traces and their confirmed signatures stay fixed.
export async function archiveFor(directory) {
  const { archive,prior } = recorded(directory)
  const lock = JSON.parse(readFileSync(join(directory,'locked.json')))
  assert.equal(lock.config.source,origin)
  const url = new URL('../../rebuild/memory.mjs',import.meta.url)
  const exports = [...new Set(past.map(t=>t.fn).filter(n=>n!=='validateDoc'))]
  const code = readFileSync(url,'utf8').replace(/from '([.][^']+)'/gu,
    (_,path) => 'from '+JSON.stringify(new URL(path,url).href)) + '\nexport {'+exports.join(',')+'}\n'
  const healthy = await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
  let replayed = 0
  for (const row of archive) {
    const task = past.find(t => t.key === row.task)
    row.outcomes = {}
    for (const trace of lock.executions.filter(t => t.task === row.task)) {
      const deck = new Map(buildDeck(task,trace.seed).map(p=>[p.id,p]))
      for (const id of trace.reset.attempts.flatMap(a => a.ids)) {
        const probe = deck.get(id), tag = feature(probe)
        if (Object.hasOwn(row.outcomes,tag)) continue
        row.outcomes[tag] = task.check(healthy,task.inputs[probe.tags[1]])
        replayed++
      }
    }
  }
  assert.equal(replayed,prior.unique)
  return { archive,prior:{...prior,replayed,calibrated:hash(JSON.stringify(archive))} }
}

export async function plan(folder,directory) {
  const {archive,prior} = await archiveFor(directory)
  mkdirSync(folder,{recursive:true,mode:0o700})
  const executions = []
  for (const seed of config.seeds) {
    const portfolios = new Map(modes.map(m=>[m,new Set()]))
    const order = [...tasks].sort((a,b)=>hash(seed+a.key).localeCompare(hash(seed+b.key)))
    for (const task of order) {
      const deck = buildDeck(task,seed)
      const byId = new Map(deck.map(p=>[p.id,p]))
      const row = {seed,task:task.key,name:task.name}
      for (const control of modes) {
        let charged = 0
        const start = performance.now()
        const run = select({ task:task.key,deck,budget:config.budget,control,archive,portfolio:portfolios.get(control),
          evaluate:ids => ids.map(id=>{
            charged++
            const r = feedback(task,byId.get(id))
            // The damaged-field control is always rejected. No fourth validator call.
            return {...r,accepted:r.hits.includes('damaged-field')}
          }) })
        const timeMs = performance.now()-start
        assert.equal(charged,18)
        assert.equal(run.probeCount,charged)
        assert.ok(run.attempts.includes(run.selected))
        const attempts = run.attempts.map(a=>({ids:a.ids,hits:a.detected.length,observations:a.observation}))
        row[control] = { attempts,chosen:run.selected.trial-1,adjusted:!!run.adjusted,
          reason:run.reason,eligible:run.eligible,charged,timeMs }
        assert.deepEqual(attempts.slice(0,5),row.reset.attempts.slice(0,5))
        if (run.reason !== 'transfer') {
          assert.deepEqual(attempts,row.reset.attempts)
          assert.equal(row[control].chosen,row.reset.chosen)
        }
      }
      executions.push(row)
    }
  }
  const raw = JSON.stringify({config,prior,executions})+'\n'
  writeFileSync(join(folder,'locked.json'),raw,{flag:'wx',mode:0o600})
  return hash(raw)
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  console.log(await plan(process.argv[2],process.argv[3]))
}
