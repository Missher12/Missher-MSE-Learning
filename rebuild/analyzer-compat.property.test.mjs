import assert from 'node:assert/strict'
import test from 'node:test'
import { ALIAS_GROUPS, analyze, normalizeText } from '../src/recall.mjs'
import { NORMALIZATION_RULE, normalizedView } from './recall.mjs'

test('the Chinese alias scan respects an already full alias list on every iteration', () => {
  const words = 'currency numeric precision date timezone null field sheet json jsonl yaml xml toml csv'.split(' ')
  const pads = Array.from({ length: 24 }, (_, index) => 'padword' + index)
  const first = '金额'
  const forms = ALIAS_GROUPS.flatMap(group => group.forms.filter(form => /[\u3400-\u9fff]/u.test(form)))
  for (const count of [12, 13, 14]) {
    const head = [...words.slice(0, count), ...pads].join(' ')
    const original = analyze(head).semantic
    for (const form of forms) {
      const text = head + ' ' + form
      const expected = form.includes(first)
        ? [...original.slice(0, count), 'amount', ...original.slice(count)]
        : original
      assert.deepEqual(analyze(text).semantic, expected, text)
    }
  }
})

test('new recurring query text can enter a fully populated analyzer cache', async () => {
  const { analyze: analyzeFresh } = await import('../src/recall.mjs?property-cache-renewal')
  for (let index = 0; index < 18_500; index++) analyzeFresh('syntheticword' + index)
  const hotspot = '核对新的 JSON 日期配置'
  const first = analyzeFresh(hotspot)
  for (let sample = 0; sample < 32; sample++) assert.equal(analyzeFresh(hotspot), first)
})

test('format and whole-word checks are unchanged when they skip unnecessary segmentation', () => {
  const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
  const present = ['错误', '清楚的错误', '错误码', '有错', '日志', '处理 字段']
  const formats = ['', 'JSON', 'CSV 格式', '不用 CSV', '不用 JSON，但推荐 YAML']
  for (const punctuation of ['', '。', '🙂', '，', '\n']) {
    for (const word of present) {
      for (const format of formats) {
        const text = word + punctuation + format
        const view = analyze(text)
        const hasWord = [...segmenter.segment(normalizeText(text))].some(
          part => part.isWordLike && part.segment === NORMALIZATION_RULE.sourceWord)
        if (!hasWord || view.formats.length > 0) {
          assert.deepEqual(normalizedView(text), view, text)
        } else {
          const { conceptId } = NORMALIZATION_RULE
          assert.deepEqual(normalizedView(text), { ...view,
            semantic: [...new Set([...view.semantic, conceptId])],
            keys: [...new Set([...view.keys, `@${conceptId}`])],
          }, text)
        }
      }
    }
  }
})

test('overlapping CJK aliases keep dictionary priority even when text order is reversed', () => {
  const pads = Array.from({ length: 24 }, (_, i) => 'filler' + i).join(' ')
  const forms = ALIAS_GROUPS.flatMap(group => group.forms
    .filter(form => /[\u3400-\u9fff]/u.test(form) && [...form].length >= 2)
    .map(form => [form, group.id]))
  for (let i = 0; i < forms.length; i += 3) {
    const tail = forms.slice(i, i + 32).reverse().map(([form]) => form + form).join(' ')
    const expected = [...new Set(forms.filter(([form]) => tail.includes(form)).map(([, id]) => id))].slice(0, 12)
    assert.deepEqual(analyze(pads + ' ' + tail).semantic, [...expected, ...analyze(pads).semantic])
  }
})

test('touching a non-newest view preserves it across eviction and evicts the oldest untouched view', async () => {
  const { analyze: fresh } = await import('../src/recall.mjs?property-lru-order')
  const a = fresh('firstword'), b = fresh('nextword')
  for (let i = 2; i < 16384; i++) fresh('short' + i)
  assert.equal(fresh('firstword'), a)
  fresh('one-more')
  assert.equal(fresh('firstword'), a)
  assert.notEqual(fresh('nextword'), b)
})
