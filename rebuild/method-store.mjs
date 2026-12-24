// A separate, opt-in, append-only experiment journal. No learning-store
// import or paths. A completed transaction is one exclusive hard link.
import assert from 'node:assert/strict'
import {closeSync,constants,fsyncSync,linkSync,lstatSync,mkdirSync,openSync,
  readFileSync,readdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {isAbsolute,join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {fingerprint} from './frontier-review.mjs'
import {caps,compile,suiteFor,validEdit,programId,factKeys} from './method-language.mjs'

export const format=1
export const maxEvents=256
const maxBytes=32768
const files=['method-store.mjs','method-pairs.mjs','method-language.mjs','method-cycle.mjs','method-search.mjs',
  'method-worker.mjs','method-runner.mjs','method-seeds.json','method-judge.mjs','method-shadows.mjs',
  'self-improve.mjs','critic.mjs','frontier.mjs','order.mjs','order-proof.mjs','order-review.mjs']
export function revision(){
  const h=createHash('sha256')
  for(const f of files)h.update(f+'\0').update(readFileSync(new URL(f,import.meta.url))).update('\0')
  return h.digest('hex')
}
const fileName=n=>'event-'+String(n).padStart(3,'0')+'.json'
const isDigest=id=>typeof id==='string'&&/^[a-f0-9]{64}$/u.test(id)
const small=n=>Number.isSafeInteger(n)&&n>=0&&n<1e6
const exists=path=>{try{return lstatSync(path)}catch(error){if(error.code==='ENOENT')return null;throw error}}
function directory(root,create){
  assert.ok(typeof root==='string'&&isAbsolute(root))
  let info=exists(root)
  if(!info&&create){
    try{mkdirSync(root,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
    info=exists(root)
  }
  if(!info)return false
  assert.ok(info.isDirectory()&&!info.isSymbolicLink())
  return true
}
function checkProgram(m,library){
  assert.ok(['atom','interaction','refute','joint','predicate','history'].includes(m.source))
  assert.ok(isDigest(m.id)&&programId(m)===m.id)
  assert.ok(m.parent===null||isDigest(m.parent))
  assert.ok(m.target.length===2||m.lens&&m.target.length===0)
  for(const item of m.target)assert.ok(Array.isArray(item)&&item.length===2&&factKeys.includes(item[0]))
  if(m.lens)assert.ok(Array.isArray(m.lens.rows)&&m.lens.rows.length>=2&&m.lens.rows.length<=4)
  assert.ok(m.challenge.operators.length<=32&&small(m.challenge.stable)&&small(m.challenge.tested))
  for(const op of m.challenge.operators)validEdit(op.op)
  const pair=m.challenge.paired
  assert.ok(small(pair.singletonOps)&&pair.singletonOps>=m.challenge.stable&&small(pair.available)&&small(pair.trials))
  assert.ok(pair.ids.every(i=>small(i)&&i<pair.available))
  assert.ok(pair.trials<=24&&pair.ids.length===pair.trials&&new Set(pair.ids).size===pair.trials)
  assert.ok(pair.examples.length<=pair.trials&&pair.rules.length<=6)
  for(const r of pair.rules){
    assert.ok(small(r.hits)&&r.hits>0&&small(r.tried)&&r.tried>=r.hits&&r.tried<=pair.trials)
    assert.ok(Number.isFinite(r.merit)&&r.merit>0&&Array.isArray(r.when)&&[1,2].includes(r.when.length))
    assert.ok(r.when.every(t=>typeof t==='string'&&t.length<=80))
  }
  for(const steps of pair.examples){
    assert.equal(steps.length,2)
    steps.forEach(validEdit)
  }
  compile(m,library)
}
function reduce(state,record){
  const {event}=record
  const prev=state.library.at(-1)
  if(event.type==='accept'){
    const {method:m,proof:p}=event
    assert.ok(!state.stop&&state.library.length<caps.programs)
    assert.ok(!state.denied.includes(m.id)&&!state.library.some(v=>v.id===m.id))
    checkProgram(m,state.library)
    assert.equal(p.baseline,fingerprint(suiteFor(state.library)))
    assert.ok(p.approved===true&&p.relation?.ok===true&&p.relation.passed===5&&(!m.parent||p.relation.ablated===0))
    assert.ok(p.relation.cuts===5*m.edits.length&&p.relation.redundant===0)
    if(state.active.length){
      assert.equal(p.practice.before,state.active.at(-1).proof.practice.after)
      assert.equal(p.transfer.before,state.active.at(-1).proof.transfer.after)
    }
    assert.ok(small(event.totals.search)&&small(event.totals.checks))
    for(const c of [p.practice,p.transfer]){
      assert.ok(Array.isArray(c.labels)&&c.labels.length>0&&c.labels.every(l=>typeof l==='string'&&l.length<80))
      assert.ok(c.lost===0&&small(c.before)&&small(c.after)&&c.gained===c.after-c.before&&c.gained>0)
    }
    state.library.push(m)
    assert.equal(p.suite,fingerprint(suiteFor(state.library)))
    state.active.push(event)
    state.suspended=[]
    if(state.library.length===caps.programs)state.stop='budget'
  }else if(event.type==='stop'){
    assert.ok(!state.stop&&['failed-transfer','no-gain'].includes(event.why))
    state.stop=event.why
    state.suspended=[]
    if(event.rejected){assert.ok(isDigest(event.rejected));state.denied.push(event.rejected)}
  }else if(event.type==='rollback'){
    assert.ok(prev&&prev.id===event.id)
    state.suspended.push({event:state.active.pop(),previousStop:state.stop})
    state.denied.push(state.library.pop().id)
    state.stop='rolled-back'
  }else if(event.type==='restore'){
    const removed=state.suspended.pop()
    assert.ok(removed&&removed.event.method.id===event.id)
    assert.equal(removed.event.proof.baseline,fingerprint(suiteFor(state.library)))
    state.library.push(removed.event.method)
    state.active.push(removed.event)
    state.stop=removed.previousStop
    state.denied=state.denied.filter(id=>id!==event.id)
  }else throw Error('invalid event')
  state.sequence=record.sequence
  state.head=fingerprint(record)
}
export function loadJournal(root,rev=revision()){
  const state={revision:rev,head:'initial',sequence:0,library:[],active:[],suspended:[],denied:[],stop:null}
  if(!directory(root,false))return state
  const names=readdirSync(root).filter(name=>name.startsWith('event-')).sort()
  assert.ok(names.length<=maxEvents)
  for(const name of names){
    assert.equal(name,fileName(state.sequence+1))
    const path=join(root,name),info=lstatSync(path)
    assert.ok(info.isFile()&&!info.isSymbolicLink()&&info.size<=maxBytes)
    const fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0))
    let doc
    try{doc=JSON.parse(readFileSync(fd,'utf8'))}finally{closeSync(fd)}
    assert.equal(doc.body.format,format)
    assert.equal(doc.body.sequence,state.sequence+1)
    assert.equal(doc.body.parent,state.head)
    assert.equal(doc.checksum,fingerprint(doc.body))
    if(doc.body.revision!==rev)throw Error('version-mismatch')
    reduce(state,doc.body)
  }
  return state
}
export function appendEvent(root,expected,event,guard=()=>{}){
  guard()
  const rev=revision()
  const current=loadJournal(root,rev)
  if(expected.head!==current.head||expected.revision!==rev)throw Error('changed')
  if(current.sequence>=maxEvents)throw Error('full')
  const body={format,revision:rev,sequence:current.sequence+1,parent:current.head,event}
  const bytes=JSON.stringify({body,checksum:fingerprint(body)})+'\n'
  assert.ok(Buffer.byteLength(bytes)<=maxBytes)
  reduce(current,JSON.parse(bytes).body)
  guard()
  directory(root,true)
  const temp=join(root,'.pending-'+randomUUID())
  const fd=openSync(temp,'wx',0o600)
  try{
    try{writeFileSync(fd,bytes);fsyncSync(fd)}finally{closeSync(fd)}
    guard()
    directory(root,false)
    try{linkSync(temp,join(root,fileName(body.sequence)))}catch(e){
      if(e.code==='EEXIST')throw Error('changed')
      throw e
    }
  }finally{
    try{unlinkSync(temp)}catch{}
  }
  return current
}
