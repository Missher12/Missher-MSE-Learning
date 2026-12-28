// Private read-only helper for repeated sparse same-turn recalls. No
// workspace, session object, state writer, model or outside callback.
import {isMainThread, workerData} from 'node:worker_threads'
import {collectProjection} from './memory.mjs'
import {selectMidTurnRecall} from './mid-turn-selection.mjs'
import {selectMidTurnRecallByTokens} from './recall-budget.mjs'

if (isMainThread || workerData?.type !== 'mse-scan') throw Error('reader_required')
const {port, flag} = workerData

function select(entries, {input, tokenMode}) {
  // The host alone may authorize material. Even if a selector swallows a
  // callback exception, it cannot use a provisional admission or denial.
  let needsHost = false
  const options = {...input, guardAdmit() {
    needsHost = true
    throw Error('host_guard')
  }}
  try {
    const selection = tokenMode ? selectMidTurnRecallByTokens(entries, options)
      : selectMidTurnRecall(entries, options)
    if (needsHost) return null
    const rows = selection.offered.map(offer => {
      const index = entries.findIndex(row => row.id === offer.id && row.version === offer.version)
      if (index < 0) throw Error('unknown_offer')
      return [index, entries[index]]
    })
    return {selection, rows}
  } catch { return null }
}

let pending
port.on('message', data => {
  try {
    if (!pending) {
      const {entries, frame, view, usage, empty} = collectProjection(data)
      pending = entries
      port.postMessage({ok:true, value:{view, frame, usage, empty}}, empty ? [] :
        [frame.entries.body.buffer, frame.refs.bytes.buffer, view.entries.buffer, view.ids.buffer])
    } else {
      const value = select(pending, data)
      pending = undefined
      port.postMessage({ok:true, value})
    }
  } catch {
    pending = undefined
    port.postMessage({ok:false})
  } finally {
    Atomics.store(flag, 0, 1)
    Atomics.notify(flag, 0)
  }
})
