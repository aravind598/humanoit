// Synthetic bytes only. No Epic file or value is used here.
import {fingerprint} from '../../src/state/source.js'
import {directory} from '../../src/dna/format.js'
import {
  heightAbove,
  isFace,
  isFaceLayout,
  lower,
  surfaceLayout,
  verifyBehaviour
} from '../../src/dna/unreal59-face.ts'
import {isBodyLayout, layerOf, loadedFace, poseNote} from '../../src/dna/unreal59-layout.ts'
import {guardExport, isBodySolvers, notePose, solverPrint, useTemplatePose} from '../../src/dna/unreal59.ts'

/** @type {(ok: boolean, message: string) => void} */
const check = (ok, message) => {
  if (!ok) {
    throw new Error(message)
  }
}

/** @type {(run: () => unknown, expected: string) => boolean} */
const refuses = (run, expected) => {
  try {
    run()
  } catch (error) {
    return String(error).includes(expected)
  }
  return false
}

/** @type {(values: readonly number[]) => Uint8Array} */
const words = values => {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  for (const [at, value] of values.entries()) {
    view.setUint32(at * 4, value)
  }
  return bytes
}

/** @type {(parts: readonly unknown[]) => Uint8Array} */
const join = parts =>
  Uint8Array.from(parts.flatMap(part => (part instanceof Uint8Array ? Array.from(part) : [])))

/** @type {(value: string) => Uint8Array} */
const text = value => new globalThis.TextEncoder().encode(value)

const empty = new Uint8Array(20)
const flags = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0)

/** @type {(minor: number, extra: Readonly<Record<string, unknown>>) => Uint8Array} */
const container = (minor, extra) => {
  const sections = {bhvr: words([3]), defn: words([2]), desc: words([1]), geom: words([4]), ...extra}
  const count = Object.keys(sections).length
  const table = []
  let offset = 11 + 16 * count
  const payloads = []
  for (const key of Object.keys(sections)) {
    const bytes = join([Reflect.get(sections, key)])
    payloads.push(bytes)
    const revision = key === 'mlbe' || key === 'dsce' ? 0x1_00_00 : 0x1_00_01
    table.push(text(key), words([revision, offset, bytes.length]))
    offset += bytes.length
  }
  const header = join([text('DNA'), Uint8Array.of(0, 2, 0, minor), words([count])])
  return join([header, ...table, ...payloads])
}

// The eleven layers of a 5.9 body, and nothing else.
const nine = {jbmd: empty, mlbh: empty, rbfb: words([7]), rbfe: empty, twsw: empty}
const added = {dsce: flags, mlbe: empty}
check(directory(container(5, {})).version === '2.5', 'A 2.5 file must open.')
const body = directory(container(8, {...nine, ...added}))
check(body.version === '2.8' && isBodyLayout(body.layers), 'The checked 2.8 layout must open.')
const others = [
  {},
  nine,
  {...nine, mlbe: empty},
  {...nine, ...added, mlbe: empty.map(() => 1)},
  {...nine, ...added, more: empty},
  {...added, jbmd: empty, mlbh: empty, rbfb: empty, rbfe: empty, twsx: empty}
]
for (const extra of others) {
  check(
    refuses(() => directory(container(8, extra)), 'Unrecognised 2.8 layout'),
    'Another 2.8 layout must be refused.'
  )
}
const revised = new Map([...body.layers, ['mlbe', {revision: 0x1_00_01, payload: empty}]])
check(!isBodyLayout(revised), 'Another revision must be refused.')
check(
  refuses(() => directory(container(7, {...nine, ...added})), 'Received 2.7'),
  'Another version must be refused.'
)

// The rig's weight table is private, so the test clears the first four bytes instead.
/** @typedef {(row: number, column: number, at: number) => void} Clear */
/** @type {(bytes: unknown, clear: Clear) => void} */
const clearFirst = (_bytes, clear) => {
  clear(0, 0, 0)
}
const groups = async () => {
  const visit = await Promise.resolve(clearFirst)
  return visit
}
const template = words([9])
const assembly = async () => {
  const table = await Promise.resolve({rbfb: template})
  return table
}

/** @type {(change: Readonly<Record<string, unknown>>) => ReturnType<typeof directory>} */
const variant = change => directory(container(8, {...nine, ...added, bhvr: words([1, 2]), ...change}))

/** @type {(layers: unknown) => unknown} */
const poseOf = layers => layerOf(layers, 'rbfb')?.payload

/** @type {(pin: string, change: Readonly<Record<string, unknown>>) => Promise<void>} */
const checkRefused = async (pin, change) => {
  const changed = variant(change)
  const recognised = await isBodySolvers(changed.layers, pin, groups)
  check(!recognised, 'A changed solver byte must be refused.')
  const before = poseOf(changed.layers)
  await useTemplatePose(changed, assembly, pin, groups)
  check(poseOf(changed.layers) === before, 'A refused file keeps its own pose data.')
}

const checkSolvers = async () => {
  const pin = await solverPrint(variant({}).layers, groups)
  const reweighted = await isBodySolvers(variant({bhvr: words([5, 2])}).layers, pin, groups)
  check(reweighted, 'Weights may differ.')
  await checkRefused(pin, {bhvr: words([1, 3])})
  await checkRefused(pin, {rbfb: words([8])})
  const older = variant({})
  const own = poseOf(older.layers)
  await useTemplatePose({version: '2.5', layers: older.layers}, assembly, pin, groups)
  check(poseOf(older.layers) === own, 'Only a 2.8 file has its pose data replaced.')
  const matching = variant({})
  await useTemplatePose(matching, assembly, pin, groups)
  check(poseOf(matching.layers) === template, 'A 5.9 body takes the template pose data.')
  const missing = async () => {
    await Promise.resolve()
    throw new Error('unavailable')
  }
  const kept = variant({})
  const own5 = poseOf(kept.layers)
  await useTemplatePose(kept, missing, pin, groups)
  check(poseOf(kept.layers) === own5, 'Without the template the file keeps its pose data.')
  const said = {}
  await notePose(said, kept.layers, pin, groups)
  check(poseNote({info: said}) !== null, 'A kept pose is said on load.')
  const quiet = {}
  await notePose(quiet, variant({rbfb: words([8])}).layers, pin, groups)
  check(poseNote({info: quiet}) === null, 'An exact import keeps the usual message.')
  const posePin = await fingerprint(words([7]))
  const written = {rbfb: words([7])}
  await guardExport(written, {rbfb: template}, written, posePin)
  check(written.rbfb === template, 'An export never writes 5.9 pose data.')
  const other = words([6])
  const untouched = {rbfb: other}
  await guardExport(untouched, {rbfb: template}, untouched, posePin)
  check(untouched.rbfb === other, 'An export keeps any other pose data.')
  const fresh = {rbfb: words([7])}
  const kept7 = fresh.rbfb
  await guardExport(fresh, {rbfb: template}, null, posePin)
  check(fresh.rbfb === kept7, 'Without kept layers the export is left alone.')
}
// Two layout entries, one triangle, then per-vertex weights and an empty tail.
/** @type {(weights: readonly (readonly number[])[]) => Uint8Array} */
const topology = weights => {
  const tables = [2, 0, 1, 2, 0, 1, 2, 0, 1, 1, 3, 0, 1, 0]
  const skin = weights.map(list => [
    ...words([list.length, ...list]),
    ...words([list.length]),
    ...new Uint8Array(list.length * 2)
  ])
  return Uint8Array.from([...words(tables), 0, 8, ...words([weights.length]), ...skin.flat(), ...words([0])])
}

/** @type {(change: object) => Map<string, unknown>} */
const head = change => {
  const parts = ['desc', 'defn', 'bhvr', 'geom', 'mlbh', 'rbfb', 'rbfe', 'jbmd', 'twsw']
  /** @type {[string, object][]} */
  const layers = parts.map((key, at) => {
    const payload = key === 'bhvr' ? new Uint8Array(4_080_568) : words([at])
    return [key, {revision: at < 4 ? 0x1_00_01 : 0x1_00_00, payload}]
  })
  return new Map([...layers, ...Object.entries(change)])
}

const checkShapes = () => {
  const one = topology([[1], [2]])
  const layout = String(surfaceLayout(one))
  check(layout === String(surfaceLayout(topology([[1, 2, 3], [4]]))), 'Weights must not change a layout.')
  const moved = one.slice()
  moved[moved.indexOf(3)] = 4
  check(layout !== String(surfaceLayout(moved)), 'A changed face must change the layout.')
  // A head is lowered by its mean height over the template.
  const raised = Float32Array.of(0, 22, 0, 1, 34, 1)
  const height = heightAbove(raised, Float32Array.of(0, 10, 0, 1, 20, 1))
  lower(raised, height)
  check(height === 13 && String(raised) === '0,9,0,1,21,1', 'A head must come down to the template.')
  check(loadedFace({}, {info: {}, name: 'A'}) === null, 'A 2.5 face keeps the usual message.')
  check(loadedFace({}, {info: {unreal59: true}, name: 'A'}) !== null, 'A 5.9 face says whose rig it uses.')
  check(isFaceLayout(head({})), 'The checked head layout is recognised.')
  for (const change of [
    {extra: {revision: 0x1_00_00, payload: words([0])}},
    {twsw: {revision: 0x1_00_01, payload: words([8])}},
    {bhvr: {revision: 0x1_00_01, payload: words([2])}}
  ]) {
    check(!isFaceLayout(head(change)), 'Another head layout is refused.')
  }
}

const checkHead = async () => {
  checkShapes()
  // All 870 joint rotations, as floats after two other vectors.
  const definition = new Uint8Array(3 * (4 + 870 * 4))
  const turned = head({defn: {revision: 0x1_00_01, payload: definition}})
  const rotationPin = await fingerprint(new Uint8Array(definition.length / 2))
  check(await isFace(turned, rotationPin), 'The rotation pin is recognised.')
  definition[0] = 66
  check(!(await isFace(turned, rotationPin)), 'Other rotations are not.')
  const spans = await Promise.all(
    ['mlbh', 'rbfb', 'rbfe', 'jbmd', 'twsw'].map(async key => {
      const bytes = layerOf(head({}), key)?.payload ?? words([])
      const print = await fingerprint(bytes)
      return [bytes.length, print]
    })
  )
  const solverPin = await fingerprint(new globalThis.TextEncoder().encode(JSON.stringify(spans)))
  await verifyBehaviour(head({}), solverPin)
  try {
    await verifyBehaviour(head({rbfe: {revision: 0x1_00_00, payload: words([1])}}), solverPin)
  } catch {
    return
  }
  check(false, 'A changed face solver is refused.')
}

checkSolvers()
  .then(checkHead)
  .catch((/** @type {unknown} */ error) => {
    globalThis.console.error(error)
    globalThis.process.exitCode = 1
  })
