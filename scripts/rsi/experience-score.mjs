// The reviewer reconstructs the input catalogue and verifies every paid
// observation, without consulting the proposer to choose or revise any plan.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hash } from './contract-cases.mjs'
import { review } from './experience-review.mjs'
import { archiveFor, config, modes } from './experience-plan.mjs'
import { operators } from './experience-unseen.mjs'

const [folder, digest, previous] = process.argv.slice(2)
const raw = readFileSync(join(folder,'locked.json'))
assert.equal(hash(raw),digest)
const lock = JSON.parse(raw)
assert.deepEqual(lock.config,config)
assert.deepEqual(lock.prior,archiveFor(previous).prior)
const { calls,neutral,perSeed,union,mean,catalogue,distinct } = review({lock,config,modes,operators,primary:'history'})
const gain = r => r.delta.selected.net > 0 && r.delta.selected.siteDelta >= 0
const wins = perSeed.filter(gain).length
const repeatable = gain(perSeed[0]) && wins >= 4 && ['count','sites'].every(
  k => mean.history.selected[k] > mean.rotated.selected[k])
const verdict = { primary:gain(perSeed[0]), wins, repeatable, mean,
  operators:distinct(catalogue.flatMap(r => r.kinds)).length,
  availableTypes:distinct(catalogue.flatMap(r => r.detectable)).length,
  sites:catalogue.reduce((n,r) => n+r.kinds.length,0), detectable:catalogue.reduce((n,r) => n+r.detectable.length,0) }
const result = { locked:digest, config, prior:lock.prior,
  scoring:['experience-score','experience-review','experience-unseen'].map(n => hash(readFileSync(new URL(n+'.mjs',import.meta.url)))),
  verdict, calls, neutral, perSeed, union, catalogue }
writeFileSync(join(folder,'scores.json'),JSON.stringify(result,null,2)+'\n',{ flag:'wx',mode:0o600 })
console.log(JSON.stringify(verdict))
for (const run of perSeed) {
  console.log(run.seed,...modes.map(m => [m,run.summary[m].selected.count,run.summary[m].selected.sites,
    run.summary[m].any.count,run.summary[m].any.sites].join(' ')),JSON.stringify(run.delta.selected))
}
