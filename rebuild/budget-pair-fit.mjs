// Offline historical fit. No planner, user data, or filesystem access.
// Randomized feature subsampling, with exact integer decision boundaries.
import assert from 'node:assert/strict'
export function train({rows,width,methods},{fold=-1,trees=7,depth=15}={}){
  assert.ok(width>0&&rows.length%width===0)
  const n=rows.length/width
  const y=new Uint8Array(n),id=new Uint32Array(n)
  let size=0
  for(const [j,m]of methods.entries()){
    if(j%5===fold)continue
    for(const i of m.positives)y[i+m.start]=1
    for(let i=m.start;i<m.start+m.size;i++)id[size++]=i
  }
  const P=new Float64Array(n+1)
  for(let k=1;k<=n;k++)P[k]=k*Math.log(k)
  const loss=(k,h)=>P[k]-P[h]-P[k-h]
  let seed=0x56bc6ad9
  const draw=()=>{seed=Math.imul(seed,1664525)+1013904223|0;return (seed>>>0)/2**32}
  const all=[]
  for(let t=0;t<trees;t++){
    const fraction=t===0?1:t%2?0.32:0.63
    const split=(start,stop,level)=>{
      let h=0
      for(let i=start;i<stop;i++)h+=y[id[i]]
      const k=stop-start
      const leaf=()=>[h,k]
      if(!h||h===k||level===depth)return leaf()
      const lengths=new Uint32Array(width*16)
      const hits=new Uint32Array(width*16)
      const fields=[]
      for(let f=0;f<width;f++)if(draw()<fraction)fields.push(f)
      for(let i=start;i<stop;i++){
        const index=id[i],pos=index*width
        const bit=y[index]
        for(let j=0;j<fields.length;j++){
          const f=fields[j]
          const slot=f*16+rows[pos+f]
          lengths[slot]++
          hits[slot]+=bit
        }
      }
      let best=loss(k,h),cut=-1,at=-1
      for(const f of fields){
        let left=0,yes=0
        for(let j=0;j<15;j++){
          const p=f*16+j
          left+=lengths[p];yes+=hits[p]
          if(left===k)break
          if(!lengths[p])continue
          const score=loss(left,yes)+loss(k-left,h-yes)
          if(score<best-1e-7){best=score;cut=f;at=j}
        }
      }
      if(cut===-1)return leaf()
      let left=start
      for(let i=start;i<stop;i++)if(rows[id[i]*width+cut]<=at){
        const temp=id[left];id[left++]=id[i];id[i]=temp
      }
      assert.ok(start<left&&left<stop)
      return [cut,at,split(start,left,level+1),split(left,stop,level+1)]
    }
    all.push(split(0,size,0))
  }
  // The historic replays stopped at the first negative. A later check
  // that was never reached supplies no evidence for or against itself.
  const checkpoints=Array.from({length:16},(_,id)=>({id,tested:0,rejected:0}))
  for(const [j,m]of methods.entries())if(j%5!==fold){
    for(const c of checkpoints)c.tested+=m.positives.length
    for(const [,cost]of m.refuted){
      const stop=(cost-2)/2-1
      assert.ok(Number.isInteger(stop)&&stop>=0&&stop<16)
      for(const c of checkpoints)if(c.id<=stop)c.tested++
      checkpoints[stop].rejected++
    }
  }
  const hazard=c=>(c.rejected+1)/(c.tested+2)
  checkpoints.sort((a,b)=>hazard(b)-hazard(a)||a.id-b.id)
  return {version:1,width,all,checkpoints}
}
export function assess(model,vec){
  assert.equal(vec.length,model.width)
  let score=0
  for(let node of model.all){
    while(node.length===4)node=node[vec[node[0]]<=node[1]?2:3]
    score+=node[0]/(node[1]+2)
  }
  return score/model.all.length
}
