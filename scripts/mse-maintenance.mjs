import {kernel} from '../rebuild/mse-core.mjs'
import { createHash } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync, unlinkSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { LearningError, MAX_STORE_BYTES } from '../src/store.mjs'
import { ENTRY_LIMIT, MemoryStore, validateDoc } from '../rebuild/memory.mjs'
import { readBoundedMemoryFileBytes, writeExclusiveMemorySnapshot, decodeMemoryDocument,
  commitMemoryFile, prepareMemoryDirectory, syncMemoryDirectory, withMemoryStoreLock } from '../rebuild/storage.mjs'
import { isV5Manifest, v5ObjectReferences, v5RequestObjectReferences, V5_OBJECT_PREFIX } from '../rebuild/storage-v5.mjs'
import { isV6Manifest, v6ObjectReferences } from '../rebuild/storage-v6.mjs'

const fail = code => { throw new LearningError(code) }
const validPath = value => typeof value === 'string' && isAbsolute(value)
  && !/[\u0000-\u001f]/u.test(value)
const SAFE_ERROR_CODES = new Set(['invalid_arguments', 'invalid_state_root', 'invalid_memory',
  'invalid_store', 'state_unavailable', 'capacity', 'lock_busy', 'durability_unconfirmed',
  'transaction_async', 'transaction_reentry', 'ENOSPC', 'EIO', 'EACCES', 'EROFS'])
let progress = { phase: 'validating', backup: { created: false, durable: null },
  source: { committed: false, durable: null }, target: { committed: false, durable: null },
  sourceAttempted: false, targetAttempted: false }
const progressFields = () => ({ phase: progress.phase, backup: progress.backup,
  source: progress.source, target: progress.target })

function parseOptions(command, args) {
  const allowed = command === 'recover-copy'
    ? new Set(['--input', '--state-root']) : new Set(['--state-root', '--output'])
  if (command === 'archive-retired') allowed.add('--id')
  const options = { ids: [] }
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index]
    if (!allowed.has(key) || index + 1 >= args.length || args[index + 1].startsWith('--')) {
      fail('invalid_arguments')
    }
    const value = args[++index]
    if (key === '--id') options.ids.push(value)
    else {
      if (options[key] !== undefined) fail('invalid_arguments')
      options[key] = value
    }
  }
  const required = command === 'recover-copy' ? ['--input', '--state-root']
    : command === 'inspect' ? ['--state-root'] : ['--state-root', '--output']
  if (required.some(key => options[key] === undefined)
    || ((command === 'archive-retired') !== (options.ids.length > 0))) fail('invalid_arguments')
  for (const key of required) {
    if (key !== '--id' && !validPath(options[key])) fail('invalid_arguments')
  }
  if (command === 'archive-retired') {
    if (options.ids.some(id => !/^mem_[0-9a-f]{24}$/u.test(id))
      || new Set(options.ids).size !== options.ids.length || options.ids.length > ENTRY_LIMIT) {
      fail('invalid_arguments')
    }
  }
  return options
}

const bytesHash = value => createHash('sha256').update(value).digest('hex')
const sameIdentity = (left, right) => left.dev === right.dev && left.ino === right.ino
const objectName = /^\.memory-v1-object-([a-f0-9]{64})\.json$/u

function readBundleObject(root, name) {
  const match = objectName.exec(name)
  if (match === null) fail('invalid_memory')
  let bytes
  try { bytes = readBoundedMemoryFileBytes(join(root, name)) }
  catch (error) {
    if (error.code === 'ENOENT') fail('invalid_memory')
    throw error
  }
  if (bytesHash(bytes) !== match[1]) fail('invalid_memory')
  return bytes
}

function bundleObjects(root, manifest) {
  let references
  if (isV6Manifest(manifest)) references = v6ObjectReferences(root, manifest)
  else if (isV5Manifest(manifest)) {
    references = [...v5ObjectReferences(manifest), ...v5RequestObjectReferences(root, manifest)]
  } else fail('invalid_memory')
  return [...new Set(references)].sort().map(hash => `${V5_OBJECT_PREFIX}${hash}.json`)
}

function scanRequests(store) {
  let total = 0
  let unsettled = 0
  for (const row of store.iterateRequests()) {
    total += 1
    if (row.settled !== true) unsettled += 1
  }
  return { total, unsettled }
}

function writeSnapshotBundle(root, manifestBytes, output) {
  let createdIdentity = null
  try {
    const manifest = JSON.parse(manifestBytes.toString('utf8'))
    const objects = bundleObjects(root, manifest)
    mkdirSync(output, { mode: 0o700 })
    createdIdentity = lstatSync(output)
    chmodSync(output, 0o700)
    syncMemoryDirectory(dirname(output))
    let totalBytes = manifestBytes.length
    for (const name of objects) {
      const bytes = readBundleObject(root, name)
      writeExclusiveMemorySnapshot(join(output, name), bytes, { syncDirectory: false })
      totalBytes += bytes.length
    }
    // An interrupted export must not advertise a manifest for objects that were never copied.
    syncMemoryDirectory(output)
    writeExclusiveMemorySnapshot(join(output, 'memory-v1.json'), manifestBytes)
    return { bytes: totalBytes, objects: objects.length }
  } catch (error) {
    let created = createdIdentity !== null
    if (created) {
      try {
        const current = lstatSync(output)
        if (!sameIdentity(createdIdentity, current) || current.isSymbolicLink() || !current.isDirectory()) created = true
        else {
          rmSync(output, { recursive: true })
          syncMemoryDirectory(dirname(output))
          created = false
        }
      } catch { created = true }
    }
    error.created = created
    throw error
  }
}

function readSnapshotBundle(input) {
  const store = new MemoryStore({ stateRoot: input })
  const snapshot = store.readSnapshot()
  if (!kernel().bundle_readable(snapshot.exists,snapshot.doc.format,snapshot.bytes!==null)) fail('invalid_memory')
  const manifest = JSON.parse(snapshot.bytes.toString('utf8'))
  // Read and validate every exact audit body, not only the legacy 96-row projection.
  const requests = scanRequests(store).total
  const objects = bundleObjects(store.root, manifest)
  if (readdirSync(store.root).some(name => name !== 'memory-v1.json' && !objectName.test(name))) {
    fail('invalid_store')
  }
  for (const name of objects) readBundleObject(store.root, name)
  return { root: store.root, manifestBytes: snapshot.bytes, manifest, objects, requests,
    entries: snapshot.doc.entries.length, problems: snapshot.doc.problemLoop?.problems.length ?? 0 }
}

function hasUnsettledReceipt(doc, id) {
  return doc.receipts.some(row => row.settled !== true
    && row.offered.some(offer => offer.id === id))
}

function inspect(stateRoot) {
  const store = new MemoryStore({ stateRoot })
  const snapshot = store.readSnapshot()
  try {
    const root = lstatSync(store.root)
    if (root.isSymbolicLink() || !root.isDirectory()) fail('state_unavailable')
  } catch (error) {
    if (error instanceof LearningError) throw error
    fail('state_unavailable')
  }
  const doc = snapshot.doc
  const stats = store.stats()
  const inFlightRequests = scanRequests(store).unsettled
  if (snapshot.exists && [5, 6].includes(doc.format)) {
    const manifest = JSON.parse(snapshot.bytes.toString('utf8'))
    for (const name of bundleObjects(store.root, manifest)) readBundleObject(store.root, name)
  }
  const counts = Object.fromEntries(['entries', 'receipts', 'requests', 'turnFacts', 'materials',
    'checkEvents', 'routes', 'corrections', 'methodHistory', 'turnUsage']
    .map(key => [key, key === 'requests' ? stats.requests : doc[key].length]))
  const entriesByType = {}
  const entriesByStatus = {}
  for (const row of doc.entries) {
    entriesByType[row.type] = (entriesByType[row.type] ?? 0) + 1
    entriesByStatus[row.status] = (entriesByStatus[row.status] ?? 0) + 1
  }
  const archivableRetiredCount = doc.entries.filter(row => row.status === 'retired'
    && inFlightRequests === 0 && !hasUnsettledReceipt(doc, row.id)).length
  const unsettledReceiptsReferencingRetired = doc.receipts.filter(row => row.settled !== true
    && row.offered.some(offer => doc.entries.some(entry => entry.id === offer.id
      && entry.status === 'retired'))).length
  return { ok: true, operation: 'inspect', phase: 'complete', storeExists: snapshot.exists,
    format: snapshot.exists ? doc.format : null, bytes: stats.bytes,
    capacity: { entries: { used: doc.entries.length, limit: null, legacyLimit: ENTRY_LIMIT },
      bytes: { used: stats.bytes, maxObjectBytes: MAX_STORE_BYTES } },
    counts: { ...counts, entriesByType, entriesByStatus },
    unsettled: { requests: inFlightRequests,
      receipts: doc.receipts.filter(row => row.settled !== true).length },
    archivableRetiredCount, archiveBlockedReasons: { inFlightRequests,
      unsettledReceiptsReferencingRetired } }
}

function exportSnapshot(stateRoot, output) {
  progress.phase = 'reading_source'
  const store = new MemoryStore({ stateRoot })
  store.readSnapshot() // resolve and validate the directory before acquiring the lease
  return withMemoryStoreLock(store.root, () => {
    const snapshot = store.readSnapshot()
    if (!snapshot.exists || snapshot.bytes === null) fail('state_unavailable')
    const requestCount = [5, 6].includes(snapshot.doc.format) ? scanRequests(store).total : 0
    progress.phase = 'source_validated'
    try {
      if ([5, 6].includes(snapshot.doc.format)) {
        const written = writeSnapshotBundle(store.root, snapshot.bytes, output)
        progress.backup = { created: true, durable: true }
        progress.phase = 'complete'
        return { ok: true, operation: 'export', format: snapshot.doc.format, bytes: written.bytes,
          objects: written.objects, requests: requestCount, bundle: true,
          containsPrivateLearningData: true, ...progressFields() }
      }
      writeExclusiveMemorySnapshot(output, snapshot.bytes)
    } catch (error) {
      progress.backup = { created: error?.created === true || error?.committed === true,
        durable: error?.committed === true || error?.created === true ? false : null }
      progress.phase = progress.backup.created ? 'backup_created' : 'backup_failed'
      throw error
    }
    progress.backup = { created: true, durable: true }
    progress.phase = 'complete'
    return { ok: true, operation: 'export', format: snapshot.doc.format, bytes: snapshot.bytes.length,
      bundle: false, containsPrivateLearningData: true, ...progressFields() }
  })
}

function checkTarget(dir=true,link=false,owner=true,exists=false,extra=0) {
  const reason=kernel().target_gate(dir,link,owner,exists,extra)
  if(reason){
    progress.phase='rejected'
    fail(reason===1?'invalid_store':'state_unavailable')
  }
}
function preflightRecoveryTarget(stateRoot) {
  let target
  try { target = lstatSync(stateRoot) }
  catch (error) {
    if (error?.code === 'ENOENT') return
    progress.phase = 'rejected'
    throw error
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
  checkTarget(target.isDirectory(),target.isSymbolicLink(),
    process.platform==='win32'||(typeof uid==='number'&&target.uid===uid))
  let children
  try { children = readdirSync(stateRoot) }
  catch (error) { progress.phase = 'rejected'; throw error }
  checkTarget(true,false,true,false,children.length)
}

function archiveRetired(stateRoot, output, ids) {
  const store = new MemoryStore({ stateRoot })
  const initial = store.readSnapshot()
  if (!initial.exists) fail('state_unavailable')
  progress.phase = 'source_validated'
  return store.transaction((doc, source) => {
    if (!source.exists || source.bytes === null) fail('state_unavailable')
    const targets = ids.map(id => doc.entries.find(row => row.id === id))
    const inFlightRequests = scanRequests(store).unsettled
    if (targets.some(row => row === undefined || row.status !== 'retired')
      || inFlightRequests > 0
      || ids.some(id => hasUnsettledReceipt(doc, id))) {
      progress.phase = 'rejected'
      fail('invalid_memory')
    }
    // The snapshot is written while the source writer lock is held and before any mutation.
    progress.phase = 'backup_writing'
    try {
      if ([5, 6].includes(doc.format)) {
        writeSnapshotBundle(store.root, source.bytes, output)
        progress.backup = { created: true, durable: true }
        progress.phase = 'backup_durable'
      } else writeExclusiveMemorySnapshot(output, source.bytes)
    }
    catch (error) {
      progress.backup = { created: error?.created === true || error?.committed === true,
        durable: error?.committed === true || error?.created === true ? false : null }
      progress.phase = progress.backup.created ? 'backup_created' : 'backup_failed'
      throw error
    }
    progress.backup = { created: true, durable: true }
    progress.phase = 'backup_durable'
    const selected = new Set(ids)
    doc.entries = doc.entries.filter(row => !selected.has(row.id))
    progress.sourceAttempted = true
    progress.phase = 'source_commit'
    return { ok: true, operation: 'archive-retired', archivedIds: [...ids],
      archivedSnapshotContainsPrivateLearningData: true }
  })
}

function recoverCopy(input, stateRoot) {
  let inputStat
  try { inputStat = lstatSync(input) }
  catch (error) { throw error }
  const mode=kernel().recovery_input(inputStat.isSymbolicLink(),inputStat.isDirectory())
  if(!mode)fail('invalid_store')
  if(mode===2)return recoverBundleCopy(input,stateRoot)
  const bytes = readBoundedMemoryFileBytes(input, MAX_STORE_BYTES)
  let source
  try { source = decodeMemoryDocument(bytes); validateDoc(source) }
  catch { fail('invalid_memory') }
  progress.phase = 'export_validated'
  // Refuse an existing nonempty directory before MemoryStore can tighten its mode. The same
  // emptiness check runs again under the writer lock below to close the race before commit.
  preflightRecoveryTarget(stateRoot)
  const store = new MemoryStore({ stateRoot })
  const result = store.transaction((destination, current) => {
    checkTarget(true,false,true,current.exists)
    const extra = readdirSync(store.root).filter(name => name !== '.memory-v1.lock')
    checkTarget(true,false,true,false,extra.length)
    for (const key of Object.keys(destination)) delete destination[key]
    Object.assign(destination, source)
    progress.targetAttempted = true
    progress.phase = 'target_commit'
    return { ok: true, operation: 'recover-copy', format: source.format,
      entries: source.entries.length }
  })
  progress.target = { committed: true, durable: true }
  progress.phase = 'complete'
  return { ...result, ...progressFields() }
}

function recoverBundleCopy(input, stateRoot) {
  const bundle = readSnapshotBundle(input)
  progress.phase = 'export_validated'
  preflightRecoveryTarget(stateRoot)
  const targetRoot = prepareMemoryDirectory(stateRoot)
  const createdObjects = []
  const api=kernel()
  withMemoryStoreLock(targetRoot, () => {
    let cursor=0, published=false, step=0, failure, failed=false
    // Keep the writer lease across the entire plan, including cleanup.
    // Only objects created by this operation and still identical may be removed.
    try{
      const extra=readdirSync(targetRoot).filter(name=>name!=='.memory-v1.lock')
      checkTarget(true,false,true,false,extra.length)
    }catch(error){failure=error;failed=true}
    for(;;){
      step=api.recover_step(step,failed?createdObjects.length:bundle.objects.length-cursor,failed,published)
      if(step===4)return
      if(step===7)throw failure
      try{
        switch(step){
          case 1:{
            const name=bundle.objects[cursor++],path=join(targetRoot,name)
            writeExclusiveMemorySnapshot(path,readBundleObject(bundle.root,name),{syncDirectory:false})
            createdObjects.push({path,identity:lstatSync(path)})
            break
          }
          case 2: case 6: syncMemoryDirectory(targetRoot);break
          case 3:
            progress.targetAttempted=true
            progress.phase='target_commit'
            commitMemoryFile(join(targetRoot,'memory-v1.json'),bundle.manifestBytes)
            published=true
            break
          case 5:{
            const {path,identity}=createdObjects.pop(),current=lstatSync(path)
            if(api.recovery_discard(published,current.isFile(),current.isSymbolicLink(),sameIdentity(identity,current)))unlinkSync(path)
            break
          }
          default: fail('invalid_store')
        }
      }catch(error){
        if(!failed){failed=true;failure=error;published=error?.committed===true}
      }
    }
  })
  progress.target = { committed: true, durable: true }
  progress.phase = 'complete'
  return { ok: true, operation: 'recover-copy', format: bundle.manifest.format, entries: bundle.entries,
    problems: bundle.problems, requests: bundle.requests, ...progressFields() }
}

function main(args) {
  const [command, ...rest] = args
  progress = { phase: 'validating', backup: { created: false, durable: null },
    source: { committed: false, durable: null }, target: { committed: false, durable: null },
    sourceAttempted: false, targetAttempted: false }
  if (!['inspect', 'export', 'archive-retired', 'recover-copy'].includes(command)) {
    fail('invalid_arguments')
  }
  const options = parseOptions(command, rest)
  if (command === 'inspect') return inspect(options['--state-root'])
  if (command === 'export') return exportSnapshot(options['--state-root'], options['--output'])
  if (command === 'archive-retired') {
    try {
      const result = archiveRetired(options['--state-root'], options['--output'], options.ids)
      progress.source = { committed: true, durable: true }
      progress.phase = 'complete'
      return { ...result, ...progressFields() }
    } catch (error) {
      if (progress.sourceAttempted && error?.committed === true) {
        progress.source = { committed: true, durable: false }
        progress.phase = 'source_committed'
      }
      throw error
    }
  }
  try { return recoverCopy(options['--input'], options['--state-root']) }
  catch (error) {
    if (progress.targetAttempted && error?.committed === true) {
      progress.target = { committed: true, durable: false }
      progress.phase = 'target_committed'
    }
    throw error
  }
}

try {
  process.stdout.write(`${JSON.stringify(main(process.argv.slice(2)))}\n`)
} catch (error) {
  const code = SAFE_ERROR_CODES.has(error?.code) ? error.code : 'state_unavailable'
  if (progress.phase === 'validating') progress.phase = 'rejected'
  process.stdout.write(`${JSON.stringify({ ok: false, code, ...progressFields() })}\n`)
  process.exitCode = 1
}
