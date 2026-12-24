import test from 'node:test'
import assert from 'node:assert/strict'
import {pattern,control,baseline,compile,suiteFor,protectedIndices,positions,validEdit,programId,
  seedCases,caps,relation,applyEdits,facts,recipeId} from './method-language.mjs'
import {nextMethod} from './method-cycle.mjs'
import {challenge} from './method-search.mjs'
import {compare,gradeSingle,validateRelation} from './method-judge.mjs'
import {verifyLibrary} from './method-worker.mjs'
import {probe,investigate,candidates,pairBudget} from './method-pairs.mjs'
import {planSelfImprovement as plan} from './self-improve.mjs'
import {verify} from './critic.mjs'
import {instantiateOrder,checkSuite} from './order.mjs'

let learned
async function full(){
  if(!learned){
    learned=[]
    for(let i=0;i<caps.programs;i++){
      const event=await nextMethod(learned.map(r=>r.method))
      assert.equal(event.type,'accept')
      learned.push(event)
    }
  }
  return learned
}
test('a verified unknown is distinguishable from an unverified observation',()=>{
  const x=control()
  x.feedback[2].verified=true
  x.feedback[2].result='unknown'
  const existing=pattern(x)
  x.feedback[2].verified=false
  assert.notDeepEqual(pattern(x),existing)
  assert.equal(pattern(x)[2][2],'unverified')
})
test('typed programs reject invalid coordinates, past references, overwrites and self-reference',async()=>{
  for(const args of [['m',1,'mode','fixed'],['o',0,'action',0],['f',0,'id',8],
    ['f',0,'result','eval'],['f',0,'cost',-1],['__proto__',0,'id',1],['f',1,'id',1,2]])
    assert.throws(()=>validEdit(args))
  const [{method:first},{method:second}]=await full()
  assert.throws(()=>compile(second,[]))
  assert.throws(()=>compile({...first,edits:[['m',0,'mode','paused']]}))
  const fork={...second,edits:[first.edits[1]],remove:0}
  fork.id=programId(fork)
  assert.throws(()=>compile(fork,[first]))
  assert.throws(()=>compile({...second,parent:second.id},[second]))
  assert.throws(()=>suiteFor([{...first,slot:protectedIndices[0]}]))
  assert.throws(()=>suiteFor([first,{...second,slot:first.slot}]))
  assert.throws(()=>suiteFor([{...first,control:null}]))
})
test('every historical witness still has a clean reference, fixed veto defect has its own reproducer',async()=>{
  assert.equal(seedCases().length,11)
  for(const x of seedCases())assert.deepEqual(verify(x,plan(x)),[])
  const [{method:m}]=await full()
  assert.ok(m.target.some(([k,v])=>k==='mode'&&v==='fixed'))
  const {treatment,contrast}=compile(m)
  assert.ok(gradeSingle(treatment).failures.includes('fixed-fallback'))
  assert.ok(!gradeSingle(contrast).failures.includes('fixed-fallback'))
  assert.equal(plan(treatment).proposal,null)
  assert.equal(plan(treatment).status,'blocked')
  assert.ok(!baseline().some(t=>gradeSingle(instantiateOrder(t,0,0)).failures.includes('fixed-fallback')))
})
test('synthesis preserves prior slots, bounds work, learns predicates, composes a parent and isolates the cause',async()=>{
  const events=await full()
  const library=[]
  let usedCounter=false,usedParent=false,usedLens=false
  assert.equal(positions.length,14)
  assert.equal(protectedIndices.length,34)
  for(const {method:m,proof:p,totals}of events){
    assert.ok(totals.assessed<=totals.proposed&&totals.search<15000)
    assert.equal(p.approved,true)
    for(const sample of [p.transfer,p.practice])assert.ok(sample.lost===0&&sample.gained>0)
    const proof=validateRelation(m,library)
    assert.equal(proof.passed,5)
    if(m.parent){assert.equal(proof.ablated,0);usedParent=true}
    if(m.source==='refute'){
      const parent=library.find(v=>v.id===m.parent)
      assert.ok(parent.challenge.operators.some(x=>JSON.stringify(x.op)===JSON.stringify(m.edits[0])))
      usedCounter=true
    }
    if(m.lens)usedLens=true
    const {base}=compile(m,library)
    for(let j=0;j<m.edits.length;j++){
      const x=applyEdits(base,m.edits.toSpliced(j,1))
      assert.ok(!relation(x,facts(x,plan(x)),m),'witness still holds without '+j)
    }
    library.push(m)
    const suite=suiteFor(library)
    for(const i of protectedIndices)assert.deepEqual(suite[i],baseline()[i])
    assert.equal(new Set(suite.map(recipeId)).size,48)
    for(let g=0;g<5;g++)assert.deepEqual(checkSuite(suite,g),{checks:48,failures:[]})
  }
  assert.ok(usedCounter&&usedParent&&usedLens)
  assert.equal((await verifyLibrary(events)).legacy,24)
  await assert.rejects(nextMethod(library))
  const altered=structuredClone(events)
  altered[0].proof.transfer.gained++
  await assert.rejects(verifyLibrary(altered))
})
test('paired methods replay 2 × 2 controls, charge both arms, and learn expressions without reading untested outcomes',async()=>{
  const library=[]
  let examples=0,carried=0,rules=0
  for(const {method:m} of await full()){
    const e=probe(m,library)
    const singletons=e.neutral()
    const pool=candidates(singletons,e)
    const p=investigate(m,library,{singletons})
    assert.deepEqual(p,m.challenge.paired)
    const compiled=compile(m,library)
    const keys=p.ids.flatMap(i=>[compiled.treatment,compiled.contrast].map(t=>
      recipeId(applyEdits(t,pool[i].edits))))
    assert.equal(new Set(keys).size,48)
    assert.equal(p.trials,pairBudget)
    assert.equal(p.calls,2*p.trials+32*p.examples.length)
    assert.equal(new Set(p.ids).size,p.trials)
    assert.equal(pool.length,p.available)
    for(const pair of p.examples){
      for(let g=0;g<5;g++){
        assert.ok(e.test([],g))
        assert.ok(e.test([pair[0]],g))
        assert.ok(e.test([pair[1]],g))
        assert.ok(!e.test(pair,g))
      }
      examples++
    }
    assert.ok(p.rules.every(rule=>rule.when.every(t=>/^(fields|values|tables|positions|bound)=/.test(t))))
    assert.ok(p.rules.every(r=>r.hits>0&&r.tried>=r.hits))
    assert.throws(()=>investigate(m,library,{singletons,schedule:Array(pairBudget).fill(0)}))
    assert.deepEqual(investigate(m,library,{singletons,schedule:p.ids}),p)
    if(p.reused>0)carried++
    rules+=p.rules.length
    library.push(m)
  }
  assert.ok(examples>0&&rules>0&&carried>0)
})
test('loss of one prior hit or no change cannot clear a gate, a severed lineage cannot recreate the result',async()=>{
  assert.ok(!compare(['x','y'],['y','z','a']).ok)
  assert.ok(!compare(['x'],['x']).ok)
  assert.ok(compare(['x'],['x','y']).ok)
  const plain=[]
  let last
  for(let i=0;i<caps.programs;i++){
    last=await nextMethod(plain,{noReuse:true})
    if(last.type!=='accept')break
    assert.equal(last.method.parent,null)
    plain.push(last.method)
  }
  assert.equal(last.type,'stop')
  assert.equal(last.why,'no-gain')
  assert.ok(plain.length<(await full()).length)
  await assert.rejects(nextMethod([],{guard(){throw Error('stop')}}),/stop/)
  assert.throws(()=>challenge(plain[0],[],{guard(){throw Error('stop')}}),/stop/)
})
