/**
 * The versioned problem-reflection contract (`mse-failure-lesson-v1`).
 *
 * A reflection over REAL failure evidence must produce an experience LINKED to that evidence:
 * an applicability condition, the failure pattern, a root-cause judgement labelled
 * `hypothesis`/`observed` with the exact evidence ids it used, 1–4 concrete repair steps, a
 * checkable verification, and a short recall instruction (≤480 UTF-8 B) that carries the fix and
 * the check — not a generic "check the input and retry".
 *
 * What the validator CAN prove: the contract shape, every byte bound, and that each cited evidence
 * id really is in the frozen request, plus that the lesson text shares concrete tokens with the
 * frozen evidence (grounding). What it deliberately cannot prove is that any natural-language
 * causality is correct — a structured lesson is an explicitly UNVALIDATED candidate; only an
 * objective host check later may credit it.
 *
 * Evidence absence is a first-class answer: an `abstained` result names the missing facts instead
 * of inventing a version, cause or executed repair.
 */
import { createHash } from 'node:crypto'
import { SENSITIVE_PATTERN, AUTHORITY_PATTERN } from './failure-evidence.mjs'
import { analyze } from './recall.mjs'

export const FAILURE_LESSON_SCHEMA = 'mse-failure-lesson-v1'
/** Request policy for a problem reflection that carries capsules (legacy policies stay as they are). */
export const FAILURE_LESSON_OUTPUT_POLICY = 'failure-lesson-reflection-v1'
export const FAILURE_LESSON_OUTPUT_TOKENS = 2048
export const FAILURE_LESSON_MAX_BYTES = 4096
export const FAILURE_INSTRUCTION_MAX_BYTES = 480
export const FAILURE_INSTRUCTION_MAX_CHARS = 240

import { OP, record } from '../rebuild/mse-core.mjs'
const call=(...args)=>record(OP.lesson,args)
const hash=text=>createHash('sha256').update(text).digest('hex')
function screened(value) {
  const items=[value?.applicability,value?.failurePattern,value?.instruction,
    value?.rootCause?.summary,value?.verification?.check,value?.verification?.expected]
  for(const list of [value?.missing,value?.repairSteps]) if(Array.isArray(list))for(const text of list)items.push(text)
  return items.filter(t=>typeof t==='string'&&(SENSITIVE_PATTERN.test(t)||AUTHORITY_PATTERN.test(t)))
}
export function evidenceTokenHashes(capsules) {
  const tokens=[]
  for(const c of capsules??[]) for(const text of [c.message,c.command]) {
    if(typeof text==='string' && text.length)tokens.push(analyze(text).keys)
  }
  return call(3,tokens).map(hash)
}
export function validateFailureLessonOutput(result,{evidenceIds,tokenHashes}={}) {
  const request=call(0,result,evidenceIds,screened(result))
  if (!request.lesson) return request
  const {lesson,fixes}=request
  const facts=new Map()
  const tokens=texts=>texts.flatMap(t=>analyze(t).keys.map(term=>{
    if (!facts.has(term))facts.set(term,[term,term.toLocaleLowerCase('und'),tokenHashes?.includes(hash(term))])
    return facts.get(term)
  }))
  return call(1,Buffer.byteLength(JSON.stringify(lesson)),tokens([lesson.instruction]),tokens(fixes),lesson)
}
export function failureLessonValid(value) {
  let bytes
  try{bytes=Buffer.byteLength(JSON.stringify(value))}catch{return false}
  return call(2,value,screened(value),bytes)
}
