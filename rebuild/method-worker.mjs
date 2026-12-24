// CPU work only. The worker never receives a session, path or store.
import {parentPort,workerData} from 'node:worker_threads'
import assert from 'node:assert/strict'
import {nextMethod,certificate} from './method-cycle.mjs'
import {challenge} from './method-search.mjs'
import {grader} from './method-judge.mjs'
import {inspect as original} from './order-review.mjs'
import {suiteFor} from './method-language.mjs'
import {checkSuite} from './order.mjs'

export async function verifyLibrary(active){
  const archived=await original()
  assert.deepEqual(archived.report.suite,suiteFor([]))
  const library=[],g=grader()
  for(const {method,proof} of active){
    assert.deepEqual(challenge(method,library),method.challenge)
    assert.deepEqual(certificate(method,library,g),proof)
    assert.ok(proof.approved)
    library.push(method)
  }
  const suite=suiteFor(library)
  for(let i=0;i<5;i++)assert.deepEqual(checkSuite(suite,i),{checks:48,failures:[]})
  return {verified:active.length,checks:240,legacy:archived.review.witnesses,judge:g.calls()}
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
