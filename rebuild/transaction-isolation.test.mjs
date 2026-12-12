import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RebuildEngine } from './engine.mjs'
import { MemoryStore, ROLLBACK } from './memory.mjs'

const prompt = '归档 JSON 配置时保留原始字段顺序'
const edit = doc => {
  doc.entries[0].instruction = prompt + ' 并记录撤回的改动'
  doc.entries[0].importedFrom.batch = 'withdrawn'
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'mse-failed-transaction-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const engine = new RebuildEngine({ stateRoot: root })
  assert.equal(engine.recordCorrection({ text: prompt, sessionId: 'rollback', turnId: '1' }).ok, true)
  const store = engine.store
  store.transaction(doc => {
    doc.entries[0].importedFrom = { sourceDigest: 'a'.repeat(64), batch: 'original' }
  })
  const observer = new MemoryStore({ stateRoot: root })
  const held = observer.read()
  const expected = structuredClone(held.entries)
  const manifest = readFileSync(store.path)
  return { store, observer, expected, unchanged() {
    assert.deepEqual(readFileSync(store.path), manifest)
    assert.deepEqual(held.entries, expected, 'already-read rows keep the committed values')
    assert.deepEqual(observer.read().entries, expected, 'a new full read keeps the committed values')
  } }
}

test('a full format-6 transaction cannot leak a thrown, rejected or explicitly rolled-back edit', t => {
  const { store, observer, expected, unchanged } = fixture(t)
  for (const method of ['transaction', 'transactionWithoutRequests']) {
    assert.throws(() => store[method](doc => {
      edit(doc)
      assert.deepEqual(observer.read().entries, expected, 'even a read inside the callback sees committed data')
      throw new Error('abort requested')
    }), /abort requested/u)
    unchanged()
    assert.deepEqual(store[method](doc => { edit(doc); return ROLLBACK }), { ok: false, rolledBack: true })
    unchanged()
    assert.throws(() => store[method](doc => {
      edit(doc)
      doc.controls.userPaused = 'invalid'
    }), { code: 'invalid_memory' })
    unchanged()
  }
  store.transaction(doc => { doc.entries[0].instruction = prompt + ' 确认提交' })
  assert.equal(observer.read().entries[0].instruction, prompt + ' 确认提交')
})

test('an async mutator rejected by the store cannot leak later edits', async t => {
  const { store, unchanged } = fixture(t)
  const { promise, resolve } = Promise.withResolvers()
  let finished
  assert.throws(() => store.transaction(doc => {
    edit(doc)
    finished = promise.then(() => { doc.entries[0].importedFrom.batch = 'later' })
    return finished
  }), { code: 'transaction_async' })
  unchanged()
  resolve()
  await finished
  unchanged()
})

test('a failed manifest replacement keeps the old values, including with a warm cache', t => {
  const { store, unchanged } = fixture(t)
  const rename = fs.renameSync
  try {
    fs.renameSync = (from, to) => {
      if (to === store.path) throw Object.assign(new Error('test I/O error'), { code: 'EIO' })
      return rename(from, to)
    }
    syncBuiltinESMExports()
    assert.throws(() => store.transaction(edit), { code: 'EIO' })
  } finally {
    fs.renameSync = rename
    syncBuiltinESMExports()
  }
  unchanged()
  assert.equal(store.lastCommitDurability, 'not_committed')
})

test('the indexed recall transaction still provides isolated rows on rollback', t => {
  const { store, unchanged, expected } = fixture(t)
  assert.deepEqual(store.transactionRecall(prompt, doc => {
    assert.equal(doc.entries.length, 1)
    edit(doc)
    return ROLLBACK
  }), { ok: false, rolledBack: true })
  assert.deepEqual(store.readRecallView(prompt).entries, expected)
  unchanged()
})

test('aborted writes to nested problem evidence cannot change another reader', t => {
  const { store } = fixture(t)
  const engine = new RebuildEngine({ stateRoot: store.stateRoot })
  const failure = engine.observeToolFailure({ sessionId: 'rollback', turnId: '2', projectKey: '/repo',
    callId: 'synthetic-failure', toolName: 'node', failureCode: 'tool_nonzero_exit', exitCode: 1,
    stderr: 'SyntaxError while parsing synthetic JSON configuration' })
  assert.ok(failure)
  const held = store.read().problemLoop
  assert.ok(held.problems.length > 0)
  const before = structuredClone(held)
  assert.deepEqual(store.transaction(doc => {
    doc.problemLoop.problems[0].capsules.push({ withdrawn: true })
    return ROLLBACK
  }), { ok: false, rolledBack: true })
  assert.deepEqual(held, before)
  assert.deepEqual(store.read().problemLoop, before)
})

test('reading format 6 detaches nested entries and controls from the store and other readers', t => {
  const { store, observer, expected, unchanged } = fixture(t)
  const accessors = [
    value => value.read(),
    value => value.readLight(),
    value => value.readSnapshot().doc,
    value => value.readRecallView(prompt),
  ]
  for (const access of accessors) {
    const separate = access(observer)
    const editable = access(store)
    edit(editable)
    editable.controls.userPaused = true
    assert.deepEqual(separate.entries, expected)
    assert.deepEqual(access(observer).entries, expected)
    assert.equal(access(observer).controls.userPaused, false)
    unchanged()
  }
})

test('warm reads reuse verified collection pages and reject an altered disk object', t => {
  const { store, observer, expected } = fixture(t)
  const reference = JSON.parse(readFileSync(store.path)).entryRoots.find(Boolean)
  assert.ok(reference)
  const page = join(store.stateRoot, `.memory-v1-object-${reference}.json`)
  const original = readFileSync(page)
  const stringify = JSON.stringify
  let serializations = 0
  JSON.stringify = (value, ...args) => {
    if (value?.kind === 'collection-leaf') serializations++
    return stringify(value, ...args)
  }
  try {
    assert.deepEqual(store.read().entries, expected)
    serializations = 0
    assert.deepEqual(observer.read().entries, expected)
    assert.equal(serializations, 0, 'an unchanged verified page does not need another size check')
  } finally {
    JSON.stringify = stringify
  }
  const replacement = join(store.stateRoot, 'replacement.json')
  const changed = JSON.parse(original)
  changed.rows[0][2].instruction = 'altered immutable object'
  writeFileSync(replacement, stringify(changed), { mode: 0o600 })
  renameSync(replacement, page)
  assert.throws(() => observer.read(), { code: 'invalid_memory' })
  writeFileSync(replacement, original, { mode: 0o600 })
  renameSync(replacement, page)
  assert.deepEqual(observer.read().entries, expected)
})

test('existing deeply nested import metadata is readable and detached', t => {
  const { store, observer } = fixture(t)
  const depth = 3_200
  const metadata = JSON.parse('{"child":'.repeat(depth) + '{"marker":-0}' + '}'.repeat(depth))
  store.transaction(doc => { doc.entries[0].importedFrom.history = metadata })
  const leaf = () => {
    let value = observer.read().entries[0].importedFrom.history
    for (let level = 0; level < depth; level += 1) value = value.child
    return value
  }
  const raw = readFileSync(store.path)
  assert.equal(leaf().marker, 0)
  leaf().marker = 1
  assert.equal(leaf().marker, 0)
  assert.deepEqual(readFileSync(store.path), raw)
})

test('pause, schedule and digest projections validate entries and keep their detached inputs', t => {
  const { store } = fixture(t)
  const [imported] = store.read().entries
  const id = 'mem_' + 'e'.repeat(24)
  store.transaction(doc => {
    doc.controls.userPaused = true
    doc.entries.push({ ...doc.entries[0], id, importedFrom: null })
  })
  const doc = store.readLight()
  const digest = store.readDigestInputs()
  assert.doesNotThrow(() => store.assertReadable())
  assert.equal(store.readPaused(), true)
  assert.equal(digest.paused, true)
  assert.deepEqual(digest.entries.map(row => row.id), [id])
  assert.deepEqual(digest.turnFacts, doc.turnFacts)
  assert.deepEqual(digest.digest, doc.digest)
  digest.digest.backlog.push('2026-12-09')
  assert.deepEqual(store.readDigestInputs().digest, doc.digest)
  const schedule = store.readScheduleInputs()
  assert.deepEqual(schedule.routes, doc.routes)
  assert.deepEqual(schedule.corrections, doc.corrections)
  schedule.backlog.push('2026-12-09')
  assert.deepEqual(store.readScheduleInputs().backlog, doc.digest.backlog)
  const reference = JSON.parse(readFileSync(store.path)).entryRoots.find(ref => ref !== null
    && JSON.parse(readFileSync(join(store.stateRoot, `.memory-v1-object-${ref}.json`)))
      .rows.some(([key]) => key === imported.id))
  writeFileSync(join(store.stateRoot, `.memory-v1-object-${reference}.json`), '{}')
  for (const read of [() => store.readPaused(), () => store.readDigestInputs(),
    () => store.readScheduleInputs(), () => store.assertReadable()]) {
    assert.throws(read, { code: 'invalid_memory' })
  }
})
