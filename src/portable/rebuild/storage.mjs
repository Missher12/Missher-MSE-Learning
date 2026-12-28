import { kernel } from './mse-core.mjs'
/** Small, bounded, private-file I/O for the atomic format-3/4/5 MemoryStore. */
import { randomUUID } from 'node:crypto'
import {
  chmodSync, closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { LearningError, MAX_STORE_BYTES, check } from '../src/store.mjs'

export const REQUEST_AUDIT_LIMIT = kernel().request_window()

export function syncMemoryDirectory(path) {
  if (WINDOWS) return
  try { syncDirectory(path) }
  catch (error) { throw learningError(ioCode(error)) }
}

/** Lossless wire encoding only. The engine still receives the exact original request rows.
 * Each file stays <=2 MiB, and all expanded request audits together stay <=2 MiB, so a read
 * cannot expand beyond 4 MiB. In-flight requests are never packed. No evidence is discarded. */
export function encodeMemoryDocument(doc, reserve = 0) {
  check(Number.isSafeInteger(reserve) && reserve >= 0, 'invalid_memory')
  let auditBytes = 0
  const requests = doc.requests.map(row => {
    const raw = JSON.stringify(row)
    const bytes = Buffer.byteLength(raw)
    auditBytes += bytes
    const action = kernel().pack_audit(auditBytes, reserve, row.settled === true, bytes)
    check(action, 'capacity')
    if (action === 1) return row
    const packed = { ticket: row.ticket, auditEncoding: 'gzip-json-v1', auditBytes: bytes,
      auditData: gzipSync(raw, { level: 1 }).toString('base64') }
    return Buffer.byteLength(JSON.stringify(packed)) < bytes ? packed : row
  })
  const body = JSON.stringify({ ...doc, requests })
  check(Buffer.byteLength(body) + reserve <= MAX_STORE_BYTES, 'capacity')
  return body
}

/** Decode before the existing strict schema validation; malformed packing fails closed. */
export function decodeMemoryDocument(bytes) {
  check(Buffer.byteLength(bytes) <= MAX_STORE_BYTES, 'invalid_memory')
  const doc = JSON.parse(bytes.toString('utf8'))
  check(Array.isArray(doc?.requests) && kernel().historical_row(1,doc.requests.length), 'invalid_memory')
  let auditBytes = 0
  doc.requests = doc.requests.map(row => {
    if (row === null || typeof row !== 'object' || !Object.hasOwn(row, 'auditEncoding')) {
      auditBytes += Buffer.byteLength(JSON.stringify(row))
      check(kernel().historical_row(2,auditBytes), 'invalid_memory')
      return row
    }
    check(kernel().audit_shape(Object.keys(row).length, row.auditEncoding === 'gzip-json-v1',
      typeof row.ticket === 'string' ? row.ticket.length : 0,
      typeof row.auditBytes === 'number' ? row.auditBytes : NaN, auditBytes, typeof row.auditData === 'string'), 'invalid_memory')
    const compressed = Buffer.from(row.auditData, 'base64')
    check(kernel().legacy_audit(0,compressed.toString('base64')===row.auditData,0,0), 'invalid_memory')
    const expanded = gunzipSync(compressed, { maxOutputLength: row.auditBytes })
    check(kernel().legacy_audit(1,expanded.length===row.auditBytes,0,0), 'invalid_memory')
    const text = new TextDecoder('utf8', { fatal: true }).decode(expanded)
    const original = JSON.parse(text)
    check(kernel().legacy_audit(2,original?.ticket===row.ticket,original?.settled===true,
      original!=null && Object.hasOwn(original,'auditEncoding')), 'invalid_memory')
    auditBytes += expanded.length
    return original
  })
  return doc
}

const LOCK_MAX_BYTES = 512
const MEMORY_LOCK_NAME = '.memory-v1.lock'
const MEMORY_REAPER_NAME = `${MEMORY_LOCK_NAME}.reap`
const WINDOWS = process.platform === 'win32'
const knownStorageCodes = new Set(['state_unavailable', 'invalid_store', 'invalid_memory', 'capacity',
  'invalid_state_root', 'lock_busy', 'transaction_async', 'transaction_reentry',
  'durability_unconfirmed', 'ENOSPC', 'EIO', 'EACCES', 'EROFS'])
const activeLocks = new Set()

export const isMemoryStorageError = error => error instanceof LearningError
  && knownStorageCodes.has(error.code)

const learningError = code => new LearningError(code)
const presentError = error => { error.storePresent = true; return error }
const ioCode = error => ['ENOSPC', 'EIO', 'EACCES', 'EROFS'].includes(error?.code)
  ? error.code : 'state_unavailable'
const sameIdentity = (a, b) => a.dev === b.dev && a.ino === b.ino

function directoryFd(path) {
  const flags = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0)
  return openSync(path, flags)
}

function syncDirectory(path) {
  // Windows Node cannot open/fsync a POSIX directory descriptor. File writes are flushed
  // separately; never suppress a real directory-sync failure on macOS/Linux.
  if (WINDOWS) return
  const fd = directoryFd(path)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

function tightenOwnedDirectory(path, expected, uid) {
  // Windows uses the DSH profile's inherited ACL, not POSIX UID/mode bits. The caller still
  // rejects links and verifies canonical directory identity; actual file I/O enforces the ACL.
  if (WINDOWS) return
  if (typeof uid !== 'number' || expected.uid !== uid) throw learningError('state_unavailable')
  let fd
  try {
    fd = directoryFd(path)
    const opened = fstatSync(fd)
    if (!opened.isDirectory() || !sameIdentity(expected, opened) || opened.uid !== uid) {
      throw learningError('invalid_store')
    }
    if ((opened.mode & 0o777) !== 0o700) fchmodSync(fd, 0o700)
    const secured = fstatSync(fd)
    if ((secured.mode & 0o777) !== 0o700) throw learningError('state_unavailable')
  } catch (error) {
    if (error instanceof LearningError) throw error
    throw learningError(ioCode(error))
  } finally {
    if (fd !== undefined) { try { closeSync(fd) } catch {} }
  }
}

/** The final component must be an owned directory; parent aliases such as /var are canonicalized. */
export function prepareMemoryDirectory(path) {
  check(typeof path === 'string' && isAbsolute(path) && !/[\u0000-\u001f]/u.test(path),
    'invalid_state_root')
  let created = false
  let entry
  try { entry = lstatSync(path) }
  catch (error) {
    if (error?.code !== 'ENOENT') throw presentError(learningError(ioCode(error)))
    try { mkdirSync(path, { mode: 0o700 }); created = true }
    catch (mkdirError) { throw learningError(ioCode(mkdirError)) }
    try { entry = lstatSync(path) }
    catch (statError) { throw learningError(ioCode(statError)) }
  }
  if (entry.isSymbolicLink() || !entry.isDirectory()) {
    const invalid = learningError('invalid_store')
    throw created ? invalid : presentError(invalid)
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
  try { tightenOwnedDirectory(path, entry, uid) }
  catch (error) { throw created ? error : presentError(error) }

  let canonical
  try { canonical = realpathSync(path) }
  catch (error) { throw created ? learningError(ioCode(error)) : presentError(learningError(ioCode(error))) }
  let current
  try { current = lstatSync(path) }
  catch (error) { throw created ? learningError(ioCode(error)) : presentError(learningError(ioCode(error))) }
  let resolved
  try { resolved = statSync(canonical) }
  catch (error) { throw created ? learningError(ioCode(error)) : presentError(learningError(ioCode(error))) }
  if (current.isSymbolicLink() || !current.isDirectory() || !sameIdentity(entry, current)
    || !sameIdentity(current, resolved)) {
    const invalid = learningError('invalid_store')
    throw created ? invalid : presentError(invalid)
  }
  if (created) {
    try { syncDirectory(canonical); syncDirectory(dirname(canonical)) }
    catch (error) { throw learningError(ioCode(error)) }
  }
  return canonical
}

/** Read-only counterpart: status/read never creates or repairs the directory it inspects. */
export function resolveMemoryDirectory(path) {
  check(typeof path === 'string' && isAbsolute(path) && !/[\u0000-\u001f]/u.test(path),
    'invalid_state_root')
  let entry
  try { entry = lstatSync(path) }
  catch (error) {
    if (error?.code === 'ENOENT') return resolve(path)
    throw presentError(learningError(ioCode(error)))
  }
  if (entry.isSymbolicLink() || !entry.isDirectory()) {
    throw presentError(learningError('invalid_store'))
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
  if (!WINDOWS && (typeof uid !== 'number' || entry.uid !== uid)) {
    throw presentError(learningError('state_unavailable'))
  }
  let canonical
  let current
  let resolved
  try {
    canonical = realpathSync(path)
    current = lstatSync(path)
    resolved = statSync(canonical)
  } catch (error) { throw presentError(learningError(ioCode(error))) }
  if (current.isSymbolicLink() || !current.isDirectory() || !sameIdentity(entry, current)
    || !sameIdentity(current, resolved)) throw presentError(learningError('invalid_store'))
  if (!WINDOWS && (current.mode & 0o777) !== 0o700) throw presentError(learningError('state_unavailable'))
  return canonical
}

/** Open without following the final link, prove regular-file identity, then read at most limit+1. */
export function readBoundedMemoryFileBytes(path, limit = MAX_STORE_BYTES, inspected = undefined, scratch = undefined) {
  return readVerifiedFile(path, limit, inspected, scratch)
}

// A range is never a document or a cache entry. Its caller verifies the
// complete block digest from a previously authenticated, unchanged page.
export function readSealedBlock(path, inspected, scratch, start, length) {
  check(Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(length) && length > 0
    && start + length <= Number(inspected.size) && length <= scratch.length, 'invalid_store')
  return readVerifiedFile(path, MAX_STORE_BYTES, inspected, scratch, {start, length})
}
function readVerifiedFile(path, limit, inspected, scratch, range = null) {
  // The object reader already obtained this exact path's stat synchronously.
  // open(O_NOFOLLOW), both fstat calls and post-read path verification remain.
  const before = inspected ?? lstatSync(path, { bigint: true })
  if (before.isSymbolicLink() || !before.isFile()) {
    const invalid = learningError('invalid_store')
    invalid.storePresent = true
    throw invalid
  }
  let fd
  try {
    const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)
    fd = openSync(path, flags)
    const opened = fstatSync(fd, { bigint: true })
    if (!opened.isFile() || !sameIdentity(before, opened) || opened.size > BigInt(limit)
      || (range && (before.size !== opened.size || before.mtimeNs !== opened.mtimeNs || before.ctimeNs !== opened.ctimeNs))) {
      const invalid = learningError('invalid_store')
      invalid.storePresent = true
      throw invalid
    }
    // Most store objects are small chunks. Allocate from the verified file size, retaining one
    // extra byte to detect a concurrent growth beyond that size or the caller's limit.
    const expectedSize = range?.length ?? Number(opened.size)
    // The caller can lend a private scratch page for a single synchronous
    // traversal. Never inspect stale trailing bytes or return them on short read.
    const buffer = range ? scratch.subarray(0, expectedSize) : scratch?.length >= expectedSize + 1
      ? scratch.subarray(0, expectedSize + 1) : Buffer.alloc(expectedSize + 1)
    let offset = 0
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, range ? range.start + offset : null)
      if (count === 0) break
      offset += count
    }
    const after = fstatSync(fd, { bigint: true })
    let afterPath
    try { afterPath = lstatSync(path, { bigint: true }) }
    catch (error) { throw error }
    const unchanged = sameIdentity(opened, after) && sameIdentity(opened, afterPath)
      && opened.size === after.size && opened.mtimeNs === after.mtimeNs
      && opened.ctimeNs === after.ctimeNs
      && (!range || (afterPath.isFile() && !afterPath.isSymbolicLink() && opened.size === afterPath.size
        && opened.mtimeNs === afterPath.mtimeNs && opened.ctimeNs === afterPath.ctimeNs))
    if (!unchanged || offset !== expectedSize || offset > limit) {
      const invalid = learningError('invalid_store')
      invalid.storePresent = true
      throw invalid
    }
    return buffer.subarray(0, offset)
  } catch (error) {
    if (error instanceof LearningError) throw error
    const unavailable = learningError(error?.code === 'ELOOP' || error?.code === 'ENXIO'
      ? 'invalid_store' : ioCode(error))
    unavailable.storePresent = true
    throw unavailable
  } finally {
    if (fd !== undefined) { try { closeSync(fd) } catch {} }
  }
}

export function readBoundedMemoryFile(path, limit = MAX_STORE_BYTES) {
  return readBoundedMemoryFileBytes(path, limit).toString('utf8')
}

/** Persist a bounded private snapshot at a caller-selected path without replacing any file. */
export function writeExclusiveMemorySnapshot(path, body, overrides = {}) {
  check(typeof path === 'string' && isAbsolute(path) && !/[\u0000-\u001f]/u.test(path),
    'invalid_state_root')
  check(typeof body === 'string' || Buffer.isBuffer(body), 'invalid_memory')
  check(Buffer.byteLength(body) <= MAX_STORE_BYTES, 'capacity')
  const { syncDirectory: syncParent = true, ...ioOverrides } = overrides
  const io = { openSync, writeFileSync, fchmodSync, fstatSync, fsyncSync, closeSync,
    lstatSync, unlinkSync, ...ioOverrides }
  const directory = dirname(path)
  let directoryHandle
  let fd
  let identity
  let outputOpened = false
  let committed = false
  try {
    const before = io.lstatSync(directory)
    if (before.isSymbolicLink() || !before.isDirectory()) throw learningError('invalid_store')
    if (!WINDOWS) directoryHandle = directoryFd(directory)
    const openedDirectory = WINDOWS ? io.lstatSync(directory) : io.fstatSync(directoryHandle)
    if (!openedDirectory.isDirectory() || !sameIdentity(before, openedDirectory)) {
      throw learningError('invalid_store')
    }
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL
      | (constants.O_NOFOLLOW ?? 0)
    fd = io.openSync(path, flags, 0o600)
    outputOpened = true
    identity = io.fstatSync(fd)
    if (!identity.isFile()) throw learningError('invalid_store')
    if (!WINDOWS) io.fchmodSync(fd, 0o600)
    const currentDirectory = io.lstatSync(directory)
    if (currentDirectory.isSymbolicLink() || !currentDirectory.isDirectory()
      || !sameIdentity(before, currentDirectory)) throw learningError('invalid_store')
    io.writeFileSync(fd, body)
    io.fsyncSync(fd)
    committed = true
    io.closeSync(fd)
    fd = undefined
    if (!WINDOWS && syncParent) io.fsyncSync(directoryHandle)
    return { committed: true, durable: true }
  } catch (error) {
    if (committed) {
      const uncertain = learningError('durability_unconfirmed')
      uncertain.committed = true
      uncertain.created = true
      throw uncertain
    }
    if (fd !== undefined) { try { io.closeSync(fd) } catch {} fd = undefined }
    const failure = error instanceof LearningError ? error : learningError(ioCode(error))
    let created = false
    if (outputOpened) {
      if (identity === undefined) created = true
      else try {
        const current = io.lstatSync(path)
        if (sameIdentity(identity, current)) {
          try { io.unlinkSync(path) } catch {}
          const remaining = io.lstatSync(path)
          created = sameIdentity(identity, remaining)
        }
      } catch (cleanupError) {
        if (cleanupError?.code !== 'ENOENT') created = true
      }
    }
    failure.created = created
    throw failure
  } finally {
    if (fd !== undefined) { try { io.closeSync(fd) } catch {} }
    if (directoryHandle !== undefined) { try { io.closeSync(directoryHandle) } catch {} }
  }
}

/** Exclusive temp + file sync + same-directory rename + platform-native metadata sync.
 *  POSIX syncs the directory; Windows reopens and flushes the replaced file (no directory fd).
 *  After rename, failures are reported as committed-but-durability-unconfirmed, never rollback. */
export function commitMemoryFile(path, body, overrides = {}) {
  const io = { openSync, writeFileSync, fsyncSync, fstatSync, closeSync, renameSync, unlinkSync, ...overrides }
  const directory = dirname(path)
  const temporary = join(directory, `.memory-v1-${randomUUID()}.tmp`)
  let fd
  const api = kernel()
  let stage = api.commit_step(0, 1)
  try {
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)
    let identity = null
    // The host is the only party with access to file descriptors.
    while (stage < 6) {
      switch (stage) {
        case 1:
          fd = io.openSync(temporary, flags, 0o600)
          if (WINDOWS) identity = io.fstatSync(fd)
          break
        case 2: io.writeFileSync(fd, body); break
        case 3: io.fsyncSync(fd); break
        case 4: io.closeSync(fd); fd = undefined; break
        case 5: io.renameSync(temporary, path); break
        default: throw learningError('invalid_store')
      }
      stage = api.commit_step(stage, 1)
    }
    if (WINDOWS) {
      const replaced = io.openSync(path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0))
      try {
        const opened = io.fstatSync(replaced)
        if (!opened.isFile() || !sameIdentity(identity, opened)) throw learningError('invalid_store')
        io.fsyncSync(replaced)
      } finally { io.closeSync(replaced) }
    } else {
      const directoryHandle = io.openSync(directory,
        constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0))
      try { io.fsyncSync(directoryHandle) } finally { io.closeSync(directoryHandle) }
    }
    return { committed: true, durable: true }
  } catch (error) {
    if (api.commit_step(stage, 0) === 9) {
      const uncertain = learningError('durability_unconfirmed')
      uncertain.committed = true
      throw uncertain
    }
    throw learningError(ioCode(error))
  } finally {
    if (fd !== undefined) { try { io.closeSync(fd) } catch {} }
    try { io.unlinkSync(temporary) } catch {}
  }
}

function lockIdentity(path) {
  try { return lstatSync(path) } catch { return null }
}

const eligible = (stat, claim = false) => kernel().lease_eligible(
  claim, stat.isFile(), stat.isSymbolicLink(), stat.size, Date.now() - stat.mtimeMs)
const leaseOwner = value => kernel().lease_owner(typeof value?.pid === 'number' ? value.pid : NaN, typeof value?.token === 'string')
const confirmedLease = (stat, current, contents = true) => current !== null && !!kernel().lease_confirm(
  sameIdentity(stat, current), stat.mtimeMs, current.mtimeMs, stat.size, current.size, contents)
function staleOwnerIdentity(lockPath) {
  let before
  let lease
  try {
    before = lstatSync(lockPath)
    if (!eligible(before)) return null
    lease = JSON.parse(readBoundedMemoryFile(lockPath, LOCK_MAX_BYTES))
  } catch { return null }
  if (!leaseOwner(lease) || !processIsDead(lease.pid)) return null
  const after = lockIdentity(lockPath)
  if (!confirmedLease(before, after)) return null
  return after
}

function writeOwnedLock(lockPath, fd, ownReaperPath = null) {
  const identity = fstatSync(fd)
  const token = randomUUID()
  try {
    writeFileSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() }))
    // A normal acquirer can land in the short gap after a stale lock is removed and before
    // its reaper installs the replacement. It must yield if that reaper ticket is still live.
    ensureNoOtherLiveReaperClaims(lockPath, ownReaperPath)
    // The lease is ephemeral process metadata; exclusive creation plus the complete synchronous
    // write and identity checks provide mutual exclusion. User data is synced in commitMemoryFile.
    return { fd, identity, token }
  } catch (error) {
    try { closeSync(fd) } catch {}
    const current = lockIdentity(lockPath)
    if (current !== null && sameIdentity(identity, current)) { try { unlinkSync(lockPath) } catch {} }
    throw isMemoryStorageError(error) ? error : learningError(ioCode(error))
  }
}

function processIsDead(pid) {
  try { process.kill(pid, 0); return false }
  catch (error) { return error?.code === 'ESRCH' }
}

function recoverAbandonedReaperClaim(path, lockPath) {
  let before
  let contents
  try {
    before = lstatSync(path)
    if (!eligible(before, true)) return false
    contents = readBoundedMemoryFile(path, LOCK_MAX_BYTES)
  } catch { return false }
  let owner = null
  try { owner = JSON.parse(contents) } catch { /* legacy claims had no owner record */ }
  if (leaseOwner(owner)) {
    if (!processIsDead(owner.pid)) return false
  } else {
    // Older builds left an ownerless claim. Only clear it after it is stale AND the associated
    // lock itself names a confirmed-dead process; elapsed time alone never reaps either file.
    if (!eligible(before) || staleOwnerIdentity(lockPath) === null) return false
  }
  const current = lockIdentity(path)
  let confirmed
  try { confirmed = readBoundedMemoryFile(path, LOCK_MAX_BYTES) } catch { return false }
  if (!confirmedLease(before, current, confirmed === contents)) return false
  try { unlinkSync(path); return true } catch { return false }
}

function ensureNoOtherLiveReaperClaims(lockPath, ownPath) {
  const directory = dirname(lockPath)
  const prefix = `${basename(lockPath)}.reap-`
  let names
  try { names = readdirSync(directory) }
  catch (error) { throw learningError(ioCode(error)) }
  for (const name of names) {
    if (!name.startsWith(prefix)) continue
    const match = /^(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u
      .exec(name.slice(prefix.length))
    if (match === null) throw learningError('lock_busy')
    const claimPath = join(directory, name)
    if (claimPath === ownPath) continue
    const identity = lockIdentity(claimPath)
    if (identity === null) continue
    if (!identity.isFile() || identity.isSymbolicLink()) throw learningError('lock_busy')
    const pid = Number(match[1])
    if (!Number.isSafeInteger(pid) || pid < 1) throw learningError('lock_busy')
    if (!processIsDead(pid)) throw learningError('lock_busy')
    // Unique names are never adopted by another process, so a confirmed-dead ticket is safe
    // to remove; no live reaper can have its claim stolen through this path.
    try { unlinkSync(claimPath) }
    catch (error) { if (error?.code !== 'ENOENT') throw learningError(ioCode(error)) }
  }
}

function acquireReaperClaim(lockPath) {
  const path = `${lockPath}.reap-${process.pid}-${randomUUID()}`
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)
  let fd
  try { fd = openSync(path, flags, 0o600) }
  catch (error) {
    if (error?.code === 'EEXIST' || error?.code === 'ELOOP') throw learningError('lock_busy')
    else throw learningError(ioCode(error))
  }
  let identity
  try {
    identity = fstatSync(fd)
    const token = randomUUID()
    writeFileSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() }))
    return { path, fd, identity, token }
  } catch {
    try { closeSync(fd) } catch {}
    const current = lockIdentity(path)
    try { if (identity !== undefined && current !== null && sameIdentity(identity, current)) unlinkSync(path) }
    catch { /* no cleanup can be confirmed */ }
    throw learningError('lock_busy')
  }
}

function releaseReaperClaim(claim) {
  try { closeSync(claim.fd) } catch {}
  const current = lockIdentity(claim.path)
  if (current !== null && sameIdentity(claim.identity, current)) {
    try { unlinkSync(claim.path) } catch {}
  }
}

function acquireAfterStaleLock(lockPath, flags) {
  const claim = acquireReaperClaim(lockPath)
  try {
    ensureNoOtherLiveReaperClaims(lockPath, claim.path)
    const legacyReaperPath = join(dirname(lockPath), MEMORY_REAPER_NAME)
    if (lockIdentity(legacyReaperPath) !== null
      && !recoverAbandonedReaperClaim(legacyReaperPath, lockPath)) throw learningError('lock_busy')
    ensureNoOtherLiveReaperClaims(lockPath, claim.path)
    const stale = staleOwnerIdentity(lockPath)
    const current = lockIdentity(lockPath)
    if (stale === null || !confirmedLease(stale, current)) {
      throw learningError('lock_busy')
    }
    ensureNoOtherLiveReaperClaims(lockPath, claim.path)
    try { unlinkSync(lockPath) }
    catch (error) { throw learningError(ioCode(error)) }
    let fd
    try { fd = openSync(lockPath, flags, 0o600) }
    catch (error) {
      if (error?.code === 'EEXIST' || error?.code === 'ELOOP') throw learningError('lock_busy')
      throw learningError(ioCode(error))
    }
    return writeOwnedLock(lockPath, fd, claim.path)
  } finally { releaseReaperClaim(claim) }
}

function acquireLock(lockPath) {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)
  let fd
  try { fd = openSync(lockPath, flags, 0o600) }
  catch (error) {
    if (error?.code === 'EEXIST') return acquireAfterStaleLock(lockPath, flags)
    if (error?.code === 'ELOOP') throw learningError('lock_busy')
    else throw learningError(ioCode(error))
  }
  return writeOwnedLock(lockPath, fd)
}

function releaseLock(lockPath, lock) {
  try { closeSync(lock.fd) } catch {}
  const current = lockIdentity(lockPath)
  if (current !== null && sameIdentity(lock.identity, current)) {
    try { unlinkSync(lockPath) } catch {}
  }
}

/** Synchronous single-writer transaction lease with conservative, identity-checked stale cleanup. */
export function withMemoryStoreLock(root, action) {
  const lockPath = join(root, MEMORY_LOCK_NAME)
  if (activeLocks.has(lockPath)) throw learningError('transaction_reentry')
  activeLocks.add(lockPath)
  let lock
  try {
    lock = acquireLock(lockPath)
    return action()
  } finally {
    if (lock !== undefined) releaseLock(lockPath, lock)
    activeLocks.delete(lockPath)
  }
}
