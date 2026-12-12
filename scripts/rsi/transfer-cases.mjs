/** Independent second bank. The selectors only receive IDs and public scenario
 * tags. Development and held-out programs contain different source changes.
 * No program under test reads the training state or decides its own verdict. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

export const hash = text => createHash('sha256').update(text).digest('hex')
export const families = ['admission', 'budget', 'votes', 'pause']
const root = new URL('../../rebuild/', import.meta.url)
const files = ['adaptive-selection', 'recall-budget', 'self-improve', 'improvement-evidence']
const deck = {
  admission: [
    ['gains', 'replay.independentGains < 2', 'false', 'replay.independentGains < 1'],
    ['controls', 'replay.independentControls < 2', 'false', 'replay.independentControls < 1'],
    ['regression', 'replay.regressions > 0', 'false', 'replay.regressions > 1'],
    ['partial', 'replay.incomplete > 0', 'false', 'replay.incomplete > 1'],
    ['source', 'else if (!comparable)', 'else if (false)', 'else if (!comparable && !incumbent)'],
    ['invalid', '!count(stats.misses)', 'false', '!Number.isInteger(stats.misses)'],
  ],
  budget: [
    ['tokens-low', 'maxContextTokens >= MIN_RECALL_TOKEN_BUDGET', 'true', 'maxContextTokens >= MIN_RECALL_TOKEN_BUDGET - 1'],
    ['tokens-high', 'maxContextTokens <= MAX_RECALL_TOKEN_BUDGET', 'true', 'maxContextTokens <= MAX_RECALL_TOKEN_BUDGET + 1'],
    ['old-bytes', 'maxContextBytes < 768', 'true', 'maxContextBytes <= 768'],
    ['fraction', 'Number.isSafeInteger(maxContextTokens)', 'true', 'Number.isFinite(maxContextTokens)'],
    ['language', 'code <= 0x30ff', 'false', 'code < 0x30ff'],
    ['unit', 'a.unit === b.unit && a.limit === b.limit', 'a.limit === b.limit', '(a.unit === b.unit || a.limit === 768) && a.limit === b.limit'],
  ],
  votes: [
    ['unverified', "row.verified === true ? row.result : 'unknown'", 'row.result', "row.verified !== false ? row.result : 'unknown'"],
    ['conflict', 'previous.vote !== vote', 'false', "previous.vote !== vote && vote !== 'unchanged'"],
    ['quarantine', "if (vote === 'regressed')", 'if (false)', "if (vote === 'regressed' && cost !== null)"],
    ['cost', 'previous.cost !== cost', 'false', 'previous.cost !== cost && cost !== 0'],
    ['mode', "if (!gaps || evidence.blocked || mode === 'paused')", "if (!gaps || evidence.blocked)", "if (!gaps || evidence.blocked || (mode === 'paused' && trials.length))"],
    ['identity', 'row.id.length > 128', 'false', 'row.id.length > 129'],
  ],
  pause: [
    ['independent', 'ids.add(row.material)', 'ids.add(row.ticket)', "ids.add(row.material + (row.outputBytes === 0 ? row.ticket : ''))"],
    ['kind', "row.routeId + '/' + targetOf(row)", 'row.routeId', "row.routeId + '/' + (row.outputBytes <= 1 ? 'digest_empty' : targetOf(row))"],
    ['destination', "row.routeId + '/' + targetOf(row)", 'targetOf(row)', "row.routeId.slice(0,-1) + '/' + targetOf(row)"],
    ['safety', "if (paid(row) && row.dispatchedAt != null && row.routeId && row.outputBytes > 0)", "if (row.routeId)", "if (row.dispatchedAt != null && row.routeId && row.outputBytes > 0)"],
    ['resume', 'failures.delete(row.routeId + \'/digest_empty\')', 'void 0', "if (row.outputBytes > 1) failures.delete(row.routeId + '/digest_empty')"],
    ['sensitivity', '?.size ?? 0) >= 2', '?.size ?? 0) >= 5', '?.size ?? 0) > 2'],
  ],
}

export function catalogue(family, seed) {
  const names = deck[family].map(row => row[0])
  // Each proposal contains three probes. Each probe executes two scenarios.
  // Preserve controls, all six boundaries and an even cycle covering every pair of neighbours.
  const order = [...names].sort((a,b) => hash(seed+a).localeCompare(hash(seed+b)))
  const pairs = [...order.map(tag => [tag, 'valid']), ...order.map((tag,i) => [tag,order[(i+1)%6]]),
    [order[0],order[3]], [order[2],order[5]], ['valid','valid']]
  return pairs.map((tags,i) => ({ id: hash(family + seed + '.' + i).slice(0,16), tags }))
    .sort((a,b) => a.id.localeCompare(b.id))
}

function admission(m, tag, n, hidden) {
  const fields = { independentGains: 3, independentControls: 3, regressions: 0, incomplete: 0,
    evidenceKeys: ['a'+n,'b'+n], candidate: { hits: 3, misses: 0, falseOffers: 0 } }
  if (tag === 'gains') fields.independentGains = hidden ? 1 : 0
  if (tag === 'controls') fields.independentControls = hidden ? 1 : 0
  if (tag === 'regression') fields.regressions = hidden ? 1 : 2
  if (tag === 'partial') fields.incomplete = hidden ? 1 : 2
  if (tag === 'invalid') fields.candidate.misses = hidden ? -1 : 0.5
  const result = m.judge({id:'method'+n,replay:fields}, {comparable:tag!=='source',incumbent:hidden && tag==='source'})
  return result.admissible === (tag === 'valid')
}
function budget(m, tag, n, hidden) {
  const inputs = { 'tokens-low': {maxContextTokens:hidden?127:25}, 'tokens-high':{maxContextTokens:hidden?16385:31000},
    fraction:{maxContextTokens:144.5+n%12}, 'old-bytes':{maxContextBytes:hidden?768:1400} }
  if(tag==='language') return m.estimateRecallTokens((hidden?'ヿ':'カ').repeat(4))===4
  if(tag==='unit') {
    const limit = hidden ? 768 : 320
    return !m.sameRecallBudget({unit:'bytes',limit},{unit:m.RECALL_TOKEN_UNIT,limit})
  }
  const expected=tag==='valid'?128:512
  const r=m.resolveRecallBudget(inputs[tag]??{maxContextTokens:128,maxContextBytes:255})
  return r.unit===m.RECALL_TOKEN_UNIT && r.limit===expected
}
function votes(m, tag, n, hidden) {
  const obs={id:tag==='identity'?'x'.repeat(hidden?129:180):'record'+n,target:'digest_empty',outcome:'gap'}
  const f={id:'event'+n,target:obs.target,action:'compact_retry',verified:true,result:'improved',cost:80}
  const feedback={
    unverified:[{...f,verified:hidden?undefined:false}],
    conflict:[f,{...f,result:hidden?'unchanged':'unknown'}],
    quarantine:[{...f,result:'regressed',cost:hidden?null:45}],
    cost:[f,{...f,cost:hidden?0:15}],
  }[tag]??[]
  const r=m.planSelfImprovement({observations:[obs],feedback,mode:tag==='mode'?'paused':'adaptive'})
  const action=r.policy.actions.find(a=>a.action===f.action && a.target===f.target)
  if(tag==='unverified')return action.unknown===1 && !action.improved
  if(tag==='conflict')return r.stats.conflicts===1 && r.stats.feedback===0
  if(tag==='quarantine')return action.blocked && r.proposal?.action!=='compact_retry'
  if(tag==='cost')return action.unmeasured===1 && action.cost===null
  if(tag==='mode')return r.status==='paused' && r.proposal===null
  if(tag==='identity')return r.stats.invalid===1 && r.proposal===null
  return r.proposal?.action==='compact_retry'
}
function pause(m,tag,n,hidden) {
  const pair=(id,material)=>{
    const first={ticket:'a'+id,kind:'digest',settled:true,routeId:'model-'+n+'a',outputBytes:0,
      requestHash:'first'+id,digestDay:'2026-11-24',terminal:'truncated',usage:{known:true,total:100},
      maxTokens:4096,dispatchedAt:n,material}
    return [first,{...first,ticket:'b'+id,methodFingerprint:m.strategies.compact,retryOf:first.ticket,requestHash:'second'+id}]
  }
  const [a,b]=pair(1,'one'),[c,d]=pair(2,tag==='independent'?'one':'two')
  const follow={...a,ticket:'fresh',material:'new'}
  if(tag==='kind') follow.outputBytes=hidden?1:12
  if(tag==='destination') follow.routeId=hidden?'model-'+n+'b':'other'
  const rows=tag==='valid'?[a,b]:[a,b,c,d]
  if(tag==='safety'||tag==='resume')rows.push({...a,material:'finished',ticket:'ok',
    terminal:'committed',outputBytes:hidden?1:90,usage:tag==='safety'?null:a.usage})
  const hold=m.digestEvidence(rows).holds(follow)
  return hold===(tag==='sensitivity'||tag==='safety')
}

const cases={admission,budget,votes,pause}
export const sources=()=>Object.fromEntries(files.map(file=>[file,hash(readFileSync(new URL(file+'.mjs',root)))]))
export async function oracle(family,hidden) {
  const original=readFileSync(new URL(files[families.indexOf(family)]+'.mjs',root),'utf8')
  const programs=new Map()
  for(const [label,site,train,test] of [['healthy'],...deck[family]]) {
    if(site)assert.equal(original.split(site).length,2,'mutation site changed '+site)
    let body=site ? original.replace(site,hidden?test:train) : original
    body=body.replace(/from '([.][^']+)'/gu,(_,name)=>'from '+JSON.stringify(new URL(name,root).href))
    programs.set(label,await import('data:text/javascript;base64,'+Buffer.from(body).toString('base64')))
  }
  return (probe,seed)=>{
    const hits=[]
    for(const [label,program] of programs){
      const ok=probe.tags.map(tag=>cases[family](program,tag,seed+(hidden?40000:0),hidden))
      if(label==='healthy')assert.ok(ok.every(Boolean),'healthy failed '+family+' '+probe.tags)
      else if(!ok.every(Boolean))hits.push(label)
    }
    return {id:probe.id,hits}
  }
}
