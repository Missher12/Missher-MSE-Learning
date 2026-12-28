/**
 * Bounded failure evidence: extraction from trusted host tool results, scrubbing BEFORE any
 * persistence or prompt use, deterministic UTF-8 bounds and validation.
 *
 * The problem ledger (src/problems.mjs) stores ONE optional capsule per observation under
 * `problem.capsules`. A capsule carries only what the host itself observed about the failure —
 * exit code, restricted failure class, a scrubbed command/parameter summary, and the first part of
 * a bounded diagnostic. The DSH observer may form it from complete stdout/stderr after its
 * workspace-material screen; capsule sanitization then replaces secrets, absolute paths, URLs,
 * emails and instruction-injection text with safe placeholders. Technical value (error words,
 * file names with extensions, positions like `:12:3`, exit codes) is deliberately KEPT: an evidence
 * record that only says "non-zero exit" cannot ground a specific reflection.
 *
 * Bounds are part of the contract, not tuning:
 *  • one serialized capsule is at most CAPSULE_MAX_BYTES (2048 UTF-8 B);
 *  • each problem keeps at most the newest CAPSULES_PER_PROBLEM (3) distinct-event capsules;
 *  • each problem keeps its newest CAPSULES_PER_PROBLEM (3) distinct-event capsules. There is no
 *    ledger-wide capsule quota: adding an unrelated problem must not erase evidence from an older
 *    one. The chunked store bounds each object independently.
 *
 * Identity rules:
 *  • a capsule id is deterministic from (host event id, tool, failure class, diagnostic signature),
 *    so re-delivering the same call adds no new capsule;
 *  • the SIGNATURE hashes the scrubbed diagnostic, so the same recurring cause aggregates while two
 *    different causes under the same tool/class/task stay different problems;
 *  • observations WITHOUT a signature (older records, or hosts that captured no diagnostic) keep the
 *    pre-existing aggregation key — a new identity never rewrites old history.
 */
import { createHash } from 'node:crypto'

export const FAILURE_EVIDENCE_FORMAT = 1
export const CAPSULE_MAX_BYTES = 2048
export const CAPSULES_PER_PROBLEM = 3
export const CAPSULE_MESSAGE_CHARS = 512
export const CAPSULE_COMMAND_CHARS = 160

import { OP, record } from '../rebuild/mse-core.mjs'

const call=(...values)=>record(OP.capsule,values)
const policy=call(0)
export const PYTHON_RECEIPT_BIRTH_PROOF_MAX_BYTES = 2048
export const SENSITIVE_PATTERN = new RegExp(policy.sensitive, 'iu')
export const AUTHORITY_PATTERN = new RegExp(policy.authority, 'iu')
export const FAILURE_CLASS_VOCABULARY = Object.freeze(policy.classes)
const stack = new RegExp(policy.stack, 'iu')
const unsafe=text=>typeof text==='string' && (SENSITIVE_PATTERN.test(text)||AUTHORITY_PATTERN.test(text))
const hash=text=>createHash('sha256').update(text).digest('hex')
const fingerprint=value=>hash(JSON.stringify(value))
const commandHash=command=>fingerprint(record(OP.proof,[4,0,command]))
const size=value=>{try{return Buffer.byteLength(JSON.stringify(value))}catch{return Infinity}}

// The Rust codec emits ordered hash input and the exact closed constructor.
// Native JSON.stringify and SHA-256 remain the original on-disk codecs.
const JSON_CHECK=0,RECEIPT_CHECK=1,RECEIPT_BIRTH=2
function seal(kind,input) {
  const proof=record(OP.proof,[0,kind,input])
  if (!proof) return null
  proof.commandHash=commandHash(input.command)
  if (Object.hasOwn(proof,'summaryHash')) proof.summaryHash=fingerprint(input.summary)
  const tuple=record(OP.proof,[1,kind,proof])
  if (!tuple) return null
  proof.seal=fingerprint(tuple)
  return verify(kind,proof,{}) ? proof : null
}
function verify(kind,proof,expected) {
  if (!proof || typeof proof!=='object') return false
  const tuple=record(OP.proof,[2,kind,proof,expected,size(proof)])
  if (!tuple) return false
  return record(OP.proof,[3,kind,proof,fingerprint(tuple),
    expected.command===undefined?undefined:commandHash(expected.command),
    expected.summary===undefined||kind===RECEIPT_BIRTH?undefined:fingerprint(expected.summary)])
}
export function buildPythonCheckFailureProof(input={}) {return seal(JSON_CHECK,input)}
export function buildPythonReceiptCheckFailureProof(input={}) {return seal(RECEIPT_CHECK,input)}
export function buildPythonReceiptBirthProof(input={}) {return seal(RECEIPT_BIRTH,input)}
export function pythonCheckFailureProofValid(proof,expected={}) {return verify(JSON_CHECK,proof,expected)}
export function pythonReceiptCheckFailureProofValid(proof,expected={}) {return verify(RECEIPT_CHECK,proof,expected)}
export function pythonReceiptBirthProofValid(proof,expected={}) {return verify(RECEIPT_BIRTH,proof,expected)}

// Use the ECMAScript RegExp implementation for stored /iu semantics. Only
// one reviewed placeholder invokes a callback, with no eval or dynamic code.
const compile=spec=>spec.map(([source,flags,to])=>[new RegExp(source,flags),
  to==='@path'?segment=>call(1,segment):to])
const scrub=compile(policy.scrub),collapse=compile(policy.collapse)
function replace(text,steps){
  for(const [pattern,replacement] of steps) text=text.replace(pattern,replacement)
  return text
}
export function sanitizeDiagnosticText(raw,{maxChars=CAPSULE_MESSAGE_CHARS}={}) {
  if(typeof raw!=='string') return null
  const max=Number(maxChars)
  const scrubbed=replace(raw,scrub).trim()
  // A code point can span at most two UTF-16 units. Keep a complete prefix
  // even when the host handed us a multi-megabyte diagnostic.
  const text=call(2,max>=0?scrubbed.slice(0,Math.ceil(max)*2+2):scrubbed,max)
  return call(3,text,unsafe(text))
}
export function diagnosticSignature({failureClass,exitCode,message}) {
  if(typeof message!=='string') return null
  const core=replace(message.split(stack,1)[0],collapse).trim()
  const tuple=call(4,core.normalize('NFKC').toLocaleLowerCase('und'),failureClass,exitCode)
  return tuple===null?null:fingerprint(tuple)
}
const validCheck=proof=>pythonCheckFailureProofValid(proof)||pythonReceiptCheckFailureProofValid(proof)
export function buildFailureCapsule(input={}) {
  if (!input || typeof input!=='object' || Object.getPrototypeOf(input)!==Object.prototype) return null
  const {eventId,at,toolName,failureClass,exitCode,checkId,originSessionId,turnKey,checkEventId,checkProof}=input
  const facts=call(5,{eventId,at,toolName,failureClass,exitCode,checkId,originSessionId,turnKey,checkEventId})
  if(!facts) return null
  const message=sanitizeDiagnosticText(input.message)
  const command=sanitizeDiagnosticText(input.command,{maxChars:CAPSULE_COMMAND_CHARS})
  const signature=diagnosticSignature({failureClass,exitCode:facts.exitCode,message})
  const valid=validCheck(checkProof)
  const [tuple,capsule]=call(6,facts,signature,hash(eventId),command,message,valid,valid?checkProof:null)
  capsule.id=fingerprint(tuple)
  const fixed=size({...capsule,command:null,message:null})-8
  const fields=call(7,fixed,capsule.message,capsule.command)
  if(!fields) return null
  capsule.message=fields[0]
  capsule.command=fields[1]
  return capsule
}

export function failureCapsuleFromHostResult({exec,result,event,at=0,failureClass=null}={}) {
  const value=result?.value
  const stderr=value?.stderr?.text
  let args=[]
  const raw=event?.data?.arguments
  if (typeof raw==='string') {
    try {
      const parsed=JSON.parse(raw)
      if(parsed && typeof parsed==='object' && Object.getPrototypeOf(parsed)===Object.prototype)
        args=Object.entries(parsed).map(([k,v])=>[k,typeof v,
          typeof v==='number'||typeof v==='string'?String(v):null])
    }catch{ /* No decoded arguments available. */ }
  }
  const projection=call(10,{host:!!(exec&&result),id:exec?.callId,signal:exec?.signal?.aborted,
    cancelled:value?.cancelled,aborted:value?.aborted,error:result?.isError,code:result?.error?.info?.code,
    class:failureClass,timedOut:value?.timedOut,timeout:value?.timeout,exit:value?.exitCode,
    stderr:typeof stderr==='string',args})
  if(!projection)return null
  return buildFailureCapsule({eventId:exec.callId,at,toolName:exec.name,failureClass:projection.failureClass,
    exitCode:value?.exitCode,message:projection.useStderr?stderr:result.error?.message,command:projection.command})
}
export function capsuleValid(capsule) {
  if(!capsule || typeof capsule!=='object')return false
  return call(8,capsule,[unsafe(capsule.command),unsafe(capsule.message)],validCheck(capsule.checkProof),size(capsule))
}
export const capsuleBytes = capsule => Buffer.byteLength(JSON.stringify(capsule), 'utf8')
export const capsulesByteTotal = loop => loop.problems.reduce(
  (sum, row) => sum + (row.capsules ?? []).reduce((s, capsule) => s + capsuleBytes(capsule), 0), 0)

export function appendCapsuleToRow(row,capsule) {
  const capsules=row.capsules??[]
  const dropped=call(9,capsules.map(c=>c.id),capsule.id)
  if (dropped===null)return 'duplicate'
  if (dropped)row.capsuleDropped=(row.capsuleDropped??0)+dropped
  row.capsules=[...capsules,capsule].slice(dropped)
  return 'appended'
}
