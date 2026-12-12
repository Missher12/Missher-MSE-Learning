// Sensitivity analysis with the actual planner and synthetic settlement.
// Prefix XX means two days of failed full+compact digests. Every suffix
// includes five new 64-fact days, with two opportunities per day at most.
// Do not interpret a uniform enumeration as a distribution of real outages.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as current from '../../rebuild/improvement-evidence.mjs'

const previous = await import(pathToFileURL(join(process.argv[2],'rebuild/improvement-evidence.mjs')))
const outcomes = { X:[], A:[32,64], H:[32], W:[64], R:[48] }
function simulate(policy,conditions,mode) {
  const requests = [], steps = []
  for (const [i,condition] of [...'XX'+conditions].entries()) {
    const day = 'day'+i
    let facts = Array.from({length:condition==='R'?48:64},(_,n)=>({key:day+'-'+n}))
    const gates = [], sizes = []
    let committed = 0
    for (let j=0;j<2 && facts.length;j++) {
      const result = policy.chooseDigestBatch({
        facts,day,requests,gates,load:()=>assert.fail('fixture missing keys'),mode,
        routeId:'one',limit:64,maxTokens:4096
      })
      const keys = result.batch.map(f=>f.key)
      if (!keys.length) break
      if (result.previous) assert.deepEqual(keys,result.previous.digestKeys)
      const n = keys.length
      assert.ok([32,48,64].includes(n))
      sizes.push(n)
      const ok = outcomes[condition].includes(n)
      const material = keys.join(',')
      const ticket = 't'+requests.length
      requests.push({ kind:'digest',ticket,routeId:'one',maxTokens:4096,material,dispatchedAt:requests.length,
        digestDay:day,digestKeys:keys,settled:true,terminal:ok?'committed':'truncated',outputBytes:ok?20:0,
        usage:{known:true,total:1},retryOf:result.previous?.ticket,requestHash:ticket,
        methodFingerprint:result.previous?policy.strategies.compact:result.fingerprint })
      gates.push({key:material,ticket,attempts:result.previous?2:1,autoRetryAllowed:!ok&&!result.previous})
      if (ok) {
        committed += n
        facts = facts.filter(f=>!keys.includes(f.key))
      }
    }
    assert.ok(committed<=64)
    if (i<2) assert.deepEqual(sizes,[64,64])
    else steps.push({sizes,committed})
  }
  return { committed:steps.reduce((n,d)=>n+d.committed,0),calls:steps.reduce((n,d)=>n+d.sizes.length,0),steps }
}
const suffixes = Array.from({length:5}).reduce(rows=>rows.flatMap(s=>[...'XAHW'].map(c=>s+c)),[''])
const evaluate = s=>({conditions:s,base:simulate(previous,s,'adaptive'),
  current:simulate(current,s,'adaptive'),fixed:simulate(current,s,'fixed')})
const scenarios = suffixes.map(evaluate)
const recovered = suffixes.map(s=>evaluate('XR'+s))
function compare(rows) {
  const more = rows.filter(r=>r.current.committed>r.base.committed).length
  const less = rows.filter(r=>r.current.committed<r.base.committed).length
  const totals = Object.fromEntries(['base','current','fixed'].map(arm=>[arm,Object.fromEntries(
    ['calls','committed'].map(m=>[m,rows.reduce((n,r)=>n+r[arm][m],0)]))]))
  return { n:rows.length,more,less,tie:rows.length-more-less,totals }
}
const summary = { all:compare(scenarios),monotoneSize:compare(scenarios.filter(r=>!r.conditions.includes('W'))) }
// R is an independent 48-item success. Also measure a sudden relapse
// immediately afterwards, since this signal can still be misleading.
summary.afterSignal = compare(recovered)
summary.atLeastOneRecovery = compare(recovered.filter(r=>r.conditions[2]==='A'))
summary.stableAfterSignal = compare(recovered.filter(r=>r.conditions==='XRAAAAA'))
assert.equal(summary.all.less,0)
assert.equal(summary.all.more,0)
assert.equal(summary.stableAfterSignal.less,0)
assert.ok(summary.stableAfterSignal.totals.current.calls<summary.stableAfterSignal.totals.base.calls)
const relapse = recovered.find(r=>r.conditions==='XRHHHHH')
assert.deepEqual(relapse.current.steps.slice(2,4).map(r=>r.sizes),[[64,64],[32,32]])
assert.equal(relapse.base.committed-relapse.current.committed,64)
writeFileSync(process.argv[3],JSON.stringify({outcomes,summary,scenarios,recovered})+'\n',{flag:'wx',mode:0o600})
console.log(JSON.stringify(summary))
