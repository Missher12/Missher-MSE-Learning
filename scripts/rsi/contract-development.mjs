// Broad faults for development: disable one check at a time. This module
// contains no held mutation and is the only fault source used for planning.
export function development({domain,x,limit,fn}){
 if(domain==='number')return [
   ['domain','Number.isSafeInteger('+x+')','true'],
   ['lower',x+' >= '+limit,'true']
 ]
 if(domain==='text'){
   if(fn==='correctionContextItemValid'||x==='row.userText')return [
     ['max',x+'.length <= '+limit,'true'],
     ['min',x+'.length > 0','true']
   ]
   const site='boundedLabel('+x+', '+limit+')'
   return [
     ['max',site,'boundedLabel('+x+', Infinity)'],
     ['min',site,"("+x+" === '' || "+site+")"],
     ['content',site,"(typeof "+x+" === 'string' && "+x+".length > 0 && "+x+".length <= "+limit+")"]
   ]
 }
 const deny=fn==='validateDoc'
 return [
   ['size',x+'.length '+(deny?'> ':'<= ')+limit,deny?'false':'true'],
   ['items',x+'.every(',x+'.slice(0, 0).every(']
 ]
}
