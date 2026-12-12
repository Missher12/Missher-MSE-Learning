import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync as read, writeFileSync as write } from 'node:fs'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { search } from './proposer.mjs'
// No model, production data or runtime write path. Freeze both policies before scoring.
// After first use this becomes a regression set. Use fresh mutations for a new promotion decision.
assert.ok(process.argv[3], 'usage: node scripts/rsi/paired-holdout.mjs <train|frozen-sha256> <output-dir>')
const root = new URL('../../', import.meta.url)
const out = resolve(process.argv[3])
mkdirSync(out,{recursive:true,mode:0o700})
const file = name => new URL(name,root)
const sha = s=>createHash('sha256').update(s).digest('hex')
const source = read(file('rebuild/improvement-evidence.mjs'),'utf8')
const proposer = sha(read(file('scripts/rsi/proposer.mjs')))
assert.equal(proposer,'d2f3d28603db44b383bd77a06299d9df569660a0aceed68624b602010098846d')
const plan={proposer, impl:sha(source), judge:sha(read(new URL(import.meta.url))), seeds:[557,913,1291,7229,9013,13681],budget:{proposals:6,probes:3}}
const decks={
  receipt:[
    ['duplicate','if (end || !','if (!',"if ((end && end.outcome !== 'unknown') || !"],
    ['reason',"['completed','aborted'].includes(data.reason?.kind)",'true',"['completed','aborted','error'].includes(data.reason?.kind)"],
    ['mismatch','end.turnId !== String(data.turn)','false','Math.abs(+end.turnId - data.turn) > 1'],
    ['cancel',"else if (end.outcome !== 'cancelled') return null","else if (false) return null","else if (end.outcome !== 'cancelled' && data.turn % 2) return null"],
    ['start',"else if (type === 'turn/start') return end","else if (type === 'turn/start') return null","else if (type === 'turn/start') return end.outcome === 'cancelled' ? null : end"]
  ],
  grouping:[
    ['spent','gate?.attempts < 2','true','gate?.attempts <= 2'],
    ['unknown','gate?.unknownCost || !paid(meta)','false','gate?.unknownCost && !paid(meta)'],
    ['pause',"mode !== 'paused'",'true',"mode !== 'paused' || meta.outputBytes === 0"],
    ['route','r.routeId === routeId','true','r.routeId[0] === routeId[0]'],
    ['independent','failures.size >= 2','failures.size >= 1','failures.size >= 1 && window.length >= 2']
  ],
  credit:[
    ['same-hash','prior.requestHash !== row.requestHash','true',"prior.requestHash !== row.requestHash || row.usage.total < 1000"],
    ['parent','prior.ticket === row.retryOf','true','prior.ticket[0] === row.retryOf[0]'],
    ['dispatch','row.dispatchedAt != null && prior.dispatchedAt != null','true','row.dispatchedAt != null || prior.dispatchedAt != null'],
    ['over','row.maxTokens <= prior.maxTokens','true','row.maxTokens <= prior.maxTokens + 2'],
    ['route','prior.routeId === row.routeId && prior.requestHash !==','true && prior.requestHash !==','prior.routeId[0] === row.routeId[0] && prior.requestHash !==']
  ],
  collision:[
    ['ambiguous','direct.length === 1 &&','direct.length >= 1 &&','[1,2].includes(direct.length) &&'],
    ['signature','direct[0].problemSignature === signature','true','direct[0].problemSignature[0] === signature[0]'],
    ['id','entry.lesson?.problemId === problemId','true','entry.lesson?.problemId[0] === problemId[0]'],
    ['missing','!problemId || !signature','false','signature === undefined'],
    ['order','? direct : matches','? matches.slice(0,1) : matches','? matches.length === 3 ? matches.slice(0,1) : direct : matches']
  ]
}
async function load(family,hidden){
  const variants={}
  for(const [tag,from,a,b] of [['healthy'],...decks[family]]){
    if (from) assert.equal(source.split(from).length,2,from)
    const body=from ? source.replace(from,hidden?b:a) : source
    const url='data:text/javascript;base64,'+Buffer.from(body.replace("'./self-improve.mjs'",JSON.stringify(file('rebuild/self-improve.mjs').href))).toString('base64')
    variants[tag]=await import(url)
  }
  return variants
}
function run(m, family, tag, seed, hidden){
  const x=(seed + (hidden ? 40000:0))*2
  const yes=t=>tag===t
  if(family==='receipt'){
    const start={type:'turn/start',data:{turn:yes('mismatch')? x-1:x}}
    const end={type:'turn/end',data:{turn:x,reason:{kind:yes('reason')?'error':yes('start')?'aborted':'completed'}}}
    const events=[start,...(yes('cancel')?[{type:'turn/cancel',data:{turn:x}}]:[]),end,...(yes('duplicate')?[end]:[]),{type:'turn/start',data:{turn:x+1}}]
    const hit=m.priorTurnEnd({seq:events.length,eventAt:i=>events[i]},x+1)
    if (yes('start') || yes('control')) return hit?.turnId===String(x) && hit.outcome===(yes('start')?'cancelled':'unknown')
    return hit===null
  }
  const base={kind:'digest',settled:true,digestDay:'d',ticket:'t'+x,routeId:'r'+x,material:'m'+x,requestHash:'q'+x,terminal:'truncated',
    outputBytes:0,dispatchedAt:x,usage:{known:true,total:800},maxTokens:4096}
  if(family==='grouping'){
    const cross=yes('route')||yes('independent')
    const requests=cross?[0,1].map(i=>({...base,digestDay:'old',ticket:'t'+(x+i),material:'m'+(x+(yes('route')?i:0))})):
      [{...base,digestKeys:['a']}]
    const gates=[{key:base.material,attempts:yes('spent')?2:1,unknownCost:yes('unknown'),autoRetryAllowed:true}]
    const result=m.chooseDigestBatch({requests,gates,limit:64,day:'d',mode:yes('pause')?'paused':'adaptive',
      routeId:yes('route')?'r'+(x+1):base.routeId,facts:cross?Array.from({length:64},(_,i)=>({key:String(i)})):[{key:'a'}]})
    return result.batch.length===(cross?64:yes('control')?1:0)
  }
  if(family==='credit'){
    const after={...base,ticket:'tt'+x,terminal:'committed',outputBytes:90,maxTokens:4096+Number(yes('over')),
      retryOf:yes('parent')?'t'+(x+1):base.ticket,routeId:yes('route')?'r'+(x+1):base.routeId,dispatchedAt:yes('dispatch')?null:x+1,
      requestHash:yes('same-hash')?base.requestHash:'w'+x,methodFingerprint:m.strategies.compact}
    return m.digestEvidence([base,after]).summary.recovered===Number(yes('control'))
  }
  const id='p'+x, sig='s'+x
  const match={lesson:{problemId:yes('missing')?'':id},problemSignature:yes('signature')?'s'+(x+1):sig}
  const other={lesson:{problemId:yes('id')?'p'+(x+1):'z'+x},problemSignature:sig}
  const mixed=yes('ambiguous')?[match,{...match},other]:yes('order')?[other,match,{...other}]:[match,other]
  const got=m.distinguishFailures(mixed,yes('missing')?'':id,sig)
  return yes('ambiguous')||yes('signature')||yes('missing')?got===mixed:got.length===1 && got[0]===match
}
function probes(family, seed){
  const tags=decks[family].map(r=>r[0])
  const combos=[...tags.map(t=>[t,'control']),...tags.map((t,i)=>[t,tags[(i+1)%tags.length]]),['control','control'],[tags[0],tags[3]]]
  return combos.map((a,i)=>({id:sha(family+seed+'-'+i).slice(0,12),tags:a})).sort((a,b)=>a.id.localeCompare(b.id))
}
function judge(variants,family,deck,seed,hidden){
  return ids=>ids.map(id=>{
    const {tags}=deck.find(row=>row.id===id)
    const hits=[]
    for(const [name,m] of Object.entries(variants)){
      const checks=tags.map(tag=>run(m,family,tag,seed,hidden))
      if(name==='healthy') assert.ok(checks.every(Boolean),[family,seed,tags])
      else if(!checks.every(Boolean)) hits.push(name)
    }
    return {id,hits}
  })
}
const history={},sessions=[]
const modes=['fixed','adaptive']
if(process.argv[2]==='train'){
  const variants={}
  for(const f of Object.keys(decks)) variants[f]=await load(f,false)
  for(const seed of plan.seeds) for(const family of Object.keys(decks)){
    const deck=probes(family,seed)
    const row={family,seed,deck}
    for(const mode of modes){
      const result=search(deck,mode,judge(variants[family],family,deck,seed,false),plan.budget,history[mode])
      assert.equal(result.probeCount,18)
      history[mode]=result.nextState
      row[mode]=result
    }
    sessions.push(row)
  }
  const body=JSON.stringify({plan,sessions},null,2)
  write(join(out,'frozen.json'),body,{flag:'wx'})
  console.log(sha(body))
}else{
  const frozen=read(join(out,'frozen.json'))
  assert.equal(sha(frozen),process.argv[2])
  const trained=JSON.parse(frozen)
  assert.deepEqual(trained.plan,plan)
  const variants={}
  for(const f of Object.keys(decks)) variants[f]=await load(f,true)
  const sums=Object.fromEntries(modes.map(mode=>[mode,{hits:0,main:0,unique:new Set(),charged:0,independent:0}]))
  const comparison={won:0,tied:0,lost:0}
  for (const task of trained.sessions){
    const {family,seed,deck}=task
    const row={family,seed}
    // Scoring does not update either controller. Execute both arms before the judge audits the entire catalogue.
    const score=judge(variants[family],family,deck,seed,true)
    for(const mode of modes){
      const hits=[...new Set(score(task[mode].selected.ids).flatMap(r=>r.hits))]
      const s=sums[mode]
      row[mode]=hits
      for(const h of hits) s.unique.add(family+'/'+h)
      s.charged+=task[mode].probeCount
      s.independent+=task[mode].attempts.at(-1).seenAfter
      s.hits+=hits.length
      s.main+=task[mode].selected.detected.length
    }
    const audit=[...new Set(score(deck.map(r=>r.id)).flatMap(r=>r.hits))]
    row.detectable=audit
    comparison[row.adaptive.length>row.fixed.length?'won':row.adaptive.length<row.fixed.length?'lost':'tied']++
    sessions.push(row)
  }
  for (const v of Object.values(sums)) v.unique=[...v.unique].sort()
  const summary={sums,comparison,decision:comparison.lost || !comparison.won ? 'retain_fixed' : 'review_offline',detectable:sessions.reduce((n,r)=>n+r.detectable.length,0)}
  write(join(out,'holdout.json'), JSON.stringify({plan,sha:sha(frozen),summary,sessions},null,2),{flag:'wx'})
  console.log(JSON.stringify(summary))
}
