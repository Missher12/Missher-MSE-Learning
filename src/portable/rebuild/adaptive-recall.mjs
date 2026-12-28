/** Native regex, ICU, hash and line measurement adapters for task evidence.
 * The caller never gives the proposer a document, a live guard or a file. */
import { OP, record, evidenceTask } from './mse-core.mjs'
import { createHash } from 'node:crypto'
import { ALIAS_GROUPS, analyze } from '../src/recall.mjs'
import { packRecall } from './recall.mjs'
import { ACTION_GROUPS } from './adaptive-operations.mjs'
import { estimateRecallTokens, RECALL_INJECTION_PREFIX } from './recall-budget.mjs'
const hash=value=>createHash('sha256').update(value).digest('hex')
const spec=record(OP.tasks,[0])
const groups=[...ALIAS_GROUPS,...spec.topics,...ACTION_GROUPS]
const labels=new Map(groups.map(group=>[group.id,group.forms[0]]))
export const ADAPTIVE_FEATURE_IDS=Object.freeze([...labels.keys()])

const regex=(pattern,flags='iu')=>new RegExp(pattern,flags)
const escape=text=>text.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&')
const ascii=regex(spec.ascii)
const mentions=groups.map(({id,forms})=>[id,regex(forms.map(term=>
  ascii.test(term)?spec.before+escape(term)+spec.after:escape(term)).join('|'))])
const refusal=regex(spec.refusal),special=regex(spec.special,'u'),refusedWord=regex(spec.refusedWord,'u')
const segments=new Intl.Segmenter('zh',{granularity:'word'})
const sentence=regex(spec.sentence,'u'),clause=regex(spec.clause),split=regex(spec.split)
const closed=regex(spec.closed),reference=regex(spec.reference)
const clean=spec.clean.map(pattern=>regex(pattern,'gu'))
const quote=regex(spec.quote,'u'),log=regex(spec.log)
const markers=spec.markers.map(pattern=>regex(pattern,'giu')),punctuation=regex(spec.punctuation,'gu')
function hits(text){
  const ids=typeof text==='string'&&text.length<=32768?record(OP.tasks,[2,text]):null
  return ids===null?mentions.filter(([,re])=>re.test(text)).map(([id])=>id)
    :ids.map(i=>mentions[i][0])
}
function terms(text){
  let token=false
  if(special.test(text))for(const {segment}of segments.segment(text)){
    if(refusedWord.test(segment)){token=true;break}
  }
  return [refusal.test(text),token,hits(text)]
}
function inspect(text){
  const {raw,semantic,weak,formats}=analyze(text)
  return {semantic,weak:[...weak],formats,clauses:raw.split(clause).map(terms),mentions:hits(raw)}
}
function respond(service,data){
  switch(service){
    case 1:return inspect(data)
    case 2:return data.split(sentence).flatMap(s=>s.split(split)).map(s=>{
      const text=s.trim()
      return {empty:!text,closed:closed.test(text),match:terms(text),
        clauses:text.split(clause).map(terms),view:inspect(text)}
    })
    case 3:{
      for(const re of clean)data=data.replace(re,' ')
      return data.split('\n').filter(line=>!quote.test(line)&&!log.test(line)).join(' ')
    }
    case 4:return reference.test(data)
    case 5:{
      let {raw}=analyze(data)
      for(const re of markers)raw=raw.replace(re,' ')
      return raw.toLocaleLowerCase().replace(punctuation,'')
    }
    case 6:return hash(JSON.stringify(data))
    case 7:return hash(data)
    default:throw Error('mse_unexpected_task_request')
  }
}
const request=(...args)=>evidenceTask(15,args,respond)
const entryText=e=>[e?.applicability,e?.instruction,e?.lesson?.failurePattern,e?.lesson?.verification?.check].join(' ')
export const adaptiveQueryFeatures=prompt=>request(0,String(prompt??''))
export const adaptiveEntryFeatures=entry=>request(1,entryText(entry))
export function adaptiveTaskFeatures(prompt,context=[]){
  return request(2,String(prompt??''),Array.isArray(context)?context.map(r=>
    ({role:r?.role,source:r?.source,turn:r?.turn,text:r?.text})):[])
}
export const adaptiveTaskFeatureLabels=features=>record(OP.tasks,[1,features]).map(id=>labels.get(id))
export const adaptiveQueryKey=(prompt,taskFeatures=[])=>request(3,String(prompt??''),taskFeatures)

function proposal({entry,scope,qualification,queryFeatures,taskFeatures,turnKey,session,
    queryKey,now,parent,excludeFeature,candidateFamilyId,budget}){
  return {entryId:entry?.id,version:entry?.version,objective:entry?.lesson?.problemId,
    entryText:entryText(entry),scope,qualification,queryFeatures,taskFeatures,turnKey,session,
    queryKey,now,parent,excludeFeature,candidateFamilyId,budget}
}
export const synthesizeAdaptivePolicy=args=>request(4,proposal(args))
export const synthesizeAdaptiveTaskPolicy=args=>request(5,proposal(args))
export const synthesizeAdaptiveTaskCandidates=args=>request(6,proposal(args))
export const narrowAdaptivePolicy=(parent,taskFeatures,context={})=>
  request(7,proposal({...context,parent,taskFeatures}))
export function adaptivePolicyMatches(policy,queryFeatures){
  if(!Array.isArray(policy?.features))return false
  return record(OP.detection,[5,{features:policy.features,excludedFeatures:policy.excludedFeatures},
    Array.from(new Set(queryFeatures))])
}

// The plan names a single insertion/replacement index. Host objects and
// the original bytes of all kept lines are retained by identity.
function offer(compete,incumbent,entry,entries,{maxBytes=768,now=Date.now(),
  guardAdmit=null,prompt='',budget=null,protectedOffers=[]}={}){
  const offered=incumbent?.offered??[]
  let packed
  const splice=(items,index,replace,item)=>{
    const copy=[...items]
    copy.splice(index,Number(replace),item)
    return copy
  }
  const lines=(index,replace)=>splice(incumbent.lines,index,replace,packed.lines[0])
  const plan=evidenceTask(15,[8,{compete,offered,id:entry?.id,version:entry?.version,type:entry?.type,
    status:entry?.status,exclusions:entry?.exclusions,bytes:incumbent?.bytes,protected:protectedOffers,
    maxBytes,budget,requested:Number(budget?.limit)}],(service,data)=>{
    switch(service){
      case 8:return [analyze(prompt).keys,analyze(entry.exclusions).keys]
      case 9:packed=packRecall([{entry}],{maxBytes:data,maxEntries:1,now,guardAdmit})
        return [packed.offered.length,packed.offered[0]?.mode,packed.bytes]
      case 10:return estimateRecallTokens(RECALL_INJECTION_PREFIX+lines(...data).join(''))
      case 11:{
        const byId=new Map((entries??[]).map(row=>[row.id,row]))
        const rank=new Map((incumbent.ranked??[]).map((row,index)=>[row.entry.id,index]))
        return offered.map((o,i)=>{
          const e=byId.get(o.id)
          return [e?.type,e?.status,rank.get(o.id),Buffer.byteLength(incumbent.lines[i])]
        })
      }
      default:throw Error('mse_unexpected_offer_request')
    }
  })
  if(!plan.ok)return plan
  const {reason,index,replace,bytes,tokens}=plan
  return {ok:true,reason,selection:{...incumbent,lines:lines(index,replace),
    offered:splice(offered,index,replace,packed.offered[0]),bytes,
    ...(tokens===undefined?{}:{contextTokens:tokens}),...(budget===null?{}:{budget})},
    ...(compete?{replaced:replace?[offered[index]]:[]}:{})}
}
export function addAdaptiveCandidate(incumbent,entry,options={}){
  return offer(false,incumbent,entry,[],options)
}
export function competeAdaptiveCandidate(incumbent,entry,entries=[],options={}){
  return offer(true,incumbent,entry,entries,options)
}
