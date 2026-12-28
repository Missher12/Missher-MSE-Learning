// Human invocation only. The sole progress marker lives in this plugin
// instance. Cancellation must leave the next selection unchanged.
import {kernel} from './mse-core.mjs'
import {Worker} from 'node:worker_threads'

export async function checkBudget(root,action,{signal,guard,progress}){
  guard()
  const api=kernel()
  const command=['budget','budget archive','budget cold','budget cold archive'].indexOf(action)
  const cold=!!(api.budget_command(command,0)&1)
  const store=cold?await import('./retain-static.mjs'):await import('./method-store.mjs')
  const journal=store.loadJournal(root)
  const flags=api.budget_command(command,progress?.head===journal.head)
  const finished=flags&4?progress.ids:[]
  guard()
  const result=await new Promise((resolve,reject)=>{
    const script=cold?'./retain-worker.mjs':'./budget-worker.mjs'
    const worker=new Worker(new URL(script,import.meta.url),{
      execArgv:[],workerData:{type:cold?'mse-retain':'mse-budget',library:journal.library,revision:journal.revision,finished},
      resourceLimits:{maxOldGenerationSizeMb:96,stackSizeMb:4},
    })
    let done=false
    function finish(error,result){
      if(done)return
      done=true
      clearInterval(timer)
      signal.removeEventListener('abort',cancel)
      void worker.terminate().catch(()=>{})
      if(error)reject(error)
      else resolve(result)
    }
    const cancel=()=>finish(Error('interrupted'))
    const timer=setInterval(()=>{try{guard()}catch(e){finish(e)}},100)
    signal.addEventListener('abort',cancel,{once:true})
    worker.once('error',()=>finish(Error('worker')))
    worker.once('exit',()=>finish(Error('worker')))
    worker.once('message',value=>finish(value?null:Error('evidence'),value))
    if(signal.aborted)cancel()
  })
  guard()
  if(store.loadJournal(root).head!==journal.head)throw Error('changed')
  if(result.error)throw Error(result.error)
  // Map invalid structured-clone fields to sentinels before crossing the i32 ABI.
  const count=v=>Number.isSafeInteger(v)&&v>=0&&v<0xffffffff?v:0xffffffff
  const flag=v=>typeof v==='boolean'?Number(v):2
  const decision=api.budget_receipt(flags,journal.library.length,count(result.spent),
    count(result.observed),count(result.reviews),count(result.diagnostics),count(result.index),
    flag(result.example),flag(result.warm),count(result.confirmed),count(result.first))
  if(!decision)throw Error('evidence')
  const next=decision===2?
    {head:journal.head,ids:[...finished,journal.library[result.index-1].id]}:progress
  return {receipt:result,next}
}

export function summarize(r){
  if(r.experiment==='cold'){
    const who=r.example?'内置合成演练':'第 '+r.index+' 个方法'
    const cost=['预筛 '+r.observed+' 次','复核 '+r.reviews+' 次']
    if(r.diagnostics)cost.push('诊断 '+r.diagnostics+' 次')
    const text=[who+'共 '+r.spent+' 次，'+cost.join('，')+'。']
    if(r.confirmed)text.push('第 '+r.first+' 次确认联合反例，五个目标的原样、单改和合改都已核对。')
    else if(r.disproved)text.push('原假设未通过基础对照，本轮不计分。')
    else text.push('本轮未确认反例。')
    if(r.retained)text.push('优先重验历史组合，单改也计入本轮。')
    if(r.skipped)text.push('根据本轮反证跳过 '+r.skipped+' 个组合。')
    if(r.pending)text.push('有 '+r.pending+' 条线索未完成复核，未计分。')
    text.push('未改学习库或实验记录。')
    return text.join('')
  }
  const topic=r.example?'历史配对演练':'第 '+r.index+' 个方法的联合检查'
  const text=[topic+'共 '+r.spent+' 次，初筛 '+r.observed+' 次，复核 '+r.reviews+' 次。']
  text.push('复用已核验的单改记录。')
  if(r.confirmed)text.push('已确认 '+r.confirmed+' 个联合反例，首次在第 '+r.first+' 次完成。')
  else text.push('本轮没有确认异常。')
  if(r.refuted)text.push('复核排除 '+r.refuted+' 项。')
  if(r.pending)text.push('另有 '+r.pending+' 条线索来不及复核，未计入。')
  text.push('未改学习库或实验记录。')
  return text.join('')
}
