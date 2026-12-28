// Unreal's own file is private, so this runs only where a developer points at one.
import {rig} from '../../scripts/qa/shape.mjs'
import {resolveAsset} from '../../services/epic-paths.mjs'
import {calculate, project} from '../../src/app/models.js'
import {assembly} from '../../src/dna/archive.js'
import {exportFaceDNA, importFaceDNA, readArchive} from '../../src/dna/face.js'
import {directory, equalBytes} from '../../src/dna/format.js'
import {needsFaceRecord} from '../../src/dna/import-layout.js'
import {exportBodyDNA, importBodyDNA} from '../../src/dna/index.js'
import {layerOf} from '../../src/dna/unreal59-layout.ts'
import {guardExport} from '../../src/dna/unreal59.ts'

const unreal = globalThis.process.env['HUMANOIT_UNREAL59_BODY'] ?? ''
const {test} = globalThis.process.getBuiltinModule('node:test')

/** @type {(ok: boolean, message: string) => void} */
const check = (ok, message) => {
  if (!ok) {
    throw new Error(message)
  }
}

/** @type {(bytes: unknown) => {version: unknown, rbfb: unknown}} */
const read = bytes => {
  /** @type {unknown} */
  const file = directory(bytes)
  if (typeof file !== 'object' || file === null || !('version' in file) || !('layers' in file)) {
    throw new Error('Not a DNA file.')
  }
  return {version: file.version, rbfb: layerOf(file.layers, 'rbfb')?.payload}
}

const run = async () => {
  const {readFile} = globalThis.process.getBuiltinModule('node:fs/promises')
  const source = new Uint8Array(await readFile(unreal))
  const raw = read(source)
  check(raw.version === '2.8', 'The source is a 5.9 body.')
  /** @type {unknown} */
  const table = await assembly()
  if (typeof table !== 'object' || table === null || !('rbfb' in table)) {
    throw new Error('Character files are missing.')
  }
  // The file's own pose data against the real pin.
  const written = {rbfb: raw.rbfb}
  await guardExport(written, table, written)
  check(equalBytes(written.rbfb, table.rbfb), "The real pin recognises the file's pose data.")
  /** @type {unknown} */
  const body = await rig()
  /** @type {unknown} */
  const imported = await importBodyDNA(body, source)
  /** @type {unknown} */
  const model = calculate(Object.assign({}, body, imported), project('asian'))
  /** @type {unknown} */
  const bytes = await exportBodyDNA(body, model, {variant: 'body'})
  const exported = read(bytes)
  check(exported.version === '2.5', 'The export is DNA 2.5.')
  check(equalBytes(exported.rbfb, table.rbfb), "The export holds the template's pose data.")
  await importBodyDNA(body, bytes)
}

test('an Unreal 5.9 body imports, exports as 2.5 and re-imports', {skip: unreal === ''}, run).catch(String)

const unrealHead = globalThis.process.env['HUMANOIT_UNREAL59_HEAD'] ?? ''

const runHead = async () => {
  const {readFile} = globalThis.process.getBuiltinModule('node:fs/promises')
  /** @type {unknown} */
  const body = await rig()
  const options = {headOptions: {bytes: await readFile(resolveAsset('public/head/model-v1.bin'))}}
  const source = new Uint8Array(await readFile(unrealHead))
  // Saving a project must not ask for the old face rotation record.
  check(!(await needsFaceRecord(source)), 'A 5.9 head needs no rotation record.')
  /** @type {unknown} */
  const doc = await Reflect.apply(importFaceDNA, null, [body, source, options])
  if (typeof doc !== 'object' || doc === null || !('head' in doc)) {
    throw new Error('No head was imported.')
  }
  /** @type {unknown} */
  const bytes = await exportFaceDNA(body, {head: Object.assign({}, doc.head)})
  const exported = read(bytes)
  check(exported.version === '2.5', 'The export is DNA 2.5.')
  /** @type {unknown} */
  const template = await readArchive()
  if (typeof template !== 'object' || template === null || !('rbfb' in template)) {
    throw new Error('Character files are missing.')
  }
  check(equalBytes(exported.rbfb, template.rbfb), "The export holds the template's pose data.")
  await importFaceDNA(body, bytes)
}

test(
  'an Unreal 5.9 head imports, exports from the template and re-imports',
  {skip: unrealHead === ''},
  runHead
).catch(String)
