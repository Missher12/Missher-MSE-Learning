import assert from 'node:assert/strict'
import test from 'node:test'
import { compatible,feature,select } from './selective-search.mjs'

const deck = Array.from({length:14},(_,i)=>({ id:String(i),tags:['scalar','case'+i] }))
const accepted = id=>Number(id)%2===0
const outcomes = Object.fromEntries(deck.map(p=>[feature(p),accepted(p.id)]))
const signs = new Map(Object.entries(outcomes).slice(0,6))
const bank = ['a','b'].map(task=>({task,outcomes,patterns:[[feature(deck[13])]]}))

test('count distinct prior tasks and already paid probes, never self or one sided evidence',()=>{
  assert.equal(compatible('t',bank,signs).length,2)
  assert.equal(compatible('a',bank,signs).length,0)
  assert.equal(compatible('t',[bank[0],bank[0]],signs).length,0)
  assert.throws(()=>compatible('t',[bank[0],{...bank[0],patterns:[]}],signs),/conflicting history/u)
  assert.equal(compatible('t',bank,new Map([...signs].slice(1))).length,0)
  const one = new Map(Object.entries(outcomes).filter(([,v])=>v))
  assert.equal(compatible('t',bank,one).length,0)
  assert.equal(compatible('t',bank,new Map(signs).set(feature(deck[0]),false)).length,0)
})

function run(control,archive=bank,portfolio=new Set()) {
  const paid = []
  const result = select({task:'t',deck,budget:{proposals:6,probes:3},control,archive,portfolio,
    evaluate:ids=>ids.map(id=>{
      paid.push(id)
      return { id,hits:[accepted(id)?'accept':'reject'],accepted:accepted(id) }
    })})
  assert.equal(paid.length,18)
  assert.deepEqual(paid,result.attempts.flatMap(a=>a.ids))
  assert.equal(result.probeCount,paid.length)
  assert.ok(result.attempts.includes(result.selected))
  return {paid,pick:result.selected.ids,reason:result.reason}
}

test('unsupported or exhausted advice follows the original cold schedule including its last choice',()=>{
  const cold = run('reset')
  const warm = run('selective')
  assert.equal(warm.reason,'transfer')
  assert.deepEqual(warm.paid.slice(0,15),cold.paid.slice(0,15))
  assert.deepEqual(run('selective',bank.slice(1)),{...cold,reason:'insufficient'})
  assert.deepEqual(run('selective',bank,new Set([feature(deck[13])])),{...cold,reason:'covered'})
})
