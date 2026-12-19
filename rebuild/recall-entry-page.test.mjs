import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { RebuildEngine } from './engine.mjs'
import { readV6RecallCandidates } from './storage-v6.mjs'
import { V5_OBJECT_PREFIX } from './storage-v5.mjs'
import { decodeRecallEntryPage, readIndexedEntryRows, recallPageBytes } from './recall-entry-page.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
const fixtureId = i => 'mem_' + hash('rust-recall-page-' + i).slice(0, 24)
const query = 'zebraword33 narwhalgroup14'

test('V6 recall uses the packaged Rust page reader and preserves entry order and isolation', t => {
  const wasm = new URL('./recall-entry-page.wasm', import.meta.url)
  if (!existsSync(wasm) && process.env.MSE_TEST_REQUIRE_WASM !== '1') {
    t.skip('build the Rust page reader with node scripts/build-recall-wasm.mjs')
    return
  }

  const NativeInstance = WebAssembly.Instance
  const successfulReads = []
  WebAssembly.Instance = class extends NativeInstance {
    constructor(module, imports) {
      super(module, imports)
      const exports = super.exports
      if (typeof exports.scan_page !== 'function') return
      Object.defineProperty(this, 'exports', { value: {
        ...exports,
        scan_page(size) {
          const rows = exports.scan_page(size)
          if (rows >= 0) successfulReads.push(rows)
          return rows
        },
      } })
    }
  }
  t.after(() => { WebAssembly.Instance = NativeInstance })

  const root = mkdtempSync(join(tmpdir(), 'mse-rust-recall-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const engine = new RebuildEngine({ stateRoot: root })
  engine.recordCorrection({ text: '以后保留导出数据的原始字段顺序。', sessionId: 'seed', turnId: '1' })
  const ids = []
  for (let i = 0; ids.length < 16; i += 1) {
    const id = fixtureId(i)
    if (hash(id).startsWith('00')) ids.unshift(id)
  }
  engine.store.transaction(doc => {
    const seed = doc.entries[0]
    doc.entries = ids.map((id, i) => ({ ...seed, id, applicability: query,
      instruction: '原样保留校验规则中的字段和值 ' + 'é石π😀'.repeat(27) + ' ' + i }))
    return true
  })

  const manifest = JSON.parse(readFileSync(engine.store.path))
  const candidates = () => readV6RecallCandidates(root, manifest, query)
  const ref = manifest.entryRoots[Number.parseInt(hash(ids[0]).slice(0, 2), 16)]
  assert.deepEqual(candidates().map(row => row.id), ids)
  assert.ok(successfulReads.length > 0, 'the normal V6 reader must complete a native Wasm scan')
  const original = candidates()[0].instruction
  const owned = candidates()
  owned[0].instruction = 'change only this result'
  assert.equal(candidates()[0].instruction, original, 'recall copies must not mutate a cached page')

  const path = join(root, V5_OBJECT_PREFIX + ref + '.json')
  const bytes = readFileSync(path)
  const indexed = decodeRecallEntryPage(bytes)
  const second = JSON.parse(bytes)
  for (const row of second.rows) row[2].instruction = '上次输出被下一页覆盖 ' + row[2].instruction
  const anotherPage = decodeRecallEntryPage(Buffer.from(JSON.stringify(second)))
  assert.ok(anotherPage[recallPageBytes])
  assert.ok(indexed.rows instanceof Uint32Array)
  assert.deepEqual([...readIndexedEntryRows(indexed, new Set(ids))], JSON.parse(bytes).rows)

  // The host must recheck the actual file even after a successful Wasm decode.
  writeFileSync(path, '{}')
  assert.throws(candidates, error => error.code === 'invalid_memory')
  assert.throws(() => engine.store.read(), error => error.code === 'invalid_memory')
})

test('the leaf codec leaves legacy number encodings to JS and rejects damaged JSON', () => {
  const page = { kind: 'collection-leaf', depth: 2, rows: [
    [fixtureId(0), 1, { createdAt: 1.5, instruction: '\u0000' + 'é'.repeat(6000) }],
  ] }
  const encoded = JSON.stringify(page)
  const legacy = Buffer.from(encoded.replace('"createdAt":1.5', '"createdAt":15e-1'))
  assert.deepEqual(decodeRecallEntryPage(legacy), page)
  assert.equal(decodeRecallEntryPage(legacy)[recallPageBytes], undefined)

  const damaged = Buffer.from(encoded.replace('"createdAt":1.5', '"createdAt":1')
    .replace('\\u0000', '\\u0zz0'))
  assert.throws(() => decodeRecallEntryPage(damaged), SyntaxError)
})

test('sparse Rust leaf lookups preserve key order, missing keys and 53-bit sequences at the cutoff', () => {
  for (const count of [31, 32, 33, 255, 256]) {
    const ids = Array.from({ length: count }, (_, i) => fixtureId(i)).sort()
    const page = { kind: 'collection-leaf', depth: 2, rows: ids.map((id, i) =>
      [id, 2 ** 32 + i, { instruction: '原样保留🙂'.repeat(22), i }]) }
    const bytes = Buffer.from(JSON.stringify(page))
    const decoded = decodeRecallEntryPage(bytes)
    if (!decoded[recallPageBytes] && process.env.MSE_TEST_REQUIRE_WASM !== '1') continue
    assert.ok(decoded[recallPageBytes])
    for (const size of [0, 1, 2, 3, 15, 16, 17]) {
      const wanted = new Set([ids.at(-1), ids[0], fixtureId(12345), ...ids.slice(1, 16)].slice(0, size))
      assert.deepEqual([...readIndexedEntryRows(decoded, wanted)], page.rows.filter(([key]) => wanted.has(key)))
    }
    for (const key of ['mem_' + '0'.repeat(24), 'mem_' + 'f'.repeat(24), '', fixtureId(31000)]) {
      assert.deepEqual([...readIndexedEntryRows(decoded, new Set([key]))], [])
    }
  }
})
