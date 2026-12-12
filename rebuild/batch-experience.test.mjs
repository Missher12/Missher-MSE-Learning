import assert from 'node:assert/strict'
import test from 'node:test'
import { batchExperience, chooseDigestBatch, strategies, improvementView } from './improvement-evidence.mjs'

const fixture = (id,terminal='truncated',options={}) => ({
  kind:'digest', terminal, ticket:'t'+id, material:'m'+id, digestDay:'d'+id, routeId:'one',
  maxTokens:4096, settled:true, dispatchedAt:5, outputBytes:terminal==='committed'?20:0,
  usage:{known:true,total:80}, ...options,
})
const a=fixture(1), b=fixture(2)
const pair = (id,first='truncated',second='truncated') => [
  fixture(id+'a',first,{digestDay:'d'+id,methodFingerprint:strategies.first}),
  fixture(id+'b',second,{digestDay:'d'+id,methodFingerprint:strategies.second}),
]
const choice = rows => batchExperience(rows,'one',4096)
const batch = (requests, opts={}) => chooseDigestBatch({
  mode:'adaptive',routeId:'one',maxTokens:4096,day:'fresh',requests,gates:[],limit:64,
  facts:Array.from({length:64},(_,i)=>({key:String(i)})), ...opts,
})

const ordinary = (id,size,terminal='committed',options={}) => fixture(id,terminal,{
  digestKeys:Array.from({length:size},(_,i)=>id+'-'+i),...options
})
test('an outage alone never undoes a split, and a natural recovery earns only one larger trial',()=>{
  const prior = [a,b,...pair('x')]
  assert.equal(choice([a,b]).reason,'trial')
  assert.equal(choice(prior).reason,'watch')
  assert.equal(batch(prior).batch.length,32)
  for (const other of [fixture(4,'committed'),ordinary(4,32),ordinary(4,48,'truncated'),
    ordinary(4,48,'committed',{material:a.material}),ordinary(4,48,'committed',{retryOf:a.ticket}),
    ordinary(4,48,'committed',{routeId:'two'}),ordinary(4,48,'committed',{maxTokens:8192}),
    ordinary(4,48,'committed',{digestKeys:Array(48).fill('one')}),ordinary(4,48,'committed',{usage:null})]) {
    assert.equal(batch([...prior,other]).batch.length,32)
  }
  const trial = [...prior,ordinary(3,33)]
  assert.equal(choice(trial).reason,'reconsider')
  assert.equal(batch(trial).batch.length,64)
  assert.equal(choice([...trial,ordinary(4,64)]).reason,'ordinary')
  const retry = [...trial,ordinary(4,64,'truncated')]
  assert.equal(choice(retry).reason,'trial')
  assert.equal(batch(retry).batch.length,32)
  assert.equal(choice([...retry,...pair('y','committed','committed')]).reason,'confirmed')
  const waiting = [...retry,...pair('z','truncated','committed')]
  assert.equal(choice(waiting).reason,'mixed')
  assert.equal(choice([...waiting,...pair('y','committed','truncated')]).reason,'watch')
  assert.equal(choice([...waiting,...pair('y','committed','committed'),...pair('j','committed','truncated')]).reason,'mixed')
})

test('one material, retries, stale charges or incompatible evidence cannot earn a split',()=>{
  for (const delta of [
    {ticket:a.ticket}, {material:a.material}, {settled:false}, {routeId:'two'}, {maxTokens:8192},
    {dispatchedAt:null}, {usage:{known:false,total:0}}, {usage:{known:true,total:-1}}, {outputBytes:null},
    {terminal:'stale_unsent'}, {retryOf:a.ticket}, {methodFingerprint:strategies.compact},
  ]) assert.equal(batch([a,{...b,...delta}]).batch.length,64)
  const items=[a,b,fixture(3,'committed',{material:b.material,digestDay:b.digestDay,retryOf:b.ticket,
    methodFingerprint:strategies.compact})]
  assert.equal(batch(items).batch.length,64)
  assert.equal(batch([a,b],{routeForBatch:group=>group[0].key==='0'?'one':'two'}).batch.length,64)
  assert.equal(batch([a,b],{mode:'fixed'}).batch.length,64)
  assert.equal(batch([a,b],{mode:'paused'}).batch.length,64)
  assert.equal(batch([a,b],{limit:63}).batch.length,63)
  assert.equal(batch([a,b,...Array.from({length:256},(_,i)=>fixture(i+10,'committed',{routeId:'two'}))]).batch.length,64)
  assert.equal(batch([a,b,...Array.from({length:8},(_,i)=>fixture(i+10,'committed'))]).batch.length,64)
})

test('only a comparable, fully settled pair counts and half-open work always finishes first',()=>{
  const [first,second]=pair('p')
  for (const delta of [{routeId:'two'},{maxTokens:3072},{settled:false},{digestDay:'other'}, {material:first.material},
    {methodFingerprint:strategies.first},{dispatchedAt:null},{usage:null},{retryOf:first.ticket},
    {terminal:'aborted'},{ticket:first.ticket}]) {
    assert.equal(choice([a,b,first,{...second,...delta}]).reason,'trial')
  }
  const partial = {...first,digestDay:'fresh',digestKeys:Array.from({length:32},(_,i)=>String(i))}
  for (const mode of ['paused','fixed','adaptive']) {
    const result=batch([a,b,...pair('bad'),partial],{mode})
    assert.equal(result.fingerprint,strategies.second)
    assert.deepEqual(result.batch.map(x=>x.key),Array.from({length:32},(_,i)=>String(i+32)))
  }
})

test('the dashboard explains the latest route without exposing keys or asserting task success',()=>{
  const requests=[a,b,...pair('z')]
  const view = mode => improvementView({requests,decisions:[],receipts:[],facts:new Map(),mode,live:new Map(),now:100})
  assert.deepEqual(view('adaptive').batchChoice,{split:true,reason:'watch',failures:2,successes:0})
  assert.equal(view('fixed').batchChoice,null)
  assert.equal(view('paused').batchChoice,null)
  assert.equal(view('adaptive').digest.recovered,0)
})


test('a light status projection may load only the recovery witness and fails closed on a mismatch',()=>{
  const prior = [a,b,...pair('outage')]
  const full = ordinary('next',48)
  const { digestKeys, ...light } = full
  const reduced = [...prior,light]
  const seen = []
  const load = ticket => { seen.push(ticket); return full }
  assert.equal(batchExperience(prior,'one',4096,load).reason,'watch')
  assert.equal(batchExperience(reduced,'one',4096,load).reason,'reconsider')
  assert.deepEqual(seen,[full.ticket])
  assert.equal(batch(reduced,{load}).batch.length,64)
  assert.equal(batch(reduced,{load:()=>({...full,material:'wrong'})}).batch.length,32)
  assert.equal(batch([...reduced,fixture(7)],{load}).batch.length,32)
  assert.deepEqual(seen,[full.ticket,full.ticket])
})
