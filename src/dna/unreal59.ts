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
 * the file, so that a later DNA export holds nothing a 2.5 reader rejects. The
 * template comes from the assembly archive. The web build does not include it
 * and can only rebuild an approximation, so it refuses these files.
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
  const table = await template().catch((error: unknown) => {
    const message =
      'Body DNA · Unreal 5.9 bodies need character files that this browser build does not include.'
    throw new Error(message, {cause: error})
  })
  if (pose === null || typeof table !== 'object' || table === null || !('rbfb' in table)) {
    return
  }
  pose.payload = bytesOf(table.rbfb)
}

export {isBodySolvers, solverPrint, useTemplatePose}
