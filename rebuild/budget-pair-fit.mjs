import { OP, run as rust } from './mse-core.mjs'
// Offline historical fit. No planner, user data, or filesystem access.
// Randomized feature subsampling, with exact integer decision boundaries.
import assert from 'node:assert/strict'
export function train({rows,width,methods},{fold=-1,trees=7,depth=15}={}){
  assert.ok(width>0&&rows.length%width===0)
  const n=rows.length/width
  // Supply a compact byte matrix and the host's exact logarithms. The
  // kernel owns fold exclusion, draws, splitting and stop-time evidence.
  const packed=new Uint32Array(Math.ceil(rows.length/4))
  new Uint8Array(packed.buffer).set(rows)
  const logs=new Float64Array(n+1)
  for(let k=1;k<=n;k++)logs[k]=Math.log(k)
  const size=7+packed.length+2*logs.length+methods.reduce((n,m)=>
    n+4+m.positives.length+m.refuted.length,0)
  const data=new Uint32Array(size)
  data.set([width,n,trees,depth,fold,packed.length])
  data.set(packed,6)
  let p=6+packed.length
  data[p++]=logs.length*2
  data.set(new Uint32Array(logs.buffer),p)
  p+=logs.length*2
  for(const m of methods){
    data[p++]=m.start
    data[p++]=m.size
    data[p++]=m.positives.length
    data.set(m.positives,p)
    p+=m.positives.length
    data[p++]=m.refuted.length
    for(const [,cost] of m.refuted) {
      assert.ok(Number.isSafeInteger(cost)&&cost>0&&cost<=0xffffffff)
      data[p++]=cost
    }
  }
  assert.equal(p,size)
  const nodes=rust(OP.fit,data)
  p=0
  const checkpoints=Array.from({length:16},()=>({id:nodes[p++],tested:nodes[p++],rejected:nodes[p++]}))
  function read(){
    const branch=nodes[p++],a=nodes[p++],b=nodes[p++]
    return branch?[a,b,read(),read()]:[a,b]
  }
  const all=Array.from({length:trees},read)
  assert.equal(p,nodes.length)
  return {version:1,width,all,checkpoints}
}
// Tree topology is shared only for the immutable shipped models. Dynamic
// models remain editable between calls. The kernel receives a whole batch.
const templates=new WeakMap()
function template(model,constant){
  if(constant&&templates.has(model))return templates.get(model)
  const tree=[]
  const emit=node=>{
    const p=tree.length
    if(node.length===2)tree.push(0,node[0],node[1],0,0)
    else{
      assert.equal(node.length,4)
      tree.push(1,node[0],node[1],0,0)
      tree[p+3]=emit(node[2])
      tree[p+4]=emit(node[3])
    }
    return p/5
  }
  const roots=model.all.map(emit)
  const packed=new Uint32Array(3+roots.length+tree.length)
  packed.set([model.width,roots.length,...roots,tree.length])
  packed.set(tree,3+roots.length)
  if(constant)templates.set(model,packed)
  return packed
}
export function assessMany(model, vectors, constant=false){
  const table=template(model,constant)
  const data=new Uint32Array(table.length+vectors.length*model.width)
  data.set(table)
  let at=table.length
  for(const v of vectors){
    assert.equal(v.length,model.width)
    data.set(v,at)
    at+=model.width
  }
  const bits=rust(OP.forest,data)
  return new Float64Array(bits.buffer,bits.byteOffset,bits.length/2)
}
export function assess(model,vec){return assessMany(model,[vec])[0]}

// Packed topology is immutable for the shipped ensemble. Batch feature
// selection, tree traversal and transfer weighting run in one kernel call.
export function ensemble(models,impacts){
  const tag={thin:1,focus:2,simple:3}
  const prepare=(direct,transfer)=>{
    const pieces=[...models.map(m=>[tag[m.variant],template(m[direct],true)]),
      ...impacts.map(m=>[4,template(m[transfer],true)])]
    const headers=new Uint32Array(pieces.reduce((size,[,t])=>size+t.length+2,0))
    let pos=0
    for(const [kind,table] of pieces){
      headers[pos++]=kind
      headers[pos++]=table.length
      headers.set(table,pos)
      pos+=table.length
    }
    return vectors=>{
      const data=new Uint32Array(3+510*vectors.length+headers.length)
      data.set([vectors.length,models.length,impacts.length])
      let p=3
      for(const row of vectors){
        assert.equal(row.length,510)
        data.set(row,p)
        p+=row.length
      }
      data.set(headers,p)
      const bits=rust(OP.forecast,data)
      return new Float64Array(bits.buffer,bits.byteOffset,bits.length/2)
    }
  }
  return {single:prepare('single','breaks'),pair:prepare('pair','joint')}
}
