import { OP, run, kernel, textWords, ordinal, record, evidenceTask } from './mse-core.mjs'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { MAX_STORE_BYTES } from '../src/store.mjs'
import { localDayKey } from './time.mjs'

const policy=(...args)=>record(OP.manifest,args)
let rules
function vocabulary(){
  if(!rules){
    const [id,...patterns]=policy(0)
    rules={id,matchers:patterns.map(s=>new RegExp(s,'iu'))}
  }
  return rules
}
export const MANIFEST_PREFLIGHT = 'MSE_MANIFEST_PREFLIGHT'
export const MANIFEST_BYTES = 256 * 1024
const sha=value=>createHash('sha256').update(value).digest('hex')
const size=value=>Buffer.byteLength(JSON.stringify(value))
export const workflowKey=parts=>sha(JSON.stringify([vocabulary().id,...parts]))

export function manifestTask(text){
  if(typeof text!=='string'||text.length>8192||!policy(3,text))return null
  const current=text.normalize('NFKC').replace(/\s+/gu,' ').trim()
  const [cn,en]=vocabulary().matchers
  const matched=cn.exec(current)??en.exec(current)
  const task=policy(4,matched?.groups.version,matched?.groups.private?.toLowerCase())
  return task&&{id:workflowKey(['version',task.target]),...task}
}

function manifestText(input) {
  if (!(typeof input === 'string' || Buffer.isBuffer(input))
    || Buffer.byteLength(input) > MANIFEST_BYTES) return null
  const text = typeof input === 'string' ? input : input.toString('utf8')
  return Buffer.isBuffer(input) && !Buffer.from(text).equals(input) ? null : text
}

// Preserve exact number tokens so changes past Number's precision cannot look unchanged.
class JsonNumber {
  constructor(text) { this.text = text }
}
const UNVERIFIED = Symbol('ambiguous manifest')
function uniqueKeys(text) {
  const names = new Map(), data = []
  for (const token of text.matchAll(/("(?:\\.|[^"\\])*")(\s*:)?|[{}\[\]]/gsu)) {
    if (token[0] === '{') data.push(0)
    else if (token[0] === '[') data.push(1)
    else if (token[0] === '}' || token[0] === ']') data.push(2)
    else if (token[2] !== undefined) data.push(3 + ordinal(names,JSON.parse(token[1])))
  }
  return !!run(OP.unique,data)[0]
}
function parse(text) {
  try {
    const parsed = JSON.parse(text, (_, value, context) => typeof value === 'number'
      ? new JsonNumber(context.source) : value)
    return uniqueKeys(text) ? parsed : UNVERIFIED
  } catch (error) { return error instanceof SyntaxError ? undefined : UNVERIFIED }
}
const same = (left, right) => {
  try { return isDeepStrictEqual(left, right) }
  catch { return false }
}

export function manifestPlan(input, task) {
  const text = manifestText(input)
  if (text === null || task === null) return null
  const original = parse(text)
  if (!kernel().manifest_plan(original !== null && typeof original === 'object' && !Array.isArray(original),
    typeof original?.version === 'string', original?.version === task.target,
    task.private === null || original?.private === task.private)) return null
  return { hash: sha(input), expected: { ...original, version: task.target } }
}

function verifiedCommaRepair(text, expected) {
  const comma = run(OP.comma,textWords(text))[0] - 1
  return comma !== -1 && same(parse(text.slice(0, comma) + text.slice(comma + 1)), expected)
}

export function manifestResult(input, plan) {
  const text = manifestText(input)
  if (text === null) return null
  const parsed = parse(text)
  const verdict = kernel().manifest_result(parsed !== UNVERIFIED, parsed !== undefined,
    parsed !== UNVERIFIED && parsed !== undefined && same(parsed, plan.expected),
    parsed === undefined && verifiedCommaRepair(text, plan.expected))
  const result=policy(5,verdict)
  return result&&{hash:sha(input),...result}
}

const ids=id=>['syntax','trailing-comma'].map(m=>workflowKey(['generation',id,m]))
export function workflowChecksValid(rows){
  if(!Array.isArray(rows)||!policy(6,rows.length)||!policy(2,rows.map(r=>r?.id)))return false
  return rows.every(r=>policy(1,r,ids(r.id),size(r)))
}

// Never serialize the whole store, even for a weekly report. The ABI
// transports at most one project and bounded references to other projects.
function evaluate(query,admitted,rows){
  return evidenceTask(22,query,(op,data)=>{
    switch(op){
      case 1:return !!admitted(data)
      case 2:return localDayKey(data)
      case 3:return workflowKey(data)
      case 4:return size(data)
      case 5:return typeof data==='number'?rows[data]:rows.find(r=>r.id===data)
      case 6:return rows.map(r=>[r.operation,size(r)])
      default:throw Error('mse_unexpected_workflow')
    }
  })
}
export function approvedWorkflowCheck(record,admitted,opportunity){
  return evaluate({op:0,record,opportunity},admitted)?record.rounds.at(-1):null
}
export function settleWorkflowCheck(policies,scope,proof,admitted){
  const updates=evaluate({op:1,scope,proof,length:policies.length,bytes:MAX_STORE_BYTES},admitted,policies)
  if(updates===null)return policies
  const prior=policies.find(r=>r.id===scope)
  return prior===undefined?[...policies,updates]:policies.map(r=>r===prior?updates:r)
}
export function workflowChecksView(policies=[],now,admitted){
  const week=new Date(now)
  week.setDate(week.getDate()-((week.getDay()+6)%7))
  const start=localDayKey(week)
  week.setDate(week.getDate()-7)
  return evaluate({op:2,now,length:policies.length,start,today:localDayKey(now),previous:localDayKey(week)},admitted,policies)
}
