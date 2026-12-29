import {authorizeRead, completeRead, matchesRead, validRootPath} from '../../mcp/parts-addon/read-contract.ts'
import {budget} from '../../scripts/fit/part-budget.ts'

/** @type {(passed: boolean, label: string) => void} */
const verify = (passed, label) => {
  if (!passed) {
    throw new Error(label)
  }
}

// Pure lexical checks deliberately make no filesystem calls even for UNC paths.
for (const name of [
  String.raw`\\server\share`,
  '//server/share',
  String.raw`\\?\C:\directory`,
  String.raw`\\.\C:\directory`,
  String.raw`\relative-to-drive`,
  'C:relative',
  'C:/directory:stream',
  '/relative-to-drive',
  'relative'
]) {
  verify(!validRootPath(name, true), 'reject Windows UNC/device/non-absolute roots')
}
verify(validRootPath('C:/directory', true), 'local drive path')
verify(validRootPath(String.raw`C:\directory`, true), 'native Windows drive path')
verify(validRootPath('/tmp/directory', false), 'POSIX absolute path')
verify(!validRootPath('//server/share', false), 'POSIX double slash')
verify(!validRootPath('relative', false), 'POSIX relative path')

const folder = {canonical: 'granted-folder', device: 10n, directory: true, inode: 20n}
const file = {
  bytes: 128n,
  changedNs: 30n,
  device: 10n,
  inode: 40n,
  links: 1n,
  modifiedNs: 50n,
  regular: true
}
const observed = {file, folder, name: 'source.glb', pathMatches: true}
const grant = {folder, name: observed.name}
const initialPermit = authorizeRead(grant, observed, file)
if (initialPermit === undefined) {
  throw new Error('unchanged valid file refused')
}
const permit = initialPermit
verify(permit.size === Number(file.bytes), 'exact byte budget')
verify(completeRead(permit, observed, file, permit.size, true), 'unchanged valid read')

for (const name of ['../sibling.glb', 'sub/source.glb', 'C:\\source.glb', 'source:stream.glb', 'NUL.glb']) {
  verify(authorizeRead({...grant, name}, {...observed, name}, file) === undefined, 'invalid basename')
}
const roots = [
  {...folder, canonical: 'other-folder'},
  {...folder, device: 11n},
  {...folder, directory: false},
  {...folder, inode: 21n},
  {...folder, inode: 0n}
]
/** @param {Readonly<import('../../mcp/parts-addon/read-contract.ts').FileObservation>} replacement */
function wrongSource(replacement) {
  verify(authorizeRead(grant, replacement, file) === undefined, 'wrong source before read')
  verify(!matchesRead(permit, replacement, file), 'wrong source after open')
  verify(!completeRead(permit, replacement, file, permit.size, true), 'wrong source after read')
}
for (const changed of roots) {
  wrongSource({...observed, folder: changed})
}
wrongSource({...observed, pathMatches: false})
wrongSource({...observed, name: 'sibling.glb'})

for (const changed of [
  {...file, bytes: 129n},
  {...file, changedNs: 31n},
  {...file, device: 11n},
  {...file, inode: 41n},
  {...file, links: 2n},
  {...file, modifiedNs: 51n},
  {...file, regular: false},
  {...file, inode: 0n}
]) {
  const replacement = {...observed, file: changed}
  verify(authorizeRead(grant, observed, changed) === undefined, 'changed handle before read')
  verify(authorizeRead(grant, replacement, file) === undefined, 'changed path before read')
  verify(!completeRead(permit, observed, changed, permit.size, true), 'changed handle after read')
  verify(!completeRead(permit, replacement, file, permit.size, true), 'changed path after read')
}
for (const bytes of [0n, 19n, BigInt(budget.bytes) + 1n]) {
  const changed = {...file, bytes}
  verify(authorizeRead(grant, {...observed, file: changed}, changed) === undefined, 'outside byte budget')
}
const limit = {...file, bytes: BigInt(budget.bytes)}
verify(authorizeRead(grant, {...observed, file: limit}, limit)?.size === budget.bytes, 'maximum budget')
for (const count of [permit.size - 1, permit.size + 1, Number.NaN, Number.POSITIVE_INFINITY]) {
  verify(!completeRead(permit, observed, file, count, true), 'incorrect read size')
}
verify(!completeRead(permit, observed, file, permit.size, false), 'growth not yet at end')
const mutableFile = {...file}
const isolatedPermit = authorizeRead(grant, {...observed, file: mutableFile}, mutableFile)
if (isolatedPermit === undefined) {
  throw new Error('mutable synthetic stamp refused')
}
mutableFile.inode += 1n
verify(
  !completeRead(isolatedPermit, {...observed, file: mutableFile}, mutableFile, isolatedPermit.size, true),
  'immutable permit'
)
