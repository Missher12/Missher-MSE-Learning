import {parentPort,workerData} from 'node:worker_threads'
import {choose,screened,experiment48} from './budget-pair.mjs'
import sample from './budget-example.json' with {type:'json'}

function measure({library,revision,finished}){
  const example=library.length===0
  const options=example?[sample]:library
  const index=example?0:choose(options,revision,undefined,finished)
  if(!Number.isInteger(index)){
    const available=library.some(m=>screened(m,revision))
    return {error:available?'checked':'missing-screen'}
  }
  const source=options[index]
  const result=experiment48(source,options.slice(0,index),{
    singletons:screened(source,revision)
  })
  return {experiment:'paired',example,warm:true,index:index+1,spent:result.spent,observed:result.observed,
    reviews:result.reviews,confirmed:result.accepted.length,first:result.first,pending:result.pending,refuted:result.refuted}
}
if(parentPort&&workerData?.type==='mse-budget'){
  try{parentPort.postMessage(measure(workerData))}
  catch{parentPort.postMessage(null)}
}
