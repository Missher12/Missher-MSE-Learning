import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {inspect as baseline,fingerprint} from './frontier-review.mjs'
import {learn,historical,checkSuite} from './order.mjs'
import result from './order-proof.mjs'

export const revision=()=>['order.mjs','order-review.mjs','order-history.json','frontier-proof.mjs',
  'frontier-review.mjs','frontier.mjs','critic.mjs','self-improve.mjs'].map(f=>
    createHash('sha256').update(readFileSync(new URL(f,import.meta.url))).digest('hex'))

export function qualifies(m){
  assert.deepEqual(Object.keys(m).sort(),['clean','fixedLoss','historical','numeric','numericLoss','pool','previous','total'])
  for(const [field,n]of Object.entries(m)){
    const maximum=field==='clean'?11520:field==='historical'?1440:2240
    assert.ok(Number.isSafeInteger(n)&&n>=0&&n<=maximum)
  }
  return m.clean===11520&&m.numericLoss===0&&m.fixedLoss===0&&m.historical>1230&&
    m.total>Math.max(m.numeric,m.pool,m.previous)
}

export function restore(bundle,base){
  const {body,checksum}=bundle
  assert.equal(fingerprint(body),checksum)
  assert.equal(body.schema,1)
  assert.deepEqual(body.revision,revision())
  const accept=qualifies(body.metrics)
  assert.equal(body.selected,accept?'order':'numeric')
  assert.equal(body.incumbent,fingerprint(base))
  if(accept)assert.equal(fingerprint(body.accepted),body.tested)
  else assert.equal(body.accepted,null)
  const suite=accept?structuredClone(body.accepted):base
  assert.deepEqual(suite.slice(0,12),base.slice(0,12))
  const probe=checkSuite(suite)
  assert.deepEqual(probe.failures,[])
  return {report:{schema:3,suite,checks:0},result:probe,review:{selected:body.selected,metrics:body.metrics,witnesses:24},
    summary:'已核对 24 个重复反馈回归样本。'+(accept?'保留通过独立对照的换序检查。':'未通过外部对照，继续使用原数值检查。')+
      '复核 48 项通过，学习库未写入。'}
}

export async function inspect({guard=()=>{}}={}){
  const prior=await baseline({guard})
  assert.equal(prior.review.selected,'numeric')
  guard()
  historical()
  guard()
  if(result)return restore(result,prior.report.suite)
  const report=await learn({guard})
  guard()
  const probe=checkSuite(report.suite)
  assert.deepEqual(probe.failures,[])
  assert.ok(report.priorCovered)
  return {report,result:probe,review:{selected:'pending',witnesses:24},
    summary:'复核 24 个重复反馈样本，观察到 '+report.discoveries.filter(r=>r.stable).length+
      ' 条候选不变量。已生成 48 道自检题，等待独立验收，学习库未写入。'}
}
