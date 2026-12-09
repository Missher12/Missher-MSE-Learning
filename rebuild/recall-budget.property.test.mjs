import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_RECALL_TOKENS, RECALL_INJECTION_PREFIX, RECALL_TOKEN_UNIT, estimateRecallTokens,
  resolveRecallBudget, selectRecallByTokens } from './recall-budget.mjs'

test('every historical byte setting in the supported range keeps its budget interpretation', () => {
  for (let bytes = 128; bytes <= 1536; bytes++) {
    const expected = bytes < 768 ? { unit: 'bytes', limit: bytes }
      : { unit: RECALL_TOKEN_UNIT, limit: DEFAULT_RECALL_TOKENS }
    assert.deepEqual(resolveRecallBudget({ maxContextBytes: bytes }), expected)
  }
})

test('Unicode recall packing observes the exact prefix-inclusive budget and offer exclusions', () => {
  const scope = 'a'.repeat(64)
  const environment = 'b'.repeat(64)
  let state = 0xa9421825
  const sample = bound => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) % bound
  }
  let hits = 0
  let blocked = 0
  for (let trial = 0; trial < 320; trial++) {
    const letters = ['状态', '설정', '構成', 'JSON', '🙂'][sample(5)]
    const prompt = '索引超时清理配置'
    const entries = Array.from({ length: 3 + sample(9) }, (_, i) => ({
      id: 'mem_' + i.toString(16).padStart(24, '0'),
      status: 'user_rule', type: 'rule', version: 1,
      instruction: `${prompt} ${letters.repeat(1 + sample(300))} ${i}`,
      applicability: prompt, exclusions: '', visibility: i % 2 ? 'scoped' : 'global',
      originScope: scope, originEnvironment: environment, lesson: null, updatedAt: i,
    }))
    const excludeOffers = entries.filter(() => sample(3) === 0)
    const maxTokens = sample(1200)
    const result = selectRecallByTokens(entries, { prompt, maxTokens, excludeOffers, scope, environment, now: 5000 })
    assert.ok(result.offered.length <= 2)
    const count = result.lines.length ? estimateRecallTokens(RECALL_INJECTION_PREFIX + result.lines.join('')) : 0
    assert.equal(result.contextTokens, count)
    assert.ok(count <= maxTokens)
    assert.equal(result.lines.length, result.offered.length)
    assert.ok(result.offered.every(row => !excludeOffers.some(excluded => excluded.id === row.id)))
    hits += Number(result.offered.length > 0)
    blocked += Number(result.offered.length === 0)
  }
  assert.ok(hits > 20 && blocked > 20, 'cover both fitting and rejected lines')
})
