// Host effects only. Independent measurements use the released planner,
// including the public adapter. The first blind request is made after
// capture and the kernel cannot resume discovery from that response.
import {cooperate} from './mse-core.mjs'
import {fingerprint} from './frontier-review.mjs'
import {checkSuite} from './order.mjs'
import {challenge,input} from './method-search.mjs'
import {compare,validateRelation,grader} from './method-judge.mjs'
import {planSelfImprovement as plan} from './self-improve.mjs'
import {search,suiteFor,recipeId,protectedIndices} from './method-language.mjs'

const nextTurn=()=>new Promise(done=>setImmediate(done))
const quiet=()=>{}
export function certificate(program,library,g){
  const base=suiteFor(library), proposed=suiteFor([...library,program])
  return cooperate(8,{protected:protectedIndices,baseline:fingerprint(base),suite:fingerprint(proposed)},(op,data)=>{
    switch(op){
      case 38: return data.every(i=>recipeId(proposed[i])===recipeId(base[i]))
      case 33: return validateRelation(program,library)
      case 39: return compare(g.score(base,data),g.score(proposed,data))
      case 40: return checkSuite(proposed)
      default: throw Error('mse_unexpected_request')
    }
  })
}

export async function nextMethod(library,{denied=[],guard=quiet,pause=nextTurn,progress=quiet,
    capture=quiet,noReuse=false}={}){
  guard()
  const g=grader(guard)
  const base=suiteFor(library)
  let previous
  function service(op,data){
    switch(op){
      case 30: previous=g.score(base,data);return
      case 31: progress(data);return
      case 32: {
        const [swaps,groups]=data
        const changed=base.slice()
        for(const [i,value] of swaps)changed[i]=value
        const diff=compare(previous,g.score(changed,groups))
        return [diff.ok,diff.added.length]
      }
      case 33: return validateRelation(data,library).ok
      case 34: return challenge(data,library,{guard,noReuse})
      case 35: capture(data);return
      case 36: return g.calls()
      case 37: return certificate(data,library,g)
      default: throw Error('mse_unexpected_request')
    }
  }
  return search(input(library,denied,noReuse,plan,base),{guard,pause,run:plan,service},7)
}
