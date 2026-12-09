import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RebuildEngine } from './engine.mjs'
import { MemoryStore } from './memory.mjs'

test('lost or damaged manifests cannot initialize an existing v6 library', t => {
  const parent = mkdtempSync(join(tmpdir(), 'mse-v6-missing-'))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  for (const [index, contents] of [null, '{', '{}', '{"format":6,"storageSchema":"mse-growth-store-v1"}'].entries()) {
    const root = join(parent, 'fixture-' + index)
    const engine = new RebuildEngine({ stateRoot: root })
    assert.equal(engine.recordCorrection({ text: '索引清理时保留人工配置记录',
      sessionId: 'manifest-check', turnId: '1' }).ok, true)
    const manifest = engine.store.path
    const original = readFileSync(manifest)
    if (contents === null) unlinkSync(manifest)
    else writeFileSync(manifest, contents)
    const pathContents = () => contents === null ? existsSync(manifest) : readFileSync(manifest, 'utf8')
    const reopen = new MemoryStore({ stateRoot: root })
    const code = contents === null ? 'state_unavailable' : 'invalid_memory'
    assert.throws(() => reopen.read(), { code })
    let called = false
    assert.throws(() => reopen.transaction(() => { called = true }), { code })
    assert.equal(called, false)
    assert.equal(pathContents(), contents ?? false)
    writeFileSync(manifest, original)
    assert.equal(reopen.read().entries.length, 1)
  }
})

