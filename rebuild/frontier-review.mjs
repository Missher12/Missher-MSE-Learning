import {OP,record as decide} from './mse-core.mjs'
import {assertReplayPair} from './rust-compat.mjs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {recheck} from './critic-guard.mjs'
import {fixedSuite,verify} from './critic.mjs'
import {planSelfImprovement as plan} from './self-improve.mjs'
import {discover,probeFrontier} from './frontier.mjs'
import receipt from './frontier-proof.mjs'

const hash=value=>createHash('sha256').update(value).digest('hex')
export const fingerprint=value=>hash(JSON.stringify(value))
export const revision=()=>['frontier.mjs','frontier-review.mjs','self-improve.mjs','critic.mjs','critic-guard.mjs']
  .map(file=>hash(readFileSync(new URL(file,import.meta.url))))

export function qualified(metrics){
  return decide(OP.conservation,[0,false,metrics])
}
export function restore(record,guard){
  const {body,checksum}=record
  assert.equal(checksum,fingerprint(body))
  assertReplayPair('frontier',body.revision,revision())
  const {adopt:permitted,anchors}=decide(OP.conservation,[1,false,body.metrics,body.selected,
    body.schema,body.accepted===null?null:false])
  const base=fixedSuite().map(code=>({code}))
  const suite=permitted?body.accepted:base
  if(permitted)assert.equal(fingerprint(suite),body.tested)
  assert.deepEqual(suite.slice(0,anchors),base.slice(0,anchors))
  assert.ok(decide(OP.conservation,[2,body.examples.length]))
  for(const row of body.examples){
    guard()
    const actual=plan(structuredClone(row.input))
    assert.deepEqual(verify(row.input,actual),[])
    assert.equal(fingerprint(actual),row.expected)
  }
  const report={schema:2,checks:0,suite:structuredClone(suite)}
  const result=probeFrontier(report.suite)
  assert.deepEqual(result.failures,[])
  return {report,result,review:{selected:body.selected,witnesses:body.examples.length,metrics:body.metrics},
    summary:'已复核 '+body.examples.length+' 个新反例。'+(permitted?'保留通过独立对照的数值检查。':'新题未通过独立对照，保留原题。')+
      '已复查 48 项，无需重复搜索。未写入学习库。'}
}
export async function inspect({guard=()=>{}}={}){
  const prior=recheck({guard})
  guard()
  if(receipt)return restore(receipt,guard)
  const report=await discover({guard})
  guard()
  const result=probeFrontier(report.suite)
  assert.deepEqual(result.failures,[])
  return {report,result,review:{selected:'pending',previous:prior.review},
    summary:'自动找到 '+report.discoveries.length+' 处数值变化，生成 48 道题。等待独立检验，未修改已用方案。'}
}
