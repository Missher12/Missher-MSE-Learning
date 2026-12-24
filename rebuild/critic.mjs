/**
 * Detached self-review of planSelfImprovement. A program is a small list
 * of bounded input edits; it cannot name code, files, commands or a model.
 * The released planner is both the subject and the feedback arbiter.
 */
import assert from 'node:assert/strict'
import {planSelfImprovement as plan} from './self-improve.mjs'

const groups = [...new Set(plan().policy.actions.map(r => r.target))]
const modes = ['adaptive','fixed','paused']
const ids = ['0123','0012','0112','0001','0101','0120']
const sides = ['0000','0101','0011','0110','1001']
const replies = [
  ['improved','unchanged','unknown','improved'],
  ['improved','improved','improved','improved'],
  ['regressed','improved','improved','unchanged'],
  ['improved','regressed','unknown','unchanged'],
  ['unchanged','unknown','regressed','regressed'],
  ['unknown','unknown','unknown','unknown'],
  ['unchanged','unchanged','improved','improved'],
]
const checks = ['1111','0000','1010','0111','1101','1110']
const prices = [
  [10,10,10,10],[0,0,0,0],[40,60,80,100],[300,undefined,400,500],
  [15000,18000,14000,16000],[null,0,-1,15],[0,undefined,0,0],
]
const observations = [
  ['gap','gap','ok','ok'],['gap','gap','unknown','counterexample'],
  ['ok','ok','unknown','counterexample'],['gap','gap','gap','gap'],
  ['gap','ok','gap','ok'],['gap','unknown','gap','unknown'],
]
const domains=[modes,observations,ids,sides,ids,sides,replies,checks,prices]
const blank=()=>domains.map(()=>0)
const columns=['mode','outcome','observation identity','objective mix','feedback identity','action mix','result','verified','cost']
const name=x=>x.join('')
const actions=groups.map(g=>plan().policy.actions.filter(r=>r.target===g).map(r=>r.action))
const validate=x=>assert.ok(Array.isArray(x)&&x.length===domains.length&&
  domains.every((range,j)=>Number.isInteger(x[j])&&x[j]>=0&&x[j]<range.length))
export function instantiate(code,group=0,serial=0) {
  validate(code)
  assert.ok(Number.isInteger(group)&&group>=0&&group<groups.length&&Number.isSafeInteger(serial))
  const [mode,outcomes,oid,targets,fid,branches,results,verified,costs]=domains.map((d,j)=>d[code[j]])
  const target=groups[group], second=groups[(group+1)%groups.length]
  const letters=[0,1,2,3]
  return {mode,
    observations:letters.map(i=>({id:'o'+serial+'-'+oid[i],target:targets[i]==='0'?target:second,
      outcome:outcomes[i],cost:costs[i]})),
    feedback:letters.map(i=>({id:'f'+serial+'-'+fid[i],target,action:actions[group][Number(branches[i])],
      verified:verified[i]==='1',cost:costs[i],result:results[i]}))}
}
function anchor(i) {
  const x=blank()
  if(i===0)return x
  const [j,n]=[[0,1],[0,2],[1,1],[1,2],[3,1],[4,1],[5,1],[6,1],[6,2],[7,1],[8,1]][i-1]
  x[j]=n
  return x
}
const anchors=()=>Array.from({length:12},(_,i)=>anchor(i))
export function fixedSuite(){
  const map=new Map(anchors().map(x=>[name(x),x]))
  for(let level=1;level<8;level++)for(let col=0;col<domains.length;col++){
    if(level>=domains[col].length)continue
    const x=blank()
    x[col]=level
    map.set(name(x),x)
  }
  for(let col=1;map.size<48 && col<domains.length;col++){
    const x=blank()
    x[col]=1
    x[0]=1
    map.set(name(x),x)
  }
  assert.ok(map.size>=48)
  return [...map.values()].slice(0,48)
}
export function randomSuite(draw){
  const map=new Map(anchors().map(x=>[name(x),x]))
  for(let turn=0;turn<160&&map.size<48;turn++){
    const x=domains.map(range=>draw(range.length))
    validate(x)
    map.set(name(x),x)
  }
  assert.equal(map.size,48)
  return [...map.values()]
}
// Only aggregate planner results are admitted, not diagnostics, IDs or prompt text.
function facts(view,group){
  const {policy,proposal,status,stats}=view
  const row=policy.actions.filter(x=>x.target===groups[group])
  const out=[status,'winner='+(!proposal?'none':proposal.target!==groups[group]?'other':actions[group].indexOf(proposal.action))]
  for(const k of ['duplicates','conflicts','executions','feedback'])out.push(k+'='+stats[k])
  for(const [i,r] of row.entries()){
    const a='action'+i
    for(const k of ['improved','unchanged','regressed','unknown','unmeasured'])if(r[k])out.push(a+k+'='+r[k])
    out.push(a+'weight='+(r.blocked?'blocked':r.weight>1?'up':r.weight<1?'down':'level'))
    out.push(a+'price='+(r.cost===null?'none':r.cost===0?'zero':'known'))
  }
  return out
}
function makeReader(guard){
  const cache=new Map()
  return {
    read(code,group) {
      const key=group+':'+name(code)
      if(!cache.has(key)){
        if(!(cache.size%64))guard()
        assert.ok(cache.size<12000)
        const input=instantiate(code,group)
        const before=JSON.stringify(input)
        const output=plan(input)
        assert.equal(before,JSON.stringify(input))
        if(input.mode==='paused')assert.equal(output.proposal,null)
        assert.ok(!output.policy.actions.some(a=>a.blocked&&a.target===output.proposal?.target&&a.action===output.proposal?.action))
        cache.set(key,facts(output,group))
      }
      return cache.get(key)
    },
    count:()=>cache.size
  }
}
const union=rows=>new Set(rows.flat())
const delta=(a,b)=>[...a].filter(k=>!b.has(k))
// Discover which input coordinates interact. If a change applied on a learned
// witness has a different effect than on the neutral case, mine that contrast.
async function expand(parents,reader,learned,pause,guard){
  const bank=new Map(),observed=new Map()
  const base=reader.read(blank(),0)
  for(const [index,p] of parents.entries()){
    if(!(index%8)){await pause();guard()}
    const before=reader.read(p,0)
    for(let j=0;j<domains.length;j++){
      if(p[j])continue
      for(let k=1;k<domains[j].length;k++){
        const code=p.slice()
        code[j]=k
        const solo=blank()
        solo[j]=k
        const next=reader.read(code,0), alone=reader.read(solo,0)
        const inherited=new Set([...before,...alone,...base])
        const novel=next.filter(t=>!inherited.has(t))
        const lost=before.filter(t=>!next.includes(t)&&!base.includes(t)&&!alone.includes(t))
        for(const token of [...novel,...lost]){
          const edge=j+'|'+token
          if(!observed.has(edge))observed.set(edge,new Set())
          observed.get(edge).add(name(p))
        }
        bank.set(name(code),code)
      }
    }
  }
  const rules=[...observed].filter(([,v])=>v.size>=2).map(([key])=>key).sort()
  // Mine edits from retained tests instead of guessing instructions. Combine
  // two previously effective contexts only along learned contrast coordinates.
  const keys=new Set([...learned].map(s=>Number(s.split('|')[0])))
  let composed=0
  if(keys.size)for(const a of parents)for(const b of parents){
    const child=a.map((v,j)=>v || (keys.has(j)? b[j] : 0))
    const key=name(child)
    if(!bank.has(key)&&composed<384 && child.filter(Boolean).length>=3) {
      bank.set(key,child)
      composed++
    }
  }
  return {bank:[...bank.values()],rules,composed}
}
function measure(code,reader,group,rules){
  const tokens=reader.read(code,group)
  const all=new Set(tokens)
  for(const j of new Set(rules.map(s=>Number(s.split('|')[0])))){
    if(!code[j])continue
    const ablated=code.slice()
    ablated[j]=0
    const other=reader.read(ablated,group)
    for(const s of rules){
      const [index,feature]=s.split('|')
      if(+index===j&&tokens.includes(feature)!==other.includes(feature))all.add('contrast:'+s)
    }
  }
  return [...all]
}
// Replace only redundant cases. Previously observed facts must survive even
// after rechecking the whole candidate on a different objective.
function revise(parent,proposals,read){
  const out=parent.map(x=>x.slice())
  const seen=new Set(parent.map(name))
  const counter=new Map()
  const adjust=(code,n)=>{for(const x of read(code))counter.set(x,(counter.get(x)??0)+n)}
  out.forEach(x=>adjust(x,1))
  let changes=0
  const pool=proposals.filter(x=>!seen.has(name(x))).map(x=>[x,read(x)])
  for(let slot=out.length-1;slot>=12;slot--){
    const current=out[slot]
    adjust(current,-1)
    const required=read(current).filter(x=>!counter.get(x))
    let best=null,gain=required.length
    for(const [test,observations] of pool){
      if(seen.has(name(test))||!required.every(x=>observations.includes(x)))continue
      const n=observations.filter(x=>!counter.get(x)).length
      if(n>gain){best=test;gain=n}
    }
    if(best){out[slot]=best;seen.add(name(best));changes++}
    adjust(out[slot],1)
  }
  return {suite:out,changes}
}
function memoize(fn){
  const data=new Map()
  return x=>{const id=name(x);if(!data.has(id))data.set(id,fn(x));return data.get(id)}
}
export async function study({guard=()=>{},pause=()=>new Promise(ok=>setImmediate(ok))}={}){
  const reader=makeReader(guard)
  const fixed=fixedSuite()
  let current=fixed
  const attempts=[],history=[],learned=new Set()
  const observations=[{target:'attribution',id:'self-check',outcome:'gap'}]
  for(let i=0;i<2;i++){
    guard()
    await pause()
    const decision=plan({observations,feedback:history}).proposal
    if(!decision)break
    const proposal=await expand(current,reader,learned,pause,guard)
    const features=decision.action==='replay_collision'?[...learned]:[]
    const read=memoize(x=>measure(x,reader,0,features))
    for(let k=0;k<proposal.bank.length;k++){
      if(!(k%96)){await pause();guard()}
      read(proposal.bank[k])
    }
    const candidate=revise(current,proposal.bank,read)
    await pause()
    guard()
    const check=memoize(x=>measure(x,reader,1,features))
    const old=union(current.map(check)),fresh=union(candidate.suite.map(check))
    const missing=delta(old,fresh), added=delta(fresh,old)
    const accepted=!missing.length&&added.length>0
    // The planner has to switch search method when single signals leave
    // relational gaps, even if the first suite itself is an improvement.
    const evidence=proposal.rules.filter(r=>!learned.has(r))
    const covered=union(candidate.suite.map(x=>measure(x,reader,1,proposal.rules)))
    const residual=evidence.filter(r=>!covered.has('contrast:'+r))
    const unresolved=residual.length>0
    const feedback={target:'attribution',id:'iteration-'+i,action:decision.action,verified:true,
      result:missing.length?'regressed':(!accepted||unresolved)?'unchanged':'improved'}
    history.push(feedback)
    if(accepted)current=candidate.suite
    for(const r of proposal.rules)learned.add(r)
    attempts.push({action:decision.action,features,unresolved:residual.length,composed:proposal.composed,changes:candidate.changes,proposed:proposal.bank.length,
      missing,added,accepted,discovered:evidence,feedback,suite:current})
  }
  guard()
  return {schema:1,fixed,attempts,checks:reader.count(),suite:current,
    signatures:[...learned].map(r=>{const [id,token]=r.split('|');return [columns[+id],token]})}
}

// Independent check on the generated, always valid four-row ledgers. Group
// first and reduce each group as a whole, unlike the live streaming code.
function votes(rows,feedback){
  const byID=Map.groupBy(rows,x=>x.id)
  const unique=[]
  for(const entries of byID.values()){
    const keys=new Set(entries.map(e=>JSON.stringify([e.target,e.action,
      feedback?(e.verified?e.result:'unknown'):e.outcome])))
    if(keys.size!==1)continue
    const {target,action,cost}=entries[0]
    const measured=Number.isSafeInteger(cost)&&cost>=0&&entries.every(x=>x.cost===cost)
    unique.push({target,action,vote:JSON.parse([...keys][0])[2],cost:measured?cost:null})
  }
  return {unique,conflicts:byID.size-unique.length,duplicates:rows.length-byID.size}
}
const size=(items,vote)=>items.filter(e=>e.vote===vote).length
const sum=items=>items.reduce((s,v)=>s+(v.cost??0),0)
const round=x=>Math.round(x*1000000)/1000000
export function verify(input,output){
  const o=votes(input.observations,false),f=votes(input.feedback,true)
  const rows=output.policy.actions
  const issues=new Set()
  if(output.stats.executions!==o.unique.length||output.stats.feedback!==f.unique.length||
    output.stats.duplicates!==o.duplicates+f.duplicates||output.stats.conflicts!==o.conflicts+f.conflicts)issues.add('votes')
  const candidates=[]
  for(const target of groups){
    const obs=o.unique.filter(v=>v.target===target)
    const gaps=size(obs,'gap')
    const adverse=size(obs,'counterexample')+size(obs,'ok')
    const detail=output.failures.find(x=>x.target===target)
    if(obs.length&&(!detail||detail.gaps!==gaps||detail.ok!==size(obs,'ok')||
      detail.counterexamples!==size(obs,'counterexample')||detail.unknown!==size(obs,'unknown')))issues.add('attribution')
    for(const action of actions[groups.indexOf(target)]){
      const same=r=>r.target===target&&r.action===action
      const evidence=f.unique.filter(same)
      const subject=rows.find(same)
      if(!subject){issues.add('missing');continue}
      const veto=input.feedback.some(r=>same(r)&&r.verified===true&&r.result==='regressed')
      if(subject.blocked!==veto)issues.add('veto')
      for(const result of ['improved','unchanged','unknown','regressed'])
        if(subject[result]!==size(evidence,result))issues.add('verification')
      const unknowns=evidence.filter(e=>e.cost===null).length
      if(subject.unmeasured!==unknowns||subject.cost!==(unknowns===evidence.length?null:sum(evidence)))issues.add('cost')
      const confirmed=evidence.filter(r=>r.vote!=='unknown')
      const discount=confirmed.length&&confirmed.every(r=>r.cost!==null)?
        Math.min(sum(confirmed)/(50000*confirmed.length),1/5):0
      const weight=veto?0:input.mode==='adaptive'?
        round((1+size(confirmed,'improved'))/(1+confirmed.length/2)*(1-discount)):1
      if(weight!==subject.weight)issues.add('weight')
      if(gaps&&!veto&&input.mode!=='paused')
        candidates.push({target,action,score:round((gaps*(1+gaps)/(gaps+adverse+2))*weight)})
    }
  }
  const winner=candidates.sort((a,b)=>b.score-a.score)[0]
  if((!winner&&output.proposal!==null)||winner?.target!==output.proposal?.target||
    winner?.action!==output.proposal?.action||winner?.score!==output.proposal?.score)issues.add('decision')
  return [...issues]
}
export function probe(report,{group=4,serial=100}={}){
  assert.ok(report?.schema===1&&report.suite.length===48&&new Set(report.suite.map(name)).size===48)
  const failures=[]
  for(const [i,program] of report.suite.entries()){
    const input=instantiate(program,group,serial+i)
    const issues=verify(input,plan(structuredClone(input)))
    if(issues.length)failures.push({i,issues})
  }
  return {checks:48,failures}
}
