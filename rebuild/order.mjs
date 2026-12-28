// Bounded experiment on the deployed proposal selector. No file, model,
// training log or fault access. The only teacher is a clean planner call.
import assert from 'node:assert/strict'
import {planSelfImprovement as plan,actionSchema} from './self-improve.mjs'
import {rotated,verify} from './critic.mjs'
import {laboratory,record,OP} from './mse-core.mjs'
import {fingerprint} from './frontier-review.mjs'
import prior from './frontier-proof.mjs'
import history from './order-history.json' with {type:'json'}

const clone=structuredClone, key=JSON.stringify
export const instantiateOrder=rotated
const identity=item=>key(instantiateOrder(item,0,0))
export function checkSuite(suite,group=4){
  assert.ok(record(OP.conservation,[3,suite.length,new Set(suite.map(identity)).size]))
  const failures=[]
  for(const [n,t] of suite.entries()){
    const x=instantiateOrder(t,group,n)
    const issues=verify(x,plan(clone(x)))
    if(issues.length)failures.push({n,issues})
  }
  return {checks:suite.length,failures}
}
export function historical(){
  const seen=new Set()
  for(const c of history.failures){
    seen.add(c.batch)
    assert.equal(fingerprint(plan(c.compact)),c.expected)
    for(const x of [c.full,c.compact]){
      const original=plan(x)
      const reversed=clone(x)
      reversed.feedback.reverse()
      assert.deepEqual(plan(reversed),original)
      assert.deepEqual(verify(x,original),[])
    }
  }
  assert.ok(record(OP.conservation,[6,seen.size]))
  return seen.size
}
export async function learn({run=plan,guard=()=>{},pause=()=>new Promise(ok=>setImmediate(ok))}={}){
  const kept=history.keep.map(i=>prior.body.accepted[i])
  const source=history.failures[0].compact.feedback
  return laboratory(24,{schema:actionSchema,native:run===plan,kept,source},{run,guard,pause})
}
