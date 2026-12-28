import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore, ROLLBACK } from './memory.mjs'
import { RebuildEngine } from './engine.mjs'
import { V5_OBJECT_PREFIX } from './storage-v5.mjs'
import { queryRecallFeatures, recallFeatureShard } from './recall-index.mjs'

test('reusable recall must reject replaced pages and never expose an aborted draft', t => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'mse-frame-'))
  t.after(() => rmSync(stateRoot, {recursive:true, force:true}))
  const engine = new RebuildEngine({stateRoot})
  const prompt = 'turbine glacier'
  const other = 'ceramic pigment'
  assert.ok(engine.recordCorrection({ text: '归档配置时保留原始字段顺序', sessionId: 'frame', turnId: 'a' }).ok)
  const store = engine.store
  store.transaction(doc => Object.assign(doc.entries[0], {instruction:prompt, applicability:'', exclusions:''}))
  const reader = new MemoryStore({stateRoot})
  const view = () => reader.readRecallView(prompt).entries
  const snapshot = view()
  assert.equal(snapshot.length, 1)
  snapshot[0].instruction = 'poison'
  assert.equal(view()[0].instruction, prompt)
  assert.equal(view()[0].instruction, prompt)
  const manifest = JSON.parse(readFileSync(store.path))
  const selected = [...queryRecallFeatures(prompt)].map(recallFeatureShard)
    .map(i => manifest.recallRoots[i]).find(Boolean)
  for (const ref of [selected, manifest.entryRoots.find(Boolean)]) {
    assert.ok(ref)
    const page = join(stateRoot, V5_OBJECT_PREFIX + ref + '.json')
    const before = readFileSync(page)
    const replacement = page + '.incomplete'
    writeFileSync(replacement, Buffer.alloc(before.length, 32))
    renameSync(page, page + '.saved')
    try {
      assert.throws(view, { code:'invalid_memory' })
      renameSync(replacement, page)
      assert.throws(view, { code:'invalid_memory' })
    } finally { renameSync(page + '.saved', page) }
    assert.equal(view()[0].instruction, prompt)
    assert.equal(view()[0].instruction, prompt)
  }
  for (const writer of [reader, store]) {
    writer.transaction(doc => { doc.entries[0].instruction = other; return ROLLBACK })
    assert.equal(view()[0].instruction, prompt)
    assert.throws(() => writer.transaction(doc => { doc.entries[0].instruction = other; throw Error('aborted') }), /aborted/)
    assert.equal(view()[0].instruction, prompt)
  }
  store.transaction(doc => { doc.entries[0].instruction = other })
  assert.deepEqual(view(), [])
  assert.equal(reader.readRecallView(other).entries[0].instruction, other)
  assert.equal(reader.readRecallView(prompt, [snapshot[0].id]).entries[0].instruction, other)
  assert.deepEqual(view(), [])
})
