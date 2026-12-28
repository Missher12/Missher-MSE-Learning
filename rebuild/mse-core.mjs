/** Instance-local ABI for pure Rust policies. Buffers are copied out before any
 * caller can re-enter the engine, including from a validation callback. */
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { kernelHash, laboratoryHash, serviceHash } from './kernel-hash.mjs'

let instance
let foregroundModule
let simulator
let service
function loadKernel(name,expected) {
  const bytes=readFileSync(new URL(name,import.meta.url))
  if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('mse_kernel_digest')
  const module=new WebAssembly.Module(bytes)
  if(WebAssembly.Module.imports(module).length)throw Error('mse_kernel_import')
  const api=new WebAssembly.Instance(module).exports
  if(api.mse_abi()!==1)throw Error('mse_kernel_abi')
  if (name === './mse-core.wasm') foregroundModule = module
  return api
}
export function kernel() { return instance??=loadKernel('./mse-core.wasm',kernelHash) }
function researchKernel(){return simulator??=loadKernel('./mse-laboratory.wasm',laboratoryHash)}
function evidenceKernel(){return service??=loadKernel('./mse-service.wasm',serviceHash)}
export const OP = Object.freeze({ plan: 1, rank: 2, postings: 3, collection: 4,
  forest: 5, coverage: 6, bindings: 7, slots: 8, review: 9, activity: 10, batch: 11, evidence: 12,
  replay: 13, select: 14, condition: 15, history: 16, problems: 17,
  grounded: 18, discovery: 19, fit: 20, recommend: 21, checkOrder: 22,
  allocate: 23, contrasts: 24, shortlist: 25, perturb: 26, dictionary: 27, normalize: 28, analyze: 29, tail: 30, cardinality: 31, parse: 32, relevance: 33, indexdiff: 34, edits: 35, primitives: 36, compile: 37, expand: 38, unquote: 39, question: 40, references: 41, intent: 42, command: 43, unique: 44, comma: 45, render: 46, warning: 47, priority: 48,
  partition: 49, edit: 50,
  oracle: 51, revise: 52,
  decide_signal: 53, legacy_patch: 54, infer_pairs: 55, select_pair: 56,
  window: 57,
  migration: 58,
  proof: 59, capsule: 60, lesson: 61,
  ledger: 62, active_events: 63,
  jobs: 64, example: 65,
  digestFlow: 66,
  laboratory: 67,
  studyRender: 68,
  evidenceJob: 69,
  lineage: 70,
  development: 71,
  correction: 72,
  schema: 73,
  tasks: 74,
  editions: 75,
  curriculum: 76,
  journal: 77,
  geometry: 78,
  budget: 79,
  forecast: 80,
  assessment: 81,
  detection: 82,
  materials: 83,
  audit: 84,
  closure: 85,
  manifest: 86,
  interlude: 87,
  native: 88,
  daybook: 89,
  catalog: 90, reorder: 91,
  proposalGuide: 92,
  conservation: 93,
  roster: 94,
  ballot: 95,
  briefing: 96,
  intake: 97,
  dialogue: 98,
  projection: 99,
  openingJob: 100,
  trace: 101, admission: 102, catalogueCheck: 103, packingOrder: 104, packLine: 105, journalHistory: 106 })
// Instances never share heaps or suspended task numbers. The foreground
// reader pays for neither experiment simulation nor settlement.
const services=new Set([OP.trace,OP.dialogue,OP.intake,OP.briefing,5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 51, 52, 53, 55, 56, 66, 69, 70, 71, 81, 82, 83, 84, 85, 86, 88, 89])
const studies=new Set([OP.conservation,OP.jobs,OP.example,OP.laboratory,OP.studyRender,OP.curriculum,
  OP.journal,OP.geometry,OP.budget,OP.forecast])
export function run(op, words) {
  let api=services.has(op)?evidenceKernel():studies.has(op)?researchKernel():kernel()
  // Reuse the verified code, never leave the full catalogue's temporary
  // sort buffer on the permanent foreground heap.
  if (op === OP.catalogueCheck) api = new WebAssembly.Instance(foregroundModule).exports
  const n = words.length
  if (n > 16777216) throw new RangeError('mse_kernel_capacity')
  const ptr = api.reserve_words(n)
  if (!ptr) throw new RangeError('mse_kernel_capacity')
  new Uint32Array(api.memory.buffer, ptr, n).set(words)
  const size = api.run_kernel(op, n)
  if (size < 0) throw Error('mse_kernel_input')
  const p = api.result_words()
  const view = new Uint32Array(api.memory.buffer, p, size)
  const result = view.slice()
  view.fill(0)
  return result
}
export function ordinal(map, id) {
  const old = map.get(id)
  if (old !== undefined) return old
  const next = map.size
  map.set(id, next)
  return next
}
export function orderedSlots(rows, isGuard) {
  const ids = run(OP.slots, rows.map(row => isGuard(row.entry) ? 2 : Number(row.appMatch === true)))
  const methods = [], guards = []
  for (const i of ids) (isGuard(rows[i].entry) ? guards : methods).push(rows[i])
  return { methods, guards }
}

// V8 strings may contain unpaired surrogates. A UTF-8 conversion would
// silently replace them and invalidate offsets reported by Intl.Segmenter.
export function textWords(value, offset = 0) {
  const out = new Uint32Array(value.length + offset)
  for (let i = 0; i < value.length; i++) out[i+offset] = value.charCodeAt(i)
  return out
}
export function asString(words) {
  let text = ''
  for (let i = 0; i < words.length; i += 4096) text += String.fromCharCode(...words.subarray(i, i+4096))
  return text
}

export function textFields(values, header = []) {
  const data = new Uint32Array(values.reduce((n,v) => n+1+v.length,header.length))
  data.set(header)
  let at=header.length
  for (const text of values) {
    data[at++]=text.length
    for(let i=0;i<text.length;i++) data[at++]=text.charCodeAt(i)
  }
  return data
}

// Partition leaf records by the requested width of their content hashes.
// Row indices and child order come from the Rust writer.
export function* partitionPage(kind, depth, rows, hashOf) {
  const width=kernel().route_width(kind)
  const words=new Uint32Array(2+rows.length)
  words[0]=kind
  words[1]=depth
  for(let i=0;i<rows.length;i++) words[i+2]=Number.parseInt(hashOf(rows[i]).slice(depth,depth+width),16)
  const plan=run(OP.partition,words)
  for(let i=1;i<plan.length;){
    const selector=plan[i++].toString(16).padStart(width,'0'), n=plan[i++]
    const group=Array.from(plan.subarray(i,i+n),j=>rows[j])
    i+=n
    yield [selector,plan[0],group]
  }
}


// Bounded records for control decisions, not an alternate storage format.
// The native number bits and UTF-16 units survive a round trip. Never run
// a toJSON hook, copy through a prototype setter, or lend a draft to Rust.
const number = new DataView(new ArrayBuffer(8))
const RECORD_LIMIT=16777216
const SCRATCH_WORDS=16384
// The buffer is checked out for the entire operation. A getter may re-enter
// record() or throw while the old value is only partially serialized.
let spare
function sendRecord(op,input) {
  let words=spare??new Uint32Array(512)
  spare=undefined
  let at=0, remaining=1<<20
  function fit(n) {
    const end=at+n
    if(end<=words.length)return
    if(end>RECORD_LIMIT)throw RangeError('mse_record_capacity')
    const bigger=new Uint32Array(Math.min(RECORD_LIMIT,Math.max(end,words.length*2)))
    bigger.set(words)
    words.fill(0,0,at)
    words=bigger
  }
  function text(s) {
    fit(s.length+1)
    words[at++]=s.length
    for(let i=0;i<s.length;i++)words[at++]=s.charCodeAt(i)
  }
  // At most 40 live values. A short stack preserves identity checks without
  // allocating a hash table for every crossing. Nested calls own their stacks.
  const ancestors=[]
  function visit(v,depth) {
    if (--remaining<0)throw RangeError('mse_record_capacity')
    if(at===words.length)fit(1)
    if(depth>=40){words[at++]=8;return}
    if(v===undefined)words[at++]=0
    else if(v===null)words[at++]=1
    else if(typeof v==='boolean')words[at++]=v?3:2
    else if(typeof v==='number'){
      if((v>>>0)===v&&!Object.is(v,-0)){
        fit(2);words[at++]=9;words[at++]=v
      }else{
        fit(3)
        number.setFloat64(0,v,true)
        words[at++]=4
        words[at++]=number.getUint32(0,true)
        words[at++]=number.getUint32(4,true)
      }
    }else if(typeof v==='string'){
      words[at++]=5;text(v)
    }else if(typeof v!=='object'||ancestors.includes(v)){
      words[at++]=8
    }else if(Array.isArray(v)){
      fit(2);words[at++]=6;words[at++]=v.length
      ancestors.push(v)
      for(let i=0;i<v.length;i++)visit(v[i],depth+1)
      ancestors.pop()
    }else if(Object.getPrototypeOf(v)===Object.prototype){
      const keys=Object.keys(v)
      fit(2);words[at++]=7;words[at++]=keys.length
      ancestors.push(v)
      for(const k of keys){text(k);visit(v[k],depth+1)}
      ancestors.pop()
    }else words[at++]=8
  }
  try{
    visit(input,0)
    return run(op,words.subarray(0,at))
  }finally{
    words.fill(0,0,at)
    if(words.length<=SCRATCH_WORDS&&(!spare||words.length>spare.length))spare=words
  }
}
function decodeRecord(words) {
  let at=0
  const text=()=>{
    const n=words[at++]
    at+=n
    if (at>words.length) throw Error('mse_record_text')
    return asString(words.subarray(at-n,at))
  }
  function value(){
    switch(words[at++]){
      case 0: return undefined
      case 1: return null
      case 2: return false
      case 3: return true
      case 4:
        number.setUint32(0,words[at++],true)
        number.setUint32(4,words[at++],true)
        return number.getFloat64(0,true)
      case 5: return text()
      case 6: {
        const count=words[at++],items=[]
        for(let i=0;i<count;i++) items.push(value())
        return items
      }
      case 7: {
        const count=words[at++],item={}
        for(let i=0;i<count;i++){
          const key=text()
          Object.defineProperty(item,key,{value:value(),enumerable:true,configurable:true,writable:true})
        }
        return item
      }
      default: throw Error('mse_record_tag')
    }
  }
  const result=value()
  if (at!==words.length) throw Error('mse_record_length')
  return result
}
export const measureInputs=input=>sendRecord(OP.geometry,input)
export function record(op, input) {
  return decodeRecord(sendRecord(op,input))
}

// The dispatcher borrows no caller memory over a callback. Cleanup also
// runs when the host operation throws or a reply cannot be encoded.
export function cooperate(kind,input,respond,channel=OP.jobs){
  let reply=record(channel,[0,kind,input])
  try {
    while(reply[0]){
      const result=respond(reply[1],reply[2])
      reply=record(channel,[1,reply[0],result])
    }
    return reply[2]
  }finally{if(reply[0])record(channel,[2,reply[0]])}
}
export const evidenceTask=(kind,input,respond)=>cooperate(kind,input,respond,
  kind===27||kind===28?OP.openingJob:OP.evidenceJob)

// The simulator owns its inputs. A supplied planner sees a detached copy,
// exactly once per measured sample. Progress and cancellation remain native.
export async function laboratory(kind,input,{guard,pause,run}){
  let reply=record(OP.jobs,[0,kind,input])
  try{
    while(reply[0]){
      const [,event,data]=reply
      let result
      switch(event){
        case 1: guard();break
        case 21: result=run(data);break
        case 22: await pause();break
        case 25: result=JSON.stringify(data);break
        default:throw Error('mse_unexpected_request')
      }
      reply=record(OP.jobs,[1,reply[0],result])
    }
    if(reply[2]?.error)throw Error(reply[2].error)
    return reply[2]
  }finally{if(reply[0])record(OP.jobs,[2,reply[0]])}
}
