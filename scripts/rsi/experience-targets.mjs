// Cross-module transfer, in memory only. Append exports to an in-process copy
// of the original module. The predicates and their dependencies are unchanged.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { hash, tasks as past } from './contract-cases.mjs'

export const sources = {}
async function load(name, expose = []) {
  const url = new URL('../../' + name + '.mjs', import.meta.url)
  const source = readFileSync(url, 'utf8')
  sources[name] = hash(source)
  if (!expose.length) return import(url)
  const body = source.replace(/from '([.][^']+)'/gu, (_, path) => 'from ' + JSON.stringify(new URL(path, url).href))
    + '\nexport {' + expose.join(',') + '}\n'
  return import('data:text/javascript;base64,' + Buffer.from(body).toString('base64'))
}
const problems = await load('src/problems')
const failures = await load('src/failure-evidence')
const workflow = await load('rebuild/workflow-checks',
  ['WORKFLOW', 'proofValid', 'metrics', 'workflowValid', 'RECENT_LIMIT', 'POLICY_LIMIT', 'METRIC_DAYS'])
const storage = await load('rebuild/storage-v6', ['validateCollectionNode', 'v6HotStateValid', 'validRefs'])
const recall = await load('rebuild/recall-index')
const replay = await load('rebuild/adaptive-replay', ['validOffer', 'validBudget', 'RECALL_TOKEN_UNIT', 'MAX_RECALL_TOKEN_BUDGET'])

const origin = { sessionId: 's', turnHash: null, provider: null, model: null, reasoningEffort: null, at: 1 }
const capsule = failures.buildFailureCapsule({ eventId: 'test', failureClass: 'tool_nonzero_exit', at: 1 })
const h = hash('fixture')
const proof = { id: h, session: 's', task: h, input: h, startedAt: 0, at: 1, outcome: 'unknown',
  repairable: false, applied: null, writes: 1, elapsedMs: 1 }
const policy = { operation: workflow.WORKFLOW, id: h, rounds: [], days: [], recent: [] }
const leaf = { kind: 'collection-leaf', depth: 0, rows: [] }
const entry = i => 'mem_' + i.toString(16).padStart(24, '0')
const usage = i => ({ id: entry(i), injected: 0, lastInjectedAt: null, methodStats: null })
const hot = entryUsage => storage.v6HotStateValid({ receipts: [], midTurnReceipts: [], turnUsage: [], entryUsage })
const patch = (check, row, field) => v => check({ ...row, [field]: v })
const day = i => ({ ...workflow.metrics(), day: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10) })

// Same published vocabulary, new target types, bounds, payloads and keys.
function probes(domain, n, make, max) {
  if (domain === 'number') {
    return { ...past.find(t => t.domain === 'number' && t.limit === 0).inputs,
      minimum:n, predecessor:n-1, successor:n+1, negative:n-12, mid:n+7, zero:0, fraction:n+0.25,
      decimal:n+1.5, text:String(n), cap:max, pastCap:max+1, numericPrefix:String(n)+'px', minusZero:-0 }
  }
  if (domain === 'text') {
    return { ...past.find(t => t.domain === 'text').inputs,
      limit:'z'.repeat(n), next:'z'.repeat(n+1), previous:'z'.repeat(n-1), doubled:'z'.repeat(n*2),
      wide:'验'.repeat(n), pairs:'🌏'.repeat(n/2+1), combining:'a\u0301'.repeat(n/2+1),
      trailing:'z'.repeat(n)+' ', whitespace:'\u00a0' }
  }
  const a = len => Array.from({length:len}, (_, i) => make(i))
  const bad = (len, pos, item) => a(len).with(pos, item)
  return { empty:[], single:a(1), two:a(2), few:a(3), middle:a(n>>1), previous:a(n-1), limit:a(n),
    next:a(n+1), more:a(n+2), doubled:a(2*n), nil:null, absent:undefined, number:0, text:'a', object:{length:0},
    boolean:false, wrongType:[false], emptyItem:[{}], nullItem:[null], head:bad(n,0,null),
    tail:bad(n,n-1,null), center:bad(n,n>>1,null), late:bad(n,n-1,{}), pair:bad(2,1,null),
    mixed:bad(n,0,{}), nested:[a(1)], duplicate:bad(n,1,make(0)), reversed:a(n).reverse() }
}

export const tasks = []
function add(domain, name, limit, test, make, max=100) {
  const inputs = {}
  for (const [tag, value] of Object.entries(probes(domain,limit,make,max))) {
    if (!Object.values(inputs).some(x => isDeepStrictEqual(x, value))) inputs[tag] = value
  }
  const check = value => {
    try { return !!test(value) }
    catch (e) {
      if (['invalid_memory','invalid_problem_loop'].includes(e.code) || e.message === 'invalid_recall_index') return false
      throw e
    }
  }
  const good = domain === 'number' ? limit : domain === 'text' ? 's' : inputs.limit
  const bad = domain === 'number' ? 'not-a-number' : domain === 'text' ? {} : 42
  assert.equal(check(good), true, name)
  assert.equal(check(bad), false, name)
  const key = hash(name)
  assert.ok(!past.some(t => t.key === key))
  tasks.push({ domain, name, limit, key, inputs, check, good, bad })
}
add('number','replay.offer.version',0,v => replay.validOffer({ id:'x', version:v, mode:'guard' }))
add('number','replay.budget.bytes',128,v => replay.validBudget({ unit:'bytes', limit:v }),null,767)
add('number','replay.budget.tokens',128,v => replay.validBudget({ unit:replay.RECALL_TOKEN_UNIT, limit:v }),null,replay.MAX_RECALL_TOKEN_BUDGET)
add('number','proof.writes',0,patch(workflow.proofValid,proof,'writes'),null,8)
add('number','collection.depth',0,patch(storage.validateCollectionNode,leaf,'depth'),null,64)
add('number','usage.injected',0,v => hot([{ ...usage(0), injected:v }]))
add('number','capsule.exitCode',0,patch(failures.capsuleValid,capsule,'exitCode'))
add('number','origin.at',0,patch(problems.problemOriginValid,origin,'at'))
for (const [field, size] of Object.entries({sessionId:512, provider:32, model:64, reasoningEffort:16})) {
  add('text','origin.'+field,size,patch(problems.problemOriginValid,origin,field))
}
for (const [field, size] of Object.entries({toolName:64, checkId:128, message:failures.CAPSULE_MESSAGE_CHARS})) {
  add('text','capsule.'+field,size,patch(failures.capsuleValid,capsule,field))
}
add('text','proof.session',128,patch(workflow.proofValid,proof,'session'))
add('list','workflow.days',workflow.METRIC_DAYS,patch(workflow.workflowValid,policy,'days'),day)
add('list','workflow.recent',workflow.RECENT_LIMIT,patch(workflow.workflowValid,policy,'recent'),i => hash(String(i)))
add('list','workflow.policies',workflow.POLICY_LIMIT,workflow.workflowChecksValid,i => ({...policy,id:hash(String(i))}))
add('list','collection.rows',storage.V6_COLLECTION_PAGE_ROWS,patch(storage.validateCollectionNode,leaf,'rows'),
  i => [String(i).padStart(5,'0'),i,{}])
add('list','hot.entryUsage',storage.V6_ENTRY_USAGE_LIMIT,hot,usage)
add('list','collection.refs',32,v => storage.validRefs(v,32),i => hash(String(i)))
// Unbounded lists use 32 as a typical batch width, not a validation limit.
add('list','index.ids',32,v => recall.parseRecallShard({'s:sample':v}),entry)
add('list','problem.seenEvents',32,v => problems.problemLoopValid(
  {problemLoop:{format:problems.PROBLEM_FORMAT, problems:[], seenEvents:v}}),i => ({eventId:hash(String(i)),at:1}))
assert.equal(new Set(tasks.map(t => t.key)).size,24)
