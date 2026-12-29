import {budget} from '../../scripts/fit/part-budget.ts'
import {validAsset} from '../../src/platform/project-file.js'

interface FolderStamp {
  readonly canonical: string
  readonly device: bigint
  readonly directory: boolean
  readonly inode: bigint
}

interface FileStamp {
  readonly bytes: bigint
  readonly changedNs: bigint
  readonly device: bigint
  readonly inode: bigint
  readonly links: bigint
  readonly modifiedNs: bigint
  readonly regular: boolean
}

// These observations must come from the trusted filesystem boundary, never tool input.
interface FileObservation extends SourceGrant {
  readonly file: FileStamp
  readonly pathMatches: boolean
}

interface SourceGrant {
  readonly folder: FolderStamp
  readonly name: string
}

interface ReadPermit extends SourceGrant {
  readonly file: FileStamp
  readonly size: number
}

const minimumGlbBytes = 20n
const maximumGlbBytes = BigInt(budget.bytes)
const singleLink = 1n

function sameFolder(expected: FolderStamp, current: FolderStamp): boolean {
  return (
    expected.directory &&
    expected.inode > 0n &&
    current.directory &&
    expected.canonical === current.canonical &&
    expected.device === current.device &&
    expected.inode === current.inode
  )
}

function sameFile(expected: FileStamp, current: FileStamp): boolean {
  return (
    expected.regular &&
    expected.inode > 0n &&
    current.regular &&
    expected.links === singleLink &&
    current.links === singleLink &&
    expected.bytes === current.bytes &&
    expected.device === current.device &&
    expected.inode === current.inode &&
    expected.modifiedNs === current.modifiedNs &&
    expected.changedNs === current.changedNs
  )
}

// Reject network/device and drive-relative syntax before any filesystem call.
// A launcher must independently choose a genuinely local, owner-controlled root.
function validRootPath(folder: string, windows: boolean): boolean {
  return windows
    ? /^[a-z]:[/\\]/iu.test(folder) && !folder.slice(2).includes(':')
    : folder.startsWith('/') && !folder.startsWith('//')
}

function validSourceName(name: string): boolean {
  return validAsset(name) === true && name.endsWith('.glb')
}

// A permit fixes the byte budget before reading; a changed path or handle is not a valid source.
function authorizeRead(
  grant: SourceGrant,
  observed: FileObservation,
  opened: FileStamp
): ReadPermit | undefined {
  const {file, name} = observed
  if (
    !validSourceName(grant.name) ||
    name !== grant.name ||
    !observed.pathMatches ||
    !sameFolder(grant.folder, observed.folder) ||
    !sameFile(file, opened) ||
    file.bytes < minimumGlbBytes ||
    file.bytes > maximumGlbBytes
  ) {
    return undefined
  }
  return Object.freeze({
    file: Object.freeze({...file}),
    folder: Object.freeze({...grant.folder}),
    name,
    size: Number(file.bytes)
  })
}

function matchesRead(permit: ReadPermit, observed: FileObservation, opened: FileStamp): boolean {
  return (
    observed.name === permit.name &&
    observed.pathMatches &&
    sameFolder(permit.folder, observed.folder) &&
    sameFile(permit.file, observed.file) &&
    sameFile(permit.file, opened)
  )
}

// The reader may report data only after checking the same target and reaching the observed end.
function completeRead(
  permit: ReadPermit,
  observed: FileObservation,
  opened: FileStamp,
  actualBytes: number,
  reachedEnd: boolean
): boolean {
  return (
    reachedEnd &&
    Number.isSafeInteger(actualBytes) &&
    actualBytes === permit.size &&
    matchesRead(permit, observed, opened)
  )
}

export {authorizeRead, completeRead, matchesRead, sameFile, sameFolder, validRootPath, validSourceName}
export type {FileObservation, FileStamp, FolderStamp}
