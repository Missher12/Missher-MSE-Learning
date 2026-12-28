/** The same vocabulary is used by the Rust policy validator and proposer. */
import {OP,record} from './mse-core.mjs'
const [ids,groups]=record(OP.schema,[23])
export const OPERATION_IDS=new Set(ids)
export const ACTION_GROUPS=Object.freeze(groups)
export const ADAPTIVE_TASK_OPERATION_IDS=Object.freeze([...ids,...groups.map(g=>g.id)])
