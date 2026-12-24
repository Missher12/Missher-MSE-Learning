// Unlabeled ledger geometry. No planner, cost total, outcome labels from
// a run, stable IDs, or absolute spreadsheet positions enter the model.
import {describePairs} from './budget-pair-fields.mjs'
const tags=['gap','ok','unknown','counterexample','improved','unchanged','regressed','?']
const role=x=>x.action??x.target
const vote=x=>x.action?(x.verified?x.result:'?'):x.outcome
const cat=x=>x.cost==null?'?':x.cost===0?'0':'+'
function local(seed,table,edits,origin) {
  const source=table==='f'?seed.feedback:seed.observations
  const rs=source.slice()
  for(const [t,i,k,v]of edits)if(t===table){
    const value=k==='id'?origin[t][v]:(k==='target'||k==='action')?origin[k][v]:v
    rs[i]={...rs[i],[k]:value}
  }
  const ids=new Set(rs.map(r=>r.id)),n=rs.length
  const marks=rs.filter(r=>vote(r)===(table==='o'?'gap':'regressed'))
  const raw=[ids.size,new Set(rs.map(role)).size,marks.length,new Set(marks.map(role)).size,
    new Set(marks.map(r=>r.id)).size,new Set(rs.map(vote)).size,
    new Set(rs.map(cat)).size,rs.filter(r=>cat(r)==='?').length]
  for(const v of tags)raw.push(rs.filter(r=>vote(r)===v).length)
  // Graph motifs are counts of raw edges and triangles. No attempt is
  // made to decide which row will be admitted or what a planner will do.
  const links=Array(14).fill(0)
  for(let j=0;j<n;j++)for(let i=0;i<j;i++){
    const a=rs[i],b=rs[j],bound=a.id===b.id,same=role(a)===role(b)
    const agree=vote(a)===vote(b),flag=marks.includes(a)||marks.includes(b)
    const metric=Number(same)*2+Number(agree)
    if(bound){
      links[metric]++
      if(flag)links[metric+4]++
      if(a.cost!==b.cost)links[8]++
      if(a.verified!==b.verified)links[9]++
      if(vote(a)==='unknown'||vote(b)==='unknown'||!a.verified||!b.verified)links[10]++
      if(rs.some((r,k)=>k!==i&&k!==j&&r.id===a.id))links[11]++
    }
    if(same&&flag)links[12]++
    if(!same&&flag&&agree)links[13]++
  }
  return raw.concat(links)
}
export function inputGeometry(method,context,origin){
  const simple=describePairs(method,context,origin)
  const arm=seed=>{
    const cache=new Map()
    const initial=['o','f'].map(k=>local(seed,k,[],origin))
    function one(op){
      if(!cache.has(op))cache.set(op,['o','f'].map((t,i)=>op[0]===t?local(seed,t,[op],origin):initial[i]))
      return cache.get(op)
    }
    function add(out,a,b){
      const x=one(a),y=one(b)
      const t=a[0]===b[0]?a[0]:null
      const marks=[]
      for(const [i,k]of ['o','f'].entries()){
        const prev=initial[i],l=x[i],r=y[i],joint=t===k?local(seed,k,[a,b],origin):null
        let same=0,once=0,pure=0,reverse=0
        const vector=[]
        for(let j=0;j<prev.length;j++){
          const p=prev[j],u=l[j],v=r[j],w=joint?joint[j]:u+v-p
          const novel=w!==p&&u===p&&v===p
          same+=Number(u!==p&&v!==p)
          once+=Number((u!==p)!==(v!==p))
          pure+=Number(novel)
          reverse+=Number(w===p&&(u!==p||v!==p))
          vector.push(Number(u!==p)+Number(v!==p)+4*Number(w!==p)+8*Number(w+p!==u+v))
        }
        marks.push(...vector,...[same,once,pure,reverse].map(n=>Math.min(15,n)))
      }
      out.push(...marks)
      return marks
    }
    return {initial:initial.flat(),add}
  }
  const left=arm(context.treatment),right=arm(context.contrast)
  return item=>{
    const z=[...simple(item),...left.initial,...right.initial]
    const [a,b]=item.edits
    const l=left.add(z,a,b),r=right.add(z,a,b)
    z.push(...l.map((x,i)=>Number(x!==r[i])))
    return Uint8Array.from(z)
  }
}
