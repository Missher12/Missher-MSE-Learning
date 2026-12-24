// Only the isolated self-check uses this historical feedback. No permission
// to adopt a new suite is encoded by a negative receipt.
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import data from './critic-history.json' with {type:'json'}
import {fixedSuite,verify,probe} from './critic.mjs'
import {planSelfImprovement as plan} from './self-improve.mjs'

const sha=b=>createHash('sha256').update(b).digest('hex')
const digest=o=>sha(JSON.stringify(o))
const pinned='685970e17fe9130445544df4e413e7eb2d59c6c03b8875522a36adefb4bb7df2'

export function recheck({guard=()=>{},record=data}={}){
  guard()
  assert.equal(digest(record),pinned)
  const source=['critic.mjs','self-improve.mjs'].map(file=>sha(readFileSync(new URL(file,import.meta.url))))
  assert.deepEqual(source,record.hashes)
  const fixed=fixedSuite()
  assert.equal(digest(fixed),record.base)
  const observations=[{target:'attribution',id:'self-check',outcome:'gap'}]
  const feedback=[]
  for(const {feedback:item,fingerprint} of record.history){
    assert.equal(item.id,'external-'+fingerprint)
    assert.equal(item.action,plan({observations,feedback}).proposal?.action)
    assert.ok(item.verified&&['unchanged','regressed'].includes(item.result))
    feedback.push(item)
  }
  const next=plan({observations,feedback})
  const blocked=next.policy.actions.filter(a=>a.blocked).map(a=>a.action)
  const duplicate=record.history.find(r=>r.feedback.action===next.proposal?.action)
  assert.ok(blocked.length&&(!next.proposal||duplicate))
  for(const test of record.witnesses){
    guard()
    const output=plan(structuredClone(test.input))
    assert.equal(digest(output),test.expected)
    assert.deepEqual(verify(test.input,output),[])
  }
  const report={schema:1,suite:fixed,attempts:[],checks:0}
  const result=probe(report)
  assert.deepEqual(result.failures,[])
  guard()
  const review={blocked,repeated:duplicate?.fingerprint??null,witnesses:record.witnesses.length,
    selected:'fixed',proposal:next.proposal?.action??null}
  const summary='上轮换题漏掉原有故障，已拒绝。'+(duplicate?'其余方案已测过，跳过重复搜索。':'没有可用的新方案。')+
    '复核通过 '+review.witnesses+' 个反例，保留原有 48 道自检题。未写入学习库。'
  return {report,result,review,summary}
}
