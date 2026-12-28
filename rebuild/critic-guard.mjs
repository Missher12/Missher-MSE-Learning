import {cooperate} from './mse-core.mjs'
import {assertReplayPair} from './rust-compat.mjs'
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
  assertReplayPair('critic',record.hashes,source)
  const fixed=fixedSuite()
  assert.equal(digest(fixed),record.base)
  const review=cooperate(28,{history:record.history,witnesses:record.witnesses.length},(op,input)=>{
    if(op!==42)throw Error('mse_unexpected_request')
    return plan(input)
  })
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
  const summary='上轮换题漏掉原有故障，已拒绝。'+(review.repeated!==null?'其余方案已测过，跳过重复搜索。':'没有可用的新方案。')+
    '复核通过 '+review.witnesses+' 个反例，保留原有 48 道自检题。未写入学习库。'
  return {report,result,review,summary}
}
