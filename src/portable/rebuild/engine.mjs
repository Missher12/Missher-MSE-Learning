import { kernel, OP, run, asString, textWords, textFields, record, evidenceTask } from './mse-core.mjs'

import { isDeepStrictEqual } from 'node:util'
/**
 * mse-rebuild engine — one direct chain, no old-core state machines.
 *
 *   observe (user correction | real tool fact | cancellation | turn fact)
 *     → prepare (0.16.1: ≤2 methods + ≤1 guard, total ≤3 / 768 B per turn, same-turn dedup)
 *     → complete (persistent per-turn settlement: outcome + evidence hash, idempotent)
 *     → reflect / revise (structured lesson over FROZEN capsules; recurrence attributed to the
 *        CURRENT turn's injected versions + signature; a rewording with the same steps/check is
 *        not a new method)
 *     → reviewDay (daily digest with per-day processing boundaries and a persisted summary)
 *
 * Reused unchanged: src/problems.mjs (bounded failure ledger + capsules), src/failure-evidence.mjs
 * (scrubbing/bounds), src/failure-lessons.mjs (mse-failure-lesson-v1 contract), src/recall.mjs
 * (analyze). Nothing here imports src/index.mjs.
 *
 * Kept safety, in direct form: one in-flight slot; the audit row is written BEFORE dispatch and
 * freezes the exact facts (evidence ids, token hashes, parent version, route identity, material
 * key) the answer will be judged against; unknown cost is recorded and NEVER re-issued
 * automatically, across restarts included; one audited human retry per known-failed material;
 * objective checker results bound to the specific injected version, deduplicated by event id;
 * pause / route change / dispose never commit.
 */
import { createHash, randomUUID } from 'node:crypto'
import { check, LearningError } from '../src/store.mjs'
import { analyze } from '../src/recall.mjs'
import { sanitizeDiagnosticText, buildFailureCapsule, buildPythonCheckFailureProof,
  buildPythonReceiptCheckFailureProof,
  appendCapsuleToRow,
  SENSITIVE_PATTERN, AUTHORITY_PATTERN } from '../src/failure-evidence.mjs'
import { validateFailureLessonOutput, evidenceTokenHashes } from '../src/failure-lessons.mjs'
import { observeInState, linkCandidateInState }
  from '../src/problems.mjs'
import { MemoryStore, midRead, importOldLessons, entryIdFor, digestOf, memoryOf, ROLLBACK,
  boundedUnits, upgradeDocFormat, noCommit, MID_TURN_RECEIPT_LIMIT,
  requestForDoc, requestSummaryForDoc, latestRequestForMaterialDoc, requestSummariesForDoc,
  hasInFlightRequests, inFlightRequestRows, hasBackgroundWorkInputs }
  from './memory.mjs'
import { isMemoryStorageError } from './storage.mjs'
import { v6DocumentFits, v6StrategyHistoryKey } from './storage-v6.mjs'
export { pathInside } from './paths.mjs'
import { mechanismKey, resolveMethodVersion, versionWindow, ensureMethodStats, archiveVersion,
  selectHistory, renderHistoryPrompt, historyCapacity, methodNeedsGuard, guardSummary,
  historyAdmission, historyRowPreview, methodAttribution, creditWindow, editionSources,
  sourceSnapshot }
  from './evolution.mjs'
import { projectTidySelection, compareTidyReceipt } from './idle-tidy.mjs'
import { workflowChecksView } from './workflow-checks.mjs'
import { compareRecallWithUserRulePriority } from './recall-user-rule-priority.mjs'
import { compareRecallWithUserRulePriorityByTokens, RECALL_TOKEN_UNIT, resolveRecallBudget,
  selectMidTurnRecallByTokens } from './recall-budget.mjs'
import { MAX_RECALL_TOKEN_BUDGET, MIN_RECALL_TOKEN_BUDGET } from './recall-budget-constants.mjs'
import { selectMidTurnRecall } from './mid-turn-selection.mjs'
import { RECALL_QUALIFICATION } from './recall-qualification.mjs'
import { addAdaptiveCandidate, competeAdaptiveCandidate, adaptiveQueryFeatures,
  adaptiveQueryKey, adaptiveTaskFeatures, narrowAdaptivePolicy,
  synthesizeAdaptiveTaskCandidates } from './adaptive-recall.mjs'
import { pythonBOMLessonEvidenceSupported,
  pythonReceiptLessonBirthProofFor, pythonReceiptLessonEvidenceSupported }
  from './checker.mjs'
import { replayAdaptivePolicy } from './adaptive-replay.mjs'
import { policyCollation } from './adaptive-selection.mjs'
import { localDayKey } from './time.mjs'
import { batchExperience, chooseDigestBatch, digestEvidence, improvementView, splitAttempt, strategies, distinguishFailures } from './improvement-evidence.mjs'
import { projectActivity } from './activity.mjs'

export const DEFAULT_CONTEXT_BYTES = 768
const DIGEST_MAX_TOKENS = 4096
export const MAX_LESSONS_PER_TURN = 3 // 0.16.1: up to 2 methods + 1 guard
const hash = text => createHash('sha256').update(text).digest('hex')
const isPlainObject = value => value !== null && typeof value === 'object'
  && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
const hex64 = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)
const scopeOf = projectKey => hash(JSON.stringify(projectKey === undefined || projectKey === null
  ? ['instance'] : ['project', String(projectKey)]))
const environmentOf = value => hash(String(value ?? 'default'))
const turnKeyOf = (sessionId, turnId) => hash(JSON.stringify([String(sessionId), String(turnId)]))
const sessionKeyOf = sessionId => digestOf(String(sessionId))
const strategyScopeOf = (scope, environment) => digestOf([scope, environment])
const storageFailure = error => error instanceof LearningError
  || ['state_unavailable', 'invalid_memory', 'invalid_store', 'capacity', 'ENOSPC', 'EIO', 'EACCES',
    'EROFS'].includes(error?.code)
const ballot=(...args)=>record(OP.ballot,args)
const mid=(...args)=>record(OP.interlude,args)
const numberValue=x=>typeof x==='number'?x:NaN
const turnState=(doc,turnKey)=>({
  receipts:doc.receipts.filter(r=>r.turnKey===turnKey).map(r=>r.settled),
  facts:doc.turnFacts.filter(f=>f.turnKey===turnKey).map(f=>f.outcome),
})
const materialPolicy=(...args)=>record(OP.materials,args)
const observedRouteFor=(sessionId,route)=>materialPolicy(0,sessionId,route)
const capsuleSource=({originSessionId,turnKey})=>({originSessionId,turnKey})
const capsuleRecord=({message,command,toolName,failureClass})=>({message,command,toolName,failureClass})
const materialKeyFields=({kind,problemId,entryId,digestDay,text})=>({kind,problemId,entryId,digestDay,text})
const strategyMethodMaterial=({applicability,instruction,lesson})=>JSON.stringify(materialPolicy(2,{applicability,instruction,lesson}))
const strategyFailureMaterial=c=>JSON.stringify(materialPolicy(1,capsuleRecord(c)))
const assess=(...args)=>record(OP.assessment,args)
const offerProjection = selection => (selection?.offered ?? []).map(row =>
  ({ id: row.id, version: row.version, mode: row.mode }))
const adaptiveProbeTrace = probe => ({ turnKey: probe.turnKey,
  activePolicies: [...(probe.activePolicies ?? [])],
  shadowPolicies: [...(probe.shadowPolicies ?? [])],
  controlPolicies: [...(probe.controlPolicies ?? [])],
  offered: offerProjection({ offered: probe.offered }),
  baselineOffers: offerProjection({ offered: probe.baselineOffers }), at: probe.at })
const midTurnReceiptsForCall=(doc,turnKey,callSeq)=>{
  const rows=doc.midTurnReceipts.filter(row=>row.turnKey===turnKey)
  return assess(3,rows.map(row=>row.promptSeq),callSeq).map(i=>rows[i])
}
const feedbackSeenForTurn=(doc,turnKey,id,version,kind)=>assess(4,
  [...doc.receipts,...doc.midTurnReceipts].filter(row=>row.turnKey===turnKey)
    .flatMap(row=>row.methodFeedback??[]),id,version,kind)
function bindOffer(doc,turnKey,receipt,mids,index,id,version){
  if(index===0)return methodAttribution(doc,receipt,id,version)
  const outcome=doc.turnFacts.find(row=>row.turnKey===turnKey)?.outcome??null
  return methodAttribution(doc,{turnKey,offered:mids[index-1].offered,settled:outcome!=null,outcome},id,version)
}
const detect=(...args)=>record(OP.detection,args)
const policyProjection=({id,schema,features,excludedFeatures,mode,entryId,version,scope,qualification,
  objective,firstSession,firstQuery,familyGeneration,parentId,budget})=>({id,schema,features,excludedFeatures,
  mode,entryId,version,scope,qualification,objective,firstSession,firstQuery,familyGeneration,parentId,budget})
const entryProjection=entry=>entry&&({id:entry.id,version:entry.version,type:entry.type,status:entry.status,
  lesson:entry.lesson!=null,visibility:entry.visibility,originScope:entry.originScope,originEnvironment:entry.originEnvironment,
  problemId:entry.lesson?.problemId,signature:entry.problemSignature,recurrences:entry.recurrences})
const adaptivePolicyTarget=(doc,policy)=>{
  const entry=doc.entries.find(row=>row.id===policy?.entryId&&row.version===policy?.version)
  return detect(0,entryProjection(entry),{objective:policy?.objective})?entry:null
}
function matchingCurrentMethods(doc,{problemId,signature,projectScope,environment,allowGuardedVersions=[]}){
  const candidates=doc.entries.filter(entry=>entry.lesson?.problemId===problemId||entry.problemSignature===signature)
  const matches=detect(1,candidates.map(entryProjection),{problemId,signature,projectScope,environment,allowGuardedVersions})
  return distinguishFailures(matches.map(i=>candidates[i]),problemId,signature)
}
function adaptiveMethodVersion(doc, entryId, version) {
  const resolved = resolveMethodVersion(doc, entryId, version)
  if (resolved !== null) return resolved
  const record = doc.__getMethodHistory?.(entryId, version)
  return record === undefined ? null : { kind: 'history', record }
}

const roster=(...args)=>record(OP.roster,args)
const fixedRow=({turnKey,scope,qualification,id,version,mode})=>({turnKey,scope,qualification,id,version,mode})
const openTurn=(doc,row)=>[doc.receipts.find(item=>item.turnKey===row.turnKey)?.settled,
  doc.turnFacts.find(item=>item.turnKey===row.turnKey)?.outcome]
const targetFacts=(doc,p)=>entryProjection(doc.entries.find(e=>e.id===p.entryId&&e.version===p.version))
const qualification=RECALL_QUALIFICATION.id
function pruneAdaptiveState(doc) {
  const adaptive=doc.recallStrategy.adaptive
  const {policies,probes}=adaptive
  const plan=evidenceTask(27,{action:0,policies:policies.map(policyProjection),qualification,
    targets:policies.map(p=>targetFacts(doc,p)),turns:probes.map(r=>openTurn(doc,r))},(op,i)=>{
    if(op!==1)throw Error('mse_unexpected_request')
    const p=policies[i]
    return adaptiveMethodVersion(doc,p.entryId,p.version)?.record.lesson?.problemId
  })
  adaptive.policies=plan.kept.map(i=>policies[i])
  archiveAdaptivePolicies(doc,plan.archived.map(i=>policies[i]))
  adaptive.probes=plan.probes.map(i=>probes[i])
  adaptive.decisions=adaptive.decisions.slice(-plan.decisions)
}
// Membership probes and object edits stay on the writer's draft. The
// Rust archive plan selects the rows and decides the shared capacity.
function archiveRows(history,rows,keyOf,stored,incoming,state){
  const known=new Set(history.map(keyOf))
  return evidenceTask(27,{action:3,outgoing:rows.length,incoming:incoming?.length,fixed:!!state},(op,i)=>{
    switch(op){
      case 4:return known.has(keyOf(rows[i]))
      case 5:return stored(rows[i])===true
      case 6:history.push(rows[i]);known.add(keyOf(rows[i]));return
      case 7:return stored(incoming[i])===true
      case 8:return state.rows.length
      default:throw Error('mse_archive_request')
    }
  })
}
function archiveAdaptivePolicies(doc,policies) {
  if(!policies.length)return
  archiveRows(doc.adaptiveHistory??=[],policies,p=>p.id,p=>doc.__hasArchivedAdaptivePolicy?.(p.id))
}
function makeAdaptivePolicyRoom(doc,needed=1) {
  const adaptive=doc.recallStrategy.adaptive
  const {policies}=adaptive
  const observed=adaptive.probes.flatMap(row=>[
    ...(row.activePolicies??[]),...(row.shadowPolicies??[]),...(row.controlPolicies??[]),
    ...(row.pending??[]).map(signal=>signal.policyId),...(row.comparisons??[]).map(v=>v.policyId)])
  const plan=roster(0,{needed,observed:[...new Set(observed)],
    policies:policies.map(({id,schema,mode,familyId})=>({id,schema,mode,familyId}))})
  for(const group of plan.groups)archiveAdaptivePolicies(doc,group.map(i=>policies[i]))
  if(plan.groups.length)adaptive.policies=plan.kept.map(i=>policies[i])
  return plan.ok
}
function adaptiveDecision(adaptive,row) {
  const [append,bound]=roster(3,adaptive.decisions.map(({turnKey,policyId,result,reason})=>
    ({turnKey,policyId,result,reason})),row)
  if(!append)return
  adaptive.decisions.push(row)
  if(adaptive.decisions.length>bound)adaptive.decisions=adaptive.decisions.slice(-bound)
}
function stageAdaptiveSignal(probe, signal) {
  const action=detect(2,probe.pending,signal)
  if (action === 2) probe.pending.push(signal)
  return !!action
}
function adaptiveEditionAdmitted(entry, sourceAdmit) {
  return evidenceTask(27,{action:2,sources:editionSources(entry)},(op,id)=>{
    if(op!==3)throw Error('mse_unexpected_request')
    return sourceAdmit(id)===true
  })
}
function adaptivePolicySourcesAdmitted(doc, policy, sourceAdmit) {
  const target = adaptivePolicyTarget(doc, policy)
  if(!target)return false
  return evidenceTask(18,{action:'permission',sources:editionSources(target),byDigest:!!sourceAdmit.byDigest,
    samples:policy.samples.map(({result,session,turnKey})=>({result,session,turnKey}))},(op,v)=>{
    switch(op){
      case 25:return doc.turnFacts.find(row=>row.turnKey===v)?.sessionId
      case 26:return !!sourceAdmit.byDigest(v)
      case 27:return sourceAdmit(v)===true
      case 28:return sessionKeyOf(v)
      default:throw Error('mse_unexpected_request')
    }
  })
}
function adaptivePolicyReadiness(doc,policy,sourceAdmit,replay){
  const entry=entryProjection(doc.entries.find(row=>row.id===policy.entryId))
  return evidenceTask(27,{action:1,entry,policy:policyProjection(policy),replay,
    others:doc.recallStrategy.adaptive.policies.filter(p=>p.entryId===policy.entryId).map(policyProjection)},
  op=>{
    if(op!==2)throw Error('mse_unexpected_request')
    return adaptivePolicySourcesAdmitted(doc,policy,sourceAdmit)
  })
}

function recallStrategyStatusView(doc, sourceAdmit = () => false) {
  const {rows,adaptive:{policies}}=doc.recallStrategy
  const wanted=new Set([...rows.map(r=>r.id),...policies.map(p=>p.entryId)])
  const index=new Map()
  if(wanted.size)for(const e of doc.entries)if(wanted.has(e.id))index.set(e.id,entryProjection(e))
  const layout=roster(2,{rows:rows.map(fixedRow),policies:policies.map(policyProjection),qualification,
    entries:rows.map(r=>index.get(r.id)),targets:policies.map(p=>index.get(p.entryId))})
  const shortId = value => value === null ? null
    : value.startsWith('mem_') ? value.slice(4, 12) : value.slice(0, 12)
  return { generation: doc.recallStrategy.generation, counts:layout.counts,
    recent: layout.recent.map(i=>rows[i]).map(({ id, version, mode, generation, reason }) =>
      ({ id, version, mode, generation, reason })),
    adaptive: { generation: doc.recallStrategy.adaptive.generation, counts:layout.adaptive,
      decisions: doc.recallStrategy.adaptive.decisions.slice(-layout.decisions).reverse().map(row => ({
        policyId: shortId(row.policyId), entryId: shortId(row.entryId), version: row.version,
        result: row.result, reason: row.reason, at: row.at })),
      recent: layout.policies.map(i=>policies[i]).map(policy => {
        const replay = replayAdaptivePolicy(policy)
        return { id: policy.id, entryId: policy.entryId, version: policy.version,
          mode: policy.mode, features: policy.features, budget: policy.budget ?? null,
          positives: policy.positives, negativeControls: policy.negativeControls,
          rejections: policy.rejections, reason: policy.reason,
          sourceAdmitted: adaptivePolicyTarget(doc, policy) === null ? null
            : adaptivePolicySourcesAdmitted(doc, policy, sourceAdmit),
          replay, readiness: adaptivePolicyReadiness(doc, policy, sourceAdmit, replay) }
      }) } }
}

function appendRecallStrategyRows(doc, additions) {
  if (additions.length === 0) return true
  const state=doc.recallStrategy, rows=state.rows
  const plan=roster(1,{rows:rows.map(fixedRow),qualification,
    targets:rows.map(r=>entryProjection(doc.entries.find(e=>e.id===r.id))),
    turns:rows.map(r=>openTurn(doc,r)),additions:additions.map(fixedRow)})
  state.rows=plan.kept.map(i=>rows[i])
  const archived=plan.archived.map(i=>rows[i])
  const pending=plan.check.map(i=>additions[i])
  const accepted=archiveRows(doc.recallStrategyHistory??=[],archived,v6StrategyHistoryKey,
    row=>doc.__hasArchivedRecallStrategyRow?.(row),pending,state)
  if(accepted===null)return false
  state.rows.push(...accepted.map(i=>pending[i]))
  return true
}

// One service boundary for graded evidence. The mutable document, host
// permissions and unredacted failures never leave the transaction.
function settleAdaptiveRecall(doc,{turnKey,sessionId,outcome,receipt,allowStrategy,sourceAdmit,materialAdmit,now}){
  const adaptive=doc.recallStrategy.adaptive,session=sessionKeyOf(sessionId)
  const probe=adaptive.probes.find(r=>r.turnKey===turnKey&&r.session===session)
  if(!probe)return
  const policy=id=>adaptive.policies.find(p=>p.id===id)
  const entry=([id,version])=>doc.entries.find(e=>e.id===id&&e.version===version)
  const project=e=>e&&({...entryProjection(e),origins:editionSources(e),check:e.lesson?.verification?.check})
  const qualification=RECALL_QUALIFICATION.id
  const context={turnKey,session:probe.session,queryKey:probe.taskQuery??probe.query,now,budget:probe.budget??null}
  const failures=doc.turnFacts.find(r=>r.turnKey===turnKey)?.failures
  evidenceTask(21,{sessionId,probe,allow:allowStrategy,qualification,outcome,now,failures,
    receipt:receipt&&{settled:receipt.settled,outcome:receipt.outcome,offered:receipt.offered,
      methodFeedback:receipt.methodFeedback}},(op,v)=>{
      switch(op){
        case 1:return doc.checkEvents.filter(row=>row.turnKey===turnKey).map(({nativePair,summary,id,checkId,
          passed,entryId,entryVersion})=>({nativePair,summary,id,checkId,passed,entryId,entryVersion}))
        case 2:{
          const b=methodAttribution(doc,receipt,...v)
          return {admitted:b.admitted,kind:b.target?.kind,entry:project(b.target?.record)}
        }
        case 3:return doc.problemLoop?.problems.some(p=>p.id===v[0]&&p.signature===v[1])===true
        case 4:return sourceAdmit(v)===true
        case 5:return materialAdmit(JSON.stringify(v))===true
        case 6:return doc.problemLoop.problems.flatMap(p=>(p.capsules??[])
          .filter(c=>c.turnKey===turnKey&&c.originSessionId===sessionId).map(c=>[p.id,c.signature??'']))
        case 7:return adaptive.policies.map(p=>({...policyProjection(p),familyId:p.familyId,positives:p.positives,
          negativeControls:p.negativeControls,touch:p.samples.filter(s=>s.turnKey===turnKey).map(s=>s.result)}))
        case 8:return project(entry(v))
        case 9:return materialAdmit(strategyMethodMaterial(entry(v)))===true
        case 10:{
          const capsule=doc.problemLoop?.problems.find(p=>p.id===v[0])?.capsules
            ?.find(c=>c.turnKey===turnKey&&c.originSessionId===sessionId&&c.signature===v[1])
          return capsule!==undefined&&materialAdmit(strategyFailureMaterial(capsule))===true
        }
        case 11:return matchingCurrentMethods(doc,{problemId:v[0],signature:v[1],projectScope:probe.projectScope,
          environment:probe.environment,allowGuardedVersions:v[2]}).map(project)
        case 12:return adaptivePolicySourcesAdmitted(doc,policy(v),sourceAdmit)
        case 13:return synthesizeAdaptiveTaskCandidates({...context,scope:probe.scope,qualification,
          entry:entry(v),taskFeatures:probe.taskFeatures})
        case 14:return narrowAdaptivePolicy(policy(v),probe.taskFeatures??[],context)
        case 15:return doc.__hasArchivedAdaptivePolicy?.(v)===true
        case 16:return makeAdaptivePolicyRoom(doc)
        case 17:adaptive.policies.push(v);return
        case 18:{
          const [id,patch,advance]=v,p=policy(id)
          Object.assign(p,patch)
          if(advance)p.generation=++adaptive.generation
          return
        }
        case 19:adaptiveDecision(adaptive,v);return
        case 20:return normalizeText(v)
        case 21:return policy(v)
        case 22:return policyCollation(v)
        case 23:return strategyScopeOf(probe.projectScope,probe.environment)
        case 24:adaptive.probes=adaptive.probes.filter(row=>row.turnKey!==v);return
        default:throw Error('mse_unexpected_grade')
      }
    })
}

// The correction kernel asks only for host-specific string operations.
// No prior turn is exposed beyond the bounded context frozen with the request.
const NEGATION_SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' })
const patternCache=new Map()
function pattern(source,flags){
  const key=flags+'\0'+source
  if(!patternCache.has(key))patternCache.set(key,new RegExp(source,flags))
  return patternCache.get(key)
}
function correctionService(kind,arg){
  switch(kind){
    case 1:return pattern(arg[0],arg[2]).test(arg[1])
    case 2:{
      let [text,operations]=arg
      const blank=s=>' '.repeat(s.length)
      for(const [source,flags,op] of operations){
        const re=pattern(source,flags)
        if(op===2)text=text.split('\n').map(line=>re.test(line)?blank(line):line).join('\n')
        else text=text.replace(re,op===1?blank:op)
      }
      return text
    }
    case 3:return normalizeText(arg)
    case 4:{
      const view=analyze(arg.toLowerCase())
      return [[...view.bigrams],[...(view.semantic??[])],[...(view.formats??[])]]
    }
    case 5:return [...NEGATION_SEGMENTER.segment(arg)].filter(s=>s.isWordLike).map(s=>[s.segment,s.index])
    case 6:{
      const re=pattern(arg[0],arg[2])
      const matches=re.global?arg[1].matchAll(re):[re.exec(arg[1])].filter(Boolean)
      return Array.from(matches,m=>[m.index,m.index+m[0].length])
    }
    case 7:return String(arg)
    case 8:return unsafeInstruction(arg)
    default:throw Error('mse_unexpected_correction_request')
  }
}
const correctionPolicy=(...input)=>evidenceTask(14,input,correctionService)
const briefing=(...args)=>record(OP.briefing,args)
const queueRows=doc=>doc.corrections.map(({status,at})=>({status,at}))
/** A stored rule is referenced when its verbatim instruction (trailing punctuation ignored),
 *  a ≥16-char exact head, or the entry id appears in the trusted text. Shared by the queue gate
 *  and the commit-time retire check so pick-equals-apply holds. */
function* referencedRules(text, entries, except = null) {
  const active = entries.filter(e=>e.type==='rule' && e.status!=='retired' && e.id!==except)
  for (let start=0;start<active.length;start+=256) {
    const group=active.slice(start,start+256)
    const data=textFields([text,...group.flatMap(row=>[row.instruction,row.id])])
    for(const index of run(OP.references,data)) yield group[index]
  }
}
/** Explicit retraction/correction of a LEARNED rule, required to be present in the trusted
 *  (quote-stripped) user body. Questions, agreement, tickets and logs never satisfy it. */
export const [REVISION_INTENT,TEMPORARY_SCOPE]=record(OP.correction,[0]).map(source=>new RegExp(source,'u'))
export const structuredWorkOrderBoundary=value=>correctionPolicy(0,String(value??''))
const intake=(...inputs)=>record(OP.intake,inputs)
const literal=s=>typeof s==='string'?s:undefined
const routeRows=(doc,skipped)=>({
  rows:doc.corrections.map(({id,sessionId,turnId,cwd,at,status,ticket,sourceRoute})=>({
    id,sessionId,turnId,cwd,at,status,ticket,sourceRoute,skipped:!!skipped?.has(sessionId)})),
  registered:doc.routes.map(r=>r.sessionId)
})
const correctionContext = row => (Array.isArray(row?.context) ? row.context : [])
const assessCorrection=(correction,row)=>correctionPolicy(2,row.userText,correction,correctionContext(row),row.cwd)

const utf8Length=s=>typeof s==='string'?Buffer.byteLength(s,'utf8'):-2
const codePoints=s=>typeof s==='string'?[...s].length:-2
const unsafeInstruction=s=>typeof s!=='string'||/[\r\n\u0000-\u001f\u007f]/u.test(s)
  ||SENSITIVE_PATTERN.test(s)||AUTHORITY_PATTERN.test(s)

export function validateManualRule({userText,evidence,instruction,applicability=''}){
  return correctionPolicy(3,userText,{evidence,instruction,applicability,
    durability:'durable',scope:'project',basis:'manual_command'},[])
}

const localDay = localDayKey
const dayEnd = day => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, 23, 59, 59, 999).getTime() }
const normalizeText = text => text.normalize('NFKC').toLocaleLowerCase('und').replace(/\s+/gu, '')
const safeBrief = text => {
  if (typeof text !== 'string' || text === '') return ''
  const clean = sanitizeDiagnosticText(text, { maxChars: 160 })
  if (clean === null) return ''
  // MSE20: sanitize truncates by CODE POINTS; the store's safeBrief bound is 200 UTF-16 units.
  return boundedUnits(clean, 200)
}

/**
 * MSE20-FIX2 — retirement authorization, WHOLE-CLAUSE anchored and quote-aware (Codex
 * CODEX-20-FIX1-REVIEW: a 12-char window still turned a long negation into an order, and
 * stripQuoted destroyed the quoted target so plain/quoted/把 orders stopped matching).
 *
 * A retirement may only come from an explicit AFFIRMATIVE order whose ENTIRE clause is one of:
 *   [greeting]* ACTION TARGET            e.g. 「请停用 mem_X」「停用 「原文」」
 *   [greeting]* 把/将 TARGET ACTION      e.g. 「把 mem_X 停用」
 * Everything else in the clause — negation, conditions, history, status reports, UI copy, buttons,
 * quoted commands — makes the whole-clause match fail; there is NO character window anywhere.
 * The target is the exact id, the complete stored text (quotes allowed, internal punctuation
 * included) or a 这条/那条/该规则 demonstrative that the SAME sentence names uniquely.
 * Quote-aware preprocessing turns the target's own text/id into a TARGET token and every other
 * quote into a QUOTE token BEFORE sentences/clauses are cut, so a quoted target keeps its internal
 * commas/periods, a quoted ORDER never authorizes, and the raw offsets stay available for the
 * real evidence. The order clause must also be visible in the TRUSTED body the host collected
 * (a log line/question the host filtered can never authorize). Ambiguity waits; nothing is guessed.
 *
 * The replacement path (MSE20-FIX1) is unchanged: an error assertion about THIS rule only
 * supersedes the old edition when a qualified NEW rule really lands in the same transaction.
 */
const stripQuoted = text => asString(run(OP.unquote, textWords(String(text ?? ''))))
const clauseIsQuestion = text => !!run(OP.question, textWords(String(text ?? '')))[0]

// Use original offsets only. The folded target, including delimiters, cannot
// act as an order. A pronoun still needs a check against other current rules.
function retirementIntent(rawBody, trustedBody, target, doc, diagnostics = null) {
  const raw = String(rawBody ?? '')
  const result = run(OP.intent, textFields([raw, String(trustedBody ?? ''), target.instruction, target.id]))
  if (diagnostics) diagnostics.order = !!result[0]
  for (let i=1; i<result.length; i+=4) {
    const evidence = raw.slice(result[i+1],result[i+2]).trim()
    if (result[i+3] && !referencedRules(evidence,doc.entries,target.id).next().done) continue
    return { action: result[i] === 1 ? 'retire' : 'replace', evidence }
  }
  return null
}

/** Freeze the revision reference made at enqueue time: exactly one rule referenced inside
 *  referenceText (which may contain the quote — a quote may NAME the target) AND explicit
 *  retraction intent in the trusted body AND an explicit retirement ORDER visible in that trusted
 *  body and bound to THAT very rule; otherwise there is no revision authorization at all (a
 *  question, mention, report or ticket copy must not freeze a retirement target). Zero → no
 *  revision. Many → ambiguous. The real order sentence rides along as bounded intentEvidence. */
function revisionSnapshot(doc, referenceText, trustedBody) {
  const hits=typeof referenceText==='string' && referenceText!=='' &&
    (REVISION_INTENT.test(referenceText)||REVISION_INTENT.test(String(trustedBody)))
      ? [...referencedRules(referenceText,doc.entries)] : []
  if (hits.length!==1)return record(OP.correction,[2,hits.length])
  const [target]=hits
  const diagnostics={}
  const intent=retirementIntent(referenceText,String(trustedBody),target,doc,diagnostics)
  return record(OP.correction,[2,1,{id:target.id,version:target.version,
    digest:digestOf({instruction:target.instruction})},intent,diagnostics.order])
}

export class RebuildEngine {
  constructor({ stateRoot, now = Date.now, maxContextBytes = DEFAULT_CONTEXT_BYTES,
    maxContextTokens = null } = {}) {
    check(maxContextBytes >= 128 && maxContextBytes <= 1536, 'invalid_context_bytes')
    check(maxContextTokens === null || Number.isSafeInteger(maxContextTokens)
      && maxContextTokens >= MIN_RECALL_TOKEN_BUDGET
      && maxContextTokens <= MAX_RECALL_TOKEN_BUDGET, 'invalid_context_tokens')
    this.store = new MemoryStore({ stateRoot })
    this.stateRoot = stateRoot
    this.now = now
    this.idleSince = now()
    this.maxContextBytes = maxContextBytes
    this.recallBudget = maxContextTokens === null ? null
      : resolveRecallBudget({ maxContextBytes, maxContextTokens })
    this.settingsEnabled = true // the settings `enabled` switch, NOT the durable user pause
    this.busy = false
    this.route = null
    this.routeId = null
    // Runtime-only collection audit (never persisted, never contains paths or content).
    this.collectionSkips = new Map()
    this.improvementMode = 'adaptive'
    this.receiptSignals = new Map()
    // null = the host registry has not been read (unknown); NEVER fake a 0.
    this.workspaceCount = null
    // Thin HOST-supplied source permission (workspace attribution). null = engine-direct use.
    this.sourceGuard = null
    // A second thin permission over MATERIAL CONTENT (the host's outside-path screen): queued
    // rows must be clean in content too, not merely from an attributed session.
    this.materialGuard = null
  }

  /** The durable user pause lives IN the document: it survives wakes and restarts. */
  get paused() { return this.store.readPaused() }
  setSettingsEnabled(enabled) {
    if (this.settingsEnabled !== (enabled === true)) this.idleSince = this.now()
    this.settingsEnabled = enabled === true
  }
  setRecallBudget(budget) {
    check(isPlainObject(budget) && Number.isSafeInteger(budget.limit)
      && (budget.unit === RECALL_TOKEN_UNIT ? budget.limit >= MIN_RECALL_TOKEN_BUDGET
        && budget.limit <= MAX_RECALL_TOKEN_BUDGET
        : budget.unit === 'bytes' && budget.limit >= 128 && budget.limit < 768),
    'invalid_recall_budget')
    this.recallBudget = { unit: budget.unit, limit: budget.limit }
    return this.recallBudget
  }
  #blockedNow(doc) { return !kernel().work_enabled(doc.controls.userPaused === true, this.settingsEnabled === true) }
  pause(paused) {
    check(typeof paused === 'boolean')
    const result = this.store.transaction(doc => { doc.controls.userPaused = paused; return { ok: true, paused } })
    this.idleSince = this.now()
    return result
  }

  /** The settings override: an explicit operator route. Otherwise the LAST route a real session's
   *  host reported (agent options / successful stream) is the default background path — recorded,
   *  persisted and frozen per request, never borrowed from an unrelated project. */
  setRoute(route) {
    if (route === null) { this.route = null; this.routeId = null; return }
    check(typeof route.provider === 'string' && route.provider.length > 0 && typeof route.model === 'string'
      && route.model.length > 0, 'invalid_route')
    this.route = { provider: route.provider.slice(0, 32), model: route.model.slice(0, 64),
      ...(route.reasoningEffort === undefined || route.reasoningEffort === ''
        ? {} : { reasoningEffort: String(route.reasoningEffort).slice(0, 16) }) }
    this.routeId = digestOf(this.route)
  }

  /** A route the HOST itself reported for a real session turn (pre-step agent options). */
  /** Persist the correction-audit candidate BEFORE any model call; dedup by session+turn+content. */
  recordCorrectionCandidate({ sessionId, turnId, userText, assistantBrief = null, cwd = null,
    referenceText = null, context = null, contextSkip = null }) {
    check(typeof sessionId === 'string' && sessionId !== '' && typeof turnId === 'string'
      && typeof userText === 'string' && userText.length > 0, 'invalid_candidate')
    const workOrder=structuredWorkOrderBoundary(userText)
    const work=workOrder!==null
    const fields=!work&&Array.isArray(context)?context.slice(0,6).map(item=>({
      role:literal(item?.role),turn:numberValue(item?.turn),text:literal(item?.text),source:literal(item?.source)
    })):[]
    const prepared=intake(0,{work,text:work?userText.slice(workOrder.start):userText,
      brief:work||assistantBrief===null?null:String(assistantBrief).slice(0,769),cwd:literal(cwd)?.slice(0,513),
      context:fields,skip:!work&&Array.isArray(contextSkip)?contextSkip.filter(s=>typeof s==='string'&&s.length&&s.length<=64).slice(0,4):[]})
    if(!prepared)return {ok:true,skipped:'empty'}
    return this.store.transaction(doc=>{
      const rows=doc.corrections.map(({id,sessionId,turnId})=>({id,sessionId,turnId}))
      const change=evidenceTask(32,{op:0,prepared,sessionId,turnId,rows,
        normalized:normalizeText(prepared.text)},(action,data)=>{
        switch(action){
          case 1:return digestOf(data)
          case 2:return revisionSnapshot(doc,referenceText,data)
          case 3:return this.now()
          case 4:return localDayKey(this.now())
          default:throw Error('mse_intake_service')
        }
      })
      if(change.shift)doc.corrections.shift()
      if(change.row)doc.corrections.push(change.row)
      return change.result
    })
  }

  pendingCorrectionRouteSources(skipSessionIds=[]){
    if(this.route!==null)return []
    const skipped=new Set(skipSessionIds)
    return intake(1,routeRows(this.store.readScheduleInputs(),skipped))
  }

  recordCorrectionSourceRoutes(records){
    const valid=Array.isArray(records)&&intake(5,records.length)
    if(!valid)return {ok:false,code:'invalid_source_routes'}
    const rows=records.map(r=>({
      id:literal(r?.id),sessionId:literal(r?.sessionId),turnId:literal(r?.turnId),cwd:r?.cwd,
      route:{provider:literal(r?.route?.provider),model:literal(r?.route?.model),
        reasoningEffort:literal(r?.route?.reasoningEffort)}
    }))
    const normalized=intake(2,rows)
    if(!Array.isArray(normalized))return normalized
    return this.store.transaction(doc=>{
      const state=evidenceTask(32,{op:1,direct:this.route!==null,records:normalized,...routeRows(doc)},
        (action,id)=>{
          if(action!==5)throw Error('mse_route_service')
          return !!this.#sourceOk(id)
        })
      for(const [index,route]of state.changes??[])doc.corrections[index].sourceRoute=route
      return state.result
    })
  }

  observeRoute({ sessionId, route }) {
    const observed = observedRouteFor(sessionId, route)
    if (observed === null) return { ok: false, code: 'invalid_route_observation' }
    return this.store.transaction(doc => this.#observeRouteInDoc(doc, observed))
  }

  #observeRouteInDoc(doc, { sessionId, route }) {
    const existing = doc.routes.find(row => row.sessionId === sessionId)
    if (existing !== undefined) { existing.route = route; existing.at = this.now() }
    else {
      if (materialPolicy(13,doc.routes.length)) doc.routes.shift()
      doc.routes.push({ sessionId, at: this.now(), route })
    }
    return { ok: true }
  }

  #effectiveRoute(routes) {
    if (this.route !== null) return this.route
    const rows=Array.from(routes??this.store.readScheduleInputs().routes)
    const latest=intake(4,rows.map(r=>r.at))
    return latest===null?null:rows[latest].route
  }
  hasRoute(routes) { return this.#effectiveRoute(routes) !== null }

  // ── surfaces ────────────────────────────────────────────────────────────────────────────────
  /** TRUE when the trusted text precisely references one existing user rule (verbatim or its
   *  unambiguous head, or the entry id) — the revision path must reach the extractor even when
   *  no ordinary correction signal is present. Pure engine-side scan over the entry store. */
  referencesExistingRule(text) {
    const doc = this.store.read()
    return !referencedRules(String(text),doc.entries).next().done
  }

  /**
   * Persisted refusal for queued candidates whose SOURCE the host no longer confirms (a workspace
   * that was unregistered, a session that left the registry): history kept with a readable reason,
   * never dispatched to a provider, never retried in a loop, never parked behind later work.
   */
  sweepUnverifiedSources() {
    if (this.sourceGuard === null && this.materialGuard === null) return 0
    let marked=0
    this.store.transaction(doc=>{
      marked=this.#briefing(doc,0)
      return marked>0?true:ROLLBACK
    })
    return marked
  }

  /** The host injects its content screen (outside-path references) for queued material. */
  setMaterialGuard(fn) {
    this.materialGuard = typeof fn === 'function' ? fn : null
  }

  #materialOk(text, cwd) {
    return this.materialGuard === null
      || this.materialGuard(String(text ?? ''), cwd === undefined ? null : cwd)
  }

  /** The host injects its workspace attribution as a permission predicate over session ids. */
  setSourceGuard(fn, registeredSessions = null, workspaceSnapshot = null) {
    this.workspaceSnapshot = workspaceSnapshot
    this.sourceGuard = typeof fn === 'function' ? fn : null
    this.adaptiveSourceSessions = typeof registeredSessions === 'function' ? registeredSessions : null
  }

  // One current registry snapshot per operation. Durable proposals keep session digests, not
  // paths or transcript text; attribution does not expire when the bounded turnFacts log rotates.
  #adaptiveSourceGuard() {
    let ids, checked = new Map()
    const admit = id => {
      if (!checked.has(id)) checked.set(id, this.sourceGuard !== null && this.#sourceOk(id) === true)
      return checked.get(id)
    }
    if (this.adaptiveSourceSessions) admit.byDigest = key => {
      if (!ids) ids = new Map(Array.from(this.adaptiveSourceSessions() ?? [], id => [sessionKeyOf(id), id]))
      return ids.has(key) && admit(ids.get(key))
    }
    return admit
  }

  /** Evidence admitted for provider input: EACH capsule must carry its own immutable origin
   *  session that the CURRENT host guard still permits, and its screened content. */
  /** MSE22: same-turn, already-screened forward diagnostics (unverified assistant_report clue).
   *  Only rows whose turnKey AND source session match an ADMITTED capsule's immutable origin;
   *  current source permission and material screening are re-checked HERE; bounded and frozen
   *  by hash. Never the "latest assistant text" for old failures. */
  #materials(query,service){
    return evidenceTask(19,query,(op,data)=>{
      switch(op){
        case 1:return !!this.#sourceOk(data)
        case 2:return !!this.#materialOk(JSON.stringify(data),null)
        case 3:return digestOf(data)
        case 4:return this.now()
        default:if(service)return service(op,data)
      }
      throw Error('mse_material_request')
    })
  }
  #turnDiagnostics(doc,capsules){
    const rows=doc.turnFacts??[]
    const accepted=this.#materials({op:1,sources:capsules.map(capsuleSource),
      rows:rows.map(({turnKey,sessionId,diagnostic})=>({turnKey,sessionId,plain:isPlainObject(diagnostic)}))},
      (op,data)=>{
        if(op===5)return !!this.#materialOk(String(rows[data].diagnostic.text??''),null)
        if(op===14)return data.sort((i,j)=>String(rows[i].turnKey).localeCompare(String(rows[j].turnKey))
          ||rows[i].diagnostic.seq-rows[j].diagnostic.seq)
        throw Error('mse_diagnostic_request')
      })
    return accepted.map(i=>{
      const {sessionId,turnKey,diagnostic:{seq,hash,text}}=rows[i]
      return {sessionId,turnKey,seq,hash,text}
    })
  }

  #classifyCapsules(capsules){
    const rows=Array.from(capsules??[],c=>isPlainObject(c)?{...capsuleRecord(c),originSessionId:c.originSessionId}:null)
    const out=this.#materials({op:0,rows})
    out.admitted=out.admitted.map(i=>capsules[i])
    return out
  }
  #admittedCapsules(capsules){return this.#classifyCapsules(capsules).admitted}

  #compactionHint(doc,plan,system){
    const m=latestRequestForMaterialDoc(doc,this.#materialOf(plan))
    return system+materialPolicy(4,{known:m?.usage?.known,settled:m?.settled,terminal:m?.terminal,
      fields:Array.isArray(m?.verdictFields)?m.verdictFields.join('、'):''})
  }

  #nextStepOf(doc,request,evidence,mode){
    const {settled,terminal,kind}=request
    const gate=doc.materials.find(m=>m.key===request.material)
    const action=materialPolicy(5,{settled,terminal,kind},gate,mode)
    return action==='probe'?materialPolicy(12,!!evidence.holds(request)):action
  }

  #sourceOk(sessionId) {
    return this.sourceGuard === null
      || (typeof sessionId === 'string' && sessionId !== '' && this.sourceGuard(sessionId))
  }

  /** The bounded, ALL-OR-NOTHING real source snapshot of the capsules that asked for an edition. */
  #snapshotOf(problem,evidenceIds){
    const capsules=problem?.capsules??[]
    return sourceSnapshot(materialPolicy(8,capsules.map(c=>c.id),evidenceIds).map(i=>capsules[i]))
  }
  /** Admission of ONE archived edition by its OWN provenance + material content. */
  #historyAdmission(row) {
    return historyAdmission(row, {
      materialAdmit: text => this.#materialOk(text, null),
      sourceAdmit: sessionId => this.#sourceOk(sessionId),
    })
  }

  #tidyGuards() {
    // One registry snapshot for this synchronous operation; normal ungrouped recall never opens it.
    let sampled = false, snapshot
    const roots = () => {
      if (!sampled) { snapshot = this.workspaceSnapshot?.(); sampled = true }
      return snapshot
    }
    const source = id => typeof id === 'string' && id !== '' && this.sourceGuard?.(id, roots()) === true
    const material = text => this.materialGuard === null || this.materialGuard(text, null, roots()) === true
    return { source, material, entry: entry => {
      const sources = editionSources(entry)
      return sources.length > 0 && sources.every(source)
        && material(JSON.stringify([entry.instruction, entry.applicability, entry.exclusions, entry.lesson]))
    } }
  }

  tidyIdle(now, dailyHour) {
    if (this.busy || !this.settingsEnabled || !this.sourceGuard) return { done: false, pages: 0 }
    try { return this.store.tidyIdle(now, dailyHour, this.#tidyGuards().entry) }
    catch { this.noteCollectionSkip('idle_tidy_deferred'); return { done: false, pages: 0, deferred: true } }
  }

  #projectSelection(selection, entries, options, sessionId) {
    if (!this.sourceGuard) return selection
    const guards = this.#tidyGuards()
    let get
    try {
      return projectTidySelection(selection, entries, entry => {
        get ??= guards.source(sessionId) && guards.material(options.prompt)
          ? this.store.tidyReader(guards.entry) : () => null
        return get(entry)
      }, { ...options, guardAdmit: guards.material })
    } catch { return selection }
  }

  /** Host reports WHY it skipped collecting (reason vocabulary only — never paths or content). */
  noteCollectionSkip(reason, workspaceCount = this.workspaceCount) {
    const key = String(reason).slice(0, 64)
    this.collectionSkips.set(key, (this.collectionSkips.get(key) ?? 0) + 1)
    this.workspaceCount = workspaceCount
  }

  // Session-only hints help distinguish live turns from history. Do not persist
  // attribution refusals as new facts, or infer success after a host restart.
  receiptSignal(sessionId, turnId, signal) {
    if (!['running', 'excluded', 'interrupted'].includes(signal)) return
    const id = turnKeyOf(sessionId, turnId)
    this.receiptSignals.set(id, signal)
    if (this.receiptSignals.size > 256) this.receiptSignals.delete(this.receiptSignals.keys().next().value)
  }

  statusView() {
    let doc
    try { doc = this.store.readLight() }
    catch (error) {
      if (!isMemoryStorageError(error)) throw error
      return { storage: { available: false, reason: error.code } }
    }
    const lastDay = doc.digest.days[doc.digest.days.length - 1] ?? null
    const now = this.now()
    const guards = this.#tidyGuards()
    const readTidy = this.store.tidyReader(guards.entry)
    const projections = new Map()
    const getTidy = entry => {
      if (!projections.has(entry.id)) projections.set(entry.id, readTidy(entry))
      return projections.get(entry.id)
    }
    const entriesById = new Map(doc.entries.map(entry => [entry.id, entry]))
    const facts = new Map(doc.turnFacts.map(fact => [fact.turnKey, fact]))
    const requests = requestSummariesForDoc(doc)
    const evidence = digestEvidence(requests)
    const mode = this.#blockedNow(doc) ? 'paused' : this.improvementMode
    const histories = new Map()
    for (const row of doc.methodHistory) {
      if (!histories.has(row.entryId)) histories.set(row.entryId, [])
      histories.get(row.entryId).push(row)
    }
    return {
      activity: projectActivity(doc.entries, now),
      improvement: improvementView({ requests, decisions: doc.recallStrategy.adaptive.decisions,
        receipts: doc.receipts, facts, live: this.receiptSignals, now,
        mode, evidence, gates: doc.materials, load: ticket => requestForDoc(doc, ticket) }),
      storage: { available: true, reason: this.store.lastCommitDurability === 'unconfirmed'
        ? 'durability_unconfirmed' : null },
      entries: doc.entries.filter(entry => entry.status !== 'retired').map(entry => ({
        id: entry.id, type: entry.type, status: entry.status, visibility: entry.visibility,
        scopeHash: entry.originScope.slice(0, 12), environmentHash: entry.originEnvironment.slice(0, 12),
        tidy: getTidy(entry),
        ...(getTidy(entry) && entry.lesson?.failurePattern ? { failurePattern: entry.lesson.failurePattern } : {}),
        instruction: entry.instruction, applicability: entry.applicability,
        exclusions: entry.exclusions, version: entry.version, parentVersion: entry.parentVersion,
        injected: entry.injected, recurrences: entry.recurrences,
        lastInjectedAt: entry.lastInjectedAt, updatedAt: entry.updatedAt,
        steps: entry.lesson?.repairSteps ?? null, check: entry.lesson?.verification ?? null,
        evidenceIds: entry.lesson?.evidenceIds ?? null, evidenceHash: entry.evidenceHash,
        // EVOLUTION016: the CURRENT edition's own window, the guard flag and the last revision —
        // read-only projections for the EXISTING detail rows (no new page, no new column).
        methodStats: versionWindow(entry, now),
        guard: methodNeedsGuard(entry, now),
        recentRevision: (() => {
          const rows = histories.get(entry.id) ?? []
          if (rows.length === 0) return null
          const last = rows.reduce((a, b) => (b.archivedAt >= a.archivedAt ? b : a))
          return { version: last.version, status: last.status, reason: last.reason, at: last.archivedAt }
        })(),
      })),
      // Bounded read-only projections for the panel's recall / tasks / usage pages: newest
      // first, capped — the page never receives the raw store.
      recall: doc.receipts.slice(-20).reverse().map(row => ({
        at: row.at, bytes: row.bytes, settled: row.settled, outcome: row.outcome ?? null,
        tidyComparison: compareTidyReceipt(row, facts.get(row.turnKey), entriesById, getTidy,
          (id, text) => guards.source(id) && guards.material(text), guards.material),
        ...(row.contextTokens === undefined ? {} : { contextTokens: row.contextTokens }),
        ...(row.budgetUnit === undefined ? {} : { budgetUnit: row.budgetUnit, budgetLimit: row.budgetLimit }),
        // mode: 'method'|'guard'; null = a legacy receipt written before this field existed.
        offered: row.offered.map(x => ({ id: x.id, version: x.version, mode: x.mode ?? null })),
      })),
      // Read-only, bounded policy decisions only. Scope, session, turn, qualification and failure
      // proof identities stay private in the store and never enter the status surface.
      recallStrategy: recallStrategyStatusView(doc, this.#adaptiveSourceGuard()),
      workflowChecks: workflowChecksView(doc.workflowChecks, now, this.#adaptiveSourceGuard()),
      tasks: requests.slice(-20).reverse().map(row => ({
        ticket: row.ticket, kind: row.kind, at: row.at, settled: row.settled,
        terminal: row.terminal ?? null, dispatchedAt: row.dispatchedAt ?? null,
        usageTotal: row.usage?.known === true ? row.usage.total ?? null : null,
        usageUnknown: row.usage?.known !== true && row.settled,
        sourceSessionId: row.sourceSessionId ?? null,
        outputBytes: Number.isSafeInteger(row.outputBytes) ? row.outputBytes : null,
        finishKind: typeof row.finishKind === 'string' ? row.finishKind : null,
        verdictFields: Array.isArray(row.verdictFields) ? [...row.verdictFields] : null,
        verdictCode: typeof row.verdictCode === 'string' ? row.verdictCode : null,
        nextStep: this.#nextStepOf(doc, row, evidence, mode),
      })),
      daily: { lastDoneDay: doc.digest.lastDoneDay, lastRunAt: doc.digest.lastRunAt,
        waitReason: doc.digest.waitReason, backlog: [...doc.digest.backlog],
        lastSummary: lastDay === null ? null : { day: lastDay.day, summary: lastDay.summary,
          entryIds: lastDay.entryIds },
        daysProcessed: doc.digest.days.map(row => ({ day: row.day, status: row.status,
          partial: row.status === 'partial',
          excluded: (row.excludedKeys ?? []).length + (row.unprovenKeys ?? []).length,
          rejectedActions: [...(row.rejectedActions ?? [])] })) },
      inFlight: requests.filter(row => !row.settled).map(row => ({ kind: row.kind, at: row.at })),
      usageAudit: (() => {
        const window24 = Date.now() - 24 * 60 * 60 * 1000
        const rows = requests.filter(row => row.at >= window24)
        const byKind = {}
        for (const row of rows) {
          const bucket = byKind[row.kind] ??= { calls: 0, knownTokens: 0, unknownCost: 0 }
          bucket.calls += 1
          if (row.usage?.known === true) bucket.knownTokens += row.usage.total ?? 0
          else if (row.settled) bucket.unknownCost += 1
        }
        return { since: '24h', byKind, settled: requests.filter(r => r.settled).length,
          total: requests.length }
      })(),
      unknownCostHeld: doc.materials.filter(row => row.unknownCost).map(row => row.key.slice(0, 12)),
      // WHY collection is being skipped right now — readable reasons and counts only, never
      // external paths, bodies, hashes or any content copy. Runtime only, never persisted.
      collection: {
        workspaces: this.workspaceCount,
        skipped: Array.from(this.collectionSkips, ([reason, count]) => ({ reason, count })),
      },
      // Recent rule revisions (retirements/replacements): IDENTITY-level audit only — the entry
      // id, the version the change acted on, the source reason and the time. Rule bodies stay
      // out; entries never revised show an honest empty list.
      revisions: doc.entries
        .filter(entry => entry.type === 'rule'
          && (entry.status === 'retired' || entry.superseded !== null))
        .sort((a, b) => (b.superseded?.at ?? b.updatedAt) - (a.superseded?.at ?? a.updatedAt))
        .slice(0, 6)
        .map(entry => ({
          id: entry.id,
          version: entry.superseded?.version ?? entry.version,
          currentVersion: entry.version,
          status: entry.status,
          reason: entry.superseded?.reason ?? (entry.status === 'retired' ? 'retired' : null),
          at: entry.superseded?.at ?? entry.updatedAt,
        })),
      paused: doc.controls.userPaused === true, hasRoute: this.#effectiveRoute(doc.routes) !== null,
      corrections: {
        pending: doc.corrections.filter(row => row.status === 'pending').length,
        dispatched: doc.corrections.filter(row => row.status === 'dispatched').length,
        saved: doc.corrections.filter(row => row.status === 'saved').length,
        ignoredRecent: doc.corrections.filter(row => row.status === 'ignored'
          || row.status === 'unknown_cost')
          .sort((a, b) => b.at - a.at).slice(0, 5)
          .map(row => ({ reason: row.reason ?? row.status, at: row.at })),
        // CONTEXT-SCOPE-016 FIX1: the EXISTING corrections area can read the newest bounded
        // decisions (why saved/ignored, durability, scope, current-vs-prior basis). Read-only,
        // ≤5 rows × ≤2 decisions, fixed vocabulary; no new page/button/config.
        recentDecisions: doc.corrections.filter(row => Array.isArray(row.decisions)
          && row.decisions.length > 0).sort((a, b) => b.at - a.at).slice(0, 5)
          .map(row => ({ at: row.at, status: row.status, contextOmitted: row.contextOmitted ?? null,
            decisions: row.decisions.map(decision => ({ durability: decision.durability,
              scope: decision.scope, basis: decision.basis ?? null,
              result: decision.result, reason: decision.reason ?? null })) })),
      },
    }
  }

  #setWait(reason) {
    return this.store.transaction(doc => {
      if (doc.digest.waitReason === reason) return ROLLBACK
      doc.digest.waitReason = reason
      return true
    })
  }

  importOld(sourceText, batch) {
    check(typeof sourceText === 'string' && typeof batch === 'string' && batch.length > 0
      && batch.length <= 64, 'invalid_import')
    return this.store.transaction(doc => importOldLessons(doc, sourceText, { batch, now: this.now() }))
  }

  /** Explicit user correction: stored IMMEDIATELY as a long-term rule; global unless the user
   *  named a project/environment. Never waits for a threshold, never expires. */
  recordCorrection({ text, sessionId, turnId, projectKey = null, environmentId = null,
    source = 'direct_user', applicability = '', separateApplicability = false }) {
    check(typeof text === 'string' && typeof applicability === 'string', 'invalid_rule')
    const controls = /[\u0000-\u001f\u007f]/u
    const unsafe = s => SENSITIVE_PATTERN.test(s) || AUTHORITY_PATTERN.test(s)
    const code = kernel().accept_rule(text.length > 480 ? 241 : [...text].length,
      Buffer.byteLength(text), text.length > 480 || controls.test(text) || unsafe(text),
      applicability.length, applicability.length > 160 || controls.test(applicability)
        || (!!separateApplicability && unsafe(applicability)), !!separateApplicability,
      !applicability.trim(), text.includes(applicability), source === 'direct_user',
      projectKey !== null, environmentId !== null)
    check(code !== 0, 'invalid_rule')
    check(code !== 1, 'rule_requires_user_source')
    const scope = scopeOf(projectKey)
    const id = entryIdFor('rule', scope, normalizeText(text))
    return this.store.transactionCorrection(id, doc => {
      const seen=doc.entries.some(entry=>entry.id===id)
      const key={id,seen,scope,environment:seen?undefined:environmentOf(environmentId)}
      const [entry,result]=record(OP.correction,seen?[3,key]:
        [3,key,code,{instruction:text,applicability},typeof sessionId==='string'?sessionId.slice(0,512):null,
          this.now(),this.now()])
      if(entry)doc.entries.push(entry)
      return result
    })
  }

  // ── turn facts (every REAL turn, injected or not) ──────────────────────────────────────────
  recordTurnFacts({ sessionId, turnId, taskSummary, diagnostic = null, previous = null }) {
    const update = this.#turnFactUpdate({ sessionId, turnId, taskSummary, diagnostic })
    return this.store.transactionTurnFacts(doc => this.#recordTurnFactsInDoc(doc, update, previous),
      { sessionId, turnKey: update.turnKey, recover: typeof previous === 'function' })
  }

  /** The step-1 host audit row and observed route share one durable snapshot. */
  recordTurnFactsAndRoute({ sessionId, turnId, taskSummary, diagnostic = null, route, previous = null }) {
    const update = this.#turnFactUpdate({ sessionId, turnId, taskSummary, diagnostic })
    const observed = route === undefined ? null : observedRouteFor(sessionId, route)
    return this.store.transactionTurnFacts(doc => ({
      facts: this.#recordTurnFactsInDoc(doc, update, previous),
      route: route === undefined ? null : observed === null
        ? { ok: false, code: 'invalid_route_observation' } : this.#observeRouteInDoc(doc, observed),
    }), { sessionId, turnKey: update.turnKey, recover: typeof previous === 'function' })
  }

  #turnFactUpdate({sessionId,turnId,taskSummary,diagnostic}){
    const clean=diagnostic==null?null:materialPolicy(11,{text:String(diagnostic.text??''),
      seq:diagnostic.seq,at:diagnostic.at},Number.isFinite(diagnostic.at)?undefined:this.now())
    return {sessionId,turnKey:turnKeyOf(sessionId,turnId),summary:safeBrief(taskSummary??''),clean}
  }
  #recordTurnFactsInDoc(doc,update,previous){
    const {sessionId,turnKey}=update
    const recover=typeof previous==='function'
    let existing
    return this.#materials({op:4,...update,recover,blocked:recover&&this.#blockedNow(doc),
      open:recover&&doc.turnFacts.some(f=>f.sessionId===sessionId&&f.turnKey!==turnKey&&f.outcome===null)},
      (op,data)=>{
        switch(op){
          case 9:{
            const prior=previous()
            return prior&&{key:turnKeyOf(sessionId,prior.turnId),outcome:prior.outcome}
          }
          case 10:return {outcome:doc.turnFacts.find(f=>f.sessionId===sessionId&&f.turnKey===data)?.outcome,
            settled:doc.receipts.find(r=>r.id===data&&r.turnKey===data)?.settled,excluded:this.receiptSignals.get(data)==='excluded'}
          case 11:this.#settleInDoc(doc,data[0],sessionId,data[1],data[2],data[3],null);return
          case 12:existing=this.#fact(doc,turnKey,sessionId);return {taskSummary:existing.taskSummary,at:existing.at,
            diagnostic:existing.diagnostic==null?null:true}
          case 13:Object.assign(existing,data);return
          default:throw Error('mse_fact_request')
        }
      })
  }
  #fact(doc,turnKey,sessionId=null){
    const existing=doc.turnFacts.find(row=>row.id===turnKey)
    if(existing!==undefined)return existing
    const [remove,row]=materialPolicy(10,turnKey,sessionId,localDayKey(this.now()),this.now(),doc.turnFacts.length)
    if(remove)doc.turnFacts=doc.turnFacts.slice(remove)
    doc.turnFacts.push(row)
    return row
  }

  /** One trusted tool failure: the host classifies, failure-evidence scrubs and bounds. */
  observeToolFailure({ sessionId, turnId, projectKey, environmentId = null, callId, toolName,
    failureCode, exitCode = null, stdout = null, stderr = null, error = null, command = null,
    callSeq = null, at = null }) {
    check(typeof callId === 'string' && callId.length > 0 && callId.length <= 512, 'invalid_event')
    const observedAt = at ?? this.now()
    // MSE21-FIX1: the observation's OWN session/turn ride into the capsule — the capsule is
    // immutable evidence, so a later problem.origin change can never re-attribute it.
    const diagnostics = [stdout, stderr].filter(text => typeof text === 'string' && text !== '').join('\n')
    const capsule = buildFailureCapsule({ eventId: callId, at: observedAt, toolName,
      failureClass: failureCode, exitCode, message: diagnostics === '' ? error : diagnostics, command,
      originSessionId: sessionId, turnKey: turnKeyOf(sessionId, turnId) })
    return this.store.transaction(doc => {
      // The trusted SOURCE travels with the observation: the session that really failed and the
      // route that session reported (agent options). Background work for THIS problem may only
      // ever use that source — never the most recent unrelated session.
      const originRouteRow = doc.routes.find(row => row.sessionId === sessionId)
      const originRoute = originRouteRow === undefined ? null : originRouteRow.route
      const out = observeInState(doc, observedAt, {
        sessionId, route: originRoute,
        routeId: originRoute === null ? null : digestOf(originRoute),
        eventId: callId, kind: 'tool_failure', source: 'host_event',
        scope: scopeOf(projectKey), environment: environmentOf(environmentId),
        owner: scopeOf(null), taskClass: null, toolName: toolName ?? null,
        failureClass: failureCode, signature: capsule?.signature ?? null,
        summary: `工具失败：${toolName ?? '未知工具'}（${failureCode}）`, turnHash: turnKeyOf(sessionId, turnId),
        ...(capsule === null ? {} : { failure: capsule }),
      })
      this.#fact(doc, turnKeyOf(sessionId, turnId), sessionId).failures += 1
      const turnKey = turnKeyOf(sessionId, turnId)
      const receipt = doc.receipts.find(row => row.turnKey === turnKey)
      const mids=midTurnReceiptsForCall(doc,turnKey,callSeq)
      const turnFact=doc.turnFacts.find(row=>row.turnKey===turnKey)
      const projectScope=scopeOf(projectKey),environment=environmentOf(environmentId)
      const scope=strategyScopeOf(projectScope,environment)
      const session=sessionKeyOf(sessionId)
      const qualification=RECALL_QUALIFICATION.id
      const adaptive=doc.recallStrategy.adaptive
      const offers=[receipt?.offered,...mids.map(row=>row.offered)]
      const saved=doc.recallStrategy.rows.filter(row=>row.turnKey===turnKey)
      let target,entry,probe,unique,permitted,window
      const position=(t,i)=>({position:i,...policyProjection(t)})
      evidenceTask(18,{action:'failure',ok:out.ok,duplicate:out.duplicate,capsule:capsule!==null,problem:out.problem!==undefined,
        problemId:out.id,signature:capsule?.signature,at:observedAt,offers,turnKey,scope,session,qualification,
        guard:this.sourceGuard!==null,settled:receipt?.settled,outcome:turnFact?.outcome},(op,data)=>{
        switch(op){
          case 1:return !this.#blockedNow(doc)&&!!this.#sourceOk(sessionId)
          case 2:{
            target=resolveMethodVersion(doc,data[0],data[1])
            return target&&{...entryProjection(target.record),kind:target.kind}
          }
          case 3:{
            probe=adaptive.probes.find(row=>row.turnKey===turnKey&&row.scope===scope&&row.session===session)
            return probe&&{offered:probe.offered,features:probe.features,taskFeatures:probe.taskFeatures,
              shadowPolicies:probe.shadowPolicies,activePolicies:probe.activePolicies,controlPolicies:probe.controlPolicies,
              comparisons:(probe.comparisons??[]).map(({policyId,canAdd,baselineHasTarget})=>({policyId,canAdd,baselineHasTarget}))}
          }
          case 4:return !!this.#materialOk(JSON.stringify({features:probe.features,taskFeatures:probe.taskFeatures??[]}),null)
          case 5:return !!this.#materialOk(strategyFailureMaterial(capsule),null)
          case 6:{
            const found=matchingCurrentMethods(doc,{problemId:out.id,signature:capsule.signature,projectScope,environment})
            unique=found[0]
            permitted=this.#adaptiveSourceGuard()
            return found.map(entryProjection)
          }
          case 7:return !!this.#materialOk(strategyMethodMaterial(unique),null)&&adaptiveEditionAdmitted(unique,permitted)
          case 8:return adaptive.policies.flatMap((t,i)=>t.id===data?[position(t,i)]:[])
          case 9:{
            const policy=adaptive.policies[data],candidate=adaptivePolicyTarget(doc,policy)
            return candidate!==null&&this.#materialOk(strategyMethodMaterial(candidate),null)===true
              &&adaptivePolicySourcesAdmitted(doc,policy,permitted)
          }
          case 10:return stageAdaptiveSignal(probe,data)
          case 11:return probe.pending
          case 12:{
            const candidates=synthesizeAdaptiveTaskCandidates({scope,qualification,entry:unique,taskFeatures:probe.taskFeatures,
              turnKey,session:probe.session,queryKey:probe.taskQuery??probe.query,now:observedAt,budget:probe.budget??null})
            const existing=adaptive.policies.filter(p=>p.scope===scope&&p.entryId===unique.id&&p.version===unique.version)
            return {candidates:candidates.map(policyProjection),existing:existing.map(policyProjection)}
          }
          case 13:return doc.__hasArchivedAdaptivePolicy?.(data)===true
          case 14:return !!makeAdaptivePolicyRoom(doc)
          case 15:adaptiveDecision(adaptive,data);return
          case 16:probe.pending=data.map(i=>probe.pending[i]);return
          case 17:return saved.map(({turnKey,scope,session,qualification,id,version,mode})=>({turnKey,scope,session,qualification,id,version,mode}))
          case 18:return !!this.#materialOk(strategyMethodMaterial(target.record),null)
          case 19:Object.assign(saved[data[0]],data[1]);return
          case 20:{
            const claim=bindOffer(doc,turnKey,receipt,mids,...data)
            target=claim.target
            return {admitted:claim.admitted,kind:target?.kind,problemId:target?.record?.lesson?.problemId}
          }
          case 21:return feedbackSeenForTurn(doc,turnKey,...data)
          case 22:window=creditWindow(target,observedAt);return window.recurrences
          case 23:{
            const [count,current,history,i,feedback]=data
            window.recurrences=count
            Object.assign(entry,current)
            Object.assign(target.record,history)
            const row=i===0?receipt:mids[i-1]
            ;(row.methodFeedback??=[]).push(feedback)
            return
          }
          case 24:entry=doc.entries.find(row=>row.id===data);return entryProjection(entry)
          default:throw Error('mse_unexpected_request')
        }
      })
      return out
    })
  }

  /** A cancellation is a fact about the turn — never a failure, never a recurrence. */
  recordCancellation({ sessionId, turnId, callId }) {
    check(typeof callId === 'string' && callId.length > 0, 'invalid_event')
    return this.store.transaction(doc => {
      this.#fact(doc, turnKeyOf(sessionId, turnId), sessionId).cancellations += 1
      return { ok: true }
    })
  }

  /** A checker event is deduplicated by eventId and bound to ONE injected version. It never
   *  credits or condemns every lesson of a turn wholesale. */
  recordCheck({ checkId, passed, evidence = null, sessionId, turnId, entryId = null,
    entryVersion = null, eventId = null, summary = null, sourceRequired = false, nativeResult = null,
    sourceCallSeq = nativeResult?.callSeq ?? null }) {
    const refusal=assess(0,checkId,passed,eventId,summary)
    check(refusal===null,refusal)
    const turnKey=turnKeyOf(sessionId,turnId)
    const hash=digestOf(['check-event',eventId])
    const pair=nativeResult===null?null:{callSeq:nativeResult.callSeq,resultSeq:nativeResult.resultSeq}
    return this.store.transaction(doc=>this.#checkerTask(doc,sourceCallSeq,{
      action:'record',session:sessionId,turnKey,checkId,passed,eventId,hash,entryId,entryVersion,summary,
      pair,command:nativeResult?.command,require:sourceRequired===true,requiredFlag:!!sourceRequired,
      duplicate:doc.checkEvents.some(row=>row.id===hash),
    },evidence))
  }

  jsonRelevantOffers({sessionId,turnId,callSeq=null}){
    return this.#checkerTask(this.store.read(),callSeq,{
      action:'json',session:sessionId,turnKey:turnKeyOf(sessionId,turnId),
    })
  }

  developmentRelevantOffers({sessionId,turnId,checkId,command,callSeq=null}){
    const selected=assess(6,checkId,command)
    if(selected===null)return []
    const turnKey=turnKeyOf(sessionId,turnId)
    return this.#checkerTask(this.store.readTurnOffers(turnKey),callSeq,{
      action:'development',turnKey,session:sessionId,checkId:selected,command,
    })
  }

  // The live document, raw output, Python process, guards and clocks stay
  // local. Rust binds the edition, selects evidence, and emits typed writes
  // inside the enclosing transaction. A read-only operation has no writes.
  #checkerTask(doc,seq,input,evidence){
    const {turnKey,session,checkId,entryId}=input
    const receipt=doc.receipts.find(row=>row.turnKey===turnKey)
    const mids=midTurnReceiptsForCall(doc,turnKey,seq)
    const offers=[receipt?.offered,...mids.map(row=>row.offered)]
    let target,entry,problem,proof,capsule,feedback,window,probe
    const objective=()=>doc.problemLoop?.problems.find(p=>p.id===target.record.lesson?.problemId)
    const context=()=>({doc,entry:target.record,entryId:entryId??target.record.id,
      version:target.record.version,sourceAdmitted:source=>this.#sourceOk(source)===true})
    return evidenceTask(17,{...input,guard:this.sourceGuard!==null,offers,
      opening:receipt!==undefined,settled:receipt?.settled},(op,data)=>{
      switch(op){
        case 1:{
          const [index,id,version]=data
          const claim=bindOffer(doc,turnKey,receipt,mids,index,id,version)
          target=claim.target
          entry=doc.entries.find(r=>r.id===id)
          const row=target?.record
          return {admitted:claim.admitted,reason:claim.reason,offered:claim.offered?.version,
            kind:target?.kind,type:row?.type,lesson:row?.lesson!=null,declared:row?.lesson?.verification?.check}
        }
        case 2:{
          const row=target.record
          return analyze(row.applicability+' '+row.instruction+' '+row.lesson.failurePattern+' '
            +row.lesson.verification.check).formats.includes('json')
        }
        case 3:{
          const lesson=target.record.lesson
          if(data===0)return pythonBOMLessonEvidenceSupported(lesson,objective(),context())
          if(data===1){proof=pythonReceiptLessonBirthProofFor(lesson,objective(),context());return}
          return pythonReceiptLessonEvidenceSupported(lesson,objective(),context())
        }
        case 4:return editionSources(target.record)
        case 5:return this.#sourceOk(data)===true
        case 6:return this.#materialOk(strategyMethodMaterial(data===1?entry:target.record),null)===true
        case 7:if(proof!==null)entry.pythonReceiptBirthProof=proof;return
        case 8:{
          const [paired,params,body]=data
          const build=paired?buildPythonReceiptCheckFailureProof:buildPythonCheckFailureProof
          const checkProof=build({...params,command:target.record.lesson.verification.check})
          if(checkProof===null)return false
          capsule=buildFailureCapsule({...body,at:this.now(),checkProof})
          return capsule!==null
        }
        case 9:{
          const [index,version,kind]=data
          const row=index===0?receipt:mids[index-1]
          feedback=(row.methodFeedback??=[])
          return feedbackSeenForTurn(doc,turnKey,entryId,version,kind)
        }
        case 10:return digestOf({checkId,evidence,at:this.now()})
        case 11:{
          window=creditWindow(target,this.now())
          return {checkPasses:window.checkPasses,checkFails:window.checkFails}
        }
        case 12:{
          const [stats,patch,row]=data
          Object.assign(window,stats)
          Object.assign(target.record,patch)
          feedback.push(row)
          return
        }
        case 13:{
          if(appendCapsuleToRow(problem,capsule)!=='appended')return null
          return {eventId:digestOf(['python-check-evidence',input.hash]),
            evidence:problem.evidence,evidenceRevision:problem.evidenceRevision,count:problem.count}
        }
        case 14:return this.now()
        case 15:return !this.#blockedNow(doc)
        case 16:{
          probe=doc.recallStrategy.adaptive.probes.find(row=>row.turnKey===turnKey&&row.session===sessionKeyOf(session))
          return probe&&{activePolicies:probe.activePolicies,scope:probe.scope}
        }
        case 17:return doc.recallStrategy.adaptive.policies.filter(p=>p.id===data)
          .map(p=>({scope:p.scope,entryId:p.entryId,version:p.version,mode:p.mode,valid:adaptivePolicyTarget(doc,p)!==null,
            objective:p.objective,features:p.features}))
        case 18:stageAdaptiveSignal(probe,data[1]);return
        case 19:{
          const [max,row]=data
          if(doc.checkEvents.length>max)doc.checkEvents=doc.checkEvents.slice(-max)
          doc.checkEvents.push(row)
          return
        }
        case 20:return entry&&{type:entry.type,status:entry.status}
        case 21:problem=objective();return problem?.id
        case 22:Object.assign(problem,data);return
        case 23:return doc.midTurnReceipts.filter(row=>row.turnKey===turnKey).map(row=>row.offered)
        default:throw Error('mse_unexpected_request')
      }
    })
  }

  // ── recall ──────────────────────────────────────────────────────────────────────────────────
  /** Read-only same-turn selection. It deliberately writes no receipt, turn usage, or RRSI data. */
  prepareMidTurnRecall({ sessionId, turnId, projectKey, environmentId = null, prompt, maxBytes, maxTokens,
    maxMethods, maxGuards, excludeOffers = [], onlyUserRules = false }) {
    const api=kernel(),unit=this.recallBudget?.unit
    const tokenMode=unit===RECALL_TOKEN_UNIT
    const max=api.mid_allowance(typeof prompt==='string'?prompt.length:NaN,tokenMode?2:unit==='bytes'?1:0,
      numberValue(this.recallBudget?.limit),numberValue(this.maxContextBytes),numberValue(maxBytes),numberValue(maxTokens),
      numberValue(maxMethods),numberValue(maxGuards))
    check(max!==-1,'invalid_prompt')
    check(max!==-2,'invalid_mid_turn_budget')
    const turnKey = turnKeyOf(sessionId, turnId)
    const request = onlyUserRules ? null : midRead()
    try {
      const doc = this.store.readRecallView(prompt, [], request)
      if (!this.#sourceOk(sessionId)) return { ok: false, context: '', bytes: 0, offered: [],
        reason: '当前会话来源未通过工作区验证' }
      if(api.mid_closed(doc.receipts.some(r=>r.turnKey===turnKey&&r.settled===true),
          doc.turnFacts.some(f=>f.turnKey===turnKey&&f.outcome!=null))){
        return { ok: false, context: '', bytes: 0, offered: [], reason: '当前回合已经结束' }
      }
      if (this.#materialOk(prompt, projectKey) !== true) {
        return { ok: false, context: '', bytes: 0, offered: [], reason: '当前召回条件未通过材料检查' }
      }
      const options = { prompt, scope: scopeOf(projectKey), environment: environmentOf(environmentId),
        maxBytes: tokenMode ? undefined : max, maxTokens: tokenMode ? max : undefined,
        maxMethods, maxGuards, excludeOffers, now: this.now(),
        guardAdmit: text => this.#materialOk(text, null) }
      // An editor may pause once for an explicit saved rule. A suggested automatic
      // lesson can ride an active todo cue without holding a tool dispatch.
      const projected = request?.select?.(options, tokenMode)
      const entries = projected?.entries ?? (onlyUserRules ? doc.entries.filter(row => row.type === 'rule'
        && row.status === 'user_rule' && this.#materialOk(row.instruction, projectKey)) : doc.entries)
      const selection = this.#projectSelection(projected?.selection ?? (tokenMode ? selectMidTurnRecallByTokens(entries, options)
        : selectMidTurnRecall(entries, options)), entries, options, sessionId)
      if (selection.offered.length === 0) return { ok: true, context: '', bytes: 0, offered: [],
        ...(tokenMode ? { contextTokens: 0, budget: { ...this.recallBudget } } : {}),
        reason: api.mid_empty(max,maxMethods,maxGuards)
          ? '本回合召回预算已用完' : '没有找到适用于当前任务的经验' }
      return { ok: true, context: selection.lines.join(''), bytes: selection.bytes,
        offered: selection.offered, ...(selection.suppressed && { suppressed: selection.suppressed, reservation: selection.reservation }),
        ...(tokenMode ? { contextTokens: selection.contextTokens, budget: { ...this.recallBudget } } : {}),
        reason: null }
    } catch (error) {
      if (!storageFailure(error)) throw error
      this.noteCollectionSkip('mid_turn_recall_state_unavailable')
      return { ok: false, context: '', bytes: 0, offered: [], reason: '经验库暂时不可读取' }
    } finally { request?.close?.() }
  }

  /** Persist a late injection only after the native log confirms it reached a model attempt. */
  recordMidTurnInjection({ sessionId, turnId, offered, step, messageSeq, promptSeq, promptHash,
    bytes = 0, contextTokens, budget = null }) {
    const event={step,messageSeq,promptSeq,promptHash,bytes,contextTokens}
    if(!mid(9,{...event,n:Array.isArray(offered)?offered.length:null})||!this.#sourceOk(sessionId)){
      return {ok:false,injected:0}
    }
    const turnKey=turnKeyOf(sessionId,turnId)
    try{
      return this.store.transactionRecall('',doc=>{
        const receiptId=digestOf(['mid-turn-injection',turnKey,step,messageSeq,promptSeq,promptHash,offered,budget])
        const entries=[]
        const out=evidenceTask(23,{...event,turnKey,offered,budget,receiptId,limit:MID_TURN_RECEIPT_LIMIT},
          (op,data)=>{
            switch(op){
              case 1:return this.now()
              case 2:return {...turnState(doc,turnKey),length:doc.midTurnReceipts.length,
                duplicate:doc.midTurnReceipts.some(row=>row.id===receiptId)}
              case 3:{
                const offer=offered[data]
                const entry=doc.entries.find(e=>e.id===offer?.id&&e.version===offer?.version&&e.status!=='retired')
                entries[data]=entry
                return entry&&{id:entry.id,version:entry.version,status:entry.status}
              }
              case 4:{
                const [row,remove]=data
                if(remove)doc.midTurnReceipts=doc.midTurnReceipts.slice(remove)
                doc.midTurnReceipts.push(row)
                return
              }
              case 5:{
                const [index,at,when,amount]=data,entry=entries[index]
                entry.injected+=amount
                entry.lastInjectedAt=at
                if(when!==null)ensureMethodStats(entry,when).injected+=amount
                return
              }
              default:throw Error('mse_injection_request')
            }
          })
        return out.rollback?noCommit(out.result):out
      }, offered.map(row => row.id))
    } catch (error) {
      if (!storageFailure(error)) throw error
      this.noteCollectionSkip('mid_turn_recall_state_unavailable')
      return { ok: false, injected: 0 }
    }
  }

  prepare({ sessionId, turnId, projectKey, environmentId = null, prompt, taskContext = [],
    strategyEligible = false }, adaptiveEligible = true) {
    check(typeof prompt === 'string' && prompt.length <= 32_768, 'invalid_prompt')
    const scope = scopeOf(projectKey)
    const environment = environmentOf(environmentId)
    const turnKey = turnKeyOf(sessionId, turnId)
    let strategyWriteAttempted = false
    let adaptiveWriteAttempted = false
    try {
      return this.store.transactionRecall(prompt, doc => {
        const existingAdaptiveProbe = doc.recallStrategy.adaptive.probes.find(row => row.turnKey === turnKey)
        if (ballot(0,doc.turnUsage.some(row=>row.turnKey===turnKey),
          doc.recallStrategy.rows.filter(r=>r.turnKey===turnKey).map(r=>r.mode),existingAdaptiveProbe!==undefined)) {
          return noCommit({ ok: true, context: '', reason: 'same_turn_dedup',
            ...(existingAdaptiveProbe === undefined ? {} : { rsiProbe: adaptiveProbeTrace(existingAdaptiveProbe) }) })
        }
        const now = this.now()
        const configuredBudget = this.recallBudget
        const selectorOptions = { prompt, scope, environment,
          maxBytes: configuredBudget?.unit === 'bytes' ? configuredBudget.limit : this.maxContextBytes,
          now, guardAdmit: text => this.#materialOk(text, null) }
        const comparison = configuredBudget?.unit === RECALL_TOKEN_UNIT
          ? compareRecallWithUserRulePriorityByTokens(doc.entries,
            { ...selectorOptions, maxTokens: configuredBudget.limit })
          : compareRecallWithUserRulePriority(doc.entries, selectorOptions)
        const attachBudget = selection => selection === null || configuredBudget === null
          ? selection : { ...selection, budget: { ...configuredBudget } }
        const baseline = attachBudget(comparison.selection)
        const candidate = attachBudget(comparison.candidate)
        // Rendered text and the caller's objects stay in this turn. The
        // selector receives only editions, measured limits and handles.
        const options = configuredBudget === null ? {} : {budget:configuredBudget,
          maxBytes:configuredBudget.unit==='bytes'?configuredBudget.limit:this.maxContextBytes}
        const pack={...options,now,guardAdmit:text=>this.#materialOk(text,null),prompt}
        const adaptive=doc.recallStrategy.adaptive
        const rendered=[]
        const describe=selection=>{
          if(!selection)return null
          let index=rendered.indexOf(selection)
          if(index<0)index=rendered.push(selection)-1
          const offered=offerProjection(selection)
          return {index,offered,types:offered.map(row=>doc.entries.find(e=>e.id===row.id)?.type),
            bytes:selection.bytes,budget:selection.budget,contextTokens:selection.contextTokens,
            suppressed:!!selection.suppressed}
        }
        let sourceAdmit
        const capable=typeof sessionId==='string'&&sessionId!==''
        const input={turnKey,now,scope:strategyScopeOf(scope,environment),projectScope:scope,environment,
          qualification,session:capable?sessionKeyOf(sessionId):null,budget:configuredBudget,
          eligible:strategyEligible===true&&capable,adaptive:!!adaptiveEligible,guard:this.sourceGuard!==null,
          baseline:describe(baseline),candidate:describe(candidate)}
        const fixedTarget=i=>doc.entries.find(row=>row.id===candidate.offered[i].id&&row.version===candidate.offered[i].version)
        const target=i=>adaptivePolicyTarget(doc,adaptive.policies[i])
        const plan=evidenceTask(28,input,(op,data)=>{
          switch(op){
            case 1:return !!this.#blockedNow(doc)
            case 2:{
              const allowed=this.#sourceOk(sessionId)
              return data?allowed===true:!!allowed
            }
            case 3:{
              const before=JSON.stringify(adaptive)
              pruneAdaptiveState(doc)
              adaptiveWriteAttempted=before!==JSON.stringify(adaptive)
              return adaptiveWriteAttempted
            }
            case 4:return {rows:doc.recallStrategy.rows.map(fixedRow),generation:doc.recallStrategy.generation,
              entries:candidate.offered.map((_,i)=>entryProjection(fixedTarget(i)))}
            case 5:return !!this.#materialOk(strategyMethodMaterial(fixedTarget(data)),null)
            case 6:return strategyWriteAttempted=appendRecallStrategyRows(doc,data)
            case 7:return [this.#materialOk(prompt,null)===true,adaptive.probes.length]
            case 8:{
              const features=adaptiveQueryFeatures(prompt),taskFeatures=adaptiveTaskFeatures(prompt,taskContext)
              const query=adaptiveQueryKey(prompt),taskQuery=adaptiveQueryKey(prompt,taskFeatures)
              sourceAdmit=this.#adaptiveSourceGuard()
              const ids=adaptive.policies.map(p=>p.id).sort((a,b)=>a.localeCompare(b))
              return {features,taskFeatures,query,taskQuery,targets:adaptive.policies.map(p=>targetFacts(doc,p)),
                policies:adaptive.policies.map(p=>({...policyProjection(p),createdAt:p.createdAt,rank:ids.indexOf(p.id),
                  unit:p.unit,limit:p.limit}))}
            }
            case 9:return adaptivePolicySourcesAdmitted(doc,adaptive.policies[data],sourceAdmit)
            case 10:return this.#materialOk(strategyMethodMaterial(target(data)),null)===true
            case 11:return editionSources(target(data))
            case 12:return this.sourceGuard!==null&&this.#sourceOk(data)===true
            case 13:{
              const [i,k,compete,protectedOffers]=data
              const result=compete
                ?competeAdaptiveCandidate(rendered[k],target(i),doc.entries,{...pack,protectedOffers})
                :addAdaptiveCandidate(rendered[k],target(i),pack)
              return {ok:result.ok,selection:describe(result.selection)}
            }
            case 14:return describe(this.#projectSelection(rendered[data],doc.entries,selectorOptions,sessionId))
            default:throw Error('mse_unexpected_request')
          }
        })
        const selected=rendered[plan.index]
        strategyWriteAttempted=plan.strategy
        adaptiveWriteAttempted=plan.adaptive
        let rsiProbeTrace=null
        if(plan.probe){
          adaptive.probes.push(plan.probe)
          rsiProbeTrace=adaptiveProbeTrace(plan.probe)
        }
        const { lines, bytes, offered } = selected
        if (offered.length > 0) {
          const affected=offered.map(r=>doc.entries.find(e=>e.id===r.id))
          const receipt=ballot(1,{turnKey,offered,bytes,at:this.now(),budget:configuredBudget,
            tokens:selected.contextTokens,versions:affected.map(e=>e?.version)})
          doc.receipts.push({...receipt.row,offered})
          if(doc.receipts.length>receipt.receipts)doc.receipts=doc.receipts.slice(-receipt.receipts)
          doc.turnUsage.push({turnKey,at:this.now()})
          if(doc.turnUsage.length>receipt.usage)doc.turnUsage=doc.turnUsage.slice(-receipt.usage)
          for(const [i,entry] of affected.entries()){
            if(entry===undefined)continue
            entry.injected+=1
            entry.lastInjectedAt=this.now()
            if(receipt.stats[i])ensureMethodStats(entry,this.now()).injected+=1
          }
        }
        return { ok: true, context: lines.join(''), bytes, offered, turnKey,
          ...(selected.suppressed && { suppressed: selected.suppressed, reservation: selected.reservation }),
          ...(configuredBudget === null ? {} : { budget: { ...configuredBudget } }),
          ...(configuredBudget?.unit === RECALL_TOKEN_UNIT
            ? { contextTokens: selected.contextTokens } : {}),
          ...(typeof rsiProbeTrace === 'object' && rsiProbeTrace !== null ? { rsiProbe: rsiProbeTrace } : {}) }
      })
    } catch (error) {
      if (!storageFailure(error)) throw error
      // The optional strategy journal is the only new write in this turn. MemoryStore has not
      // committed when it reports `capacity`; retry just the established baseline transaction so
      // its normal receipt and injection counters survive without expanding the store bound.
      if (error?.code==='capacity' && ballot(2,true,adaptiveWriteAttempted,strategyWriteAttempted)) {
        // Drop the new journal first, so a previously approved incumbent method can still fit.
        const fallback = this.prepare({ sessionId, turnId, projectKey, environmentId, prompt, taskContext,
          strategyEligible: adaptiveWriteAttempted && strategyEligible }, false)
        if (fallback.ok === true) {
          this.noteCollectionSkip('recall_strategy_capacity')
          return fallback
        }
        return fallback
      }
      this.noteCollectionSkip('recall_state_unavailable')
      return { ok: false, context: '', bytes: 0, offered: [], reason: 'recall_state_unavailable' }
    }
  }

  /** Turn settlement with a PERSISTENT event identity: idempotent across crash/retry. Every
   *  settled turn carries a non-null evidenceHash over the sanitized evidence brief; `verified`
   *  is only reachable with a stated evidence item (checker output), never from prose. */
  complete({ sessionId, turnId, outcome, evidence = null, routeId = null }) {
    const refusal=record(OP.closure,[0,outcome,evidence!=null])
    check(refusal===null,refusal)
    const turnKey = turnKeyOf(sessionId, turnId)
    const brief = safeBrief(typeof evidence === 'string' ? evidence : JSON.stringify(evidence ?? ''))
    const evidenceHash = digestOf({ outcome, brief, at: this.now() })
    try {
      return this.store.transactionTurnFacts(doc =>
        this.#settleInDoc(doc, turnKey, sessionId, outcome, brief, evidenceHash, routeId),
        { sessionId, turnKey, closing: outcome })
    } catch (error) {
      if (!storageFailure(error)) throw error
      this.noteCollectionSkip('recall_state_unavailable')
      return { ok: false, reason: 'recall_state_unavailable' }
    }
  }

  #settleInDoc(doc,turnKey,sessionId,outcome,brief,hash,routeId){
    const fact=this.#fact(doc,turnKey,sessionId)
    const receipt=doc.receipts.find(row=>row.id===turnKey)
    const rows=[receipt,...doc.midTurnReceipts.filter(row=>row.turnKey===turnKey)]
    const feedback=rows.flatMap(r=>r?.methodFeedback??[])
    const session=sessionKeyOf(sessionId),state=doc.recallStrategy
    const allowed=!this.#blockedNow(doc)
    const fixed=state.rows.some(row=>row.turnKey===turnKey&&row.session===session)
    let target,current,stats,method,capsule
    return evidenceTask(20,{turnKey,sessionId,session,outcome,brief,hash,routeId,allowed,prior:fact.outcome,
      receipt:receipt&&{settled:receipt.settled},fixed,feedback,offers:fixed?rows.flatMap(r=>r?.offered??[]):[]},
      (op,data)=>{
        switch(op){
          case 1:return this.now()
          case 2:Object.assign(fact,data);return
          case 3:{
            target=resolveMethodVersion(doc,...data)
            current=doc.entries.find(row=>row.id===data[0])
            stats=target?.record.stats
            return target&&{kind:target.kind,stats:stats&&{recurrences:stats.recurrences},
              current:current&&{recurrences:current.recurrences,status:current.status,unverified:current.evidenceHash===null}}
          }
          case 4:stats=ensureMethodStats(current,this.now());return {recurrences:stats.recurrences,checkFails:stats.checkFails}
          case 5:{
            const [index,patch,count]=data
            if(count!==null)stats.recurrences=count
            if(current)Object.assign(current,patch)
            feedback[index].voided=true
            return
          }
          case 6:Object.assign(receipt,data);return
          case 7:return {generation:state.generation,rows:state.rows.map(({scope,qualification,id,version,
            session,turnKey,mode,problemId})=>({scope,qualification,id,version,session,turnKey,mode,problemId}))}
          case 8:{
            const [id,version,problemId]=data
            const binding=resolveMethodVersion(doc,id,version)
            method=binding?.record
            capsule=doc.problemLoop?.problems.find(row=>row.id===problemId)?.capsules
              ?.find(c=>c.turnKey===turnKey&&c.originSessionId===sessionId)
            return {kind:binding?.kind,entry:entryProjection(method),capsule:capsule&&{signature:capsule.signature}}
          }
          case 9:return this.#sourceOk(data)===true
          case 10:return this.#materialOk(strategyMethodMaterial(method),null)===true
          case 11:return this.#materialOk(strategyFailureMaterial(capsule),null)===true
          case 12:{
            const [generation,patches,order]=data
            state.generation=generation
            for(const [i,patch,forget] of patches){
              Object.assign(state.rows[i],patch)
              if(forget)delete state.rows[i].problemId
            }
            state.rows=order.map(i=>state.rows[i])
            return
          }
          case 13:return settleAdaptiveRecall(doc,{turnKey,sessionId,outcome:data,receipt,allowStrategy:allowed,
            sourceAdmit:this.#adaptiveSourceGuard(),materialAdmit:text=>this.#materialOk(text,null),now:this.now()})
          default:throw Error('mse_unexpected_settlement')
        }
      })
  }

  // ── reflection & revision (single slot, frozen facts, attempt gate) ────────────────────────
  #materialOf(row){return digestOf(materialPolicy(6,materialKeyFields(row)))}
  #gateAllows(doc,key){return materialPolicy(7,doc.materials.find(row=>row.key===key))}

  #resolveSource(doc,plan){
    const {kind,sourceSessionId,evidenceIds}=plan
    const direct=this.route!==null
    const route=direct||sourceSessionId==null?undefined:doc.routes.find(e=>e.sessionId===sourceSessionId)?.route
    const result=this.#materials({op:2,explicit:direct,kind,sourceSessionId,route,evidenceIds},op=>{
      switch(op){
        case 6:{
          const c=doc.corrections.find(v=>v.id===plan.candidateId||(plan.ticket!==undefined&&v.ticket===plan.ticket))
          return c&&{sessionId:c.sessionId,sourceRoute:c.sourceRoute}
        }
        case 7:{
          const p=doc.problemLoop.problems.find(item=>item.id===plan.problemId)
          return {origin:p?.origin,capsules:p?.capsules?.map(c=>({id:c.id,...capsuleSource(c)}))}
        }
        default:throw Error('mse_source_request')
      }
    })
    return result?.direct?{route:this.route,sessionId:null}:result
  }

  /** One request write used by the forecast and actual start. */
  #stageWork(doc,plan,ticket,gate){
    const source=this.#resolveSource(doc,plan)
    if(source===null)return 'no_source_route'
    const {system,maxTokens,evidenceIds,tokenHashes,parentVersion,retryTicket,methodFingerprint,
      through,factKeys,admission}=plan
    const next=this.#materials({op:3,ticket,source,retryOf:gate.retryOf,explicit:this.route!==null,
      requests:doc.requests.length,plan:{...materialKeyFields(plan),system,maxTokens,evidenceIds,
        tokenHashes,parentVersion,retryTicket,methodFingerprint,through,factKeys,admission,
        facts:plan.facts?.map(({at,kind})=>({at,kind}))}},(op,data)=>{
      if(op!==8)throw Error('mse_request_stage')
      const [request,remove]=data
      doc.requests.push(request)
      doc.__saveRequest?.(request)
      if(remove)doc.requests=doc.requests.slice(remove)
      return doc.materials.map(({key,attempts,unknownCost})=>({key,attempts,unknownCost}))
    })
    if(next.stop)return next.stop
    if(next.drop!==null)doc.materials.splice(next.drop,1)
    if(next.index===null)doc.materials.push(next.patch)
    else Object.assign(doc.materials[next.index],next.patch)
    return next.result
  }

  // Forecast and live booking share the same Rust transition. The host owns
  // the lease, UUID, clock and the only actual writes, including rollback.
  #reservation(doc,plan,op,row){
    const status=r=>r&&({id:r.id,kind:r.kind,status:r.status,state:r.state,ticket:r.ticket,
      lessonId:r.lessonId,evidenceRevision:r.evidenceRevision,attemptedRevision:r.attemptedRevision})
    let draft=doc,scheduled
    const selected=kind=>kind==='extract'?draft.corrections.find(c=>c.id===plan.candidateId):
      memoryOf(draft).problems.find(p=>p.id===plan.problemId)
    const result=evidenceTask(30,{op,kind:plan.kind,entry:plan.entryId!=null,row:status(row)},(action,data)=>{
      switch(action){
        case 1:return this.#validateDigestStart(doc,plan)
        case 2:return status(selected(data))
        case 3:{
          const key=this.#materialOf(plan)
          const gate=doc.materials.find(m=>m.key===key)
          const last=latestRequestForMaterialDoc(doc,key)
          return [gate,last&&{problemId:last.problemId,settled:last.settled,
            known:last.usage?.known,terminal:last.terminal}]
        }
        case 4:return !this.#blockedNow(doc)
        case 5:return this.#resolveSource(doc,plan)!==null
        case 6:return hasInFlightRequests(doc)
        case 7:return this.#gateAllows(doc,this.#materialOf(plan))
        case 8:{
          // Only request, gate, queue, ledger and digest state can change
          // during a reservation. Entries are immutable inputs to the preview.
          draft=JSON.parse(JSON.stringify({...doc,entries:null}))
          draft.entries=doc.entries
          return draft.format
        }
        case 9:
          if(data[0])upgradeDocFormat(draft,data[1])
          else draft.format=data[2]
          return null
        case 10:return this.now()
        case 11:return randomUUID()
        case 12:
          scheduled=this.#stageWork(draft,plan,...data)
          return typeof scheduled==='string'?scheduled:null
        case 13:return this.#applyDigestProgress(draft,plan)
        case 14:{
          const [kind,patch,updatedAt,clear]=data
          if(patch)Object.assign(selected(kind),patch)
          if(updatedAt!==undefined)draft.updatedAt=updatedAt
          if(clear)draft.digest.waitReason=null
          return null
        }
        case 15:{
          const entry=draft.entries.find(e=>e.id===plan.entryId)
          return entry?historyRowPreview(entry,{now:data}).bytes:0
        }
        case 16:
          return typeof doc.__forecastV5==='function'?!!doc.__forecastV5(draft,...data):
            v6DocumentFits(draft,data[0],{entryAdds:data[1]})
        default:throw Error('mse_reservation_request')
      }
    })
    return op===2&&result.ok?{ok:true,scheduled}:result
  }
  #forecastStart(doc,plan){return this.#reservation(doc,plan,1)}
  #reflectStartable(doc,row,plan){return this.#reservation(doc,plan,0,row)}

  // Paged metadata keeps a full entry library out of Wasm. Only the current
  // capsule set, selected parent and one proposed request travel over the ABI.
  #briefing(doc,op){
    let plan,admitted,problem
    const candidates=doc.corrections.slice()
    const outcomes=evidenceTask(29,{op,corrections:queueRows(doc),guard:this.sourceGuard!==null},(action,data)=>{
      switch(action){
        case 1:{
          const {id,userText,assistantBrief,context,cwd,sessionId,revision}=candidates[data]
          return {id,userText,assistantBrief,context,cwd,sessionId,revision}
        }
        case 2:return data[0]===0?structuredWorkOrderBoundary(data[1])!==null:correctionPolicy(data[0],data[1])
        case 3:return this.store.transaction(latest=>{
          const row=latest.corrections.find(c=>c.id===data[0])
          const patch=briefing(1,data[1],row&&{status:row.status,ticket:row.ticket})
          if(patch)Object.assign(row,patch)
          return !!patch||!data[1]
        })
        case 4:this.noteCollectionSkip(...data);return null
        case 5:return !!this.#sourceOk(data)
        case 6:return !!this.#materialOk(...data)
        case 7:return JSON.stringify(data)
        case 8:plan=data;return null
        case 9:return this.#resolveSource(doc,plan)!==null
        case 10:return this.#gateAllows(doc,this.#materialOf(plan))
        case 11:plan.maxTokens=data;return null
        case 12:return this.#forecastStart(doc,plan)
        case 13:return memoryOf(doc).problems.map(({id,kind,toolName,failureClass,count,summary,
          evidenceRevision,attemptedRevision,state,lessonId,ticket,capsules})=>({id,kind,toolName,failureClass,
            count,summary,evidenceRevision,attemptedRevision,state,lessonId,ticket,capsules:!!capsules?.length}))
        case 14:{
          const rows=[],end=Math.min(doc.entries.length,data+512)
          for(let index=data;index<end;index++){
            const {type,status,lesson}=doc.entries[index]
            if(lesson)rows.push({index,type,status,problemId:lesson.problemId})
          }
          return {rows,next:end<doc.entries.length?end:null}
        }
        case 15:{
          problem=memoryOf(doc).problems[data]
          const classified=this.#classifyCapsules(problem.capsules)
          admitted=classified.admitted
          return {materialFail:classified.materialFail,admitted:admitted.map(c=>({id:c.id,at:c.at,
            ...capsuleRecord(c),exitCode:c.exitCode,signature:c.signature,originSessionId:c.originSessionId}))}
        }
        case 16:{
          const e=doc.entries[data],{id,version,applicability,instruction,lesson,recurrences}=e
          return {id,version,applicability,instruction,lesson,recurrences,sessions:editionSources(e)}
        }
        case 17:return !!historyRowPreview(doc.entries[data],{now:this.now()}).tooLarge
        case 18:return renderHistoryPrompt(selectHistory(doc,doc.entries[data],text=>this.#materialOk(text,null),
          {sourceAdmit:session=>this.#sourceOk(session)}))
        case 19:return this.#turnDiagnostics(doc,admitted)
        case 20:return evidenceTokenHashes(admitted)
        case 21:return mechanismKey(doc.entries[data].lesson)
        case 22:return this.#reflectStartable(doc,problem,plan)
        case 23:plan.system=this.#compactionHint(doc,plan,plan.system);return null
        case 24:Object.assign(candidates[data[0]],data[1]);return null
        default:throw Error('mse_briefing_request')
      }
    })
    return outcomes===true?plan:outcomes
  }

  pendingWork({sweepUnverified=false,onBlocked}={}){
    let doc=sweepUnverified?this.store.read():this.store.readLight()
    if(sweepUnverified&&briefing(0,queueRows(doc))&&this.sweepUnverifiedSources()>0)doc=this.store.readLight()
    const picked=this.#briefing(doc,1)
    if(typeof picked!=='string')return picked
    if(typeof onBlocked==='function')onBlocked(picked,doc.digest.waitReason)
    else if(picked!==doc.digest.waitReason)this.#setWait(picked)
    return null
  }

  beginWork(options) {
    const plan = this.pendingWork(options)
    if (plan === null) return null
    let prepared = null
    let refusal = null
    let result
    try {
      result = this.store.transactionWithoutRequests(doc => {
        const outcome=this.#reservation(doc,plan,2)
        if(!outcome.ok){refusal=outcome.reason;return ROLLBACK}
        prepared=outcome.scheduled
        return true
      })
    } catch (error) {
      if (error?.code === 'capacity') { this.#setWait('storage_capacity'); return null }
      throw error
    }
    if (result.rolledBack === true || prepared === null) {
      if (refusal !== null) this.#setWait(refusal)
      return null
    }
    return { ...prepared, kind: plan.kind, entryId: plan.entryId, problemId: plan.problemId }
  }

  // The draft and all live references stay here. Rust requests individual
  // measurements and emits bounded patches. A thrown adapter error or archive
  // refusal uses the same writer rollback as every other operation.
  #response(doc,op,{ticket,result,usage,outputBytes,finishKind,failure,maxAgeMs}){
    let row,gate,active,linked,candidate,parent,target,released,corrections
    const select=r=>{
      row=r
      gate=r&&doc.materials?.find(m=>m.key===r.material)
      if(!r)return {}
      const {ticket,requestHash,routeId,methodFingerprint,material,kind,settled,at,dispatchedAt,sourceSessionId}=r
      return {row:{ticket,requestHash,routeId,methodFingerprint,material,kind,settled,at,dispatchedAt,
        sourceSessionId,split:splitAttempt(r)},gate}
    }
    const snapshot=op===2?{}:select(requestForDoc(doc,ticket))
    const measurement={}
    if(usage!=null&&row&&!row.settled)for(const k of ['input','output','cached','cacheWrite','reasoning','total'])
      measurement[k]=numberValue(usage[k])
    const finish=typeof finishKind==='string'?finishKind.slice(0,25):null
    const data={op,...snapshot,direct:this.route===null?null:digestOf(this.route),usage:measurement,
      maxAge:op===2?Number(maxAgeMs):null,bytes:numberValue(outputBytes),finish,
      label:op===1&&outputBytes===0?String(finishKind??'').slice(0,25):null,failure}
    return evidenceTask(31,data,(action,arg)=>{
      switch(action){
        case 1:return this.now()
        case 2:return digestOf(arg)
        case 3:{
          const [id,changes,removed]=arg
          const destination=[row,gate,candidate,linked,parent,target,released][id]
          Object.assign(destination,changes)
          for(const key of removed??[])delete destination[key]
          return null
        }
        case 4:return this.#blockedNow(doc)
        case 5:{
          const source=this.#resolveSource(doc,row)
          return source&&{routeId:digestOf(source.route),sessionId:source.sessionId}
        }
        case 6:return !!this.#sourceOk(arg)
        case 7:{
          const ledger=memoryOf(doc)
          const p=arg===6?(released=ledger.problems.find(r=>r.ticket===row.ticket)):
            (linked=row.problemId===null?null:ledger.problems.find(r=>r.id===row.problemId))
          if(!p)return p
          const {id,kind,state,reason,evidenceRevision,attemptedRevision,ticket,lessonId,nextAttemptAt,
            environment,scope,signature}=p
          return {id,kind,state,reason,evidenceRevision,attemptedRevision,ticket,lessonId,nextAttemptAt,
            environment,scope,signature}
        }
        case 8:{
          candidate=doc.corrections.find(c=>c.ticket===row.ticket)
          if(!candidate)return
          const {id,sessionId,cwd,reason,revision}=candidate
          return {id,sessionId,cwd,reason,revision}
        }
        case 9:return this.#saveDigest(doc,row,result)
        case 10:return validateFailureLessonOutput(result,{evidenceIds:row.evidenceIds,tokenHashes:row.tokenHashes})
        case 11:{
          parent=doc.entries.find(e=>e.id===row.entryId)
          if(!parent)return
          const {id,version,instruction,lesson}=parent
          return {id,version,instruction,steps:lesson?.repairSteps,verification:lesson?.verification,
            nextKey:mechanismKey(arg),key:mechanismKey(lesson)}
        }
        case 12:{
          const all=doc.methodHistory??[],end=Math.min(all.length,arg+128)
          const rows=all.slice(arg,end).map(({entryId,version,lesson,status,stats})=>({
            entryId,version,hasLesson:lesson!=null,status,recurrences:stats?.recurrences,checkFails:stats?.checkFails}))
          return {rows,next:end<all.length?end:null}
        }
        case 13:{
          const history=doc.methodHistory[arg]
          return this.#historyAdmission(history).admitted?mechanismKey(history.lesson):null
        }
        case 14:{
          const {ok,code}=archiveVersion(doc,parent,{now:arg[0],reason:arg[1]})
          return {ok,code}
        }
        case 15:return this.#snapshotOf(linked,row.evidenceIds)
        case 16:return entryIdFor(arg[0],arg[1],normalizeText(arg[2]))
        case 17:doc.entries.push(arg);return null
        case 18:
          corrections=result?.corrections
          return {schema:typeof result?.schema==='string'?result.schema:null,
            length:Array.isArray(corrections)?corrections.length:null}
        case 19:{
          target=doc.entries.find(e=>e.id===arg)
          return target&&{version:target.version,instruction:target.instruction,status:target.status,
            digest:digestOf({instruction:target.instruction}),intent:REVISION_INTENT.test(String(candidate.userText))}
        }
        case 20:return retirementIntent(arg,String(candidate.userText),target,doc)?.action
        case 21:{
          try{
            const c=corrections[arg]
            if(!isPlainObject(c))return null
            const [decision,reject]=assessCorrection(c,candidate)
            const fields={decision,reject}
            if(reject===null&&decision.reason===null)Object.assign(fields,{instruction:c.instruction,
              applicability:c.applicability,evidence:c.evidence,reason:c.reason})
            return fields
          }catch{return null}
        }
        case 22:{
          try{
            const scope=scopeOf(arg[0])
            const id=entryIdFor('rule',scope,normalizeText(arg[1]))
            return {id,scope,environment:environmentOf(null),seen:doc.entries.some(e=>e.id===id)}
          }catch{return null}
        }
        case 23:
          if(arg===null){active=inFlightRequestRows(doc);return active.length}
          return select(active[arg])
        default:throw Error('mse_work_service')
      }
    })
  }

  markDispatched(ticket){
    return this.store.transactionWithoutRequests(doc=>this.#response(doc,3,{ticket}))
  }
  allowRetry(ticket){
    return this.store.transactionWithoutRequests(doc=>this.#response(doc,4,{ticket}))
  }
  finishWork(options){
    let reason
    const result=this.store.transactionWithoutRequests(doc=>{
      const outcome=this.#response(doc,0,options)
      if(outcome.noCommit)return noCommit(outcome.noCommit)
      if(Object.hasOwn(outcome,'rollback')){reason=outcome.rollback;return ROLLBACK}
      return outcome
    })
    return result?.rolledBack?{ok:false,code:reason??'rolled_back',settled:false}:result
  }
  abortWork(options){
    return this.store.transactionWithoutRequests(doc=>this.#response(doc,1,options))
  }

  // ── daily review ────────────────────────────────────────────────────────────────────────────
  /** The digest dedupes by its OWN per-day processing boundary; late facts re-open that day for
   *  ONE further pass, and turn settlement never depends on any of this. */
  reviewDayPlan(day = localDay(this.now())) {
    return this.#reviewDayPlan(this.store.readLight(), day)
  }

  #daily(doc,input,{result,cache={},processed}={}){
    const problems=doc.problemLoop?.problems??[]
    let byId,existing,cursor
    const lookup=(id,freeze=false)=>{
      if(!freeze)return problems.find(p=>p.id===id)
      byId??=new Map(problems.map(p=>[p.id,p]))
      return byId.get(id)
    }
    const {day}=input
    const routes={route:this.route,routes:doc.routes}
    return evidenceTask(25,{...input,processed,instance:scopeOf(null)},(service,data)=>{
      switch(service){
        case 1:return !!this.#sourceOk(data)
        case 2:return !!this.#materialOk(JSON.stringify(data),null)
        case 3:return digestOf(data)
        case 4:return this.now()
        case 5:return this.#effectiveRoute(doc.routes)!==null
        case 6:return dayEnd(data)<this.now()
        case 7:return hasInFlightRequests(doc)
        case 8:return void this.noteCollectionSkip(data)
        case 9:{
          const requests=cache.requests??=requestSummariesForDoc(doc,r=>r.kind==='digest')
          const choice=chooseDigestBatch({facts:data.facts.map(([key,sessionId,slot])=>({key,sessionId,slot})),
            day,requests,gates:doc.materials,mode:this.improvementMode,maxTokens:DIGEST_MAX_TOKENS,
            limit:data.limit,load:ticket=>requestForDoc(doc,ticket),
            getEvidence:()=>cache.evidence??=digestEvidence(requests),
            routeForBatch:group=>{
              const route=calendarDecision(2,routes,group.map(f=>f.sessionId))
              return route?digestOf(route):null
            }})
          if(choice.previous){
            const {ticket,material,routeId,terminal,outputBytes}=choice.previous
            choice.previous={ticket,material,routeId,terminal,outputBytes}
          }
          return choice
        }
        case 10:return JSON.stringify(data)
        case 11:{
          const source=this.#resolveSource(doc,data)
          return {material:this.#materialOf(data),route:source&&digestOf(source.route)}
        }
        case 12:{
          const [problemId,id,freeze]=data
          const c=lookup(problemId,freeze)?.capsules?.find(c=>c.id===id)
          return c&&{id:c.id,at:c.at,originSessionId:c.originSessionId,...capsuleRecord(c)}
        }
        case 13:return evidenceTokenHashes(data)
        case 14:{
          const e=doc.entries.find(e=>e.id===data)
          if(e===undefined)return
          const {id,version,status,instruction,originScope,originEnvironment,visibility}=e
          return {id,version,status,instruction,originScope,originEnvironment,visibility}
        }
        case 15:{
          const p=lookup(data)
          if(p===undefined)return
          const {id,scope,environment,summary,lessonId,attemptedRevision,signature}=p
          return {id,scope,environment,summary,lessonId,attemptedRevision,signature}
        }
        case 16:return TEMPORARY_SCOPE.test(String(data))
        case 17:return normalizeText(data)
        case 18:{
          const [i,evidenceIds,tokenHashes]=data
          return validateFailureLessonOutput(result.actions[i].lesson,{evidenceIds,tokenHashes})
        }
        case 19:{
          existing??=new Set(doc.entries.map(e=>normalizeText(e.instruction)))
          const already=existing.has(data)
          existing.add(data)
          return already
        }
        case 20:return entryIdFor('lesson',...data)
        case 21:{
          doc.entries.push(data)
          linkCandidateInState(lookup(data.lesson.problemId),data.id,data.version,this.now())
          return
        }
        case 22:{
          const [fields,patch]=data
          Object.assign(doc.digest,fields)
          if(patch!==null)commitDay(doc.digest,processed,patch)
          return
        }
        case 23:{
          const action=result.actions[data],ids=action?.factRefs
          const instruction=action?.instruction,bytes=utf8Length(instruction)
          return {instruction:bytes<=480&&typeof instruction==='string'?instruction:null,bytes,
            chars:codePoints(instruction),unsafe:!isPlainObject(action)||unsafeInstruction(instruction),
            factRefs:Array.isArray(ids)&&ids.length<=6?ids:null,length:Array.isArray(ids)?ids.length:-1}
        }
        default:return (cursor??=dailyCursor(doc))(service,data)
      }
    })
  }

  #reviewDayPlan(doc,day,cache={}){
    return this.#daily(doc,{op:0,day,route:this.route,routes:doc.routes,mode:this.improvementMode,
      maxTokens:DIGEST_MAX_TOKENS,compact:strategies.compact,enabled:this.settingsEnabled,
      paused:doc.controls.userPaused,busy:!!this.busy},{cache,processed:doc.digest.days.find(r=>r.day===day)})
  }

  #applyDigestProgress(doc,{day,unprovenKeys,excludedKeys}){
    const row=doc.digest.days.find(r=>r.day===day)
    const patch=calendarDecision(0,row,{day,unprovenKeys,excludedKeys})
    if(!isPlainObject(patch))return patch
    commitDay(doc.digest,row,patch)
    return true
  }

  #validateDigestStart(doc,plan){
    if(plan.kind!=='digest')return true
    const {splitRoute,day,maxTokens,methodFingerprint,lastDigestTicket,factKeys}=plan
    const records=requestSummariesForDoc(doc,r=>r.kind==='digest'&&(splitRoute||r.digestDay===day))
    const mode=this.improvementMode
    let resolved,split
    if(splitRoute){
      const source=this.#resolveSource(doc,plan)
      resolved=source&&digestOf(source.route)
      if(calendarDecision(10,mode,resolved===splitRoute))
        split=batchExperience(records,splitRoute,maxTokens,ticket=>requestForDoc(doc,ticket)).split
    }
    return calendarDecision(1,{mode,splitRoute,resolved,split,first:methodFingerprint===strategies.first,
      latest:records.findLast(r=>r.digestDay===day)?.ticket??null,expected:lastDigestTicket,
      keys:factKeys,done:doc.digest.days.find(r=>r.day===day)?.factKeys})
  }

  // Accumulate only non-dispatch decisions for one synchronous scheduler pass.
  // The scratch digest never changes the source snapshot or any material gate.
  #stageWait(batch, plan) {
    const state=calendarDecision(3,plan.reason)
    if(!state)return false
    const filtered=state===2
    batch.digest ??= structuredClone(batch.source.digest)
    const progress = filtered ? this.#applyDigestProgress(batch, plan) : true
    batch.digest.waitReason = progress === true ? plan.reason : progress
    return true
  }

  #flushWaits(batch) {
    if (!batch.digest || isDeepStrictEqual(batch.source.digest, batch.digest)) return
    this.store.transactionWithoutRequests(doc => {
      // Another writer may have settled a request, added a day or changed a
      // pause after planning. Drop stale hints and re-evaluate at the next wake.
      if (!calendarDecision(9,!!this.#blockedNow(doc),doc.updatedAt===batch.source.updatedAt,
        isDeepStrictEqual(doc.digest,batch.source.digest))) return ROLLBACK
      doc.digest = batch.digest
      return true
    })
  }

  beginScheduledReviews(days, workWait = null) {
    let batch = {}
    let handled = false
    for (const day of new Set(days)) {
      batch.source ??= this.store.readLight()
      const plan = this.#reviewDayPlan(batch.source, day, batch)
      if (this.#stageWait(batch, plan)) { handled = true; continue }
      if (calendarDecision(6,plan.reason,!!plan.day)===1) break
      // A summary, a successful start or a cleanup can change the day ledger.
      // Never issue a paid request against a cached scheduling snapshot.
      this.#flushWaits(batch)
      const started = batch.digest ? this.beginReviewDay(day)
        : this.#beginReviewDay(day, batch.source, plan)
      batch = {}
      if (plan.run) handled = true
      if (started?.ticket) return started
    }
    this.#flushWaits(batch)
    if (!handled && workWait && workWait.reason !== workWait.previous) this.#setWait(workWait.reason)
    return null
  }

  beginReviewDay(day) {
    const requestedDay = day ?? localDay(this.now())
    const source = this.store.readLight()
    return this.#beginReviewDay(requestedDay, source, this.#reviewDayPlan(source, requestedDay))
  }

  #beginReviewDay(requestedDay, source, plan) {
    if (plan.run !== true) {
      const batch = { source }
      if (this.#stageWait(batch, plan)) {
        this.#flushWaits(batch)
        return plan
      }
      const followUp=calendarDecision(6,plan.reason,!!plan.day)
      if (followUp===2) {
        const digestDay = plan.day ?? requestedDay
        if (this.store.readScheduleInputs().backlog.includes(digestDay)) {
          let stale = false
          this.store.transaction(doc => {
            const queued=doc.digest.backlog.includes(digestDay)
            const processed=queued?doc.digest.days.find(row=>row.day===digestDay):undefined
            const pending=processed!==undefined&&this.#daily(doc,{op:1,day:digestDay},{processed})
            const verdict=calendarDecision(8,queued,processed!==undefined,!!pending)
            if(verdict!==1){stale=verdict===2;return ROLLBACK}
            doc.digest.backlog=calendarDecision(5,doc.digest.backlog,digestDay)
            return true
          })
          if (stale) return { run: false, reason: 'state_changed', day: digestDay }
        }
      } else if (followUp===3) {
        this.store.transaction(doc => {
          doc.digest.backlog=calendarDecision(5,doc.digest.backlog,plan.day)
          if (!doc.digest.days.some(row => row.day === plan.day)) {
            const [row,offset]=calendarDecision(7,plan.day,dayEnd(plan.day),Number(this.now()),doc.digest.days.length)
            doc.digest.days.push(row)
            if(offset)doc.digest.days=doc.digest.days.slice(offset)
          }
          return true
        })
      }
      return plan
    }
    let prepared = null
    let refusal = null
    let result
    // The digest batch (up to 64 facts) and its audit rows also need a real capacity forecast
    // before the provider call; three bounded action results are the finish-shape reserve.
    const forecast = this.#forecastStart(this.store.readLight(), plan)
    if (forecast.ok !== true) {
      this.#setWait(forecast.reason)
      return { run: false, reason: forecast.reason }
    }
    try {
      result = this.store.transactionWithoutRequests(doc => {
        const outcome=this.#reservation(doc,plan,2)
        if(!outcome.ok){refusal=outcome.reason;return ROLLBACK}
        prepared=outcome.scheduled
        return true
      })
    } catch (error) {
      if (error?.code === 'capacity') {
        this.#setWait('storage_capacity')
        return { run: false, reason: 'storage_capacity' }
      }
      throw error
    }
    if (result.rolledBack === true || prepared === null) {
      const reason = refusal ?? 'in_flight'
      this.#setWait(reason)
      return { run: false, reason }
    }
    return { ...prepared, day: plan.day }
  }

  /** Which days still have unprocessed facts (multi-day downtime, or late facts after a
   *  summary). Called on every idle wake, not only at start. */
  syncDigest(now = this.now()) {
    const doc = MemoryStore.syncInputs(this.store)
    const {backlog}=doc.digest
    const days=this.#daily(doc,{op:2,today:localDay(now),backlog,
      days:doc.digest.days.map(({day,throughAt})=>({day,throughAt}))})
    if (days.length === 0) return { ok: true, backlog: doc.digest.backlog, paused: doc.paused,
      hasWorkInputs: doc.hasWorkInputs }
    return this.markDigestBacklog(days)
  }

  markDigestBacklog(days) {
    return MemoryStore.maintenance(this.store, 2, doc => {
      // A summarized day with facts newer than its boundary is backlog again — refusing it here
      // would cancel out syncDigest's late-fact detection.
      doc.digest.backlog=calendarDecision(4,doc.digest.backlog,[...days])
      return { ok: true, backlog: doc.digest.backlog, paused: doc.controls.userPaused === true,
        hasWorkInputs: hasBackgroundWorkInputs(doc) }
    })
  }

  #saveDigest(doc,row,result){
    const {digestDay,digestFacts,digestAdmission,digestThrough,digestKeys}=row
    const {backlog,days}=doc.digest
    const bytes=utf8Length(result?.summary)
    return this.#daily(doc,{op:3,backlog,row:{digestDay,digestAdmission,digestThrough,digestKeys,
      count:digestFacts?.length??0},schema:isPlainObject(result)&&typeof result.schema==='string'?result.schema.slice(0,64):null,
      summary:typeof result?.summary==='string'?result.summary.slice(0,481):null,bytes,
      unsafe:unsafeInstruction(result?.summary),length:Array.isArray(result?.actions)?result.actions.length:-1},
      {result,processed:days.find(r=>r.day===digestDay)})
  }

  /**
   * A previous process can die between signing an audit row and dispatching, or on the wire.
   * Un-dispatched requests never touched the model (cost zero, known, safe to retry the SAME
   * material once more); dispatched-but-unfinished ones have UNKNOWN cost — recorded as such,
   * never re-issued automatically, but the slot must free.
   */
  abandonStale(maxAgeMs=300_000){
    return MemoryStore.maintenance(this.store, 1, doc=>this.#response(doc,2,{maxAgeMs}))
  }
}

const calendarDecision=(...args)=>record(OP.daybook,args)
const recordedKeys=({factKeys,unprovenKeys})=>({factKeys,unprovenKeys})
function commitDay(digest,previous,patch){
  const offset=calendarDecision(11,previous!==undefined,digest.days.length)
  if(offset<0)Object.assign(previous,patch)
  else{
    digest.days.push(patch)
    if(offset)digest.days=digest.days.slice(offset)
  }
}
// The time-zone adapter does not manufacture a summary row or decide
// whether an older event is still owed. Fetch raw bodies only on demand.
function dailyCursor(doc){
  const turns=doc.turnFacts??[],checks=doc.checkEvents??[],entries=doc.entries??[]
  const failures=[]
  function* coordinates(){
    for(let i=0;i<turns.length;i++){
      const r=turns[i]
      yield [0,i,r.id,r.at,r.settledAt,r.outcome]
    }
    for(const p of doc.problemLoop?.problems??[])for(const c of p.capsules??[]){
      failures.push([p,c])
      yield [1,failures.length-1,p.id,c.at,c.id]
    }
    for(let i=0;i<checks.length;i++)yield [2,i,checks[i].id,checks[i].at]
    for(let i=0;i<entries.length;i++){
      const e=entries[i]
      yield [3,i,e.id,e.type,e.createdAt,e.updatedAt,e.parentVersion,e.version,e.importedFrom]
    }
  }
  const it=coordinates()
  const full=([type,index])=>{
    switch(type){
      case 0:{
        const {taskSummary,outcome,failures,cancellations,evidenceHash,sessionId}=turns[index]
        return {taskSummary,outcome,failures,cancellations,evidenceHash,session:sessionId,
          temporary:TEMPORARY_SCOPE.test(String(taskSummary??''))}
      }
      case 1:{
        const [{id,scope,environment,summary,lessonId},c]=failures[index]
        return {id,scope,environment,lessonId,...capsuleRecord(c),exitCode:c.exitCode,
          capsuleId:c.id,session:c.originSessionId,temporary:TEMPORARY_SCOPE.test(String(summary??''))}
      }
      case 2:{
        const {turnKey,entryId,entryVersion,checkId,passed}=checks[index]
        const bound=entries.find(e=>e.id===entryId)
        return {entryId,entryVersion,checkId,passed,session:turns.find(f=>f.id===turnKey)?.sessionId,
          bound:bound&&{originScope:bound.originScope,originEnvironment:bound.originEnvironment,visibility:bound.visibility}}
      }
      case 3:case 4:{
        const {version,parentVersion,instruction,originScope,originEnvironment,visibility,id,status,originSession}=entries[index]
        return {version,parentVersion,instruction,originScope,originEnvironment,visibility,id,status,
          session:originSession,temporary:TEMPORARY_SCOPE.test(instruction)}
      }
      default:throw Error('mse_unknown_calendar_type')
    }
  }
  return (service,data)=>{
    switch(service){
      case 30:{
        const page=[]
        while(page.length<256){
          const r=it.next()
          if(r.done)break
          page.push(r.value)
        }
        return page.length?page:null
      }
      case 31:return data.map(localDay)
      case 32:return data.map(full)
      case 33:return recordedKeys(doc.digest.days[data])
      default:throw Error('mse_digest_service')
    }
  }
}
