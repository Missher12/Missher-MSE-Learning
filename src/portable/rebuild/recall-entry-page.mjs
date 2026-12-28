/** Read a validated V6 entry leaf without materializing rows the prompt does not need. */
import { readFileSync } from 'node:fs'
import { hash as digest } from 'node:crypto'

export const recallPageBytes = Symbol('recallPageBytes')
const MIN_WASM_PAGE_BYTES = 8 * 1024
// A large sparse traversal already uses the Rust parser. Compact low-density
// leaves fit the same lossless frame as their neighbours. Use ordinary JS for
// small branch pages and do not start a second module for a small library.
const MIN_SPARSE_BYTES = 2 * 1024
const MAX_WASM_PAGE_BYTES = 256 * 1024
const MAX_ROWS = 256
const ROW_WORDS = 5
const ENTRY_ID_BYTES = 28
const parsePage = bytes => JSON.parse(bytes.toString('utf8'))
const ordinary={}
const applied = Symbol('applied')

function loadReader(state) {
  if (state.reader !== undefined) return state.reader
  try {
    const module = new WebAssembly.Module(readFileSync(new URL('./recall-entry-page.wasm', import.meta.url)))
    state.reader = new WebAssembly.Instance(module).exports
  } catch {
    state.reader = null
  }
  return state.reader
}

// A storage reader has its own layout table. Only the authenticated object
// path supplies digests. Public standalone decoding cannot populate it.
const ownedLeaves = new WeakMap()
export function createIndexedReader({compactOnIdle=false}={}){
  const state={}
  const read=(bytes,hash,selection,stat)=>{
    const page=decode(bytes,state,hash,selection,stat)
    if(compactOnIdle && !selection && page?.[recallPageBytes]===bytes)ownedLeaves.set(page,state)
    return page
  }
  // A synchronous, private leaf read may target the WASM input itself.
  // No view of this buffer may escape to the object cache, or survive
  // the next invocation of this reader. The extra growth byte for an
  // exactly full leaf is provided by the normal file-reader fallback.
  read.scratch=()=>{
    const wasm=loadReader(state)
    if (wasm) return Buffer.from(wasm.memory.buffer,wasm.input_ptr(),MAX_WASM_PAGE_BYTES)
    return Buffer.alloc(MAX_WASM_PAGE_BYTES+1)
  }
  read.sector=(hash, selection, stat, scratch, fetch)=>{
    const wasm=state.reader
    if (!wasm?.plan_sector || scratch.buffer !== wasm.memory.buffer || scratch.byteOffset !== wasm.input_ptr()
      || !selection.length || selection.length > 3 || !selection.every(validKey)) return
    const size=Number(stat.size), width=wasm.sector_bytes()
    if (size <= width || size > MAX_WASM_PAGE_BYTES) return
    const query=Buffer.from(wasm.memory.buffer,wasm.sparse_ptr(),32+3*ENTRY_ID_BYTES)
    if (query.write(hash,0,32,'hex')!==32) return
    let offset=32
    for(const key of selection) offset+=query.write(key,offset,ENTRY_ID_BYTES,'ascii')
    const plan=wasm.plan_sector(size,selection.length,stat.dev,stat.ino,stat.mtimeNs,stat.ctimeNs)
    if (plan<0) return
    const start=(plan>>8)*width, count=plan&255
    const length=Math.min(size-start,width*count)
    const bytes=fetch(start,length)
    if (bytes.buffer!==scratch.buffer || bytes.byteOffset!==scratch.byteOffset || bytes.length!==length)
      throw Error('invalid_block')
    const expected=Buffer.from(wasm.memory.buffer,wasm.sector_ptr(),32*count)
    for(let i=0;i<count;i++){
      const part=bytes.subarray(i*width,(i+1)*width)
      if(!digest('sha256',part,'buffer').equals(expected.subarray(32*i,32*i+32)))throw Error('invalid_block')
    }
    if (wasm.scan_sector(bytes.length,selection.length)!==selection.length) return
    const output=new Uint32Array(wasm.memory.buffer,wasm.output_ptr(),1+ROW_WORDS*selection.length)
    return {kind:'collection-leaf',depth:output[0],rows:output.slice(1),
      [recallPageBytes]:bytes,[applied]:selection}
  }
  return read
}
// Internal private pages only. Compare every byte before exchanging the
// raw buffer. A miss leaves the original page and its identity untouched.
export function compactIndexedLeaf(page){
  const wasm=ownedLeaves.get(page)?.reader
  const raw=page[recallPageBytes]
  if(!wasm?.fold_leaf||!raw||raw.length>MAX_WASM_PAGE_BYTES)return null
  const input=Buffer.from(wasm.memory.buffer,wasm.input_ptr(),raw.length)
  const packed=Buffer.from(wasm.memory.buffer,wasm.cold_ptr(),raw.length>>>1)
  try{
    input.set(raw)
    const n=wasm.fold_leaf(raw.length)
    if(n<=0||n>packed.length||wasm.unfold_leaf(n,raw.length)!==raw.length||!input.equals(raw))return null
    const owned=Buffer.alloc(n)
    owned.set(packed.subarray(0,n))
    return owned
  }finally{
    input.fill(0)
    packed.fill(0)
  }
}

// Only the index visitor borrows the result, after the store authenticated
// the original file identity. The result must never enter the page cache.
export function expandIndexedLeaf(page,packed,size){
  const wasm=ownedLeaves.get(page)?.reader
  if(!wasm?.unfold_leaf||size>MAX_WASM_PAGE_BYTES||packed.length>(size>>>1))return null
  const scratch=Buffer.from(wasm.memory.buffer,wasm.cold_ptr(),packed.length)
  try{
    scratch.set(packed)
    if(wasm.unfold_leaf(packed.length,size)!==size)return null
    return {...page,[recallPageBytes]:Buffer.from(wasm.memory.buffer,wasm.input_ptr(),size)}
  }finally{scratch.fill(0)}
}
export function decodeRecallEntryPage(bytes){return decode(bytes,ordinary)}
const validKey=k=>typeof k==='string'&&/^mem_[0-9a-f]{24}$/u.test(k)
function decode(bytes,state,hash,selection,stat) {
  if (bytes.length < (selection ? MIN_SPARSE_BYTES : MIN_WASM_PAGE_BYTES) || bytes.length > MAX_WASM_PAGE_BYTES) return parsePage(bytes)
  const wasm = loadReader(state)
  if (wasm !== null) {
    const length=bytes.length
    const direct=bytes.buffer===wasm.memory.buffer && bytes.byteOffset===wasm.input_ptr()
    // Allocation of a layout may grow memory. The old JS view then
    // detaches, while the verified input stays at its original offset.
    const refresh=()=>direct && bytes.buffer!==wasm.memory.buffer
      ? Buffer.from(wasm.memory.buffer,wasm.input_ptr(),length) : bytes
    try {
      if (!direct) new Uint8Array(wasm.memory.buffer, wasm.input_ptr(), length).set(bytes)
      let count, matched
      if(selection?.length>0&&selection.length<=3&&selection.every(validKey)&&typeof wasm.scan_verified==='function'){
        const request=Buffer.from(wasm.memory.buffer,wasm.sparse_ptr(),32+3*ENTRY_ID_BYTES)
        if(request.write(hash,0,32,'hex')!==32)throw Error('mse_page_identity')
        let start=32
        for(const k of selection)start+=request.write(k,start,ENTRY_ID_BYTES,'ascii')
        const n=wasm.scan_verified(bytes.length,selection.length)
        if (n >= 0 && stat && direct && wasm.needs_sectors?.(length,stat.dev,stat.ino,stat.mtimeNs,stat.ctimeNs)) {
          const page=refresh(), width=wasm.sector_bytes()
          const blocks=Buffer.from(wasm.memory.buffer,wasm.sector_ptr(),Math.ceil(length/width)*32)
          for (let p=0,i=0;p<length;p+=width,i+=32)
            blocks.set(digest('sha256',page.subarray(p,p+width),'buffer'),i)
          wasm.seal_sectors(length,stat.dev,stat.ino,stat.mtimeNs,stat.ctimeNs)
        }
        count=n<0?-1:n&255
        matched=selection
      }else count=wasm.scan_page(bytes.length)
      bytes=refresh()
      if (count >= 0 && count <= MAX_ROWS) {
        const output = new Uint32Array(wasm.memory.buffer, wasm.output_ptr(), 1 + count * ROW_WORDS)
        // Each scan overwrites WASM's scratch space. Copy only the packed offsets and sequences.
        const result={kind:'collection-leaf',depth:output[0],rows:output.slice(1),[recallPageBytes]:bytes}
        if(matched)result[applied]=matched
        return result
      }
    } catch {
      bytes=refresh()
      state.reader = null
    }
  }
  return parsePage(bytes)
}

export function* readIndexedEntryRows(page, wanted, capture = false) {
  const bytes = page[recallPageBytes]
  const index = page.rows
  // Rust validates strictly increasing, fixed-width ASCII keys. Sparse hits can
  // follow those offsets without decoding every other id in the page.
  if (wanted.size * 16 * ROW_WORDS <= index.length) {
    for (const key of [...wanted].filter(k => typeof k === 'string').sort()) {
      let lo = 0
      let hi = index.length / ROW_WORDS
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        const row = mid * ROW_WORDS
        const offset = index[row]
        const found = bytes.toString('ascii', offset, offset + ENTRY_ID_BYTES)
        if (found === key) {
          yield decodeRow(bytes, index, row, key, capture)
          break
        }
        if (found < key) lo = mid + 1
        else hi = mid
      }
    }
    return
  }
  for (let row = 0; row < index.length; row += ROW_WORDS) {
    const offset = index[row]
    const key = bytes.toString('ascii', offset, offset + ENTRY_ID_BYTES)
    if (wanted.has(key)) yield decodeRow(bytes, index, row, key, capture)
  }
}

function decodeRow(bytes, index, row, key, capture) {
  const start = index[row + 1]
  const end = start + index[row + 2]
  const sequence = index[row + 3] + index[row + 4] * 0x100000000
  const raw = bytes.toString('utf8', start, end)
  const value = JSON.parse(raw)
  return capture ? [key, sequence, value, raw] : [key, sequence, value]
}

// Consume the exact authenticated bytes before the next page overwrites
// scratch. A private selection is valid for one call only. Ordinary cached
// indexes can be used for any subset, including a different query.
export function visitIndexedRows(page, wanted, receive) {
  const index = page.rows
  const bytes = page[recallPageBytes]
  const subset = page[applied] === wanted
  if (!subset && wanted.length * 16 * ROW_WORDS <= index.length) {
    for (const id of wanted) {
      if (typeof id !== 'string') continue
      let lo = 0, hi = index.length / ROW_WORDS
      while (lo < hi) {
        const mid = (lo + hi) >>> 1, i = mid * ROW_WORDS
        const key = bytes.toString('ascii', index[i], index[i]+ENTRY_ID_BYTES)
        if (key === id) {
          receive(id,index[i+3]+index[i+4]*0x100000000,page.depth,bytes,index[i+1],index[i+2])
          break
        }
        if (key < id) lo=mid+1
        else hi=mid
      }
    }
    return
  }
  const keys = subset ? null : new Set(wanted)
  for (let i = 0; i < index.length; i += ROW_WORDS) {
    const id = bytes.toString('ascii', index[i], index[i] + ENTRY_ID_BYTES)
    if (subset || keys.has(id)) {
      receive(id, index[i+3]+index[i+4]*0x100000000, page.depth, bytes, index[i+1], index[i+2])
    }
  }
}
