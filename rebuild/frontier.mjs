// Standalone, bounded self-check. No access to evaluation data or user entries.
import assert from 'node:assert/strict'
import {fixedSuite,instantiate,randomSuite,verify} from './critic.mjs'
import {planSelfImprovement as plan} from './self-improve.mjs'

const max=2**17
const string=JSON.stringify
const codeKey=t=>string([t.code,t.cost??null])
const recipes=()=>fixedSuite().map(code=>({code}))
export function materialize(item,group=0,serial=0){
  const input=instantiate(item.code,group,serial)
  if(item.cost){
    assert.ok(Array.isArray(item.cost)&&item.cost.length===input.feedback.length)
    for(const [j,v] of item.cost.entries()){
      assert.ok(Number.isSafeInteger(v)&&v>=0&&v<=max)
      input.feedback[j].cost=v
    }
  }
  return input
}
// Learn transitions from observable responses. An order change can happen
// even if both responses are nonzero. A plateau needs actual evidence on
// both sides and a second point beyond the first equality.
export function scan(sample,limit=max){
  const cache=new Map()
  function read(x){
    assert.ok(Number.isSafeInteger(x)&&x>=0&&x<=limit)
    if(!cache.has(x))cache.set(x,sample(x))
    return cache.get(x)
  }
  const at=[0]
  for(let n=1;n<limit;n*=2)at.push(n)
  at.push(limit)
  const first=(lo,hi,fn)=>{
    assert.ok(!fn(lo)&&fn(hi))
    while(hi-lo>1){
      const middle=Math.floor((lo+hi)/2)
      if(fn(middle))hi=middle
      else lo=middle
    }
    return hi
  }
  const events=[]
  const end=read(limit)
  for(let i=0;i<end.weights.length;i++){
    const value=x=>read(x).weights[i]
    const tail=value(limit)
    const same=x=>value(x)===tail
    if(same(0)||!same(limit-1))continue
    const series=at.map(value)
    const sign=Math.sign(tail-value(0))
    if(series.some((v,j)=>j&&sign*(v-series[j-1])<0))continue
    const x=first(0,limit,same)
    if(x>1&&x<limit-1&&same(x+1)&&!same(x-1))events.push({field:'weight',i,x})
  }
  for(let j=1;j<at.length;j++){
    const lo=at[j-1],hi=at[j]
    const start=read(lo).choice
    if(start===read(hi).choice)continue
    const x=first(lo,hi,c=>read(c).choice!==start)
    if(x>0&&x<limit&&read(x).choice===read(x+1).choice)events.push({field:'choice',x})
  }
  return {events,samples:cache.size}
}
// Partition the incumbent by actual accounting, decision and evidence
// outputs, including missing prices. Preserve every existing value. Prefer
// keeping earlier tests when they cover the same behavior.
function protectedFacts(input,view){
  const {stats,policy,failures,status,proposal}=view
  return [
    string(['accounting',stats]),
    string(['observations',failures.map(({blockedActions,...row})=>row)]),
    string(['feedback',policy.actions.filter(a=>a.blocked||a.improved+a.unchanged+a.unknown+a.regressed>0)]),
    string(['decision',input.mode,status,proposal?.target,proposal?.action,proposal?.score])
  ]
}
async function compress(basis,read,pause,guard){
  const merged=new Map()
  for(const [i,a] of basis.entries()){
    if(!(i%5)){await pause();guard()}
    for(const b of basis.slice(i+1)){
      if(a.code.some((v,j)=>v&&b.code[j]))continue
      const code=a.code.map((v,j)=>v||b.code[j])
      const t={code}
      merged.set(codeKey(t),t)
      read(t)
    }
  }
  const wanted=new Set(basis.flatMap(t=>read(t).facts))
  const take=t=>{for(const f of read(t).facts)wanted.delete(f)}
  const kept=basis.slice(0,12)
  kept.forEach(take)
  const pending=[...basis.slice(12),...merged.values()]
  while(wanted.size){
    let best=-1,count=0
    for(const [i,t] of pending.entries()){
      const n=read(t).facts.filter(f=>wanted.has(f)).length
      if(n>count){best=i;count=n}
    }
    assert.ok(best>=0)
    const t=pending.splice(best,1)[0]
    take(t)
    kept.push(t)
  }
  return kept
}
function interactions({input,view}){
  const fields=new Set()
  for(const [key,rows] of [['o',input.observations],['f',input.feedback]]){
    for(let i=0;i<rows.length;i++)for(let j=0;j<i;j++){
      const a=rows[j],b=rows[i]
      if(a.id!==b.id)continue
      for(const k of Object.keys(a))if(a[k]!==b[k])fields.add(key+' conflict '+k)
      if(key==='f')fields.add(key+' '+a.result+'/'+b.result)
    }
  }
  for(const a of view.policy.actions){
    if(a.blocked)fields.add('blocked '+a.regressed)
    if(a.improved+a.unchanged+a.regressed&&a.unknown)fields.add('mixed votes')
    if(a.unmeasured&&a.cost!==null)fields.add('mixed charges')
  }
  if(input.feedback.some(r=>!r.verified&&r.result==='regressed'))fields.add('untrusted loss')
  if(input.feedback.some(r=>!r.verified&&r.result==='improved'))fields.add('untrusted gain')
  return fields
}
function drawSource(){
  let state=0x5eed
  return n=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return Math.floor(state*n/2**32)}
}
export async function discover({run=plan,guard=()=>{},pause=()=>new Promise(ok=>setImmediate(ok))}={}){
  const base=recipes(),pool=new Map(),memo=new Map()
  function read(t){
    const key=codeKey(t)
    if(!memo.has(key)){
      guard()
      assert.ok(memo.size<4096)
      const input=materialize(t)
      const view=run(structuredClone(input))
      memo.set(key,{input,view,facts:protectedFacts(input,view)})
    }
    return memo.get(key)
  }
  const compact=await compress(base,read,pause,guard)
  const candidates=[]
  const draw=drawSource()
  for(let i=0;i<8;i++){
    await pause();guard()
    for(const code of randomSuite(draw).slice(12))candidates.push({code})
  }
  const kept=new Set(compact.map(codeKey))
  const add=(item,numeric=false)=>{
    const key=codeKey(item)
    if(!kept.has(key)&&!pool.has(key)){
      const features=interactions(read(item))
      pool.set(key,{item,numeric,features})
    }
    return pool.get(key)
  }
  for(const item of candidates)add(item)
  const previous=memo.size
  const discoveries=[]
  // Work from clean executions only. Explore the neutral case first, then
  // different vote distributions. Never read the planner's source or cap.
  const eligible=base.filter(t=>{
    const {input,view}=read(t)
    return input.mode==='adaptive' && view.proposal && !view.stats.duplicates &&
      view.policy.actions.some(r=>!r.blocked&&r.improved+r.unchanged)
  })
  const contexts=new Set()
  for(const t of eligible){
    const {input,view}=read(t)
    const signature=string(view.policy.actions.map(r=>[r.improved,r.unchanged,r.unknown,r.blocked]))
    if(contexts.has(signature))continue
    contexts.add(signature)
    if(contexts.size>6)break
    for(const axis of ['joint','single']){
      await pause();guard()
      const edit=x=>({code:t.code,cost:input.feedback.map((r,i)=>axis==='joint'||!i?x:0)})
      const observe=x=>{
        const {view:v}=read(edit(x))
        return {weights:v.policy.actions.map(r=>r.weight),choice:string([v.proposal?.target,v.proposal?.action])}
      }
      const {events,samples}=scan(observe)
      for(const event of events){
        const {x,field}=event
        const values=[x-1,x,x+1].map(observe)
        const details=values.map(v=>field==='weight'?v.weights[event.i]:v.choice)
        assert.notEqual(details[0],details[1])
        assert.equal(details[1],details[2])
        discoveries.push({axis,code:t.code,...event,details,samples})
        for(const [pos,price] of [['before',x-1],['at',x],['after',x+1],['far',max]]){
          const c=add(edit(price),true)
          if(!c)continue
          c.features.add('local '+axis+' '+field+' '+pos)
          c.features.add('global '+field+' '+pos)
        }
      }
    }
  }
  const all=[...pool.values()]
  const assemble=numeric=>{
    const selected=[...compact],covered=new Set(selected.flatMap(t=>[...interactions(read(t))]))
    const available=all.filter(c=>numeric||!c.numeric)
    while(selected.length<48){
      let best=-1,score=-1
      for(const [i,c] of available.entries()){
        let value=0
        for(const f of c.features)if(!covered.has(f))value+=f.startsWith('global ')?20:f.startsWith('local ')?2:1
        if(value>score){best=i;score=value}
      }
      const [chosen]=available.splice(best,1)
      selected.push(chosen.item)
      for(const f of chosen.features)covered.add(f)
    }
    return selected
  }
  const suite=assemble(true),plain=assemble(false)
  const facts=items=>new Set(items.flatMap(t=>read(t).facts))
  const next=facts(suite)
  for(const f of facts(base))assert.ok(next.has(f))
  for(const list of [plain,suite]){
    assert.deepEqual(list.slice(0,12),base.slice(0,12))
    assert.equal(new Set(list.map(codeKey)).size,48)
  }
  guard()
  return {schema:2,checks:memo.size,priorChecks:previous,compact,plain,suite,pool:all.map(c=>c.item),
    discoveries,preserved:facts(base).size}
}

export function probeFrontier(suite,group=4){
  assert.ok(suite.length===48&&new Set(suite.map(codeKey)).size===48)
  const failures=[]
  for(const [i,t] of suite.entries()){
    const input=materialize(t,group,i)
    const issues=verify(input,plan(structuredClone(input)))
    if(issues.length)failures.push({i,issues})
  }
  return {checks:48,failures}
}
