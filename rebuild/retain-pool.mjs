// A detached, synthetic pool. Keep op references shared so the host can
// marshal a singleton vector once, even when it occurs in several pairs.
import {cooperate} from './mse-core.mjs'
import {actionSchema} from './self-improve.mjs'
export function proposals({steps,treatment,contrast},guard=()=>{}){
  const {rows,ops,original,identical}=cooperate(25,{steps,treatment,contrast,schema:actionSchema},op=>{
    if(op!==1)throw Error('mse_unexpected_request')
    guard()
  })
  const pool=rows.map(([a,b,features],index)=>({edits:[ops[a],ops[b]],features,index}))
  return {pool,ops,original,identical}
}
