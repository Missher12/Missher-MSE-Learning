// A single opt-in cycle. Training and the independent transfer gate have
// different goals. A rejected candidate cannot propose its own replacement.
import assert from 'node:assert/strict'
import {fingerprint} from './frontier-review.mjs'
import {checkSuite} from './order.mjs'
import {challenge,synthesize,induce} from './method-search.mjs'
import {compare,validateRelation,grader} from './method-judge.mjs'
import {compile,caps,suiteFor,programId,recipeId,protectedIndices} from './method-language.mjs'

const nextTurn=()=>new Promise(done=>setImmediate(done))
const train=[0], holdout=[1,2,3,4]
const quiet=()=>{}
function replace(suite,m,library){
  const changed=suite.slice()
  const {treatment,contrast}=compile(m,library)
  changed[m.slot]=treatment
  if(m.control!==null)changed[m.control]=contrast
  return changed
}
function summary(compare){
  return {before:compare.before,after:compare.after,lost:compare.lost.length,
    gained:compare.added.length,labels:[...new Set(compare.added.map(s=>s.split('/')[1]))].sort()}
}
export function certificate(program,library,g){
  const base=suiteFor(library)
  const proposed=suiteFor([...library,program])
  for(const s of protectedIndices)assert.equal(recipeId(proposed[s]),recipeId(base[s]))
  const relation=validateRelation(program,library)
  const compareGroup=groups=>compare(g.score(base,groups),g.score(proposed,groups))
  const practice=compareGroup(train)
  const transfer=compareGroup(holdout)
  assert.deepEqual(checkSuite(proposed),{checks:48,failures:[]})
  return {approved:relation.ok&&practice.ok&&transfer.ok,
    baseline:fingerprint(base),suite:fingerprint(proposed),relation,
    practice:summary(practice),transfer:summary(transfer)}
}
export async function nextMethod(library,{denied=[],guard=quiet,pause=nextTurn,progress=quiet,
    capture=quiet,noReuse=false}={}){
  guard()
  assert.ok(library.length<caps.programs)
  const g=grader(guard)
  const base=suiteFor(library)
  const previous=g.score(base,train)
  const totals={search:0,assessed:0,proposed:0,relations:0,checks:0}
  const tested=new Set(denied)
  let candidate=null
  for(const strategy of ['search','predicate']){
    progress(strategy)
    const draft=strategy==='search'?await synthesize(library,{guard,pause,denied,noReuse}):
      induce(library,{guard,denied})
    totals.search+=draft.calls
    totals.proposed+=draft.pool.length
    const eligible=[]
    for(const [index,item]of draft.pool.entries()){
      if(index%4===0){await pause();guard()}
      if(tested.has(item.id))continue
      tested.add(item.id)
      const diff=compare(previous,g.score(replace(base,item,library),train))
      totals.assessed++
      if(!diff.ok)continue
      totals.relations++
      if(validateRelation(item,library).ok)eligible.push({item,gain:diff.added.length})
    }
    // Blind comparison is called once, after selecting and freezing the winner.
    if(!eligible.length)continue
    eligible.sort((a,b)=>b.gain-a.gain||b.item.score-a.item.score||a.item.id.localeCompare(b.item.id))
    const best=eligible[0].item
    const learned=challenge(best,library,{guard,noReuse})
    totals.search+=learned.calls
    candidate={...best,challenge:learned}
    capture({stage:library.length,strategy,pool:draft.pool,best:best.id})
    break
  }
  totals.checks=g.calls()
  if(!candidate)return {type:'stop',why:'no-gain',totals}
  progress('validation')
  await pause();guard()
  assert.equal(candidate.id,programId(candidate))
  const proof=certificate(candidate,library,g)
  totals.checks=g.calls()
  if(!proof.approved)return {type:'stop',why:'failed-transfer',rejected:candidate.id,proof,totals}
  return {type:'accept',method:candidate,proof,totals}
}
