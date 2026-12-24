// A read-only adapter for a single, prequalified source session. Old
// clients own inspection lifetime. rc.4 gives the caller an observation
// that must be released, including on cancellation and reader failure.
export function canInspect(query) {
  return typeof query?.inspectSession === 'function' || typeof query?.observeSession === 'function'
}

export async function inspectSource(query, id, read, signal, limit) {
  signal.throwIfAborted()
  if (typeof query?.inspectSession === 'function') return query.inspectSession(id, read, signal)
  const observation = await query.observeSession(id, { signal, projectionMode: 'none' })
  try {
    signal.throwIfAborted()
    if (typeof observation?.[Symbol.dispose] !== 'function' || observation.header?.id !== id) return []
    const rows = observation.events
    if (!Array.isArray(rows) || rows.length > limit) return []
    return await read({ id, header: observation.header, seq: rows.length, eventAt: index => rows[index] })
  } finally {
    observation?.[Symbol.dispose]?.()
  }
}
