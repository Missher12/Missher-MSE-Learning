import {kernel,record as decide,OP} from './mse-core.mjs'
import {journalReader} from './rust-compat.mjs'
// A separate, opt-in, append-only experiment journal. No learning-store
// import or paths. A completed transaction is one exclusive hard link.
import assert from 'node:assert/strict'
import {closeSync,constants,fsyncSync,linkSync,lstatSync,mkdirSync,openSync,
  readFileSync,readdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {isAbsolute,join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {fingerprint} from './frontier-review.mjs'
import {suiteFor} from './method-language.mjs'

export const format=1
export const maxEvents=256
const maxBytes=32768
const files=['mse-core.mjs','kernel-hash.mjs','mse-core.wasm','mse-laboratory.wasm','mse-service.wasm','method-store.mjs','method-pairs.mjs','method-language.mjs','method-cycle.mjs','method-search.mjs',
  'method-worker.mjs','method-runner.mjs','method-seeds.json','method-judge.mjs','method-shadows.mjs',
  'self-improve.mjs','critic.mjs','frontier.mjs','order.mjs','order-proof.mjs','order-review.mjs']
export function revision(){
  const h=createHash('sha256')
  for(const f of files)h.update(f+'\0').update(readFileSync(new URL(f,import.meta.url))).update('\0')
  return h.digest('hex')
}
const fileName=n=>'event-'+String(n).padStart(3,'0')+'.json'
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
function reduce(state,record){
  const {event}=record
  const compact=({method,proof})=>({id:method.id,proof})
  const {active,suspended,stop,denied}=state
  const plan=decide(OP.journal,{event,stop,denied,active:active.map(compact),
    suspended:suspended.map(({event,previousStop})=>({...compact(event),previousStop}))})
  const events=[...active,...suspended.map(r=>r.event),event]
  const select=indices=>indices.map(i=>events[i])
  // Hash the unmodified canonical JS records before applying any part of the
  // transition. suiteFor revalidates each digest, ancestor and occupied slot.
  for(const [expected,indices] of plan.checks){
    const library=select(indices).map(row=>row.method)
    assert.equal(expected,fingerprint(suiteFor(library)))
  }
  const live=select(plan.active)
  Object.assign(state,{active:live,library:live.map(e=>e.method),stop:plan.stop,denied:plan.denied,
    suspended:plan.suspended.map(([i,previousStop])=>({event:events[i],previousStop})),
    sequence:record.sequence,head:fingerprint(record)})
}
export function loadJournal(root,rev=revision()){
  const state={revision:rev,head:'initial',sequence:0,library:[],active:[],suspended:[],denied:[],stop:null}
  if(!directory(root,false))return state
  const names=readdirSync(root).filter(name=>name.startsWith('event-')).sort()
  assert.ok(names.length<=maxEvents)
  const readEpoch=journalReader(rev)
  let epoch=0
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
    const next=readEpoch(doc.body.revision)
    if(!kernel().journal_epoch(epoch,next))throw Error('version-mismatch')
    epoch=next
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
