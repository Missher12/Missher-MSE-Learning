import assert from 'node:assert/strict'
import test from 'node:test'
import { structuredWorkOrderBoundary } from './engine.mjs'
import { pathInside } from './paths.mjs'

test('work-order classification excludes complete task protocols and retains separate durable text', () => {
  const durable = '以后填写项目配置时一律保留文件原有字段。'
  for (const task of ['TASK-042', 'MSE_01', 'ISSUE-7-8']) {
    for (const filler of ['', '补充阶段说明。'.repeat(250)]) {
      for (const status of ['WORK', 'VERIFY_9']) {
        const body = `${task} 实施取舍：验收候选版本。 ${filler}`
        const terminal = `最终消息 ${status}_DONE 或 ${status}_BLOCKED`
        const order = body + terminal
        assert.deepEqual(structuredWorkOrderBoundary(order), { start: 0, independentText: '' })
        assert.equal(structuredWorkOrderBoundary(body + `最终消息 ${status}_DONE 或 OTHER_BLOCKED`), null)
        assert.equal(structuredWorkOrderBoundary(body + '\n> ' + terminal), null)
        assert.equal(structuredWorkOrderBoundary(order + '\n\n另外，' + durable).independentText, durable)
      }
    }
  }
})

test('Windows path presentation does not widen workspace containment to siblings or other volumes', () => {
  const backslash = String.fromCharCode(92)
  for (const [root, other] of [
    ['C:/Work/项目😀', 'D:/Work/项目😀'],
    ['//Server/Share/TeamX', '//Server/Another/TeamX'],
  ]) {
    for (const encode of [
      path => path,
      path => path.toLowerCase().replaceAll('/', backslash),
      path => path.replace(/^\/\//u, '//?/UNC/').replace(/^C:/u, '//?/C:').replaceAll('/', backslash),
    ]) {
      for (const file of ['配置.json', 'sub/child.txt', '.hidden/reference.json']) {
        assert.equal(pathInside(encode(root + '/' + file), [root]), true)
        for (const outside of [root + '-sibling/' + file, other + '/' + file, root + '/../' + file]) {
          assert.equal(pathInside(encode(outside), [root]), false)
        }
      }
    }
  }
})
