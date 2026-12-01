// Optional projections live beside the source manifest. Only the idle writer opens them for writing.
import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { analyze, ALIAS_GROUPS } from '../src/recall.mjs'
import { commitMemoryFile, readBoundedMemoryFileBytes } from './storage.mjs'
import { V5_BUCKETS } from './storage-v5.mjs'
import { tidyPageFor, v6EntryPages } from './storage-v6.mjs'
import { packRecall } from './recall.mjs'
import { estimateRecallTokens, RECALL_INJECTION_PREFIX } from './recall-budget.mjs'
import { localDayKey } from './time.mjs'

const digest = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const topics = new Map(ALIAS_GROUPS.filter(group => !group.weak).map(group => [group.id, group]))
const pagePath = (root, prefix) => join(root, 'tidy-v1-' + prefix + '.json')
const CACHE_LIMIT = 128 * 1024
const read = path => JSON.parse(readBoundedMemoryFileBytes(path, CACHE_LIMIT).toString('utf8'))
function write(path, data) {
  const target = lstatSync(path, { throwIfNoEntry: false })
  if (target && !target.isFile()) throw new Error('unsafe_tidy_file')
  commitMemoryFile(path, JSON.stringify(data))
}

function conditionKey(entry) {
  return digest([entry.type, entry.status, entry.visibility, entry.originScope, entry.originEnvironment,
    entry.version, entry.parentVersion, entry.superseded, entry.instruction, entry.applicability,
    entry.exclusions, entry.lesson, entry.problemSignature, entry.digestDay, entry.factDigest,
    entry.importedFrom, entry.pythonReceiptBirthProof])
}

const certificate = (entry, exact, label) => digest([entry.id, exact, label, entry.originSession,
  entry.originSessions, entry.evidenceHash, entry.sourceDigest])

function labelFor(entry) {
  for (const text of [entry.applicability, entry.instruction]) {
    if (!text) continue
    const view = analyze(text)
    const key = view.formats[0] ?? view.semantic.find(term => topics.has(term) && !topics.get(term).format)
    if (key) return key
  }
  return null
}

function progressAt(path, size) {
  try {
    const state = read(path)
    if (Array.isArray(state?.roots) && state.roots.length === size
      && state.roots.every(ref => ref === null || /^[a-f0-9]{64}$/.test(ref))
      && Number.isInteger(state.bucket) && state.bucket >= 0 && state.bucket <= size
      && typeof state.after === 'string' && /^[a-f0-9]{0,64}$/.test(state.after)
      && (state.retry === undefined || typeof state.retry === 'boolean')
      && (state.target === null || /^[a-f0-9]{64}$/.test(state.target))
      && /^\d{4}-\d\d-\d\d$/.test(state.day)) return state
  } catch (error) {
    if (error.code === 'invalid_store') {
      const target = lstatSync(path)
      if (!target.isFile() || target.size <= CACHE_LIMIT) throw error
    } else if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
  }
  return { roots: Array(size).fill(null), day: '', bucket: 0, after: '', target: null }
}

export function tidyDay(now, dailyHour) {
  const date = new Date(now)
  if (date.getHours() < dailyHour) date.setDate(date.getDate() - 1)
  return localDayKey(date)
}

export function completedTidy(root, due) {
  const state = progressAt(pagePath(root, 'progress'), V5_BUCKETS)
  return state.bucket === state.roots.length && state.day >= due
    ? { done: true, pages: 0, day: state.day } : null
}

// The cursor is a lexicographic leaf prefix. Crossing midnight continues the outstanding run.
// Eight small pages, or one larger page, form a slice. A large leaf still has at most 256 entries.
export function tidyBatch(root, manifest, due, admit, validate, repairs) {
  const path = pagePath(root, 'progress')
  const roots = manifest.entryRoots
  const state = progressAt(path, roots.length)
  if (state.bucket === roots.length) {
    if (state.day >= due) return { done: true, pages: 0, day: state.day }
    for (const bucket of repairs) state.roots[bucket] = null
    repairs.clear()
    state.bucket = 0
    state.day = due
  }
  if (!state.day) state.day = due
  let pages = 0, rows = 0
  for (; state.bucket < roots.length; state.bucket++) {
    const index = state.bucket
    const ref = roots[index]
    if (ref !== state.roots[index]) {
      // A moving source tree may split a page. Cursor progress is safe within ONE root.
      if (!state.after) state.target = ref
      for (const page of v6EntryPages(root, ref, index.toString(16).padStart(2, '0'), state.after)) {
        const items = {}
        for (const entry of page.entries) {
          validate(entry)
          if (entry.status === 'retired') continue
          if (!admit(entry)) {
            // A known source or screened path can regain permission without any entry mutation.
            if (entry.originSession || entry.originSessions?.length) state.retry = true
            continue
          }
          const label = labelFor(entry)
          items[entry.id] = [certificate(entry, conditionKey(entry), label), label]
        }
        write(pagePath(root, page.prefix), items)
        state.after = page.prefix
        pages++
        rows += page.entries.length
        if (pages >= 8 || rows >= 32) {
          write(path, state)
          return { done: false, pages, day: state.day }
        }
      }
      // If the tree changed during this run, leave its bucket eligible next window and move on.
      state.roots[index] = ref === state.target && !state.retry ? ref : null
      repairs.delete(index)
    }
    state.after = ''
    state.target = null
    state.retry = false
  }
  write(path, state)
  return { done: true, pages, day: state.day }
}

// Cache reads only within one snapshot/operation. Corrupt, missing or stale projection = original item.
export function tidyReader(root, admit, repairs) {
  const pages = new Map()
  let available
  return entry => {
    const prefix = tidyPageFor(entry)
    if (prefix === null || entry.status === 'retired') return null
    if (available === undefined) {
      try { available = !!progressAt(pagePath(root, 'progress'), V5_BUCKETS).day } catch { available = false }
    }
    if (!available) return null
    if (!pages.has(prefix)) {
      let page
      try { page = read(pagePath(root, prefix)) } catch { /* optional cache */ }
      pages.set(prefix, page ?? null)
    }
    if (!admit(entry)) return null
    const exact = conditionKey(entry)
    const stamp = pages.get(prefix)?.[entry.id]
    if (!Array.isArray(stamp) || stamp.length !== 2 || stamp[0] !== certificate(entry, exact, stamp[1])
      || (stamp[1] !== null && !topics.has(stamp[1]))) {
      repairs.add(Number.parseInt(prefix.slice(0, 2), 16))
      return null
    }
    const topic = topics.get(stamp[1])
    const scope = [entry.type, entry.visibility, entry.originScope, entry.originEnvironment]
    return { exact, textFamily: digest([...scope, entry.instruction]),
      family: digest([...scope, topic ? ['topic', topic.id] : ['text', entry.instruction]]),
      label: topic?.forms[0] ?? entry.instruction, labelEn: topic?.id ?? entry.instruction }
  }
}

// Projection only sees the final ordered offers. The two methods must be interchangeable, including
// the actual rendered line. No reranking or filling the vacated slot. Guards remain in original order.
export function projectTidySelection(selection, entries, get, options = {}) {
  const methods = selection.offered.flatMap((offer, index) => offer.mode === 'method' ? [index] : [])
  if (methods.length !== 2 || selection.offered.length !== selection.lines.length) return selection
  const [first, next] = methods
  if (selection.lines[first] !== selection.lines[next]) return selection
  const original = selection.lines.join('')
  if (selection.bytes !== Buffer.byteLength(original) || (selection.contextTokens !== undefined
    && selection.contextTokens !== estimateRecallTokens(RECALL_INJECTION_PREFIX + original))) return selection
  const matched = selection.offered.map(offer => entries.find(entry => entry.id === offer.id
    && entry.version === offer.version && entry.status !== 'retired'))
  if (matched.some(entry => !entry) || matched[first].id === matched[next].id
    || !methods.every(index => matched[index].type === 'rule' && matched[index].status === 'user_rule'
      && matched[index].lesson === null)) return selection
  const stamps = matched.map(get)
  if (stamps.some(stamp => !stamp) || stamps[first].exact !== stamps[next].exact) return selection
  for (const [index, entry] of matched.entries()) {
    const packed = packRecall([{ entry }], { ...options, maxBytes: 5120, maxEntries: 1 })
    if (packed.offered[0]?.mode !== selection.offered[index].mode
      || packed.lines[0] !== selection.lines[index]) return selection
  }
  const lines = selection.lines.filter((_, index) => index !== next)
  const context = lines.join('')
  return { ...selection, lines, offered: selection.offered.filter((_, index) => index !== next),
    suppressed: [selection.offered[next]], bytes: Buffer.byteLength(context),
    reservation: { bytes: selection.bytes, ...(selection.contextTokens === undefined
      ? {} : { contextTokens: selection.contextTokens }) },
    ...(selection.contextTokens === undefined ? {} : { contextTokens: estimateRecallTokens(RECALL_INJECTION_PREFIX + context) }) }
}

// Old receipts freeze IDs, versions, mode and size, not original text. Only compare reproducible
// current editions from a settled native turn. This says nothing about alternative ranking or gain.
export function compareTidyReceipt(receipt, fact, entriesById, get, admit, guardAdmit) {
  if (!fact?.taskSummary || receipt.turnKey !== fact.turnKey || !receipt.settled || !fact.outcome
    || receipt.outcome !== fact.outcome || !fact.evidenceHash || receipt.evidenceHash !== fact.evidenceHash
    || fact.outcome === 'cancelled'
    || !receipt.offered.length || !admit(fact.sessionId, fact.taskSummary)) return null
  const entries = [], lines = []
  for (const offer of receipt.offered) {
    // A warning includes mutable recurrence/check counts. Equal length cannot prove the old text.
    if (offer.mode !== 'method') return null
    const entry = entriesById.get(offer.id)
    if (!entry || entry.version !== offer.version || !get(entry)) return null
    const packed = packRecall([{ entry }], { maxBytes: 5120, maxEntries: 1, now: receipt.at, guardAdmit })
    if (packed.offered[0]?.mode !== offer.mode) return null
    entries.push(entry)
    lines.push(packed.lines[0])
  }
  const bytes = Buffer.byteLength(lines.join(''))
  if (bytes !== receipt.bytes || (receipt.contextTokens !== undefined
    && estimateRecallTokens(RECALL_INJECTION_PREFIX + lines.join('')) !== receipt.contextTokens)) return null
  const result = projectTidySelection({ lines, offered: receipt.offered, bytes }, entries, get, { now: receipt.at, guardAdmit })
  return { offers: receipt.offered.length, retained: result.offered.length, savedBytes: bytes - result.bytes }
}
