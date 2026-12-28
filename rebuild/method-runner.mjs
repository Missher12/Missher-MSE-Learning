import {kernel} from './mse-core.mjs'
import {Worker} from 'node:worker_threads'
import {appendEvent,loadJournal,maxEvents} from './method-store.mjs'
import {caps,suiteFor} from './method-language.mjs'
import {inspect as original} from './order-review.mjs'
import {checkSuite} from './order.mjs'

export const actions=['status','run','step','verify','rollback','restore']
function calculate(action,active,denied,{guard,signal,progress}){
  guard()
  return new Promise((resolve,reject)=>{
    if(signal?.aborted)throw Error('interrupted')
    const worker=new Worker(new URL('./method-worker.mjs',import.meta.url),{
      execArgv:[],workerData:{type:'mse-methods',action,active,denied},
      // Bound transient young allocations in this worker only. The main
      // process, old generation, call budget and interruption policy stay intact.
      resourceLimits:{maxOldGenerationSizeMb:96,maxYoungGenerationSizeMb:6,stackSizeMb:4},
    })
    let done=false
    const finish=(error,value)=>{
      if(done)return
      done=true
      clearInterval(timer)
      signal?.removeEventListener('abort',cancel)
      void worker.terminate().catch(()=>{})
      error?reject(error):resolve(value)
    }
    const cancel=()=>finish(Error('interrupted'))
    const timer=setInterval(()=>{try{guard()}catch(error){finish(error)}},125)
    signal?.addEventListener('abort',cancel,{once:true})
    worker.on('message',m=>{
      try{
        guard()
        if(m.stage)progress(m.stage)
        else if(m.failed)finish(Error(m.reason))
        else finish(null,m.result)
      }catch(error){finish(error)}
    })
    worker.once('error',()=>finish(Error('worker')))
    worker.once('exit',()=>finish(Error('worker')))
    if(signal?.aborted)cancel()
  })
}
const quiet=()=>{}
export function viewOf(state){
  const items=state.active.map(({method:m,proof:p},i)=>({
    index:i+1,source:m.source,parent:state.library.findIndex(l=>l.id===m.parent)+1,
    edits:m.edits.length,observed:m.challenge.tested,exceptions:m.challenge.tested-m.challenge.stable,
    operators:m.challenge.operators.length,transfer:p.transfer.gained,lost:p.transfer.lost,
    expanded:p.relation.ablated===0&&m.parent!==null,labels:p.transfer.labels,
    pairTrials:m.challenge.paired.trials,pairHits:m.challenge.paired.examples.length,
    selectors:m.challenge.paired.rules.map(r=>r.when),
    pairExample:m.challenge.paired.examples[0]?.map(x=>x.slice(0,3))??null,
    pattern:m.lens?.rows.map(([,branch,vote])=>[branch,vote])??null,
    target:m.target.map(([key,value])=>[key,value]),
  }))
  const management=kernel().can_manage(items.length,state.suspended.length,maxEvents-state.sequence)
  return {format:1,space:maxEvents-state.sequence,sequence:state.sequence,stop:state.stop,methods:items,
    canRollback:Boolean(management&1),canRestore:Boolean(management&2),limit:caps.programs,
    before:state.active[0]?.proof.transfer.before??null,after:state.active.at(-1)?.proof.transfer.after??null,
    used:state.active.reduce((a,e)=>a+e.totals.search,0),checks:48}
}
export async function run(root,action,{guard=quiet,signal,progress=quiet,expected}={}){
  const command=actions.indexOf(action)
  if(command<0)throw Error('invalid')
  const options={guard,signal,progress},api=kernel()
  let state=loadJournal(root),stage=0
  const first=state.sequence
  for(;;){
    stage=api.schedule(command,stage,expected!==undefined&&expected!==first,state.active.length,
      state.suspended.length,maxEvents-state.sequence,!!state.stop,state.sequence-first)
    switch(stage){
      case -4:throw Error('full')
      case -3:throw Error('empty')
      case -2:throw Error('changed')
      case 1:return {view:viewOf(state)}
      case 8:guard();await original({guard});break
      case 2:case 5:{
        progress('verify')
        const verification=await calculate('verify',state.active,[],options)
        const fresh=loadJournal(root)
        guard()
        if(fresh.head!==state.head)throw Error('changed')
        if(stage===2)return {view:viewOf(fresh),verification}
        break
      }
      case 3:case 4:{
        const event=stage===3?state.active.at(-1):state.suspended.at(-1).event
        const proposed=stage===3?state.active.slice(0,-1):[...state.active,event]
        progress('verify')
        await calculate('verify',proposed,[],options)
        const current=appendEvent(root,state,{type:action,id:event.method.id},guard)
        return {view:viewOf(current)}
      }
      case 6:{
        guard()
        progress('search')
        const event=await calculate('search',state.active,state.denied,options)
        guard()
        state=appendEvent(root,state,event,guard)
        progress('saved')
        break
      }
      case 7:return {view:viewOf(state),saved:state.sequence-first}
      default:throw Error('invalid')
    }
  }
}
export async function currentStudy(root,guard=quiet){
  const state=loadJournal(root)
  const prior=await original({guard})
  if(!state.active.length)return prior
  await calculate('verify',state.active,[],{guard,progress:quiet})
  guard()
  if(loadJournal(root).head!==state.head)throw Error('changed')
  const suite=suiteFor(state.library)
  const result=checkSuite(suite)
  if(result.failures.length)throw Error('evidence')
  return {report:{schema:4,checks:0,suite},result,review:{selected:'methods',witnesses:24},
    summary:'已复核 '+state.library.length+' 个自主实验方法所生成的 48 道题，未写入学习库。'}
}
