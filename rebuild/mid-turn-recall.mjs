import { SENSITIVE_PATTERN, AUTHORITY_PATTERN } from '../src/failure-evidence.mjs'
import { OP,record } from './mse-core.mjs'

// ECMAScript normalization and regex are host primitives. Patterns,
// priorities, vocabulary, trigger limits and prompt assembly live in Rust.
const decide=(...args)=>record(OP.interlude,args)
const rules=decide(0)
const regex=source=>new RegExp(source,'iu')
const patterns=rules.patterns.map(regex)
const config=regex(rules.config),style=regex(rules.style)
const stages=rules.stages.map(({key,todo,change,prompt})=>({
  key,todo:regex(todo),...(change?{change:regex(change)}:{}),prompt
}))
export const MID_TURN_OPERATION_FIXTURE_IDS=Object.freeze(rules.operations)
export const MID_TURN_FAILURE_FIXTURE_IDS=Object.freeze(rules.failures)

export function plannedRecallStage(title){
  if(typeof title!=='string'||title.length>160||!decide(7,title))return null
  const text=title.normalize('NFKC').trim().replace(/\s+/gu,' ')
  return decide(4,text,text.toLowerCase(),stages.map(s=>s.todo.test(text)))
}
export function nativeFileChange(exec){
  const args=exec?.arguments
  if(args===null||typeof args!=='object')return null
  const types=Object.fromEntries(['file_path','content','old_string','new_string','path','file_text','new_str']
    .map(k=>[k,typeof args[k]==='string']))
  const match=decide(5,{name:exec.name,command:args.command,...types})
  if(!match)return null
  return {path:args[match[0]],text:match[1]===null?'':args[match[1]]}
}
export function fileRecallStages(change){
  const name=change.path.split(/[\\/]/u).at(-1)
  const configuration=config.test(name),styled=style.test(name)
  const text=styled&&!configuration?change.text.slice(0,65536):''
  return decide(6,configuration,styled,stages.map(s=>s.change?.test(text))).map(i=>stages[i])
}
export function classifyMidTurnFailure(failureCode,diagnostic=''){
  if(!decide(18,failureCode))return null
  const text=typeof diagnostic==='string'?diagnostic.slice(0,16384):''
  const blocked=SENSITIVE_PATTERN.test(text)||AUTHORITY_PATTERN.test(text.replace(/^\s*\x60{3}[^\n]*$/gmu,' '))
  return decide(1,failureCode,blocked,blocked?[]:patterns.map(p=>p.test(text)))
}
export const midTurnOperation=(id,features)=>decide(2,id,features)
export const midTurnRecallPrompt=(labels,trigger)=>decide(3,labels,
  (Array.isArray(trigger)?trigger:[trigger]).map(row=>row?.category))
