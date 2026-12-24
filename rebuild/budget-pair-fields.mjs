// The classifier sees proposed edits and input relationships only. This file
// imports neither the subject nor the independent verifier. Each feature is
// a number or boolean, independent of literal IDs and absolute row numbers.
const vote=r=>r.action?(r.verified?r.result:'?'):r.outcome
const role=r=>r.action??r.target
const keys=['mode','winner','status','blocked','disagreement','duplicates','goals','evidence',
  'observations','unknown','losses','missing','incomplete']
const fields=['o.id','o.target','o.outcome','f.id','f.action','f.result','f.verified','f.cost','m.mode']
const name=op=>op[0]+'.'+op[2]
const gates=['regressed','gap','improved','unknown','unchanged','?']
const tags=['none','other','local','proposed','blocked','waiting','paused','fixed','adaptive']
const occ=(arr,f)=>arr.reduce((s,r)=>s+Number(f(r)),0)
const where=(rows,r)=>rows.filter(x=>x.id===r.id)
const at=(data,a)=>a[0]==='f'?data.feedback[a[1]]:a[0]==='o'?data.observations[a[1]]:null
function edit(src,op,origin){
  if(!src)return null
  const [,i,k,v]=op
  if(k==='id')return {...src,id:origin[op[0]][v]}
  if(k==='target'||k==='action')return {...src,[k]:origin[k][v]}
  return {...src,[k]:v}
}
function numbers(method){
  const target=new Map(method.target)
  return [...keys.map(k=>target.has(k)),...keys.map(k=>{
    const v=target.get(k)
    return Number.isInteger(v)?v+1:0
  }),...tags.map(v=>method.target.some(t=>t[1]===v)),!!method.lens]
}
// Row relationships include both sides of the proposed comparison. In
// particular a pair can place an adverse vote in a conflicting identity.
function side(arr,seed,a,b,origin){
  const together=a[0]===b[0]&&a[0]!=='m'
  const same=together&&a[1]===b[1]
  const x=at(seed,a),y=at(seed,b)
  let u=edit(x,a,origin),v=edit(y,b,origin)
  if(same)u=v=edit(u,b,origin)
  for(const [l,r]of [[x,y],[u,v]]){
    arr.push(together&&l.id===r.id,together&&role(l)===role(r),together&&vote(l)===vote(r),
      together&&vote(l)===vote(r)&&role(l)===role(r))
  }
  for(const [tag,row,prior]of [[a,u,x],[b,v,y]]){
    if(!row){for(let k=0;k<15;k++)arr.push(0);continue}
    const rs=tag[0]==='f'?seed.feedback:seed.observations
    const third=rs.filter((_,j)=>(a[0]!==tag[0]||a[1]!==j)&&(b[0]!==tag[0]||b[1]!==j))
    const peers=where(third,row)
    arr.push(where(third,prior).length,peers.length,occ(peers,r=>vote(r)!==vote(row)),
      occ(peers,r=>role(r)!==role(row)),occ(third,r=>role(r)===role(row)),
      occ(third,r=>role(r)===role(row)&&vote(r)==='regressed'),
      occ(third,r=>role(r)===role(row)&&vote(r)==='gap'),
      prior.id!==row.id,role(prior)!==role(row),vote(prior)!==vote(row),
      vote(row)==='regressed',vote(prior)==='regressed',vote(row)==='gap',
      vote(prior)==='gap',vote(row)==='?'||vote(row)==='unknown')
  }
  for(const tag of ['o','f']){
    const rows=tag==='o'?seed.observations:seed.feedback
    const edited=rows.map((r,j)=>a[0]===tag&&a[1]===j?u:b[0]===tag&&b[1]===j?v:r)
    const flag=tag==='o'?'gap':'regressed'
    const marked=edited.filter(r=>vote(r)===flag)
    arr.push(occ(rows,r=>vote(r)===flag),marked.length,
      new Set(marked.map(role)).size,new Set(edited.map(role)).size,
      new Set(edited.map(r=>r.id)).size)
    let agree=0,disagree=0,complex=0
    for(let i=0;i<4;i++)for(let j=0;j<i;j++){
      const p=edited[i],q=edited[j]
      if(p.id!==q.id)continue
      if(role(p)===role(q)&&vote(p)===vote(q))agree++
      else{
        disagree++
        if(vote(p)===flag||vote(q)===flag)complex++
      }
    }
    arr.push(agree,disagree,complex)
  }
}
export function describePairs(method,context,origin){
  const common=numbers(method)
  const chosen=method.edits[method.remove]
  const signature=op=>fields.indexOf(name(op))
  common.push(...fields.map((_,i)=>signature(chosen)===i))
  const {treatment,contrast,steps}=context
  return item=>{
    const [a,b]=item.edits.toSorted((l,r)=>signature(l)-signature(r))
    const out=common.slice()
    const left=signature(a),right=signature(b)
    out.push(...fields.map((_,i)=>Number(left===i)+Number(right===i)))
    out.push(a[0]===b[0],a[0]===b[0]&&a[1]===b[1],a[2]===b[2],a[3]===b[3])
    for(const op of [a,b]){
      out.push(...gates.map(g=>op[3]===g),op[3]===false,op[3]===null,
        op[0]===chosen[0]&&op[1]===chosen[1],occ(steps,t=>t[0]===op[0]&&t[1]===op[1]))
    }
    side(out,treatment,a,b,origin)
    side(out,contrast,a,b,origin)
    return Uint8Array.from(out)
  }
}
