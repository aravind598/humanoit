/*
 * Unreal Engine 5.9 MetaHuman head DNA (2.5), accepted only in the layout checked
 * in #406. Hashes and framing only, never Epic data. Both builds read it alike.
 */
import {Euler, Quaternion, Vector3} from 'three'
import {fingerprint} from '../state/source.js'
import {Reader, descriptor} from './format.js'
import {displayName, hash} from './state.js'
import {layerOf} from './unreal59-layout.ts'
import {bytesOf, span} from './unreal59.ts'

interface Head {
  neutral: (settings: Readonly<object>) => {head: Float32Array}
  registerNeutral: (id: string, snapshot: unknown) => string
}
interface Editor {
  engine: unknown
  head: unknown
  enableHead: (options: unknown) => Promise<unknown>
}
interface Mesh {
  name: string
  lod: number
  positions: Float32Array
  normals: Float32Array
}
interface Skeleton {
  joints: Float32Array
  translations: Float32Array
  rotation: Float32Array
}
interface FaceRequest {
  bytes: unknown
  layers: unknown
  headOptions: unknown
  inspect: boolean
}

const HEAD_VERTICES = 24049
const JOINTS = 870
const MESHES = 50
// Three big-endian float vectors of all joints, each with a 32-bit count.
const VECTOR_BYTES = 3 * (4 + JOINTS * 4)

// The nine layers of a head, the first four at revision 1.1 and the rest at 1.0.
const LAYERS = ['desc', 'defn', 'bhvr', 'geom', 'mlbh', 'rbfb', 'rbfe', 'jbmd', 'twsw']
// The behaviour table is never read or exported, so only its length is pinned.
const BEHAVIOUR_LENGTH = 4_080_568

// SHA-256 pins, from the one head checked.
const FACE_DEFINITION = '47834cf1a5020e24d517225243a82e59b8e1eab208dcfef41800b1374104b7af'
const FACE_ROTATION = '5ee98ea95ec62c9d971e2805b67f2eb6e6b62bfe6df26331851dd6a48aa9170a'
const FACE_SOLVERS = '6e138306c262b52e3cdf528fa93d6a35bc06a933115048ff1959e0c0809b7999'
const FACE_SURFACE = '3bd32f97fa14a586100eb5f91b6014d99aa6213e69120b18ef53fbfc2b8ff37d'

const requireFace: (ok: boolean, message: string) => asserts ok = (ok, message) => {
  if (!ok) {
    throw new Error(`Face DNA · ${message}`)
  }
}

const payload = (layers: unknown, key: string): Uint8Array => {
  const found = layerOf(layers, key)
  requireFace(found !== null, `Missing ${key} layer.`)
  return found.payload
}

const digest = async (value: unknown): Promise<string> => {
  const print = await fingerprint(new globalThis.TextEncoder().encode(JSON.stringify(value)))
  return print
}

const floatsOf = (value: unknown): Float32Array => {
  if (!(value instanceof Float32Array)) {
    throw new TypeError('Face DNA · Invalid vertex data.')
  }
  return value
}

// A mesh record after its normals, without the skin weights that 5.9 changed.
const surfaceLayout = (value: unknown): Uint8Array => {
  const topology = bytesOf(value)
  const view = new DataView(topology.buffer, topology.byteOffset, topology.byteLength)
  let at = 0
  // A damaged count moves past the end, where DataView throws.
  const count = (): number => {
    const value = view.getUint32(at)
    at += 4
    return value
  }
  for (let table = 0; table < 3; table += 1) {
    const size = count()
    at += size * 4
  }
  for (let faces = count(); faces > 0; faces -= 1) {
    const corners = count()
    at += corners * 4
  }
  const skinStart = at
  at += 2
  for (let vertices = count(); vertices > 0; vertices -= 1) {
    const weights = count()
    at += weights * 4
    const joints = count()
    at += joints * 2
  }
  const head = topology.subarray(0, skinStart)
  const tail = topology.subarray(at)
  const joined = new Uint8Array(head.length + tail.length)
  joined.set(head)
  joined.set(tail, head.length)
  return joined
}

// A 5.9 head sits at its own body’s height. Without this the neck stretches.
const heightAbove = (value: unknown, base: unknown): number => {
  const head = floatsOf(value)
  const template = floatsOf(base)
  let sum = 0
  for (let at = 1; at < head.length; at += 3) {
    sum += (head[at] ?? 0) - (template[at] ?? 0)
  }
  return (sum * 3) / head.length
}

/** Move flat XYZ positions down, in place, in DNA units. */
const lower = (value: unknown, height: number): void => {
  const positions = floatsOf(value)
  positions.set(positions.map((value, at) => (at % 3 === 1 ? value - height : value)))
}

// A 5.9 head turns a few joints. Rounded to 0.1°, as exports differ beyond that.
// `pin` is replaced only by tests, which hold no Epic data.
const isFace = async (layers: unknown, pin: string = FACE_ROTATION): Promise<boolean> => {
  const definition = layerOf(layers, 'defn')?.payload
  if (definition === undefined || definition.length < VECTOR_BYTES) {
    return false
  }
  const block = definition.slice(-VECTOR_BYTES)
  const view = new DataView(block.buffer)
  const tenths = new Int16Array(VECTOR_BYTES / 4)
  for (let at = 0; at < tenths.length; at += 1) {
    tenths[at] = Math.round(view.getFloat32(at * 4) * 10)
  }
  const print = await fingerprint(new Uint8Array(tenths.buffer))
  return print === pin
}

/** Whether the layers are exactly those of the checked 5.9 head. */
const isFaceLayout = (layers: unknown): boolean => {
  if (!(layers instanceof Map) || layers.size !== LAYERS.length) {
    return false
  }
  const known = LAYERS.every((key, at) => layerOf(layers, key)?.revision === (at < 4 ? 0x1_00_01 : 0x1_00_00))
  return known && layerOf(layers, 'bhvr')?.payload.length === BEHAVIOUR_LENGTH
}

const verifyBehaviour = async (layers: unknown, pin: string = FACE_SOLVERS): Promise<void> => {
  const parts = ['mlbh', 'rbfb', 'rbfe', 'jbmd', 'twsw'].map(key => payload(layers, key))
  const print = await digest(
    await Promise.all(
      parts.map(async (part: unknown) => {
        const item = await span(part)
        return item
      })
    )
  )
  requireFace(print === pin, 'This file needs a different MetaHuman face behavior model.')
}

/** The head's neutral joints in model space, composed down the hierarchy. */
const readSkeleton = async (value: unknown): Promise<Skeleton & {names: string[]}> => {
  const definition = bytesOf(value)
  const prefix = definition.subarray(0, -6 * (4 + JOINTS * 4))
  const print = await fingerprint(prefix)
  requireFace(print === FACE_DEFINITION, 'Unknown face definition.')
  const hierarchy = new Reader(prefix.subarray(-4 - 2 * JOINTS))
  hierarchy.expect(JOINTS, 'face parent')
  const parents = Array.from({length: JOINTS}, () => hierarchy.u16())
  const tail = new Reader(definition.subarray(prefix.length))
  const translations = tail.xyz(JOINTS, 1000)
  const rotation = tail.xyz(JOINTS, 720)
  const joints = new Float32Array(translations.length)
  const rotations: Quaternion[] = []
  const degree = Math.PI / 180
  for (let joint = 0; joint < JOINTS; joint += 1) {
    const at = joint * 3
    const local = new Quaternion().setFromEuler(
      new Euler(
        (rotation[at] ?? 0) * degree,
        (rotation[at + 1] ?? 0) * degree,
        (rotation[at + 2] ?? 0) * degree,
        'ZYX'
      )
    )
    const position = new Vector3().fromArray(translations, at)
    const above = parents[joint] ?? 0
    const parent = rotations.at(above)
    if (joint > 0 && parent !== undefined) {
      local.premultiply(parent).normalize()
      position.applyQuaternion(parent).add(new Vector3().fromArray(joints, above * 3))
    }
    rotations.push(local)
    position.toArray(joints, at)
  }
  const names = new globalThis.TextDecoder().decode(prefix).match(/\w+_lod\d_mesh/gu) ?? []
  return {joints, translations, rotation, names: [...names]}
}

/** The 50 head meshes, matched against the template's vertex layout and UVs. */
const readMeshes = async (geometry: unknown, names: readonly string[]): Promise<Mesh[]> => {
  const records = new Reader(bytesOf(geometry))
  records.expect(MESHES, 'facial mesh')
  requireFace(names.length === MESHES, 'Invalid face mesh names.')
  const checks: Promise<unknown>[] = []
  const meshes = names.map(name => {
    const size = records.u32()
    const record = bytesOf(records.take(size))
    const mesh = new Reader(record)
    const count = new Reader(record).u32()
    const positions = mesh.xyz(count, 1000)
    const coordinates = new Reader(record.subarray(mesh.p)).u32()
    const uv = bytesOf(mesh.take(8 + 8 * coordinates))
    const normals = mesh.xyz(count, 1.001)
    for (let at = 0; at < normals.length; at += 3) {
      const length = Math.hypot(normals[at] ?? 0, normals[at + 1] ?? 0, normals[at + 2] ?? 0)
      requireFace(Math.abs(length - 1) < 0.005, `The ${name} normal table is invalid.`)
    }
    const layout = surfaceLayout(mesh.take(size - mesh.p))
    checks.push(Promise.all([Promise.resolve(count), span(uv), span(layout)]))
    return {name, lod: Number(/_lod(?<lod>\d)/u.exec(name)?.groups?.['lod']), positions, normals}
  })
  records.done()
  const print = await digest(await Promise.all(checks))
  requireFace(print === FACE_SURFACE, 'Incompatible face surface.')
  return meshes
}

const isEditor = (value: unknown): value is Editor =>
  typeof value === 'object' && value !== null && 'engine' in value && 'enableHead' in value

const isHead = (value: unknown): value is Head =>
  typeof value === 'object' && value !== null && 'neutral' in value && 'registerNeutral' in value

const headOf = async (editor: unknown, options: unknown): Promise<Head> => {
  const message = 'Open the MetaHuman head editor to use face DNA.'
  requireFace(isEditor(editor) && editor.engine === 'epic', message)
  if (!isHead(editor.head)) {
    await editor.enableHead(options)
  }
  requireFace(isHead(editor.head), 'Missing face calibration model.')
  return editor.head
}

const register = async (rig: Readonly<Head>, snapshot: unknown, bytes: unknown): Promise<string> => {
  const print: unknown = await hash(bytes)
  requireFace(typeof print === 'string', 'Open Humanoit on localhost or HTTPS to register an imported face.')
  // Loaded on demand: it reads the local head tables.
  const {migrateFaceParts} = await import('../head/eye-migration.js')
  const fitted: unknown = await migrateFaceParts(rig, snapshot)
  return rig.registerNeutral(`dna:${print}`, fitted)
}

// The name the file stores, else the file's own name.
const identify = (file: unknown, stored: unknown): {name: string; database: unknown} => {
  let name = 'MetaHuman Face'
  if (typeof file === 'object' && file !== null && 'name' in file && typeof file.name === 'string') {
    name = file.name.replace(/\.dna$/iu, '')
  }
  if (typeof stored !== 'object' || stored === null || !('database' in stored) || !('name' in stored)) {
    return {name: displayName(name), database: null}
  }
  if (typeof stored.name === 'string' && stored.name !== '') {
    name = stored.name
  }
  return {name: displayName(name), database: stored.database}
}

// Only the neutral shape and skeleton are taken: a later export uses the template.
const importFace = async (
  editor: unknown,
  file: unknown,
  request: Readonly<FaceRequest>
): Promise<object> => {
  const {layers} = request
  requireFace(isFaceLayout(layers), 'Unrecognised Unreal 5.9 head layout.')
  await verifyBehaviour(layers)
  const {names, ...skeleton} = await readSkeleton(payload(layers, 'defn'))
  const meshes = await readMeshes(payload(layers, 'geom'), names)
  const {name, database} = identify(file, descriptor(payload(layers, 'desc'), 8))
  const [head, teeth, eyeLeft, eyeRight, eyelashes] = [0, 1, 3, 4, 6].map(at => meshes.at(at)?.positions)
  requireFace(head !== undefined, 'Missing head mesh.')
  const snapshot = {joints: skeleton.joints, head, teeth, eyeLeft, eyeRight, eyelashes}
  let identity: string | null = null
  if (!request.inspect) {
    const rig = await headOf(editor, request.headOptions)
    const height = heightAbove(head, rig.neutral({}).head)
    for (const mesh of meshes.keys()) {
      lower(meshes.at(mesh)?.positions, height)
    }
    lower(skeleton.joints, height)
    skeleton.translations.set([(skeleton.translations.at(1) ?? 0) - height], 1)
    identity = await register(rig, snapshot, request.bytes)
  }
  const info = {
    version: '2.5',
    variant: 'face',
    mesh: names[0],
    vertices: HEAD_VERTICES,
    joints: JOINTS,
    lods: 8,
    meshes: meshes.length,
    counts: Array.from(meshes.keys(), at => (meshes.at(at)?.positions.length ?? 0) / 3),
    rawControls: 263,
    guiControls: 174,
    groups: 122,
    hasState: false,
    identity,
    unreal59: true,
    database
  }
  return {name, info, head: identity === null ? null : {preset: identity}, meshes, ...skeleton}
}

// Positional, so the untyped importer can hand its values over in one line.
const importUnrealFace = async (...args: readonly unknown[]): Promise<object> => {
  const [editor, file, bytes, layers, headOptions, inspect] = args
  const result = await importFace(editor, file, {bytes, layers, headOptions, inspect: inspect === true})
  return result
}

export {heightAbove, importUnrealFace, isFace, isFaceLayout, lower, surfaceLayout, verifyBehaviour}
