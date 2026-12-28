// All writes use a throwaway store. No model, network or host registration.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync,writeFileSync,renameSync,symlinkSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {RebuildEngine} from './engine.mjs'
import {OP,record,evidenceTask,cooperate} from './mse-core.mjs'
import {compareTidyReceipt} from './idle-tidy.mjs'

function isolated(t){
  const stateRoot=mkdtempSync(join(tmpdir(),'mse-proof-'))
  t.after(()=>rmSync(stateRoot,{recursive:true,force:true}))
  let clock=1_806_000_000_000
  return new RebuildEngine({stateRoot,now:()=>clock+=1000})
}

test('reflect rechecks each clue and freezes an empty list when the second screen denies it',t=>{
  const engine=isolated(t)
  engine.setRoute({provider:'fixture',model:'synthetic'})
  engine.setSourceGuard(()=>true)
  for(const turnId of ['a','b'])engine.observeToolFailure({sessionId:'one',turnId,
    projectKey:'local',callId:'call-'+turnId,toolName:'bash',failureCode:'tool_nonzero_exit',
    exitCode:7,stderr:'JSONDecodeError: Expecting property name enclosed in double quotes: line 1 column 17 (char 16)',
    command:'python3 check.py'})
  const clue='已核对输入中的多余尾逗号'
  engine.recordTurnFacts({sessionId:'one',turnId:'b',taskSummary:'',diagnostic:{text:clue,seq:98}})
  let reads=0
  engine.setMaterialGuard(text=>text!==clue||++reads===1)
  const work=engine.beginWork()
  assert.equal(work.kind,'reflect')
  assert.equal(reads,2)
  assert.equal(work.request.text.includes(clue),false)
  assert.deepEqual(JSON.parse(work.request.text).diagnostics,[])
  assert.equal(engine.store.read().requests.length,1)
  assert.equal(engine.beginWork(),null)
  assert.equal(engine.store.read().requests.length,1)
})

test('direct rule repeats never acquire extracted authority or rewrite lineage',t=>{
  const engine=isolated(t)
  const opts={sessionId:'one',turnId:'1',text:'写入配置前必须确认目标路径和文件格式'}
  const saved=engine.recordCorrection(opts)
  assert.equal(saved.visibility,'global')
  const first=engine.store.read().entries
  assert.equal(first.length,1)
  assert.equal(first[0].parentVersion,null)
  assert.equal(first[0].evidenceHash,null)
  assert.equal(Object.hasOwn(first[0],'sourceDigest'),false)
  assert.deepEqual(engine.recordCorrection({...opts,sessionId:'two'}),{ok:true,duplicate:true,id:saved.id})
  assert.throws(()=>engine.recordCorrection({...opts,source:'assistant'}),{code:'rule_requires_user_source'})
  assert.deepEqual(engine.store.read().entries,first)
})

test('a failed nested suspension releases both channels without resuming someone else’s proof',()=>{
  const open=()=>[record(OP.evidenceJob,[3,0]),record(OP.jobs,[3,0])]
  const live={summary:true,sameTurn:true,settled:true,outcome:true,sameOutcome:true,proof:true,sameProof:true,cancelled:false,offers:1}
  assert.deepEqual(open(),[0,0])
  assert.throws(()=>evidenceTask(34,live,()=>{
    assert.deepEqual(open(),[1,0])
    return cooperate(20,null,()=>{
      assert.deepEqual(open(),[1,1])
      throw Error('simulated-host-revocation')
    })
  }),/simulated-host-revocation/)
  assert.deepEqual(open(),[0,0])
  assert.equal(evidenceTask(34,live,()=>{
    assert.equal(evidenceTask(34,live,()=>false),null)
    assert.deepEqual(open(),[1,0])
    return false
  }),null)
  assert.deepEqual(open(),[0,0])
})

test('an unreproducible receipt is never counted as a saving, even at identical byte length',()=>{
  const fact={taskSummary:'合成检查',turnKey:'t',sessionId:'s',outcome:'unknown',evidenceHash:'one'}
  const receipt={...fact,settled:true,bytes:12,offered:[{mode:'method',id:'a',version:2}]}
  let reads=0
  const denied=()=>{throw Error('do not pack stale material')}
  const check=row=>compareTidyReceipt(row,fact,new Map([['a',{id:'a',version:3}]]),denied,()=>{reads++;return true},denied)
  for(const change of [{evidenceHash:'two'},{outcome:'cancelled'},{turnKey:'other'},{settled:false},{offered:[]}]){
    assert.equal(check({...receipt,...change}),null)
  }
  assert.equal(reads,0)
  assert.equal(check({...receipt,offered:[{mode:'guard'}]}),null)
  assert.equal(check(receipt),null)
  assert.equal(reads,2)
})

test('a late invalid import rolls back all pages and a later retry deduplicates across pages',t=>{
  const engine=isolated(t)
  engine.recordCorrection({sessionId:'one',turnId:'one',text:'保留原有记录和每一次正式核验结果'})
  const before=readFileSync(engine.store.path)
  const row=i=>({kind:'correction',instruction:'编号 '+i+' 的测试记录应保持单独的来源和版本'})
  const rows=Array.from({length:129},(_,i)=>row(i))
  const trial=last=>JSON.stringify({lessons:[...rows,last]})
  const bad={...row('invalid'),validation:{evidenceHash:'not-a-proof'}}
  assert.throws(()=>engine.importOld(trial(bad),'test'),{code:'invalid_memory'})
  assert.deepEqual(readFileSync(engine.store.path),before)
  assert.equal(engine.store.read().entries.length,1)
  const good=trial(row(0))
  assert.equal(engine.importOld(good,'test').added,129)
  assert.equal(engine.importOld(good,'test').added,0)
  assert.equal(engine.store.read().entries.length,130)
  const sets=new Set(engine.store.read().entries.slice(1).map(e=>e.importedFrom?.sourceDigest))
  assert.equal(sets.size,1)
  assert.match([...sets][0],/^[0-9a-f]{64}$/u)
})


test('opening receipt, proof and lab channels cancel separately even when the host reenters',()=>{
  const counts=()=>[OP.openingJob,OP.evidenceJob,OP.jobs].map(op=>record(op,[3,0]))
  assert.deepEqual(counts(),[0,0,0])
  const call=respond=>evidenceTask(28,{eligible:false,baseline:{index:4}},respond)
  assert.throws(()=>call((op,index)=>{
    assert.equal(op,14)
    assert.equal(index,4)
    assert.deepEqual(counts(),[1,0,0])
    assert.equal(call(()=>({index:3})).index,3)
    return {get index(){throw Error('screen revoked')}}
  }),/screen revoked/)
  assert.deepEqual(counts(),[0,0,0])
  assert.deepEqual(call(()=>({index:0})),{index:0,strategy:false,adaptive:false,probe:null})
})

test('nested record encoding and a failed long getter do not contaminate the next query',()=>{
  const expected=record(OP.migration,[0])
  const large='a'.repeat(70000)+'🧩\ud800'
  const a={get nested(){return record(OP.migration,[0])},large}
  assert.deepEqual(record(OP.migration,[0,a]),expected)
  assert.throws(()=>record(OP.migration,[0,{large,get late(){throw Error('late')}}]),/late/)
  const cyclic={}
  cyclic.loop=cyclic
  assert.deepEqual(record(OP.migration,[0,cyclic]),expected)
})


test('the independent judge reuses only the numeric input, including during a nested verdict',async()=>{
  const {fixedSuite,instantiate,verify,verifyAgainst}=await import('./critic.mjs')
  const {planSelfImprovement}=await import('./self-improve.mjs')
  const input=instantiate(fixedSuite()[0])
  const expected=structuredClone(input)
  const judge=verifyAgainst(input)
  const good=planSelfImprovement(input)
  const bad=structuredClone(good)
  bad.policy.actions.length=0
  const missing=verify(input,bad)
  assert.ok(missing.includes('missing'))
  input.observations.length=0
  input.feedback.length=0
  const nested={...good,get policy(){
    assert.deepEqual(judge(bad),missing)
    return good.policy
  }}
  assert.deepEqual(judge(nested),[])
  for(const item of fixedSuite().slice(0,12)){
    const response=planSelfImprovement(instantiate(item))
    assert.deepEqual(judge(response),verify(expected,response))
    assert.deepEqual(judge(bad),missing)
    assert.deepEqual(judge(good),[])
  }
  assert.throws(()=>judge({...good,get stats(){throw Error('interrupted')}}),/interrupted/u)
  assert.deepEqual(judge(good),[])
})


test('problem identities survive a page boundary and cannot be credited twice',async()=>{
  const {problemLoopValid,observeInState}=await import('../src/problems.mjs')
  const {hash}=await import('node:crypto')
  const key=i=>hash('sha256',String(i))
  const events=Array.from({length:257},(_,i)=>({eventId:key(i),at:i,extra:true}))
  const state={problemLoop:{format:1,problems:[],seenEvents:events}}
  assert.equal(problemLoopValid(state),true)
  for(const bad of [events[0],{eventId:key(257),at:NaN},{eventId:'x'.repeat(64),at:400},
    {eventId:key(257)+'f',at:257},null,{},[]]){
    const test={problemLoop:{...state.problemLoop,seenEvents:[...events,bad]}}
    assert.throws(()=>problemLoopValid(test),{code:'invalid_problem_loop'})
  }
  for(const patch of [{format:'1'},{format:2},{problems:null},{unknown:true},{seenEvents:2}]){
    assert.throws(()=>problemLoopValid({problemLoop:{...state.problemLoop,...patch}}),{code:'invalid_problem_loop'})
  }
  const fact={source:'host_event',scope:key('scope'),owner:key('owner'),environment:key('environment'),
    turnHash:key('turn'),eventId:'event',sessionId:'first',kind:'tool_failure',toolName:'local',
    failureClass:'tool_nonzero_exit',summary:'synthetic offline failure'}
  const one=observeInState(state,500,fact)
  const previous=structuredClone(state)
  const again=observeInState(state,501,{...fact,sessionId:'attempted-rebind',
    get failure(){throw Error('a duplicate cannot ask for evidence')}})
  assert.deepEqual(again,{ok:true,duplicate:true,id:one.id,ready:false})
  assert.deepEqual(state,previous)
  const two=observeInState(state,502,{...fact,eventId:'next',turnHash:key('second'),sessionId:'second'})
  assert.equal(two.problem.origin.sessionId,'second')
  assert.equal(two.problem.evidenceRevision,2)
  assert.equal(two.ready,true)
  assert.equal(problemLoopValid(state),true)
  const clean={}
  assert.throws(()=>observeInState(clean,503,{...fact,failureClass:'cancelled'}),{code:'availability_not_a_problem'})
  assert.deepEqual(clean,{})
})

test('history membership is checked before accepting replacements at the live capacity',()=>{
  function replay(active,fail=false){
    const known=new Set([1]),old=[1,2,2,3],log=[]
    const result=evidenceTask(27,{action:3,outgoing:old.length,incoming:3,fixed:true},(op,i)=>{
      log.push([op,i])
      switch(op){
        case 4:return known.has(old[i])
        case 5:if(fail)throw Error('index unavailable');return old[i]===3
        case 6:known.add(old[i]);return
        case 7:return i===1
        case 8:return active
        default:throw Error('unexpected archive request')
      }
    })
    assert.deepEqual([...known],[1,2])
    assert.deepEqual(log.filter(x=>x[0]===5),[[5,1],[5,3]])
    assert.deepEqual(log.filter(x=>x[0]===6),[[6,1]])
    return result
  }
  assert.throws(()=>replay(0,true),/index unavailable/)
  assert.deepEqual(record(OP.openingJob,[3,0]),0)
  assert.deepEqual(replay(126),[0,2])
  assert.equal(replay(127),null)
  assert.deepEqual(record(OP.openingJob,[3,0]),0)
})


test('every narrow reader rechecks an equal-length replacement, a missing page, and a symlink',t=>{
  const e=isolated(t),s=e.store
  const text='导出配置时核对 JSON 键的大小写和路径，保留原来的目录。'
  const turn={sessionId:'owner',turnId:'one'}
  e.recordCorrection({...turn,text})
  e.recordTurnFacts({...turn,taskSummary:text})
  const saved=readFileSync(s.path),m=JSON.parse(saved)
  assert.equal(m.format,6)
  const ref=m.entryRoots.find(x=>x!==null)
  assert.match(ref,/^[0-9a-f]{64}$/u)
  const path=join(s.stateRoot,'.memory-v1-object-'+ref+'.json')
  const valid=readFileSync(path)
  const altered=Buffer.from(valid)
  altered[altered.length-1]^=1
  const readers=[()=>s.assertReadable(),()=>s.readPaused(),()=>s.readScheduleInputs(),()=>s.readProbeInputs()]
  for(const [i,action] of readers.entries()){
    for(const damage of ['replace','missing','link']){
      s.assertReadable()
      action()
      const away=path+'.moved'
      renameSync(path,away)
      try{
        if(damage==='replace')writeFileSync(path,altered,{flag:'wx'})
        if(damage==='link')symlinkSync(away,path)
        assert.throws(action,{code:'invalid_memory'},i+' '+damage)
        assert.equal(e.complete({...turn,outcome:'unknown'}).ok,false)
        assert.deepEqual(readFileSync(s.path),saved)
      } finally {
        if(damage!=='missing')unlinkSync(path)
        renameSync(away,path)
      }
      s.assertReadable()
      assert.equal(s.read().entries.length,1)
    }
  }
  const inputs=s.readProbeInputs()
  inputs.turnFacts[0].taskSummary='discard this'
  inputs.recallStrategy.rows.push({id:'discard this too'})
  const prior=s.read()
  assert.notEqual(prior.turnFacts[0].taskSummary,'discard this')
  assert.equal(prior.recallStrategy.rows.length,0)
  assert.equal(e.complete({...turn,outcome:'unknown'}).ok,true)
  assert.deepEqual(s.read().entries,prior.entries)
})

test('a verified projection never hides an invalid overlay or a newly committed state', t=>{
  const e=isolated(t),s=e.store
  const prompt='汇总货币的金额时注意精度和汇率，先验证输入数据。'
  const turn={sessionId:'user',turnId:'T1'}
  e.recordCorrection({text:prompt,sessionId:'rule',turnId:'T0'})
  e.recordTurnFacts({...turn,taskSummary:prompt})
  const receipt=e.prepare({...turn,prompt,projectKey:null,strategyEligible:true})
  assert.ok(receipt.ok&&receipt.offered.length)
  const clean=readFileSync(s.path)
  const manifest=JSON.parse(clean)
  assert.ok(manifest.hotState.entryUsage.length)
  s.assertReadable()
  const bad=structuredClone(manifest)
  bad.hotState.entryUsage[0].injected=-1
  try{
    writeFileSync(s.path,JSON.stringify(bad))
    assert.throws(()=>s.readPaused(),{code:'invalid_memory'})
    assert.throws(()=>s.readProbeInputs(),{code:'invalid_memory'})
    assert.equal(e.complete({...turn,outcome:'unknown'}).ok,false)
  } finally {writeFileSync(s.path,clean)}
  const other=new RebuildEngine({stateRoot:s.stateRoot})
  other.store.transaction(doc=>{doc.controls.userPaused=true})
  assert.equal(s.readPaused(),true)
  other.store.transaction(doc=>{doc.controls.userPaused=false})
  assert.equal(s.readPaused(),false)
  const before=s.read()
  const draft=[]
  const call=s.transaction
  s.transaction=function(fn,options){
    return call.call(this,(doc,io)=>{
      draft.push([Object.isFrozen(doc.entries),doc.entries.length])
      return fn(doc,io)
    },options)
  }
  try{
    assert.ok(e.complete({...turn,outcome:'unknown'}).ok)
    assert.deepEqual(draft,[[true,0]])
  } finally {delete s.transaction}
  const after=s.read()
  assert.deepEqual(after.entries,before.entries)
  assert.equal(after.receipts.at(-1).settled,true)
  assert.equal(after.turnFacts.at(-1).outcome,'unknown')
  assert.equal(after.recallStrategy.adaptive.probes.length,0)
  assert.equal(e.complete({...turn,outcome:'cancelled'}).duplicate,true)
  assert.deepEqual(s.read().entries,before.entries)
})

test('settlement delegates every debit, fixed strategy and checked objective to an owned snapshot',()=>{
  for(const outcome of ['unknown','verified','cancelled','failed']){
    for(const disk of [0,3,4,5,6])for(let mask=0;mask<32;mask++){
      const [first,mid,fixed,probe,controls]=Array.from({length:5},(_,i)=>Boolean(mask&(1<<i)))
      const owns=first||mid||fixed||(probe&&(outcome==='failed'||(controls&&outcome!=='cancelled')))
      assert.equal(record(OP.closure,[2,6,outcome,first,mid,fixed,probe,controls,disk]),
        disk!==6?0:owns?2:1)
    }
  }
})

test('literal feature scan preserves grouped alias order and leaves other alphabets to ECMAScript',async()=>{
  const {ALIAS_GROUPS}=await import('../src/recall.mjs')
  const {ACTION_GROUPS}=await import('./adaptive-operations.mjs')
  const spec=record(OP.tasks,[0])
  const groups=[...ALIAS_GROUPS,...spec.topics,...ACTION_GROUPS]
  const quote=s=>s.replace(/[.*+?^\x24{}()|[\]\\]/gu,'\\$&')
  const alpha=new RegExp(spec.ascii,'iu')
  const patterns=groups.map(g=>new RegExp(g.forms.map(t=>alpha.test(t)
    ?spec.before+quote(t)+spec.after:quote(t)).join('|'),'iu'))
  const reference=s=>patterns.flatMap((p,i)=>p.test(s)?[i]:[])
  for(const g of groups)for(const t of g.forms)
    for(const prompt of [t,'x'+t,t+'2',t.toUpperCase()+'，检查',t+'_'+t]){
      assert.deepEqual(record(OP.tasks,[2,prompt]),reference(prompt),prompt)
    }
  for(const word of ['\ud800','\udc00','\u017f','\u212a','Ω','🛠️']){
    assert.equal(record(OP.tasks,[2,word]),null)
  }
})


test('offered entries stay ordered and privately owned across a second reader and a changed receipt', t=>{
  const e=isolated(t),s=e.store
  const prompt='汇总货币的金额时注意精度和汇率，先验证输入数据。'
  const turn={sessionId:'user',turnId:'T1'}
  for(const [i,text]of [prompt,'整理客户邮箱和通讯录时先核对拼写和去重条件。'].entries()){
    e.recordCorrection({text,sessionId:'rule',turnId:String(i)})
  }
  e.recordTurnFacts({...turn,taskSummary:prompt})
  const result=e.prepare({...turn,projectKey:null,prompt})
  assert.ok(result.ok&&result.offered.length)
  const key=result.turnKey
  const full=s.read()
  const expected=full.entries.filter(row=>result.offered.some(o=>o.id===row.id))
  assert.ok(expected.length)
  for(let n=0;n<3;n++){
    const input=s.readTurnOffers(key)
    assert.deepEqual(input.entries,expected)
    input.entries[0].instruction='not a committed value'
    input.receipts.at(-1).offered.length=0
    assert.deepEqual(s.readTurnOffers('other').entries,[])
  }
  const alternate=new RebuildEngine({stateRoot:s.stateRoot})
  alternate.store.transaction(doc=>{doc.receipts=[]})
  assert.deepEqual(s.readTurnOffers(key).entries,[])
  assert.deepEqual(s.read().entries,full.entries)
})
