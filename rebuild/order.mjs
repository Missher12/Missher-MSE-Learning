// Bounded experiment on the deployed proposal selector. No file, model,
// training log or fault access. The only teacher is a clean planner call.
import assert from 'node:assert/strict'
import {planSelfImprovement as plan} from './self-improve.mjs'
import {instantiate,randomSuite,verify} from './critic.mjs'
import {materialize} from './frontier.mjs'
import {fingerprint} from './frontier-review.mjs'
import prior from './frontier-proof.mjs'
import history from './order-history.json' with {type:'json'}

const clone=structuredClone, key=JSON.stringify
const catalog=Object.groupBy(plan().policy.actions,a=>a.target)
const goals=Object.keys(catalog)
const actions=goals.map(g=>catalog[g].map(a=>a.action))
const neutral=()=>instantiate(Array(9).fill(0))
const assertFour=x=>assert.ok(x.feedback.length===4&&x.observations.length===4)
const canonical=x=>JSON.parse(key(x))
const opposite=b=>b==='improved'?'regressed':'improved'
function swap(input,i,j,kind='feedback'){
  const out=clone(input),list=out[kind]
  ;[list[i],list[j]]=[list[j],list[i]]
  return out
}
function prng(){
  let n=0xbabecafe
  return bound=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return Math.floor(n/2**32*bound)}
}
export function instantiateOrder(item,group,serial){
  assert.ok(Number.isInteger(group)&&group>=0&&group<goals.length&&Number.isSafeInteger(serial))
  if(item.code)return materialize(item,group,serial)
  const input=clone(item)
  assertFour(input)
  for(const [kind,prefix]of [['feedback','f'],['observations','o']]){
    const indices=new Map()
    for(const r of input[kind]){
      const i=goals.indexOf(r.target),j=(i+group)%goals.length
      assert.ok(i>=0)
      if(r.action){
        const index=actions[i].indexOf(r.action)
        assert.ok(index>=0)
        r.action=actions[j][index]
      }
      r.target=goals[j]
      if(!indices.has(r.id))indices.set(r.id,indices.size)
      r.id=prefix+serial+'-'+indices.get(r.id)
    }
  }
  return input
}
const identity=item=>key(instantiateOrder(item,0,0))
export function checkSuite(suite,group=4){
  assert.ok(suite.length===48&&new Set(suite.map(identity)).size===48)
  const failures=[]
  for(const [n,t] of suite.entries()){
    const x=instantiateOrder(t,group,n)
    const issues=verify(x,plan(clone(x)))
    if(issues.length)failures.push({n,issues})
  }
  return {checks:suite.length,failures}
}
export function historical(){
  const seen=new Set()
  for(const c of history.failures){
    seen.add(c.batch)
    assert.equal(fingerprint(plan(c.compact)),c.expected)
    for(const x of [c.full,c.compact]){
      const original=plan(x)
      const reversed=clone(x)
      reversed.feedback.reverse()
      assert.deepEqual(plan(reversed),original)
      assert.deepEqual(verify(x,original),[])
    }
  }
  assert.equal(seen.size,24)
  return seen.size
}
// Construct exchangeable pairs from prior short counterexamples, reference
// cases and random contexts. Every member consumes one of the 48 places.
function candidates(keep){
  const pairs=[],used=new Set(keep.map(identity))
  const add=(x,j)=>{
    const a=canonical(x),b=swap(a,0,j)
    const k=identity(a),h=identity(b)
    if(k===h||used.has(k)||used.has(h))return
    used.add(k);used.add(h)
    pairs.push({pair:[a,b],j})
  }
  const rand=prng()
  const contexts=Array.from({length:8},()=>randomSuite(rand).slice(12)).flat().map(code=>instantiate(code))
  const source=history.failures[0].compact.feedback
  const pattern=source.map(r=>({...r,target:goals[0],action:actions[0][catalog[r.target].findIndex(t=>t.action===r.action)]}))
  for(const [index,x]of contexts.entries()){
    const j=1+rand(3)
    if(index%3===0){
      const template=clone(x)
      const a=template.feedback[0],b=template.feedback[j]
      a.id=b.id='paired'
      // Hold unrelated fields fixed while changing a random subset.
      for(const k of ['action','result','verified','cost'])if(rand(2))b[k]=a[k]
      add(template,j)
    }
    if(index%4===0){
      const example=clone(x)
      ;[example.feedback[0],example.feedback[j]]=clone(pattern)
      add(example,j)
    }
    add(x,j)
  }
  // Pairwise contexts sampled from the normal input domain. This adds
  // controlled single-field differences that raw mixed edits rarely show.
  const domain=contexts.flatMap(c=>c.feedback)
  for(const field of ['cost','action','verified','result'])for(let k=0;k<16;k++){
    const t=clone(contexts[rand(contexts.length)])
    const a=t.feedback[0],j=1+rand(3)
    a.id='pair'
    const alternatives=domain.filter(r=>r[field]!==a[field])
    t.feedback[j]={...a,[field]:alternatives[rand(alternatives.length)][field]}
    add(t,j)
  }
  return pairs
}

function project(x){
  return {votes:key(x.stats),choice:key(x.proposal),attribution:key(x.failures),
    costs:key(x.policy.actions.map(r=>[r.cost,r.unmeasured])),
    evidence:key(x.policy.actions.map(r=>[r.improved,r.regressed,r.unchanged,r.unknown])),
    veto:key(x.policy.actions.map(r=>r.blocked)),weights:key(x.policy.actions.map(r=>r.weight))}
}
function changed(a,b){return Object.keys(a).filter(k=>a[k]!==b[k])}
function structure(x,j){
  const a=x.feedback[0],b=x.feedback[j]
  const facts=new Set([x.mode,'distance:'+j])
  for(const k of ['id','action','verified','cost','result'])facts.add(k+'='+(a[k]===b[k]))
  for(const row of x.feedback){
    facts.add('result='+row.result+' checked='+row.verified)
    facts.add('price='+(row.cost==null?'missing':row.cost===0?'zero':'other')+' '+row.result)
  }
  return facts
}
function describe(a,b){
  return ['id','action','verified','cost','result'].map(k=>a[k]===b[k]?'=':'!').join('')
}
// Each intervention changes one input field, or a permutation / bijection
// of labels. The planner may invalidate any of the proposed invariances.
function experiments(x,j){
  const probes=[]
  const put=(label,next)=>probes.push([label,next])
  const edit=(label,fn)=>{const t=clone(x);fn(t);put(label,t)}
  put('swap feedback',swap(x,0,j))
  put('swap observations',swap(x,0,j,'observations'))
  edit('rename identities',t=>{for(const r of t.feedback)r.id='rename-'+r.id})
  edit('identity link',t=>{t.feedback[j].id=t.feedback[0].id===t.feedback[j].id?'separate':t.feedback[0].id})
  edit('verification',t=>{t.feedback[j].verified=!t.feedback[j].verified})
  edit('action',t=>{const r=t.feedback[j];r.action=actions[0].find(a=>a!==r.action)})
  edit('price',t=>{const r=t.feedback[j];r.cost=r.cost===0?7:0})
  edit('result '+(x.feedback[j].verified?'checked':'unchecked'),t=>{const r=t.feedback[j];r.result=opposite(r.result)})
  edit('gap',t=>{const r=t.observations[j];r.outcome=r.outcome==='gap'?'ok':'gap'})
  return probes
}
function pick(data,keepSize,active){
  const covered=new Set(),pool=data.slice(),chosen=[]
  while(chosen.length*2<48-keepSize){
    let best=-1,score=-1
    for(const [i,c]of pool.entries()){
      const facts=active?c.signals:c.shape
      let value=0
      for(const f of facts)if(!covered.has(f)){
        if(f.startsWith('prior:'))value+=1000
        else if(f.startsWith('interaction:'))value+=6
        else if(f.startsWith('effect:'))value+=3
        else value++
      }
      if(value>score){score=value;best=i}
    }
    const [row]=pool.splice(best,1)
    chosen.push(row.index)
    for(const k of active?row.signals:row.shape)covered.add(k)
  }
  return chosen
}
function statistics(){
  const counts=new Map()
  return {observe(label,delta,index){
    if(!counts.has(label))counts.set(label,{label,n:0,same:0,different:0,effects:{}})
    const c=counts.get(label)
    c.n++
    if(!delta.length)c.same++
    else {c.different++;c.firstChange??=index}
    for(const kind of delta)c.effects[kind]=(c.effects[kind]??0)+1
  },values:()=>[...counts.values()]}
}
export async function learn({run=plan,guard=()=>{},pause=()=>new Promise(ok=>setImmediate(ok))}={}){
  const kept=history.keep.map(i=>prior.body.accepted[i])
  assert.ok(kept.length%2===0&&kept.length<48)
  const pool=candidates(kept),data=[],training=statistics(),holdout=statistics()
  const [first,last]=history.failures[0].compact.feedback
  const priorLink=describe(first,last)
  const interaction={both:0,checkedOnly:0,uncheckedOnly:0,neither:0,witness:null}
  let calls=0
  const read=x=>{
    if(!(calls%64))guard()
    assert.ok(++calls<=12000)
    return project(run(clone(x)))
  }
  for(const [index,{pair:[x],j}] of pool.entries()){
    if(!(index%12)){await pause();guard()}
    const before=read(x)
    const p=experiments(x,j)
    const shape=structure(x,j),signals=new Set(shape)
    const a=x.feedback[0],b=x.feedback[j]
    const link=describe(a,b)
    const effects={}
    for(const [label,sample]of p){
      const delta=changed(before,read(sample))
      training.observe(label,delta,index)
      effects[label]=delta
      for(const field of delta)signals.add('effect:'+label+'/'+field)
    }
    // Look for an interaction. Does relabelling a result start or stop
    // mattering if just its verification bit is changed?
    const toggled=p.find(([k])=>k==='verification')[1]
    const together=clone(toggled)
    together.feedback[j].result=opposite(b.result)
    const after=changed(read(toggled),read(together))
    const direct=effects['result '+(b.verified?'checked':'unchecked')]
    const effectWhenChecked=b.verified?direct:after
    const effectWhenUnchecked=b.verified?after:direct
    const condition=effectWhenChecked.length?(effectWhenUnchecked.length?'both':'checkedOnly'):(effectWhenUnchecked.length?'uncheckedOnly':'neither')
    interaction[condition]++
    if(effectWhenChecked.length&&!effectWhenUnchecked.length){
      interaction.witness??={index,j,effectWhenChecked,effectWhenUnchecked}
      signals.add('interaction:verification gates '+effectWhenChecked.join(','))
    }
    if(a.id===b.id){
      // A history witness nominates a disputed relation, never a fault
      // name or a score. Keep both orientations of the counterexample.
      if(link===priorLink && a.verified===first.verified&&b.verified===last.verified&&
          a.result===first.result&&b.result===last.result&&effects['identity link'].length)
        signals.add('prior:'+link)
      if(effects['identity link'].length){
        signals.add('interaction:linked '+link)
        for(const prop of ['action','cost','verified','result']){
          if(a[prop]!==b[prop])signals.add('interaction:linked '+prop+' '+effects['identity link'].join(','))
        }
        const different=['action','cost','verified','result'].filter(k=>a[k]!==b[k])
        if(different.length===1)signals.add('interaction:isolated '+different[0])
      }
    }
    data.push({index,signals,shape})
  }
  const selected=pick(data,kept.length,true),blind=pick(data,kept.length,false)
  const materializeSet=indices=>[...kept,...indices.flatMap(i=>pool[i].pair)]
  const suite=materializeSet(selected),plain=materializeSet(blind)
  // Disjoint objective; no selection after this point.
  for(const i of selected){
    guard()
    const {pair,j}=pool[i],probes=experiments(pair[0],j)
    const at=t=>read(instantiateOrder(t,4,i))
    const before=at(pair[0])
    for(const [label,sample]of probes)holdout.observe(label,changed(before,at(sample)),i)
  }
  const validation=holdout.values()
  const discoveries=training.values().map(c=>{
    const check=validation.find(t=>t.label===c.label)
    const stable=c.same===c.n&&c.n>=10&&!!check&&check.same===check.n&&check.n>=2
    return {...c,stable,validation:check}
  })
  if(!discoveries.some(c=>c.label==='swap feedback'&&c.stable))throw Error('order counterexample')
  assert.equal(new Set(suite.map(identity)).size,48)
  assert.equal(new Set(plain.map(identity)).size,48)
  guard()
  return {schema:3,interaction,checks:calls,kept,pool:pool.map(p=>p.pair),selected,blind,suite,plain,discoveries,
    priorCovered:selected.some(i=>[...data[i].signals].some(f=>f.startsWith('prior:'))),
    reasons:selected.map(i=>[...data[i].signals].filter(f=>!data[i].shape.has(f)))}
}
