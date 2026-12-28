// The enhanced projection shares the original 186 columns of the paired model.
import {describePairs} from './budget-pair-fields.mjs'
export const inputGeometry=(method,context,origin)=>describePairs(method,context,origin,true)
