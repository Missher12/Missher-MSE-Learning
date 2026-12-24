import test from 'node:test'
import assert from 'node:assert/strict'
import {canInspect,inspectSource} from './session-observation.mjs'

test('legacy native inspection is preferred once, with the same source and cancellation',async()=>{
  const controller=new AbortController()
  assert.equal(canInspect({}),false)
  const native={
    inspectSession(id,read,signal){
      assert.equal(id,'a')
      assert.equal(signal,controller.signal)
      return read({id})
    },
    observeSession(){assert.fail('double read')}
  }
  assert.ok(canInspect(native))
  assert.equal(await inspectSource(native,'a',s=>s.id,controller.signal,10),'a')
})
test('current projection-free observation is bounded, abortable and released exactly once',async()=>{
  for(const mode of ['normal','mismatch','oversize','cancel','abort-before','error','getter']){
    const controller=new AbortController()
    const {signal}=controller
    let requested=0,released=0,reads=0
    const native={async observeSession(id,options){
      requested++
      assert.equal(id,'s')
      assert.equal(options.signal,signal)
      assert.equal(options.projectionMode,'none')
      if(mode==='cancel')controller.abort()
      return {
        header:{id:mode==='mismatch'?'other':'s',cwd:'/tmp'},
        get events(){
          if(mode==='getter')throw Error('observation')
          if(mode==='mismatch'||mode==='cancel')assert.fail('read of ineligible session')
          return Array.from({length:mode==='oversize'?5:4},(_,i)=>({seq:i}))
        },
        [Symbol.dispose](){released++}
      }
    }}
    if(mode==='abort-before')controller.abort()
    const result=inspectSource(native,'s',async s=>{
      reads++
      await Promise.resolve()
      assert.equal(released,0)
      if(mode==='error')throw Error('replay')
      assert.equal(s.seq,4)
      assert.equal(s.header.cwd,'/tmp')
      return [s.eventAt(3).seq]
    },signal,4)
    if(mode==='normal')assert.deepEqual(await result,[3])
    else if(['mismatch','oversize'].includes(mode))assert.deepEqual(await result,[])
    else if(mode==='getter')await assert.rejects(result,/observation/)
    else if(mode==='error')await assert.rejects(result,/replay/)
    else await assert.rejects(result,{name:'AbortError'})
    assert.equal(requested,Number(mode!=='abort-before'))
    assert.equal(released,requested)
    assert.equal(reads,Number(['normal','error'].includes(mode)))
  }
})
