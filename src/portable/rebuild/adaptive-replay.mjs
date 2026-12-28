/** Offline evaluation has no store, clock, model or access to saved routes.
 * Restrict its input to the frozen features and observations. */
import { record, OP } from './mse-core.mjs'
export function replayAdaptivePolicy(policy){
  const {id,schema,entryId,version,firstSession,firstQuery,budget,features,excludedFeatures,samples}=policy
  return record(OP.audit,[0,{id,schema,entryId,version,firstSession,firstQuery,budget,features,excludedFeatures,
    samples:[...(samples??[])]}])
}
