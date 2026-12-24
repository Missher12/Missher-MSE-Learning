// Identity normalization may collapse two AB inputs whose A-only or B-only
// controls disagree. Honor the original disjoint prefix, retain alternatives
// for the same AB and merge only complete four-arm equivalence classes.
// Input-only construction. No planner or per-method screen is consulted.
import {coord,control,primitives,applyEdits,recipeId} from './retain-static.mjs'
const row=t=>t[0]+'.'+t[1]
function terms(a,b,bound) {
  const same=row(a)===row(b)
  const wiring=same?'same':a[0]!==b[0]?'cross':
    (a[2]==='id'&&a[3]===b[1])||(b[2]==='id'&&b[3]===a[1])?'linked':'apart'
  return ['positions='+wiring,'fields='+[a[2],b[2]].sort().join('/'),
    'tables='+[a[0],b[0]].sort().join('/'),
    'bound='+(Number(bound.has(row(a)))+Number(bound.has(row(b)))),
    'values='+[String(a[3]),String(b[3])].sort().join('/')]
}
export function proposals({steps,treatment,contrast},guard=()=>{}){
  const used=new Set(steps.map(coord))
  const ops=primitives(control()).filter(op=>!used.has(coord(op)))
  const bound=new Set(steps.map(row))
  const sides=edits=>[treatment,contrast].map(seed=>recipeId(applyEdits(seed,edits)))
  const reserved=new Set(sides([]))
  const solos=new Map(ops.map(op=>{
    const ids=sides([op])
    for(const k of ids)reserved.add(k)
    return [op,ids.join('/')]
  }))
  const taken=new Set(reserved),pairs=new Set(),seen=new Set()
  const pool=[],aliases=[]
  let identical=0
  for(const [i,a]of ops.entries()){
    if(i%4===0)guard()
    for(const b of ops.slice(i+1)){
      if(coord(a)===coord(b))continue
      const edits=[a,b], [l,r]=sides(edits)
      if(reserved.has(l)||reserved.has(r)||l===r)continue
      const pair=l+'/'+r
      const signature=pair+'/'+[solos.get(a),solos.get(b)].sort().join('/')
      if(seen.has(signature)){identical++;continue}
      const item={edits,features:terms(a,b,bound)}
      if(taken.has(l)||taken.has(r)){
        if(!pairs.has(pair))continue
        aliases.push(item)
      }else{
        taken.add(l);taken.add(r);pairs.add(pair)
        pool.push(item)
      }
      seen.add(signature)
    }
  }
  const original=pool.length
  pool.push(...aliases)
  pool.forEach((item,index)=>{item.index=index})
  return {pool,ops,original,identical}
}
