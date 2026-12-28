// CPU work only. The worker never receives a session, path or store.
import {parentPort,workerData} from 'node:worker_threads'
import assert from 'node:assert/strict'
import {isDeepStrictEqual as equal} from 'node:util'
import {cooperate} from './mse-core.mjs'
import {nextMethod,certificate} from './method-cycle.mjs'
import {challenge} from './method-search.mjs'
import {grader} from './method-judge.mjs'
import {inspect as original} from './order-review.mjs'
import {suiteFor} from './method-language.mjs'
import {checkSuite} from './order.mjs'

export async function verifyLibrary(active){
  const archived=await original()
  const library=[],g=grader()
  let suite
  const verified=cooperate(29,[active.length,equal(archived.report.suite,suiteFor([])),
    archived.review.witnesses],(op,i)=>{
    if(op===45)return checkSuite(suite??=suiteFor(library),i)
    const {method,proof}=active[i]
    if(op===43)return equal(challenge(method,library),method.challenge)
    if(op!==44)throw Error('mse_unexpected_request')
    const matches=equal(certificate(method,library,g),proof)
    library.push(method)
    return [matches,proof.approved]
  })
  assert.ok(verified)
  return {...verified,judge:g.calls()}
}
if(parentPort&&workerData?.type==='mse-methods'){
  const {action,active,denied}=workerData
  try{
    const result=action==='verify'?await verifyLibrary(active):await nextMethod(active.map(e=>e.method),{
      denied,progress:stage=>parentPort.postMessage({stage})})
    parentPort.postMessage({result})
  }catch(error){
    parentPort.postMessage({failed:true,reason:error?.code==='ERR_ASSERTION'?'evidence':'worker'})
  }
}
