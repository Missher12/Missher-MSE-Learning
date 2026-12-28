// The selector and the judge remain separate. No assessment faults, user
// records or tools can be passed to the proposal engine.
import {paired} from './method-pairs.mjs'
import {planSelfImprovement as plan,actionSchema} from './self-improve.mjs'
import {seedCases,programId,suiteFor,protectedIndices,search,experiment} from './method-language.mjs'

const pauseDefault=()=>new Promise(done=>setImmediate(done))
export function input(library,denied,noReuse,run,base=suiteFor(library)){
  // Do not encode the review record or original answers into discovery.
  const source=library.map(({id,parent,edits,remove,slot,control,challenge})=>({
    id,parent,edits,remove,slot,control,challenge:{operators:challenge?.operators,
      paired:{examples:challenge?.paired?.examples}}}))
  return {base,seeds:seedCases(),schema:actionSchema,library:source,protected:protectedIndices,
    signatures:library.map(m=>m.id===programId(m)),
    denied:[...denied],noReuse:!!noReuse,native:run===plan}
}
export async function synthesize(library,{guard=()=>{},pause=pauseDefault,run=plan,denied=[],noReuse=false}={}){
  return search(input(library,denied,noReuse,run),{guard,pause,run})
}
export function induce(library,{guard=()=>{},run=plan,denied=[]}={}){
  return experiment(1,input(library,denied,false,run),{guard,run})
}
export function challenge(method,library,{run=plan,guard=()=>{},noReuse=false}={}){
  return paired(2,method,library,{run,guard,noReuse})
}
