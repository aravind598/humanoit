import {constants} from 'node:fs'
import type {BigIntStats} from 'node:fs'
import {link, lstat, open, realpath, unlink} from 'node:fs/promises'
import path from 'node:path'
import {budget} from '../../scripts/fit/part-budget.ts'
import {evidenceFolder} from '../../scripts/trial-review.mjs'
import {validateGlb} from '../../src/platform/project-file.js'
import {
  authorizeRead,
  completeRead,
  matchesRead,
  sameFile,
  sameFolder,
  validRootPath,
  validSourceName
} from './read-contract.ts'
import type {FileObservation, FileStamp, FolderStamp} from './read-contract.ts'
import {z} from 'zod'

// The supported open flags occupy distinct bits; their sum is the required mask.
const flags =
  constants.O_RDONLY +
  (Object.hasOwn(constants, 'O_NOFOLLOW') ? constants.O_NOFOLLOW : 0) +
  (Object.hasOwn(constants, 'O_NONBLOCK') ? constants.O_NONBLOCK : 0)
const privateMode = 0o600
const refused = 'Choose a regular GLB file in the granted work folder.'
const trustedGrants = new WeakSet<FolderStamp>()
type StampFields = Readonly<
  Pick<BigIntStats, 'size' | 'ctimeNs' | 'dev' | 'ino' | 'nlink' | 'mtimeNs' | 'isFile'>
>
type Cancellation = Readonly<Pick<AbortSignal, 'throwIfAborted'>>

function requireAllowed(condition: boolean): asserts condition {
  if (!condition) {
    throw new Error(refused)
  }
}

function stamp(info: StampFields): FileStamp {
  return {
    bytes: info.size,
    changedNs: info.ctimeNs,
    device: info.dev,
    inode: info.ino,
    links: info.nlink,
    modifiedNs: info.mtimeNs,
    regular: info.isFile()
  }
}

async function folderStamp(canonical: string): Promise<FolderStamp> {
  const info = await lstat(canonical, {bigint: true})
  return {canonical, device: info.dev, directory: info.isDirectory(), inode: info.ino}
}

async function ensureFolder(grant: FolderStamp): Promise<FolderStamp> {
  const current = await folderStamp(grant.canonical)
  requireAllowed((await realpath(grant.canonical)) === grant.canonical && sameFolder(grant, current))
  return current
}

// Only the trusted launcher may choose an owner-controlled, genuinely local directory.
// Node cannot portably identify mounted/network or mapped-drive storage. Do not accept
// tool-supplied roots or expose this offline boundary as a relay.
async function openWorkFolder(folder: string): Promise<FolderStamp> {
  try {
    const windows = path.sep === '\\'
    requireAllowed(validRootPath(folder, windows))
    const root = await realpath(folder)
    requireAllowed(validRootPath(root, windows) && path.resolve(folder) === root)
    const checked = z.string().parse(await evidenceFolder(root, path.join(import.meta.dirname, '../..'))),
      grant = await folderStamp(root)
    requireAllowed(checked === root && sameFolder(grant, grant))
    trustedGrants.add(grant)
    return Object.freeze(grant)
  } catch {
    throw new Error('Choose an existing work folder outside a source repository.')
  }
}

async function observe(grant: FolderStamp, name: string): Promise<FileObservation> {
  const target = path.join(grant.canonical, name),
    file = stamp(await lstat(target, {bigint: true})),
    pathMatches = (await realpath(target)) === target,
    folder = await ensureFolder(grant)
  return {file, folder, name, pathMatches}
}

// Windows lacks no-follow/dirfd-relative open. Reject observed substitutions
// before reading or reporting data; this is not a hostile-filesystem sandbox.
async function readGlb(grant: FolderStamp, name: string, signal?: Cancellation): Promise<Uint8Array> {
  try {
    signal?.throwIfAborted()
    requireAllowed(trustedGrants.has(grant) && validSourceName(name))
    const initial = await observe(grant, name)
    requireAllowed(authorizeRead({folder: grant, name}, initial, initial.file) !== undefined)
    const handle = await open(path.join(grant.canonical, name), flags)
    try {
      const opened = stamp(await handle.stat({bigint: true})),
        permit = authorizeRead({folder: grant, name}, initial, opened)
      requireAllowed(permit !== undefined && matchesRead(permit, await observe(grant, name), opened))
      signal?.throwIfAborted()
      const bytes = new Uint8Array(permit.size),
        {bytesRead} = await handle.read(bytes, 0, bytes.length, 0),
        end = await handle.read(new Uint8Array(1), 0, 1, permit.size)
      requireAllowed(
        completeRead(
          permit,
          await observe(grant, name),
          stamp(await handle.stat({bigint: true})),
          bytesRead,
          end.bytesRead === 0
        )
      )
      signal?.throwIfAborted()
      validateGlb(name, bytes)
      return bytes
    } finally {
      await handle.close()
    }
  } catch {
    throw new Error(refused)
  }
}

async function ownedPath(grant: FolderStamp, name: string, expected: FileStamp): Promise<FileStamp> {
  const observed = await observe(grant, name),
    info = observed.file
  requireAllowed(
    observed.pathMatches &&
      info.regular &&
      info.inode > 0n &&
      info.device === expected.device &&
      info.inode === expected.inode
  )
  return info
}

// A substituted temp name is not ours to remove.
async function removeOwnedTemp(
  grant: FolderStamp,
  name: string,
  expected: FileStamp | undefined
): Promise<void> {
  if (expected !== undefined) {
    await ownedPath(grant, name, expected)
    await unlink(path.join(grant.canonical, name))
  }
}

// Publish a complete, exclusively created temporary file via a no-overwrite link.
// After link succeeds the output has committed; cancellation no longer removes it.
async function writeGlb(
  grant: FolderStamp,
  name: string,
  source: Readonly<ArrayLike<number>>,
  signal?: Cancellation
): Promise<void> {
  const temp = `.parts-${globalThis.crypto.randomUUID()}.tmp`,
    temporary = path.join(grant.canonical, temp)
  let published = false
  try {
    signal?.throwIfAborted()
    requireAllowed(
      trustedGrants.has(grant) && source instanceof Uint8Array && source.byteLength <= budget.bytes
    )
    const bytes = new Uint8Array(source)
    validateGlb(name, bytes)
    await ensureFolder(grant)
    const handle = await open(temporary, 'wx', privateMode)
    let original: FileStamp | undefined
    try {
      original = stamp(await handle.stat({bigint: true}))
      requireAllowed(sameFile(original, await ownedPath(grant, temp, original)))
      signal?.throwIfAborted()
      await handle.writeFile(bytes)
      const written = stamp(await handle.stat({bigint: true}))
      requireAllowed(
        written.bytes === BigInt(bytes.byteLength) &&
          sameFile(written, await ownedPath(grant, temp, original))
      )
      signal?.throwIfAborted()
      await link(temporary, path.join(grant.canonical, name))
      published = true
      await ownedPath(grant, name, written)
    } finally {
      try {
        await handle.close()
      } finally {
        await removeOwnedTemp(grant, temp, original)
      }
    }
  } catch {
    throw new Error(
      published
        ? 'GLB publication occurred; verify the output before retrying.'
        : 'Could not write a new GLB in the granted work folder.'
    )
  }
}

export {openWorkFolder, readGlb, writeGlb}
