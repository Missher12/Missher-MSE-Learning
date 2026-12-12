// Execute private predicates in their actual module and call public validateDoc
// on complete synthetic documents. These fixtures never open a learning store.
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {isDeepStrictEqual} from 'node:util'
export const hash=x=>createHash('sha256').update(x).digest('hex')
const moduleURL=new URL('../../rebuild/memory.mjs',import.meta.url)
const source=readFileSync(moduleURL,'utf8')
export const origin=hash(source)
const h='a'.repeat(64),id='mem_'+'0'.repeat(24),day='2026-11-25'
const material={key:h,terminal:null,attempts:1,autoRetriesUsed:0,unknownCost:false,updatedAt:0,ticket:null,autoRetryAllowed:false}
const stats={version:1,since:0,coverage:'complete',injected:0,recurrences:0,checkPasses:0,checkFails:0}
const fact={id:h,turnKey:h,sessionId:'session',day,at:0,taskSummary:'',outcome:null,evidenceBrief:null,evidenceHash:null,failures:0,cancellations:0}
const context={role:'user',source:'events',text:'ok',turn:1}
const decision={scope:'project',durability:'durable',result:'saved'}
const feedback={entryId:id,version:1,kind:'recurrence',at:0,checkId:null}
const receipt={id:h,turnKey:h,at:0,bytes:42,offered:[],settled:false,outcome:null,source:null,evidenceHash:null}
const correction={id:h,sessionId:'session',turnId:'1',day,at:0,userText:'ok',assistantBrief:null,cwd:null,contentDigest:h,status:'pending',reason:null,ticket:null,entryIds:[]}
const numbered=[
 ['methodStatsValid',stats,'version',1],['materialValid',material,'attempts',0],
 ['factValid',fact,'failures',0],['methodFeedbackValid',feedback,'version',1],
 ['methodStatsValid',stats,'checkPasses',0],['receiptValid',receipt,'bytes',0,1536],
 ['factValid',fact,'cancellations',0],['materialValid',material,'autoRetriesUsed',0,1]
]
const text=[
 ['correctionContextItemValid',context,'text',512],['correctionValid',correction,'userText',1536],
 ['correctionDecisionValid',decision,'basis',160],['factValid',fact,'sessionId',512],
 ['methodFeedbackValid',feedback,'checkId',128],['correctionValid',correction,'reason',64],
 ['correctionDecisionValid',decision,'reason',64],['correctionValid',correction,'contextOmitted',160]
]
const lists=[
 ['receiptValid',receipt,'offered',4,()=>({id,version:1})],
 ['correctionValid',correction,'context',4,()=>context],
 ['validateDoc',null,'routes',16,i=>({sessionId:'s'+i,at:0,route:{provider:'demo',model:'small'}})],
 ['correctionValid',correction,'decisions',2,()=>decision],
 ['validateDoc',null,'digest.backlog',30,()=>day],
 ['validateDoc',null,'turnUsage',128,()=>({turnKey:h,at:0})],
 ['validateDoc',null,'materials',64,()=>material],
 ['validateDoc',null,'corrections',64,()=>correction]
]
const functions=[...new Set([...numbered,...text,...lists].map(t=>t[0]).filter(f=>f!=='validateDoc'))]
const numInputs=(min,max)=>({
  minimum:min,predecessor:min-1,successor:min+1,negative:min-12,mid:min+7,zero:0,
  fraction:min+0.25,negativeFraction:-0.5,tiny:Number.MIN_VALUE,decimal:min+1.5,
  text:String(min),padded:' 1 ',bool:true,empty:'',absent:undefined,nil:null,array:[1],
  high:Number.MAX_SAFE_INTEGER,overflow:2**53,larger:2**55,inf:Infinity,nan:NaN,
  i32:2**31,u32:2**32,cap:max??100,pastCap:(max??100)+1,
})
const textInputs=n=>({
  empty:'',single:'a',pair:'ab',short:'value',digits:'0',space:' ',multiline:'a\nb',zero:'a\x00b',
  low:'\u0001',tab:'\t',del:'a\x7f',high:'\u0080',han:'交付',emoji:'🧪',
  limit:'x'.repeat(n),next:'x'.repeat(n+1),previous:'x'.repeat(n-1),doubled:'x'.repeat(n*2),
  wide:'界'.repeat(n),pairs:'🧪'.repeat(n/2+1),nil:null,absent:undefined,number:1,bool:true,
  array:['a'],object:{length:1}
})
const listInputs=(n,make)=>{
  const a=len=>Array.from({length:len},(_,i)=>structuredClone(make(i)))
  const bad=(len,pos,x)=>{const v=a(len);v[pos]=x;return v}
  return {
    empty:[],single:a(1),two:a(2),few:a(3),middle:a(n>>1),previous:a(n-1),limit:a(n),
    next:a(n+1),more:a(n+2),doubled:a(n*2),nil:null,absent:undefined,number:0,text:'a',
    object:{length:0},boolean:false,wrongType:[false],emptyItem:[{}],nullItem:[null],
    head:bad(n,0,null),tail:bad(n,n-1,null),center:bad(n,n>>1,null),late:bad(n,n-1,{}),
    pair:bad(2,1,null),mixed:bad(n,0,{}),nested:[a(1)]
  }
}
const scenarios=(domain,t)=>domain==='number'?numInputs(t[3],t[4]):domain==='text'?textInputs(t[3]):listInputs(t[3],t[4])
export const tasks=[]
for(let i=0;i<8;i++)for(const [domain,t] of [['number',numbered[i]],['text',text[i]],['list',lists[i]]]){
 const [fn,base,field,limit]=t
 const name=fn+'.'+field
 const key=hash(name)
 const varname=fn==='methodStatsValid'?'value':fn==='correctionContextItemValid'?'item':fn==='validateDoc'?'doc':'row'
 const x=varname+'.'+field
 const inputs={}
 for(const [tag,value] of Object.entries(scenarios(domain,t))){
   if(!Object.values(inputs).some(x=>isDeepStrictEqual(x,value)))inputs[tag]=value
 }
 const check=(m,input)=>{
   const value=structuredClone(input)
   if(fn==='validateDoc'){
     const doc=m.createDoc()
     if(field==='digest.backlog')doc.digest.backlog=value
     else doc[field]=value
     try{m.validateDoc(doc);return true}catch(e){if(e.code==='invalid_memory')return false;throw e}
   }
   return !!m[fn]({...structuredClone(base),[field]:value})
 }
 tasks.push({domain,key,name,fn,x,limit,inputs,check})
}
export function buildDeck(task,seed){
 const table=Object.keys(task.inputs).map(tag=>({id:hash(seed+'|'+task.key+'|'+tag),tags:[task.domain,tag]}))
 return table.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)
}
const compiled=new Map()
async function program(body){
 const digest=hash(body)
 if(!compiled.has(digest)){
   const absolute=body.replace(/from '([.][^']+)'/gu,(_,name)=>'from '+JSON.stringify(new URL(name,moduleURL).href))
   const code=absolute+'\nexport {'+functions.join(',')+'}\n'
   compiled.set(digest,import('data:text/javascript;base64,'+Buffer.from(code).toString('base64')))
 }
 return compiled.get(digest)
}
// Scope a mutation to one field of one function only.
function edit(task,site,replacement){
 const at=source.indexOf(task.fn==='validateDoc'?'export function validateDoc(':'const '+task.fn+' =')
 assert.ok(at>0)
 const end=task.fn==='validateDoc'?source.indexOf('\n}',at):source.indexOf('\nconst ',at+1)
 const block=source.slice(at,end)
 assert.equal(block.split(site).length,2,task.name+' | '+site)
 return source.slice(0,at)+block.replace(site,()=>replacement)+source.slice(end)
}
export async function oracle(task,mutations){
 const healthy=await program(source)
 const programs=await Promise.all(mutations.map(async ([key,site,replacement])=>{
   const body=edit(task,site,replacement)
   return {key,sha:hash(body),m:await program(body)}
 }))
 const judge=probe=>{
   const input=task.inputs[probe.tags[1]]
   const expected=task.check(healthy,input)
   const hits=[]
   for(const {key,m} of programs){
     // A malformed item reaching later code after a guard was removed can
     // throw. The original predicate must itself finish normally.
     let actual
     try{actual=task.check(m,input)}catch(e){if(!(e instanceof TypeError))throw e;actual='threw'}
     if(actual!==expected)hits.push(key)
   }
   return {id:probe.id,hits}
 }
 return {judge,programs:programs.map(({key,sha})=>({key,sha}))}
}
