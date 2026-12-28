import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RebuildEngine } from './engine.mjs'
import { MemoryStore } from './memory.mjs'
import { writeV5Document } from './storage-v5.mjs'
import { rankForRecall, rankForRecallNormalized, selectRecall, selectRecallNormalized } from './recall.mjs'
import { buildRecallIndex, recallCandidates, updateRecallIndex, serializeRecallShard,
  parseRecallShard, entryRecallFeatures, recallFeatureShard } from './recall-index.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
function entry(index, topic, options = {}) {
  const id = `mem_${hash(`entry-${index}`).slice(0, 24)}`
  const type = options.type ?? (index % 4 === 0 ? 'rule' : 'lesson')
  return { id, type,
    status: options.status ?? (index % 13 === 0 ? 'retired' : 'pending'),
    instruction: options.instruction ?? `处理 ${topic} 时先检查 ${topic} 字段，再保留稳定结果`,
    applicability: options.applicability ?? `在 ${topic} 文件格式转换时`,
    exclusions: options.exclusions ?? '', visibility: options.scoped ? 'scoped' : 'global',
    originScope: options.scoped ? options.scope ?? hash('scope-a') : hash('global'),
    originEnvironment: options.scoped ? options.environment ?? hash('env-a') : hash('default'),
    lesson: type === 'lesson' ? { failurePattern: `${topic} 内容解析失败`,
      verification: { check: 'node --test', expected: '通过' } } : null, updatedAt: index + 1 }
}

const projection = rows => rows.map(({ entry: row, score, appMatch, precision }) =>
  ({ id: row.id, version: row.version ?? 1, score, appMatch, precision }))

test('indexed recall candidates preserve full scorer and selector results across scopes, formats, and rare terms', () => {
  const entries = Array.from({ length: 1_024 }, (_, index) => entry(index,
    ['JSON', 'CSV', 'YAML', '并发锁', '超稀有瓷青', 'SQLite迁移', '日期字段', '尾随逗号'][index % 8], {
      scoped: index % 5 === 0, scope: hash(index % 2 ? 'scope-a' : 'scope-b'),
      environment: hash(index % 2 ? 'env-a' : 'env-b'),
      exclusions: index % 29 === 0 ? '不适用于 JSON 配置转换' : '',
    }))
  const index = buildRecallIndex(entries)
  const cases = [
    { prompt: '解析 JSON 配置时处理尾随逗号字段', scope: hash('scope-a'), environment: hash('env-a') },
    { prompt: '转换 CSV 日期字段并保留排序', scope: hash('scope-b'), environment: hash('env-b') },
    { prompt: '并发锁处理 SQLite迁移，遇到超稀有瓷青字段时如何恢复', scope: hash('scope-a'), environment: hash('env-a') },
    { prompt: '不要用于 YAML 配置转换', scope: hash('scope-a'), environment: hash('env-a') },
  ]
  for (const options of cases) {
    const expected = rankForRecall(entries, options)
    const ids = recallCandidates(index, options.prompt)
    const actual = rankForRecall(entries.filter(row => ids.has(row.id)), options)
    assert.deepEqual(projection(actual), projection(expected), options.prompt)
    assert.deepEqual(selectRecall(entries.filter(row => ids.has(row.id)), options), selectRecall(entries, options),
      `selection parity: ${options.prompt}`)
  }
})

test('incremental recall index updates remove stale features and add the revised edition', () => {
  const before = entry(1, '瓷青陶釉', { instruction: '瓷青陶釉解析失败时保留原始字段',
    applicability: '仅在瓷青陶釉数据损坏时' })
  const after = { ...before, instruction: '墨绿翡翠数据解析失败时保留原始字段',
    applicability: '仅在墨绿翡翠数据损坏时',
    lesson: { ...before.lesson, failurePattern: '墨绿翡翠数据解码失败' } }
  const original = buildRecallIndex([before])
  const next = updateRecallIndex(original, [{ id: before.id, before, after }])
  const oldFeatures = entryRecallFeatures(before)
  const newFeatures = entryRecallFeatures(after)
  const oldFeature = [...oldFeatures].find(feature => feature.startsWith('b:') && !newFeatures.has(feature))
  const newFeature = [...newFeatures].find(feature => feature.startsWith('b:') && !oldFeatures.has(feature))
  assert.ok(original[recallFeatureShard(oldFeature)].get(oldFeature).has(before.id))
  assert.ok(!next[recallFeatureShard(oldFeature)].get(oldFeature)?.has(before.id))
  assert.ok(next[recallFeatureShard(newFeature)].get(newFeature).has(after.id))
  assert.ok(!original[recallFeatureShard(newFeature)].get(newFeature)?.has(after.id), 'prior index remains immutable')
})

test('bounded shard encoding accepts a legal 184-character topic token', () => {
  const long = 'q'.repeat(184)
  const row = entry(12_345, long, { instruction: `${long} 字段解析失败时保留原始记录`,
    applicability: `仅在${long}配置导入时` })
  const shards = buildRecallIndex([row])
  const reopened = shards.map(shard => parseRecallShard(serializeRecallShard(shard)))
  const feature = [...entryRecallFeatures(row)].find(value => value.startsWith('s:'))
  assert.ok(reopened[recallFeatureShard(feature)].get(feature).has(row.id))
})

test('an alias that can also be a literal term preserves indexed and full ranking on old stores', t => {
  const root = mkdtempSync(join(tmpdir(), 'mse-index-alias-'))
  const legacyRoot = mkdtempSync(join(tmpdir(), 'mse-index-legacy-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(legacyRoot, { recursive: true, force: true })
  })
  const engine = new RebuildEngine({ stateRoot: root })
  const cases = [['thread', 'concurrency'], ['timezone', 'zonetime'], ['statistics', 'stats']]
  assert.equal(engine.recordCorrection({ text: '归档 JSON 配置时保留原始字段顺序',
    sessionId: 'alias-coverage', turnId: '1' }).ok, true)
  engine.store.transaction(doc => {
    const seed = doc.entries[0]
    doc.entries = cases.flatMap(([alias, term]) => [
      [`${alias} ${term}`, '', 'global'],
      [term + '。'.repeat(4), '', 'global'],
      [`${alias} ${term} exclude`, term, 'global'],
      [`${alias} ${term} scope`, '', 'scoped'],
    ]).map(([instruction, exclusions, visibility], index) => ({
      ...seed, id: 'mem_' + hash(`alias-coverage-${index}`).slice(0, 24),
      instruction, applicability: '', exclusions, visibility,
    }))
  })
  const snapshot = engine.store.read()
  const validate = () => {}
  writeV5Document(legacyRoot, { ...snapshot, format: 5 }, {
    validateEntry: validate, validateProblem: validate, validateRequest: validate, validateTurnFact: validate,
  })
  const stores = [engine.store, new MemoryStore({ stateRoot: legacyRoot })]
  const index = buildRecallIndex(snapshot.entries)
  for (const [, term] of cases) {
    for (const prompt of [term, `检查 ${term}`, `错误 ${term}`]) {
      const options = { prompt, scope: hash('unrelated'), environment: hash('unrelated') }
      const full = rankForRecall(snapshot.entries, options)
      assert.equal(full.length, 1, prompt)
      const ids = recallCandidates(index, prompt)
      const selections = [snapshot.entries.filter(row => ids.has(row.id))]
      for (const store of stores) {
        const manifest = readFileSync(store.path)
        selections.push(store.readRecallView(prompt).entries)
        assert.deepEqual(readFileSync(store.path), manifest)
      }
      for (const selected of selections) {
        assert.deepEqual(projection(rankForRecall(selected, options)), projection(full), prompt)
        assert.deepEqual(projection(rankForRecallNormalized(selected, options)),
          projection(rankForRecallNormalized(snapshot.entries, options)), prompt)
        assert.deepEqual(selectRecall(selected, options), selectRecall(snapshot.entries, options), prompt)
        assert.deepEqual(selectRecallNormalized(selected, options),
          selectRecallNormalized(snapshot.entries, options), prompt)
      }
    }
  }
})

test('legacy incremental indexes match a full rebuild after overlapping edits and a failed publication', t => {
  const temp = () => {
    const root = mkdtempSync(join(tmpdir(), 'mse-feature-'))
    t.after(() => rmSync(root, {recursive:true, force:true}))
    return root
  }
  const engine = new RebuildEngine({stateRoot:temp(),now:()=>1797669600000})
  assert.ok(engine.recordCorrection({text:'导出金额订单时请保留原币种代码和小数',sessionId:'source',turnId:'original'}).ok)
  const doc = {...engine.store.read(),format:5}
  const seed = doc.entries[0]
  const rule = (n,text) => ({...seed,id:'mem_'+hash('feature-test-'+n).slice(0,24),instruction:text})
  doc.entries = [rule(1,'导出金额订单时保留原币种代码和小数'),rule(2,'核对金额订单的原币种代码和小数')]
  const root = temp(), file = join(root,'memory-v1.json')
  const validate = () => {}
  const options = {validateEntry:validate,validateProblem:validate,validateRequest:validate,validateTurnFact:validate}
  const previousManifest = writeV5Document(root,doc,options)
  const original = readFileSync(file)
  const [a,b] = doc.entries
  const next = rule(1,'导出金额订单时核对税率、明细和整数精度')
  const extra = rule(3,'电子邮件别名保留加号，另列导出状态')
  const changed = {...doc,entries:[next,extra]}
  const entryChanges = [{id:a.id,before:a,after:next},{id:b.id,before:b,after:null},{id:extra.id,before:null,after:extra}]
  assert.throws(()=>writeV5Document(root,changed,{...options,previousManifest,entryChanges,
    validateEntry(){throw Error('abort before publication')}}), /abort before publication/)
  assert.deepEqual(readFileSync(file),original)
  const store = new MemoryStore({stateRoot:root})
  assert.deepEqual(store.read().entries,doc.entries)
  const incremental = writeV5Document(root,changed,{...options,previousManifest,entryChanges})
  const other = temp()
  const full = writeV5Document(other,changed,options)
  assert.deepEqual(incremental.recallShards,full.recallShards)
  assert.deepEqual(store.read().entries,changed.entries)
  const rebuilt = new MemoryStore({stateRoot:other})
  for (const prompt of ['税率 明细','金额订单','币种代码','电子邮件别名','无关的日期']) {
    assert.deepEqual(store.readRecallView(prompt).entries,rebuilt.readRecallView(prompt).entries)
  }
})
