/*
 * Unreal Engine 5.9 MetaHuman body DNA (2.8), accepted only in the layout
 * checked in #406. This module holds hashes and layer framing only, never Epic
 * data. The upstream readers stay unchanged for other files: they ask here first.
 */
import {fingerprint} from '../state/source.js'
import {isBodyLayout, layerOf} from './unreal59-layout.ts'

type Clear = (row: number, column: number, at: number) => void
type Groups = () => Promise<(bytes: unknown, clear: Clear) => void>

// SHA-256 pin, matched by six stock characters.
const BODY_SOLVERS = '3e2f72abc561eff96fcbf77480cedca532344a64a58dfcfb999686fbae918d80'
// The pose layer of a 5.9 body, the same in all six.
const BODY_POSE = 'a07a750ee603143d93151e2d45b59a2799223cd444b9bfb84e7c234f55ecc714'

const payload = (layers: unknown, key: string): Uint8Array => {
  const found = layerOf(layers, key)
  if (found === null) {
    throw new Error(`Body DNA · Missing ${key} layer.`)
  }
  return found.payload
}

const bytesOf = (value: unknown): Uint8Array => {
  if (!(value instanceof Uint8Array)) {
    throw new TypeError('Body DNA · Invalid layer data.')
  }
  return value
}

const span = async (value: unknown): Promise<[number, string]> => {
  const data = bytesOf(value)
  const print = await fingerprint(data)
  return [data.length, print]
}

// Loaded on demand: it reads the local rig tables.
const rigGroups: Groups = async () => {
  const {visitGroups} = await import('./rig.js')
  return (bytes: unknown, clear: Clear) => {
    visitGroups(bytesOf(bytes), clear)
  }
}

/*
 * One hash over the solver layers. Body skin weights in the behaviour table
 * differ per character, so they are cleared first. Everything else matched all six.
 */
const solverPrint = async (layers: unknown, groups: Groups = rigGroups): Promise<string> => {
  const visit = await groups()
  const behaviour = Uint8Array.from(payload(layers, 'bhvr'))
  visit(behaviour, (_row, _column, at) => {
    behaviour.fill(0, at, at + 4)
  })
  const rest = ['mlbh', 'rbfb', 'rbfe', 'twsw', 'jbmd'].map(key => payload(layers, key))
  const spans = await Promise.all(
    [behaviour, ...rest].map(async (part: unknown) => {
      const item = await span(part)
      return item
    })
  )
  const print = await fingerprint(new globalThis.TextEncoder().encode(JSON.stringify(spans)))
  return print
}

/** `pin` and `groups` are replaced only by tests, which hold no Epic data. */
const isBodySolvers = async (
  layers: unknown,
  pin: string = BODY_SOLVERS,
  groups: Groups = rigGroups
): Promise<boolean> => {
  if (!isBodyLayout(layers)) {
    return false
  }
  const print = await solverPrint(layers, groups)
  return print === pin
}

/*
 * The upstream body import accepts only the template's pose data, which 5.9
 * changed by under 0.04 degrees. Put the template's in before the importer reads
 * the file. The template comes from the assembly archive, which the web build
 * does not include: there the file keeps its own pose data.
 */
const useTemplatePose = async (
  file: Readonly<{version: unknown; layers: unknown}>,
  template: () => Promise<unknown>,
  pin: string = BODY_SOLVERS,
  groups: Groups = rigGroups
): Promise<void> => {
  if (file.version !== '2.8' || !(await isBodySolvers(file.layers, pin, groups))) {
    return
  }
  const pose = layerOf(file.layers, 'rbfb')
  const table = await template().catch(() => null)
  if (pose === null || typeof table !== 'object' || table === null || !('rbfb' in table)) {
    return
  }
  pose.payload = bytesOf(table.rbfb)
}

/*
 * The last guard before an export: 5.9 pose data is never written into a 2.5
 * file, whichever build read it in.
 */
const guardExport = async (
  layers: unknown,
  table: unknown,
  native: unknown,
  pin: string = BODY_POSE
): Promise<void> => {
  // Without layers kept from an import, the export already holds the template's.
  if (
    native === null ||
    native === undefined ||
    typeof layers !== 'object' ||
    layers === null ||
    !('rbfb' in layers)
  ) {
    return
  }
  const print = await fingerprint(bytesOf(layers.rbfb))
  if (print === pin && typeof table === 'object' && table !== null && 'rbfb' in table) {
    Reflect.set(layers, 'rbfb', bytesOf(table.rbfb))
  }
}

/*
 * A body still recognised after useTemplatePose kept its own pose data, because
 * a replaced file no longer matches the pin. Mark it so the editor says so.
 */
const notePose = async (
  info: unknown,
  layers: unknown,
  pin: string = BODY_SOLVERS,
  groups: Groups = rigGroups
): Promise<void> => {
  if (typeof info === 'object' && info !== null && (await isBodySolvers(layers, pin, groups))) {
    Reflect.set(info, 'approximatePose', true)
  }
}

export {bytesOf, guardExport, isBodySolvers, notePose, solverPrint, span, useTemplatePose}
