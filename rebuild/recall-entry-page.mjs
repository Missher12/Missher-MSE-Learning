/** Read a validated V6 entry leaf without materializing rows the prompt does not need. */
import { readFileSync } from 'node:fs'

export const recallPageBytes = Symbol('recallPageBytes')
const MIN_WASM_PAGE_BYTES = 8 * 1024
const MAX_WASM_PAGE_BYTES = 256 * 1024
const MAX_ROWS = 256
const ROW_WORDS = 5
const ENTRY_ID_BYTES = 28
const parsePage = bytes => JSON.parse(bytes.toString('utf8'))
let reader

function loadReader() {
  if (reader !== undefined) return reader
  try {
    const module = new WebAssembly.Module(readFileSync(new URL('./recall-entry-page.wasm', import.meta.url)))
    reader = new WebAssembly.Instance(module).exports
  } catch {
    reader = null
  }
  return reader
}

export function decodeRecallEntryPage(bytes) {
  if (bytes.length < MIN_WASM_PAGE_BYTES || bytes.length > MAX_WASM_PAGE_BYTES) return parsePage(bytes)
  const wasm = loadReader()
  if (wasm !== null) {
    try {
      new Uint8Array(wasm.memory.buffer, wasm.input_ptr(), bytes.length).set(bytes)
      const count = wasm.scan_page(bytes.length)
      if (count >= 0 && count <= MAX_ROWS) {
        const output = new Uint32Array(wasm.memory.buffer, wasm.output_ptr(), 1 + count * ROW_WORDS)
        // Each scan overwrites WASM's scratch space. Copy only the packed offsets and sequences.
        return { kind: 'collection-leaf', depth: output[0], rows: output.slice(1), [recallPageBytes]: bytes }
      }
    } catch {
      reader = null
    }
  }
  return parsePage(bytes)
}

export function* readIndexedEntryRows(page, wanted) {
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
          yield decodeRow(bytes, index, row, key)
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
    if (wanted.has(key)) yield decodeRow(bytes, index, row, key)
  }
}

function decodeRow(bytes, index, row, key) {
  const start = index[row + 1]
  const end = start + index[row + 2]
  const sequence = index[row + 3] + index[row + 4] * 0x100000000
  return [key, sequence, JSON.parse(bytes.toString('utf8', start, end))]
}
