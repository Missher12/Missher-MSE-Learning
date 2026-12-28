/**
 * Real deterministic checkers — actual programs, not claims.
 *
 * A checker turns an objective fact about the world into pass/fail with a bounded reason code.
 * Exit code 0 of an arbitrary command and model prose never reach this path; only the checker's
 * own evaluation does. Results carry counts and reason codes only — never file contents.
 */
import { OP, run, kernel, textWords, record, evidenceTask } from './mse-core.mjs'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isAbsolutePath, relativeInside } from './paths.mjs'
import { buildPythonReceiptBirthProof, capsuleValid, pythonCheckFailureProofValid,
  pythonReceiptBirthProofValid, pythonReceiptCheckFailureProofValid } from '../src/failure-evidence.mjs'

const MAX_FILE_BYTES = 256 * 1024

function safeFile(root, rel) {
  if (typeof root !== 'string' || root === '' || typeof rel !== 'string' || rel === '' || rel.length > 512
    || rel.includes('\u0000') || isAbsolutePath(rel)) return null
  const target = resolve(join(root, rel))
  const base = resolve(root)
  if (relativeInside(target, base) === null || target === base) return null
  try {
    if (relativeInside(realpathSync(target), realpathSync(base)) === null) return null
    const stat = statSync(target)
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null
    return readFileSync(target, 'utf8')
  } catch { return null }
}

/** Parses the file as JSON; a trailing comma is reported as the concrete reason. */
function jsonFileParses({ file, root } = {}) {
  const text = safeFile(root, file)
  if (text === null) return record(OP.development,[2,0,null])
  const size = Buffer.byteLength(text)
  try { JSON.parse(text) }
  catch(error){
    const trailing=/Expected double-quoted property name|Unexpected token ','/iu.test(String(error?.message))
    return record(OP.development,[2,0,size,false,trailing])
  }
  return record(OP.development,[2,0,size,true])
}

export const CHECKERS = Object.freeze({ 'json-file-parses-v1': jsonFileParses })

const DEVELOPMENT_CHECK_IDS = Object.freeze({
  nodeTest: 'node-test-runner-spec-v1',
  typeScript: 'typescript-noemit-v1',
  pytest: 'pytest-summary-v1',
  pythonJson: 'python-json-loader-v1',
  pythonReceipt: 'python-receipt-contract-v1',
})
export function isKnownNativeCheckerId(checkId) {
  return typeof checkId==='string' && checkId.length<=128 && record(OP.assessment,[8,checkId])
}
const ids = [null, DEVELOPMENT_CHECK_IDS.nodeTest, DEVELOPMENT_CHECK_IDS.typeScript,
  DEVELOPMENT_CHECK_IDS.pytest, DEVELOPMENT_CHECK_IDS.pythonJson]
function developmentCommandSpec(command, receipt = false) {
  if (typeof command !== 'string' || command.length > 4096) return null
  const [kind, permitted] = run(OP.command, textWords(command))
  if (!kind || receipt && !permitted) return null
  const [executable, ...args] = command.trim().split(/\s+/u)
  if (receipt) return { executable, scriptPath: args[0].replace(/^\.\//u, '') }
  if (kind === 4) return { checkId: ids[kind], executable, scriptPath: args[0], arguments: args }
  return { checkId: ids[kind], arguments: args }
}

/** Exact normalized verification matcher shared by stored lessons and observed foreground calls. */
export function developmentCheckIdForCommand(command) {
  return developmentCommandSpec(command)?.checkId ?? null
}

export function developmentCheckMatchesVerification(verificationCheck, command) {
  if(typeof verificationCheck!=='string'||typeof command!=='string'||verificationCheck.length>4096||command.length>4096)return false
  return record(OP.assessment,[5,verificationCheck,command])
}

/** Parse one direct Python script command without shell wrappers or extra arguments. */
export function pythonCommandSpec(command) {
  const spec = developmentCommandSpec(command)
  return spec?.checkId === DEVELOPMENT_CHECK_IDS.pythonJson ? spec : null
}

/** Parse the one supported receipt entry command; paired coverage is derived from its directory. */
export function pythonReceiptCommandSpec(command) {
  return developmentCommandSpec(command, true)
}

// Only retain the three evidence records and ask for related audit rows by
// key. Never materialize a store, a request journal, or a live entry in WASM.
const rowLike=value=>value!==null && typeof value==='object' && !Array.isArray(value)
const brief=lesson=>rowLike(lesson)?{
  problemId:lesson.problemId,check:lesson.verification?.check,expected:lesson.verification?.expected,
  failurePattern:lesson.failurePattern,repairSteps:lesson.repairSteps,evidenceIds:lesson.evidenceIds,
  rootIds:lesson.rootCause?.evidenceIds,
}:null
const digestJson = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function lineage(action,lesson,problem,context){
  const {doc,entryId,version,entry,sourceAdmitted}=context
  const capsules=problem?.capsules
  const proof=entry?.pythonReceiptBirthProof
  const input={action,lesson:brief(lesson),hasProblem:rowLike(problem),pid:problem?.id,capsules,
    entryId,version,entry:{id:entry?.id,version:entry?.version,parentVersion:entry?.parentVersion,proof},
    doc:rowLike(doc)&&Object.getPrototypeOf(doc)===Object.prototype,canAdmit:typeof sourceAdmitted==='function'}
  return evidenceTask(13,input,(service,arg)=>{
    switch(service){
      case 1:return new RegExp(arg[0],'iu').test(arg[1])
      case 2:return capsuleValid(capsules[arg])
      case 3:{
        try{return [true,JSON.parse(capsules[arg].command)]}catch{return [false]}
      }
      case 4:{
        try{return sourceAdmitted(arg)===true}catch{return false}
      }
      case 5:{
        if(!Array.isArray(doc?.requests))return null
        const matches=row=>record(OP.lineage,[{kind:row?.kind,settled:row?.settled,terminal:row?.terminal,
          entryId:row?.entryId,problemId:row?.problemId,parentVersion:row?.parentVersion},arg])
        const rows=typeof doc.__requestSummaries==='function'?doc.__requestSummaries(matches):doc.requests.filter(matches)
        return rows.slice(0,2).map(({ticket,requestHash,sourceSessionId,problemId,entryId,parentVersion,evidenceIds})=>
          ({ticket,requestHash,sourceSessionId,problemId,entryId,parentVersion,evidenceIds}))
      }
      case 6:return pythonReceiptBirthProofValid(proof,arg)
      case 7:return buildPythonReceiptBirthProof(arg)
      case 8:{
        const [index,receipt,expected]=arg
        const verify=receipt?pythonReceiptCheckFailureProofValid:pythonCheckFailureProofValid
        return verify(capsules[index].checkProof,expected)
      }
      case 9:{
        const [id,key]=arg
        const e=doc?.checkEvents?.find(row=>row.id===id)
        const r=doc?.receipts?.find(row=>row.turnKey===key)
        const f=doc?.turnFacts?.find(row=>row.turnKey===key)
        return {event:e&&{checkId:e.checkId,passed:e.passed,entryId:e.entryId,entryVersion:e.entryVersion,
          turnKey:e.turnKey,kind:e.summary?.kind,reason:e.summary?.reason,hash:e.summary&&digestJson(e.summary)},
          receipt:r&&{outcome:r.outcome,settled:r.settled,offered:r.offered,methodFeedback:r.methodFeedback},
          fact:f&&{sessionId:f.sessionId,outcome:f.outcome}}
      }
      case 10:return arg[0].localeCompare(arg[1])<0
      case 11:{
        const previous=doc?.methodHistory?.find(row=>row.entryId===arg[0]&&row.version===arg[1])
        return previous&&{status:previous.status,lesson:brief(previous.lesson)}
      }
      default:throw Error('mse_unexpected_lineage_request')
    }
  })
}
export function pythonReceiptLessonBirthProofFor(lesson,problem,context={}){
  const result=lineage(2,lesson,problem,context)
  return result===true ? context.entry.pythonReceiptBirthProof : result
}
export function pythonReceiptLessonEvidenceSupported(lesson,problem,context={}){
  return lineage(1,lesson,problem,context)
}
export function pythonBOMLessonEvidenceSupported(lesson,problem,context={}){
  return lineage(0,lesson,problem,context)
}

/** Only project foreground metadata across the boundary first. Transfer
 * the bounded diagnostic after Rust has authenticated its execution shape. */
export function runDevelopmentChecker({ command, result } = {}) {
  const spec=developmentCommandSpec(command)
  const kind=spec===null?0:ids.indexOf(spec.checkId)
  const v=spec===null?null:result?.value
  const out=v?.stdout, err=v?.stderr
  const invalid=record(OP.development,[0,kind,{
    error:result?.isError,kind:v?.kind,absolute:typeof v?.cwd==='string'&&isAbsolutePath(v.cwd),
    timedOut:v?.timedOut,aborted:v?.aborted,signal:v?.signal,exitCode:v?.exitCode,
    stdout:typeof out?.text==='string'?out.text.length:null,outCut:out?.truncated,
    stderr:typeof err?.text==='string'?err.text.length:null,errCut:err?.truncated,
  }])
  return invalid??record(OP.development,[1,kind,v.exitCode,spec.arguments,out.text,err.text])
}

export function runChecker(checkId, params) {
  const checker = Object.hasOwn(CHECKERS, checkId) ? CHECKERS[checkId] : null
  if (checker === null) return { status: 'not_applicable', checkId, reason: 'unknown_checker' }
  return checker(params)
}
