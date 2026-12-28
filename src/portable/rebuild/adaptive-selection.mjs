/*
 * Adapted from google-research/rrsi/rrsi/selection.py at be50316e1db05914068a973f322770ef08ed7ba1.
 * Copyright 2026 The rrsi Authors and Google LLC. Licensed under Apache-2.0; see
 * THIRD_PARTY_NOTICES.md and licenses/Apache-2.0.txt.
 * Modified for MSE: judge frozen native recall replays against the existing two-gain,
 * two-control and no-regression gate, then select one policy from a shared turn history.
 */
import { record, OP } from './mse-core.mjs'

export function policyCollation(ids){
  // Locale collation is runtime-dependent. Distinct identifiers can tie.
  const rows=[...new Set(ids.filter(s=>typeof s==='string'))].sort((x,y)=>x.localeCompare(y))
  let rank=0
  return rows.map((s,i)=>[s,i&&rows[i-1].localeCompare(s)?++rank:rank])
}
function project(value){
  const {mode,features,excludedFeatures}=value?.policy??{}
  return {id:value?.id,policy:{mode,features,excludedFeatures},replay:value?.replay}
}
export function judge(candidate,{comparable=true,incumbent=false}={}){
  return record(OP.audit,[1,project(candidate),!!comparable,!!incumbent])
}
export function selectRound(candidates,{incumbentId=null}={}){
  const rows=Array.isArray(candidates)?candidates.map(project):[]
  return record(OP.audit,[2,rows,incumbentId,policyCollation(rows.map(r=>r.id))])
}
