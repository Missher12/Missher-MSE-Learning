// Synthesis sees the clean selector and the compact, anonymous legacy
// witnesses only. It has no import of the assessment faults or score rules.
import assert from 'node:assert/strict'
import {investigate} from './method-pairs.mjs'
import {planSelfImprovement as plan} from './self-improve.mjs'
import {instantiateOrder} from './order.mjs'
import {caps,control,seedCases,transcribe,applyEdits,coord,primitives,compile,
  suiteFor,allocate,programId,facts,features,recipeId,factKeys,holds,pattern,relation} from './method-language.mjs'

const key=JSON.stringify
const pauseDefault=()=>new Promise(done=>setImmediate(done))
const changed=(left,right)=>factKeys.filter(k=>left[k]!==right[k])
const scorePart=s=>s.includes('|')?1:30
function ledger(run,guard){
  const cache=new Map()
  function read(x){
    const id=key(x)
    if(!cache.has(id)){
      if(cache.size%32===0)guard()
      assert.ok(cache.size<caps.observations,'search limit')
      cache.set(id,facts(x,run(structuredClone(x))))
    }
    return cache.get(id)
  }
  return {read,count:()=>cache.size}
}

function contrasts(observed,base,after,without,parent){
  // Discover a conjunction that is absent from the archive. Both the
  // inherited prefix AND the new intervention have to contribute.
  const possibilities=[]
  for(const [i,a]of factKeys.entries())for(const b of factKeys.slice(i+1)){
    const test=[[a,after[a]],[b,after[b]]]
    const tag=a+'='+after[a]+'|'+b+'='+after[b]
    if(observed.has(tag)||holds(base,test)||(parent&&holds(without,test)))continue
    const unseen=test.filter(([k,v])=>!observed.has(k+'='+v)).length
    const varied=test.filter(([k,v])=>base[k]!==v).length
    possibilities.push({test,priority:unseen*8+varied})
  }
  return possibilities.sort((a,b)=>b.priority-a.priority)
}

function minimize(base,edits,test,read){
  const reduced=edits.slice()
  for(let i=reduced.length-1;i>=0;i--){
    const attempt=reduced.toSpliced(i,1)
    if(holds(read(applyEdits(base,attempt)),test))reduced.splice(i,1)
  }
  // Check 1-minimality after non-monotone interactions.
  for(let i=0;i<reduced.length;i++){
    if(holds(read(applyEdits(base,reduced.toSpliced(i,1))),test))
      return minimize(base,reduced.toSpliced(i,1),test,read)
  }
  return reduced
}
export async function synthesize(library,{guard=()=>{},pause=pauseDefault,run=plan,
    denied=[],noReuse=false}={}){
  const suite=suiteFor(library)
  const ids=suite.map(recipeId)
  const {read,count}=ledger(run,guard)
  const observed=new Set(suite.flatMap(item=>features(read(instantiateOrder(item,0,0)))))
  const absent=x=>features(x).filter(v=>!observed.has(v))
  const gain=x=>absent(x).reduce((score,v)=>score+scorePart(v),0)
  const seed=control()
  const excluded=new Set([...library.map(t=>t.id),...denied])
  const proposals=new Map()
  const contexts=[null,...(noReuse?[]:library.slice(-3))]
  let attempts=0
  for(const precursor of contexts){
    await pause();guard()
    const parent=precursor?.id??null
    const inherited=precursor?compile(precursor,library):null
    const base=inherited?.treatment??seed
    const old=read(base)
    const used=new Set(inherited?.steps.map(coord))
    const room=caps.edits-used.size
    if(room<1||(inherited?.chain.length??0)>=caps.depth)continue
    const edits=primitives(base).filter(e=>!used.has(coord(e)))
    const bank=[]
    // The past failure is a starting point only. Drop irrelevant fields,
    // discover the actual minimal relation, then vary untouched coordinates.
    if(!precursor)for(const fault of seedCases())bank.push({from:'history',steps:transcribe(fault)})
    for(const step of edits)bank.push({from:'atom',steps:[step]})
    if(room>=2)for(const pair of precursor?.challenge.paired.examples??[]){
      bank.push({from:'interaction',steps:pair})
    }
    const learned=precursor?.challenge?.operators??[]
    for(const {op} of learned){
      if(used.has(coord(op)))continue
      bank.push({from:'refute',steps:[op]})
      if(room>=2){
        // Invented primitive: replay a learned exception and probe an
        // additional free dimension that was not linked by the old search.
        for(const e of edits.filter(t=>t[0]!==op[0]&&t[1]===op[1]))
          bank.push({from:'refute',steps:[op,e]})
      }
    }
    if(precursor&&room>=2){
      const tops=edits.map(e=>({e,s:read(applyEdits(base,[e]))}))
        .filter(row=>changed(row.s,old).length)
        .sort((a,b)=>gain(b.s)-gain(a.s))
      const distinct=new Set()
      for(const {e,s} of tops){
        if(distinct.has(key(s)))continue
        distinct.add(key(s))
        for(const b of edits){
          if(coord(b)!==coord(e))bank.push({from:'joint',steps:[e,b]})
        }
        if(distinct.size>=3)break
      }
    }
    for(const [i,row]of bank.entries()){
      if(i%60===0){await pause();guard()}
      if(count()>caps.observations-80)break
      attempts++
      const x=applyEdits(base,row.steps)
      const witness=read(x)
      if(!gain(witness))continue
      const stripped=precursor?read(applyEdits(seed,row.steps)):null
      // A historical counterexample has an execution context. Hold mode
      // fixed while inferring the minimum additional behavioral trigger.
      const aims=contrasts(observed,old,witness,stripped,precursor)
        .filter(({test})=>row.from!=='history'||test[0][0]==='mode')
      for(const {test}of aims.slice(0,row.from==='history'?8:2)){
        const delta=minimize(base,row.steps,test,read)
        if(!delta.length||row.from==='interaction'&&delta.length!==2)continue
        if(row.from==='refute'&&key(delta[0])!==key(row.steps[0]))continue
        const treatment=applyEdits(base,delta),after=read(treatment)
        if(precursor&&holds(read(applyEdits(seed,delta)),test))continue
        const effect=changed(old,after)
        if(!effect.some(k=>k!=='mode'))continue
        const options=delta.map((_,remove)=>{
          const without=read(applyEdits(base,delta.toSpliced(remove,1)))
          return {remove,without,diversity:changed(without,after).length}
        })
        // Each removable pivot yields a real treatment/control pair.
        options.sort((a,b)=>b.diversity-a.diversity)
        for(const {remove,without}of options){
          const bare={parent,edits:delta,remove}
          const id=programId(bare)
          if(excluded.has(id)||proposals.has(id))continue
          const method=allocate({...bare,id},library,ids)
          if(!method)continue
          const contrasts=changed(without,after)
          const novelty=absent(after)
          const score=gain(after)+contrasts.length+(precursor?8:0)+(row.from==='history'?4:row.from==='refute'?8:0)
          const entry={...method,target:test,changed:contrasts,before:without,after,
            novel:novelty.length,source:row.from,score}
          proposals.set(id,entry)
        }
      }
    }
  }
  guard()
  const union=new Map()
  for(const m of [...proposals.values()].sort((a,b)=>b.score-a.score||a.edits.length-b.edits.length||a.id.localeCompare(b.id))){
    const tag=key([m.parent,m.after,m.before])
    if(!union.has(tag))union.set(tag,m)
  }
  const pool=[...union.values()].slice(0,80)
  const best=pool[0]??null
  return {best,pool,calls:count(),attempts,covered:observed.size}
}

// A method is an executable relation, not the one pair used to assess it.
// Falsify its claim on nearby contexts and turn discriminating interventions
// into new proposal operators. The next search consumes those operators.
export function challenge(method,library,{run=plan,guard=()=>{},noReuse=false}={}){
  const {steps,treatment,contrast,withoutParent}=compile(method,library)
  const occupied=new Set(steps.map(coord))
  const unseen=primitives(control()).filter(t=>!occupied.has(coord(t)))
  const operators=[],singletons=[]
  const cache=new Map(),distinct=new Set()
  let stable=0,calls=0
  function read(x){
    const id=recipeId(x)
    if(!cache.has(id)){
      if(!(calls++%32))guard()
      cache.set(id,facts(x,run(structuredClone(x))))
    }
    return cache.get(id)
  }
  const positive=x=>relation(x,read(x),method)
  assert.ok(positive(treatment)&&!positive(contrast))
  if(method.parent)assert.ok(!positive(withoutParent))
  const used=new Set()
  for(const op of unseen){
    const left=applyEdits(treatment,[op]),right=applyEdits(contrast,[op])
    const a=read(left),b=read(right)
    const trigger=relation(left,a,method),controlHit=relation(right,b,method)
    // Preserve each intervention as a possible factor, but aggregate
    // counts and rules over unique normalized observations only.
    if(trigger&&!controlHit)singletons.push(op)
    const id=recipeId(left)+'/'+recipeId(right)
    if(distinct.has(id)||id===recipeId(treatment)+'/'+recipeId(contrast))continue
    distinct.add(id)
    if(trigger&&!controlHit)stable++
    const effect=changed(a,b)
    const exception=!trigger||controlHit
    // An intervention also matters if it unmasks or suppresses a secondary
    // effect while the original measured outcome remains invariant.
    const added=effect.filter(k=>!method.changed.includes(k))
    const removed=method.changed.filter(k=>!effect.includes(k))
    if(!exception&&!added.length&&!removed.length)continue
    const tag=key([op[0],op[2],exception,added,removed,a.status,a.winner])
    if(used.has(tag))continue
    used.add(tag)
    operators.push({op,exception,added,removed})
  }
  const paired=investigate(method,library,{run,guard,singletons,noReuse})
  return {calls:calls+paired.calls,stable,tested:distinct.size,operators:operators.slice(0,32),paired}
}

// If response novelty is exhausted, induce missing predicates from relational
// structure. The learner proposes both directions without knowing which one
// is damaging. The independent judge decides whether either is worth keeping.
export function induce(library,{guard=()=>{},run=plan,denied=[]}={}){
  const base=control(),suite=suiteFor(library)
  const ids=suite.map(recipeId),cases=suite.map(t=>instantiateOrder(t,0,0))
  const seen=new Set([...library.map(x=>x.id),...denied])
  const pool=[],byPair=new Set()
  const {read,count}=ledger(run,guard)
  for(const witness of seedCases()){
    for(const reverse of [false,true]){
      const sample=structuredClone(witness)
      if(reverse)sample.feedback.reverse()
      const lens={mode:sample.mode,rows:pattern(sample)}
      function matches(x){return relation(x,null,{lens})}
      if(cases.some(matches)||matches(base))continue
      const full=transcribe(sample)
      if(!matches(applyEdits(base,full)))continue
      // Delete a field only if the relational witness can still be realized.
      const edits=full.slice()
      // A deletion can make an earlier deletion possible. Iterate to
      // a fixed point, and let the independent reviewer try every cut.
      let shortened=true
      while(shortened){
        shortened=false
        for(let j=edits.length-1;j>=0;j--){
          if(matches(applyEdits(base,edits.toSpliced(j,1)))){
            edits.splice(j,1)
            shortened=true
          }
        }
      }
      const treatment=applyEdits(base,edits)
      const after=read(treatment)
      for(let remove=0;remove<edits.length;remove++){
        const contrast=applyEdits(base,edits.toSpliced(remove,1))
        if(matches(contrast))continue
        const before=read(contrast)
        const bare={parent:null,edits,remove,lens}
        const id=programId(bare)
        if(seen.has(id))continue
        seen.add(id)
        const program=allocate({...bare,id},library,ids)
        if(!program)continue
        const change=changed(before,after)
        if(!change.length)continue
        const label=key([lens,change])
        if(byPair.has(label))continue
        byPair.add(label)
        pool.push({...program,changed:change,before,after,novel:1,source:'predicate',
          target:[],score:change.length*10-edits.length})
      }
    }
  }
  pool.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id))
  return {pool,best:pool[0]??null,calls:count(),attempts:seen.size}
}
