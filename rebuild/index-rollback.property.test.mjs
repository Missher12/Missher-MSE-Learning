import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs, { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { RebuildEngine } from './engine.mjs'
import { MemoryStore, ROLLBACK } from './memory.mjs'

const initial = '归档 JSON 配置时保留原始字段顺序'
const topics = ['turbine glacier', 'ceramic pigment', 'marigold trellis']
const nextId = 'mem_' + createHash('sha256').update('synthetic-addition').digest('hex').slice(0, 24)

function snapshots(store, a, b) {
  return {
    manifest: readFileSync(store.path),
    entries: structuredClone(store.read().entries),
    a: store.readRecallView(a).entries.map(row => row.id),
    b: store.readRecallView(b).entries.map(row => row.id),
  }
}

for (let index = 0; index < topics.length; index++) {
  const oldTopic = topics[index]
  const newTopic = topics[(index + 1) % topics.length]
  for (const action of ['change', 'add', 'remove']) {
    for (const halt of ['rollback', 'decline', 'rename']) {
      test(`format-6 index keeps committed postings when ${action} stops at ${halt} with ${oldTopic}`, () => {
        const root = mkdtempSync(join(tmpdir(), 'mse-index-property-'))
        try {
          const engine = new RebuildEngine({ stateRoot: root })
          assert.equal(engine.recordCorrection({ text: initial, sessionId: 'index-property', turnId: '1' }).ok, true)
          const writer = engine.store
          const reader = new MemoryStore({ stateRoot: root })
          writer.transaction(doc => {
            Object.assign(doc.entries[0], { instruction: oldTopic, applicability: '', exclusions: '' })
          })
          const saved = snapshots(reader, oldTopic, newTopic)
          const oldId = saved.entries[0].id
          assert.deepEqual(saved.a, [oldId])
          assert.deepEqual(saved.b, [])
          const filesBefore = new Set(readdirSync(root))
          const change = doc => {
            if (action === 'change') doc.entries[0].instruction = newTopic
            if (action === 'add') doc.entries.push({ ...doc.entries[0], id: nextId, instruction: newTopic })
            if (action === 'remove') doc.entries.splice(0, 1)
          }
          if (halt === 'rollback') {
            assert.deepEqual(writer.transaction(doc => {
              change(doc)
              return ROLLBACK
            }), { ok: false, rolledBack: true })
          }
          if (halt === 'decline') {
            assert.throws(() => writer.transaction(doc => {
              change(doc)
              doc.controls.userPaused = 'synthetic invalid value'
            }), { code: 'invalid_memory' })
          }
          if (halt === 'rename') {
            const rename = fs.renameSync
            try {
              fs.renameSync = (from, to) => {
                if (to === writer.path) throw Object.assign(new Error('synthetic manifest rename'), { code: 'EIO' })
                return rename(from, to)
              }
              syncBuiltinESMExports()
              assert.throws(() => writer.transaction(change), { code: 'EIO' })
            } finally {
              fs.renameSync = rename
              syncBuiltinESMExports()
            }
          }
          assert.deepEqual(snapshots(reader, oldTopic, newTopic), saved)
          const stagedUnreferencedObjects = readdirSync(root)
            .filter(name => name.startsWith('.memory-v1-object-') && !filesBefore.has(name)).length
          if (halt === 'rename' && action !== 'remove') {
            assert.ok(stagedUnreferencedObjects > 0, 'entry and posting pages were staged')
          }
          writer.transaction(change)
          const committed = snapshots(reader, oldTopic, newTopic)
          assert.notDeepEqual(committed.manifest, saved.manifest)
          assert.deepEqual(committed.a, action === 'add' ? [oldId] : [])
          assert.deepEqual(committed.b, action === 'add' ? [nextId] : action === 'change' ? [oldId] : [])
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      })
    }
  }
}
