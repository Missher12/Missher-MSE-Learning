import assert from 'node:assert/strict'
import test from 'node:test'
import { Config } from './config.mjs'

// Transfer the token-budget acceptance examples to the remaining integer
// settings. These expectations must not come from the schema under test.
// An omitted setting is a separate case; numeric examples alone miss it.
for (const [name, min, max, fallback] of [
  ['maxContextBytes', 128, 1536, 768],
  ['dailyHour', 0, 23, 23],
  ['wakeIntervalMs', 60_000, 3_600_000, 600_000],
]) {
  test(name + ' preserves the default and live integer range', () => {
    assert.equal(Config({})[name].get(), fallback)
    assert.equal(Config({ [name]: undefined })[name].get(), fallback)
    for (const n of [min, min + 1, Math.floor((min + max) / 2), max - 1, max]) {
      assert.equal(Config({ [name]: n })[name].get(), n)
    }
    for (const n of [min - 1, max + 1, min + 0.5, max - 0.5]) {
      assert.throws(() => Config({ [name]: n }))
    }
  })
}
