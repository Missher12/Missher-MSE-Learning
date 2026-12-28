// Input-only adapter for the frozen scoring vocabulary. No subject,
// measurement callback or trial outcome is available during projection.
import {measureInputs} from './mse-core.mjs'
export function describePairs(method,{treatment,contrast,steps},origin,full=false){
  const {edits,remove,lens,target}=method
  const inputs=[{edits,remove,lens,target},steps,treatment,contrast,origin,full]
  const batch=items=>{
    const rows=[]
    for(let start=0;start<items.length;start+=128){
      const group=items.slice(start,start+128)
      const bytes=new Uint8Array(measureInputs([...inputs,group.map(row=>row.edits)]))
      const width=bytes.length/group.length
      for(let i=0;i<group.length;i++)rows.push(bytes.subarray(i*width,(i+1)*width))
    }
    return rows
  }
  return Object.assign(item=>batch([item])[0],{batch})
}
