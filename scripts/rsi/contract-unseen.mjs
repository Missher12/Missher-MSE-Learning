// Scoring only. Never imported by training. Apply systematic operator mutations
// to every eligible field. Repeated sites share a fault class.
export function held({domain,x,limit,fn}){
 if(domain==='number'){
   const integer='Number.isSafeInteger('+x+')'
   const min=x+' >= '+limit
   return [
     ['reject-minimum',min,x+' > '+limit],
     ['admit-predecessor',min,x+' >= '+(limit-1)],
     ['ignore-safe-range',integer,'Number.isInteger('+x+')'],
     ['truncate-decimal',integer,'Number.isSafeInteger(Math.trunc('+x+')) && typeof '+x+" === 'number'"],
     ['coerce-numeric-input',integer,'Number.isSafeInteger(Number('+x+'))'],
     ['narrow-to-i32',integer,'(('+x+'|0) === '+x+')']
   ]
 }
 if(domain==='text'){
   const direct=fn==='correctionContextItemValid'||x==='row.userText'
   const bound=x+'.length <= '+limit
   const site=direct?bound:'boundedLabel('+x+', '+limit+')'
   const replace=(label,op)=>[label,site,direct?op:'(boundedLabel('+x+', Infinity) && '+op+')']
   const cases=[
     replace('reject-at-cap',x+'.length < '+limit),
     replace('allow-one-extra',x+'.length <= '+(limit+1)),
     replace('count-bytes-as-units',"Buffer.byteLength("+x+",'utf8') <= "+limit),
     replace('count-points-as-units','[...'+x+'].length <= '+limit),
     replace('drop-blank',bound+' && '+x+'.trim().length > 0'),
     replace('reject-minimum',bound+' && '+x+'.length > 1')
   ]
   if(!direct)cases.push(['allow-delete-control',site,'boundedLabel('+x+"?.replace?.(/\\x7f/gu,'x'), "+limit+')'])
   return cases
 }
 const deny=fn==='validateDoc'
 const size=x+'.length '+(deny?'> ':'<= ')+limit
 const each=x+'.every('
 return [
   ['reject-at-cap',size,x+'.length '+(deny?'>= ':'< ')+limit],
   ['allow-one-extra',size,x+'.length '+(deny?'> ':'<= ')+(limit+1)],
   ['reject-minimum',size,'('+size+(deny?' || !':' && !!')+x+'.length)'],
   ['skip-first',each,x+'.slice(1).every('],
   ['skip-last',each,x+'.slice(0,-1).every('],
   ['skip-null-elements',each,x+'.filter(r=>r!=null).every('],
   ['sample-endpoints',each,x+'.filter((r,i,a)=>i===0||i===a.length-1).every(']
 ]
}
