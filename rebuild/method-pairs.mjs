// Second-order experiment synthesis. Start with interventions which each
// preserve a learned contrast. Learn which *pairs* violate independence.
// Selection sees no outcomes until the two charged calls have both run.
import assert from 'node:assert/strict'
import {planSelfImprovement as plan} from './self-improve.mjs'
import {verify} from './critic.mjs'
import {instantiateOrder} from './order.mjs'
import {primitives,recipeId,control,coord,compile,applyEdits,facts,relation} from './method-language.mjs'

export const pairBudget=24
const row=t=>t[0]+'.'+t[1]
function terms(a,b,bound) {
  const same=row(a)===row(b)
  const wiring=same?'same':a[0]!==b[0]?'cross':
    (a[2]==='id'&&a[3]===b[1])||(b[2]==='id'&&b[3]===a[1])?'linked':'apart'
  return ['positions='+wiring,'fields='+[a[2],b[2]].sort().join('/'),
    'tables='+[a[0],b[0]].sort().join('/'),
    'bound='+(Number(bound.has(row(a)))+Number(bound.has(row(b)))),
    'values='+[String(a[3]),String(b[3])].sort().join('/')]
}
export function candidates(neutral,{steps,treatment,contrast},guard=()=>{}){
  // Normalize identity bindings before scheduling. Different coordinates
  // can produce identical ledgers, even in just one arm. Reserve both
  // individual controls, then admit disjoint pairs for every strategy.
  const used=new Set(steps.map(coord))
  const taken=new Set([recipeId(treatment),recipeId(contrast)])
  for(const op of primitives(control())){
    if(used.has(coord(op)))continue
    for(const seed of [treatment,contrast])taken.add(recipeId(applyEdits(seed,[op])))
  }
  const bound=new Set(steps.map(row))
  const pool=[]
  for(const [i,a]of neutral.entries()){
    if(i%4===0)guard()
    for(const b of neutral.slice(i+1)){
      if(coord(a)===coord(b))continue
      const l=recipeId(applyEdits(treatment,[a,b]))
      if(taken.has(l))continue
      const r=recipeId(applyEdits(contrast,[a,b]))
      if(taken.has(r)||l===r)continue
      taken.add(l)
      taken.add(r)
      const features=terms(a,b,bound)
      pool.push({index:pool.length,edits:[a,b],features})
    }
  }
  return pool
}
export function probe(method,library,run=plan,guard=()=>{}){
  const {steps,treatment,contrast}=compile(method,library)
  const used=new Set(steps.map(coord))
  let calls=0
  function test(edits,group=0){
    guard()
    function inspect(seed){
      const x=instantiateOrder(applyEdits(seed,edits),group,0)
      const out=run(structuredClone(x))
      calls++
      assert.deepEqual(verify(x,out),[])
      return relation(x,facts(x,out,group),method)
    }
    const a=inspect(treatment),b=inspect(contrast)
    return a&&!b
  }
  function neutral(){
    assert.ok(test([]))
    return primitives(control()).filter(e=>!used.has(coord(e))&&test([e]))
  }
  function replicate([a,b]){
    return [1,2,3,4].every(g=>test([],g)&&test([a],g)&&test([b],g)&&!test([a,b],g))
  }
  return {steps,treatment,contrast,test,neutral,replicate,calls:()=>calls}
}

// A selector is a small conjunction of observed bindings. Mine useful
// expressions, including those absent from the inherited vocabulary of
// *combinations*. Don't store absolute row numbers or a test ID in a rule.
const matches=(item,when)=>when.every(t=>item.features.includes(t))
function infer(samples){
  const positive=samples.filter(r=>r.hit)
  const rules=new Map()
  for(const {item:{features:f}}of positive){
    for(let i=0;i<f.length;i++)for(let j=i;j<f.length;j++){
      const when=i===j?[f[i]]:[f[i],f[j]]
      const key=when.join('&')
      if(rules.has(key))continue
      const neighbors=samples.filter(r=>matches(r.item,when))
      const hits=neighbors.filter(r=>r.hit).length
      const misses=neighbors.length-hits
      // Require an observed contrast, penalize redundant clauses.
      if(hits===0||hits<=misses||neighbors.length===samples.length)continue
      const merit=(hits+1)/(neighbors.length+2)*Math.log2(1+hits)/when.length**0.5
      rules.set(key,{when,hits,tried:neighbors.length,merit})
    }
  }
  const chosen=[],covered=new Set()
  for(const rule of [...rules.values()].sort((a,b)=>b.merit-a.merit)){
    const binds=positive.filter(r=>matches(r.item,rule.when))
    if(binds.every(r=>covered.has(r)))continue
    for(const r of binds)covered.add(r)
    chosen.push(rule)
  }
  return chosen.slice(0,6)
}
export function investigate(method,library,{run=plan,guard=()=>{},singletons,noReuse=false,
    schedule=null,onTrial=()=>{}}={}){
  const experiment=probe(method,library,run,guard)
  const neutral=singletons??experiment.neutral()
  const pool=candidates(neutral,experiment,guard)
  const prior=noReuse?[]:library.flatMap(m=>m.challenge.paired.rules)
  const checked=new Set(),counts=new Map(),samples=[],inferred=[],examples=[]
  for(let i=0;i<pool.length;i++){
    const item=pool[i]
    item.shape=item.features.slice(0,2).join(',')
    item.boundary=item.features[0]==='positions=same'||item.features[0]==='positions=linked'
    item.prior=prior.reduce((s,r)=>matches(item,r.when)?s+r.merit:s,0)
    item.rank=Math.imul(i+1,0x9e3779b1)>>>0
  }
  let reused=0,unconfirmed=0
  const ids=[]
  for(let n=0;n<Math.min(pool.length,pairBudget);n++){
    guard()
    let item,best=-Infinity
    if(schedule)item=pool[schedule[n]]
    else for(const candidate of pool){
      if(checked.has(candidate.index))continue
      const attempts=counts.get(candidate.shape)??0
      const learned=inferred.reduce((s,r)=>matches(candidate,r.when)?s+r.merit:s,0)
      const prediction=learned*2+Math.min(3,candidate.prior)
      // Alternate breadth and exploitation. The selector updates after
      // each falsification. Local pairing alone is not a success signal.
      const score=((candidate.boundary?1.8:1)+(n%4===0?0:prediction))/(attempts+1)
      if(score>best||score===best&&candidate.rank<item.rank){best=score;item=candidate}
    }
    assert.ok(item&&!checked.has(item.index))
    if(item.prior>0)reused++
    counts.set(item.shape,(counts.get(item.shape)??0)+1)
    checked.add(item.index)
    ids.push(item.index)
    const violated=!experiment.test(item.edits)
    const hit=violated&&experiment.replicate(item.edits)
    if(violated&&!hit)unconfirmed++
    if(hit)examples.push(item.edits)
    onTrial({index:item.index,hit,violated,edits:item.edits})
    samples.push({item,hit})
    if(examples.length)inferred.splice(0,inferred.length,...infer(samples))
  }
  return {available:pool.length,trials:ids.length,ids,examples,rules:inferred,unconfirmed,reused,
    calls:experiment.calls(),singletonOps:neutral.length}
}
