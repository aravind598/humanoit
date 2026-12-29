import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {z} from 'zod'
import {chunks} from '../rig/sparse.js'

// Accept a small, dense subset. Excluding images, URIs, extensions and sparse accessors
// before GLTFLoader runs keeps decoding local and bounds expansion independently of file size.
const index = z.int().nonnegative()
const name = z.string().max(128).optional()
const factor = z.number().min(0).max(1)
const vector = z.array(z.number())
const ids = z.array(index).max(128).readonly()
const node = z.strictObject({
  name,
  children: ids.optional(),
  mesh: index.optional(),
  skin: z.literal(0).optional(),
  translation: vector.length(3).optional(),
  rotation: vector.length(4).optional(),
  scale: z.array(z.literal(1)).length(3).optional(),
  matrix: vector.length(16).optional()
})
const primitive = z.strictObject({
  mode: z.literal(4).optional(),
  indices: index,
  material: index.optional(),
  attributes: z.strictObject({
    POSITION: index,
    NORMAL: index.optional(),
    TEXCOORD_0: index.optional(),
    COLOR_0: index.optional(),
    WEIGHTS_0: index.optional(),
    JOINTS_0: index.optional()
  })
})
const target = z.strictObject({node: index, path: z.enum(['translation', 'rotation'])}).readonly()
const sampler = z.strictObject({
  input: index,
  output: index,
  interpolation: z.enum(['LINEAR', 'STEP']).optional()
})
const channel = z.strictObject({sampler: index, target})
const animation = z.strictObject({
  name,
  samplers: z.array(sampler).max(256),
  channels: z.array(channel).min(1).max(256)
})
const formats = {SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16} as const
const accessor = z.strictObject({
  name,
  bufferView: index,
  byteOffset: index.optional(),
  componentType: z.literal([5121, 5123, 5125, 5126]),
  count: z.int().positive(),
  type: z.enum(['SCALAR', 'VEC2', 'VEC3', 'VEC4', 'MAT4']),
  normalized: z.literal(false).optional(),
  min: vector.max(16).optional(),
  max: vector.max(16).optional()
})
const pbr = z.strictObject({
  baseColorFactor: z.array(factor).length(4).optional(),
  metallicFactor: factor.optional(),
  roughnessFactor: factor.optional()
})
const material = z.strictObject({
  name,
  doubleSided: z.boolean().optional(),
  pbrMetallicRoughness: pbr.optional()
})
const bufferView = z.strictObject({
  buffer: z.literal(0),
  byteOffset: index.optional(),
  byteLength: index,
  byteStride: z.int().min(4).max(252).multipleOf(4).optional(),
  target: z.literal([34962, 34963]).optional()
})
const skinDef = z.strictObject({name, skeleton: index.optional(), joints: ids, inverseBindMatrices: index})
const envelope = z.strictObject({
  asset: z.object({version: z.literal('2.0')}),
  scene: z.literal(0).optional(),
  scenes: z.tuple([z.strictObject({name, nodes: ids})]),
  nodes: z.array(node).min(1).max(128),
  buffers: z.tuple([z.strictObject({byteLength: index})]),
  bufferViews: z.array(bufferView).max(256),
  accessors: z.array(accessor).max(256),
  skins: z.tuple([skinDef]),
  meshes: z.array(z.strictObject({name, primitives: z.tuple([primitive])})).max(16),
  materials: z.array(material).max(16).optional(),
  animations: z.array(animation).max(8).optional()
})
type Channel = z.infer<typeof target>
interface NodeInfo {
  readonly parent: number
  readonly position: readonly number[]
  readonly rotation: readonly number[]
}
interface Rig {
  readonly nodes: readonly NodeInfo[]
  readonly joints: readonly number[]
  readonly scene: T.Group
  readonly objects: readonly T.Object3D[]
}
interface Pair {
  readonly source: Rig & {readonly clip: T.AnimationClip; readonly channels: readonly Channel[]}
  readonly receiver: Rig
  readonly dispose: () => void
}
type Input = Readonly<ArrayLike<number>>
interface Decoded {
  readonly buffer: Readonly<ArrayBuffer>
  readonly joints: readonly number[]
  readonly parents: readonly number[]
  readonly channels: readonly Channel[]
}

function check(condition: boolean, reason: string): asserts condition {
  if (!condition) {
    throw new Error(reason)
  }
}
function at<T>(items: readonly T[], i: number): T {
  const item = items.at(i)
  check(item !== undefined, 'Missing rig reference')
  return item
}

// This adapter supports rigid local frames only. A TRS decomposition alone can hide shear.
function rigid(values: readonly number[]): void {
  const m = new T.Matrix4().fromArray(values)
  const q = new T.Quaternion().setFromRotationMatrix(m).normalize()
  const r = new T.Matrix4().makeRotationFromQuaternion(q).copyPosition(m)
  check(
    m.elements.every((v, i) => Math.abs(v - at(r.elements, i)) < 1e-5),
    'Non-rigid rig transform'
  )
}

type Frozen<T> = {readonly [P in keyof T]: Frozen<T[P]>}
type Document = Frozen<z.infer<typeof envelope>>
type Data = Float32Array | Uint32Array | Uint16Array | Uint8Array
type Reader = (id: number, type: string, count?: number, encoding?: 'index') => Data
function hierarchy(doc: Document): readonly number[] {
  const parents = doc.nodes.map(() => -2)
  const visit = (id: number, parent: number): void => {
    const n = at(doc.nodes, id)
    check(parents[id] === -2, 'Duplicate or cyclic rig node')
    parents[id] = parent
    if (n.matrix !== undefined) {
      check(
        n.translation === undefined && n.rotation === undefined && n.scale === undefined,
        'Mixed rig transforms'
      )
      rigid(n.matrix)
    }
    if (n.rotation !== undefined) {
      check(Math.abs(Math.hypot(...n.rotation) - 1) < 1e-5, 'Invalid rig rotation')
    }
    for (const child of n.children ?? []) {
      visit(child, id)
    }
  }
  for (const root of doc.scenes[0].nodes) {
    visit(root, -1)
  }
  check(!parents.includes(-2), 'Disconnected rig nodes')
  const {skeleton, joints} = doc.skins[0]
  const underRoot = (id: number): boolean => id === skeleton || (id >= 0 && underRoot(at(parents, id)))
  check(skeleton === undefined || joints.every(id => underRoot(id)), 'Invalid rig skeleton root')
  return parents
}
function reader(doc: Document, bin: unknown): Reader {
  check(bin instanceof Uint8Array && bin.buffer instanceof ArrayBuffer, 'Invalid embedded rig buffer')
  const size = doc.buffers[0].byteLength
  check(size <= bin.length && bin.length - size < 4, 'Invalid embedded rig buffer')
  // Aliasing the same large buffer view or sample stream repeatedly must consume budget each time.
  let budget = 24 * 1024 * 1024
  for (const view of doc.bufferViews) {
    budget -= view.byteLength
    check(
      budget >= 0 && (view.byteOffset ?? 0) + view.byteLength <= size,
      'Invalid rig buffer view or byte budget'
    )
  }
  const arrays: Data[] = []
  for (const a of doc.accessors) {
    const view = at(doc.bufferViews, a.bufferView)
    const Type = {5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array}[a.componentType]
    const width = formats[a.type] * Type.BYTES_PER_ELEMENT
    const start = a.byteOffset ?? 0
    const offset = (view.byteOffset ?? 0) + start
    const packed = view.byteStride === width && view.target === 34962 && a.type !== 'SCALAR'
    budget -= width * a.count
    check(
      budget >= 0 &&
        (view.byteStride === undefined || packed) &&
        start + width * a.count <= view.byteLength &&
        offset % Type.BYTES_PER_ELEMENT === 0,
      'Invalid or oversized rig accessor'
    )
    const data = new Type(bin.buffer, bin.byteOffset + offset, a.count * formats[a.type])
    const finite = data.every(v => Number.isFinite(v))
    check(finite, 'Non-finite rig data')
    arrays.push(data)
  }
  return (id, type, count, encoding): Data => {
    const a = at(doc.accessors, id)
    const data = at(arrays, id)
    budget -= data.byteLength
    check(
      budget >= 0 &&
        a.type === type &&
        (count === undefined || a.count === count) &&
        (encoding === undefined ? a.componentType === 5126 : a.componentType !== 5126),
      'Invalid rig accessor format or budget'
    )
    return data
  }
}
function mesh(doc: Document, values: Reader, n: Document['nodes'][number]): void {
  const {joints} = doc.skins[0]
  if (n.mesh === undefined) {
    check(n.skin === undefined, 'Rig skin without mesh')
    return
  }
  const [p] = at(doc.meshes, n.mesh).primitives
  if (p.material !== undefined) {
    at(doc.materials ?? [], p.material)
  }
  const attrs = p.attributes
  const positions = values(attrs.POSITION, 'VEC3')
  const count = positions.length / 3
  // Three uses the declared extrema to cull meshes even when the positions disagree.
  const box = new T.Box3().setFromArray(positions)
  const {min, max} = at(doc.accessors, attrs.POSITION)
  const matches = (a: readonly number[] | undefined, p: Readonly<T.Vector3>): boolean =>
    a?.length === 3 && p.equals(new T.Vector3().fromArray(a.map(v => Math.fround(v))))
  check(matches(min, box.min) && matches(max, box.max), 'Incorrect rig position bounds')
  const faces = values(p.indices, 'SCALAR', undefined, 'index')
  check(faces.length % 3 === 0 && faces.every(i => i < count), 'Invalid rig triangles')
  if (attrs.NORMAL !== undefined) {
    values(attrs.NORMAL, 'VEC3', count)
  }
  if (attrs.TEXCOORD_0 !== undefined) {
    values(attrs.TEXCOORD_0, 'VEC2', count)
  }
  if (attrs.COLOR_0 !== undefined) {
    values(attrs.COLOR_0, at(doc.accessors, attrs.COLOR_0).type === 'VEC4' ? 'VEC4' : 'VEC3', count)
  }
  if (n.skin === undefined) {
    check(attrs.JOINTS_0 === undefined && attrs.WEIGHTS_0 === undefined, 'Unbound rig weights')
  } else {
    check(attrs.JOINTS_0 !== undefined && attrs.WEIGHTS_0 !== undefined, 'Missing rig weights')
    const indices = values(attrs.JOINTS_0, 'VEC4', count, 'index')
    check(
      !(indices instanceof Uint32Array) && indices.every(i => i < joints.length),
      'Invalid rig joint index'
    )
    const weights = values(attrs.WEIGHTS_0, 'VEC4', count)
    let sum = 0
    for (const [i, w] of weights.entries()) {
      sum += w
      check(w >= 0 && (i % 4 !== 3 || Math.abs(sum - 1) < 1e-6), 'Invalid rig weights')
      if (i % 4 === 3) {
        sum = 0
      }
    }
  }
}

function validateChannels(doc: Document, values: Reader): void {
  const {joints} = doc.skins[0]
  for (const anim of doc.animations ?? []) {
    const keys = new Set<string>()
    for (const channel of anim.channels) {
      const {node: id, path} = channel.target
      const key = String(id) + path
      check(joints.includes(id) && !keys.has(key), 'Invalid or duplicate rig channel')
      check(at(doc.nodes, id).matrix === undefined, 'Animated rig node requires TRS')
      keys.add(key)
      const sample = at(anim.samplers, channel.sampler)
      const times = values(sample.input, 'SCALAR')
      let previous = -1
      for (const t of times) {
        check(t >= 0 && t > previous, 'Invalid rig key time')
        previous = t
      }
      const output = values(sample.output, path === 'rotation' ? 'VEC4' : 'VEC3', times.length)
      if (path === 'rotation') {
        for (let i = 0; i < output.length; i += 4) {
          check(Math.abs(Math.hypot(...output.subarray(i, i + 4)) - 1) < 1e-5, 'Invalid rig key rotation')
        }
      }
    }
  }
}
// Keep untrusted JSON excerpts out of the UI. Preserve the parse failure for local diagnosis.
function unpack(bytes: Input): {json: unknown; bin: unknown} {
  try {
    return z.object({json: z.unknown(), bin: z.unknown()}).parse(chunks(bytes))
  } catch (error) {
    throw new Error('Invalid binary rig GLB', {cause: error})
  }
}
function readRig(bytes: Input, clipIndex?: number): Decoded {
  check(bytes instanceof Uint8Array && bytes.length >= 28 && bytes.length <= 16_777_216, 'Rig GLB size')
  const copy = new Uint8Array(bytes)
  const length = new DataView(copy.buffer).getUint32(12, true)
  check(length <= 262_144 && length % 4 === 0 && length + 28 <= copy.length, 'Invalid rig JSON size')
  const {json, bin} = unpack(copy)
  const result = envelope.safeParse(json)
  if (!result.success) {
    throw new Error(`Unsupported rig GLB at ${result.error.issues.at(0)?.path.join('.') ?? 'document'}`)
  }
  const doc: Document = result.data
  const parents = hierarchy(doc)
  const values = reader(doc, bin)
  const [{joints, inverseBindMatrices}] = doc.skins
  check(
    joints.length > 0 &&
      new Set(joints).size === joints.length &&
      joints.every(id => id < parents.length && at(doc.nodes, id).mesh === undefined),
    'Invalid rig joint list'
  )
  values(inverseBindMatrices, 'MAT4', joints.length)
  check(doc.nodes.filter(n => n.skin === 0).length === 1, 'Expected one rig skin')
  for (const n of doc.nodes) {
    mesh(doc, values, n)
  }
  validateChannels(doc, values)
  const clips = doc.animations ?? []
  if (clipIndex === undefined) {
    check(clips.length === 0, 'Expected neutral receiver')
  } else {
    check(
      Number.isSafeInteger(clipIndex) && clipIndex >= 0 && clipIndex < clips.length,
      'Invalid source clip index'
    )
  }
  return {
    buffer: copy.buffer,
    joints,
    parents,
    channels: Object.freeze(clips.at(clipIndex ?? 0)?.channels.map(c => c.target) ?? [])
  }
}

type Loaded = Rig & {readonly animations: readonly T.AnimationClip[]}
// The transfer uses authored rest transforms. Reject non-neutral and scaled bind spaces.
function verifyBind(value: unknown): void {
  check(value instanceof T.Skeleton, 'Missing rig skeleton')
  for (const [i, bone] of value.bones.entries()) {
    const rest = bone.matrixWorld.clone().multiply(at(value.boneInverses, i))
    const neutral = rest.elements.every((v, k) => Math.abs(v - (k % 5 === 0 ? 1 : 0)) < 1e-5)
    check(neutral, 'Rig inverse bind differs from rest pose')
  }
}
// A parser can finish after cancellation. Own the scene before observing the signal.
class Preview {
  readonly #resources = new Set<{dispose: () => void}>()
  readonly #scenes: T.Group[] = []
  public readonly dispose = (): void => {
    for (const scene of this.#scenes) {
      scene.removeFromParent()
      scene.clear()
    }
    this.#scenes.length = 0
    for (const item of this.#resources) {
      item.dispose()
    }
    this.#resources.clear()
  }
  public async decode(data: Decoded, signal?: Readonly<AbortSignal>): Promise<Loaded> {
    const {scene, parser, animations} = await new GLTFLoader().parseAsync(data.buffer, '')
    this.#scenes.push(scene)
    const indexed = new Map<number, T.Object3D>()
    for (const [object, ref] of parser.associations) {
      if (object instanceof T.Object3D && ref.nodes !== undefined) {
        indexed.set(ref.nodes, object)
      }
      if (object instanceof T.Material) {
        this.#resources.add(object)
      }
    }
    scene.traverse((object: unknown) => {
      if (object instanceof T.Mesh) {
        if (object.geometry instanceof T.BufferGeometry) {
          this.#resources.add(object.geometry)
        }
        if (object.material instanceof T.Material) {
          this.#resources.add(object.material)
        }
        if (object instanceof T.SkinnedMesh) {
          this.#resources.add(object.skeleton)
        }
      }
    })
    signal?.throwIfAborted()
    scene.updateMatrixWorld(true)
    const objects: T.Object3D[] = []
    const {parents, joints} = data
    const nodes = parents.map((parent, i) => {
      const object = indexed.get(i)
      check(object !== undefined, 'Missing decoded rig node')
      if (object instanceof T.SkinnedMesh) {
        verifyBind(object.skeleton)
      }
      objects.push(object)
      return Object.freeze({
        parent,
        position: Object.freeze(object.position.toArray()),
        rotation: Object.freeze(object.quaternion.toArray())
      })
    })
    return {nodes: Object.freeze(nodes), scene, objects: Object.freeze(objects), joints, animations}
  }
}
/**
 * Load self-contained source and neutral receiver copies in right-handed Y-up metres.
 * Each GLB is limited to 16 MiB, 256 KiB JSON, 128 nodes and 24 MiB combined buffer
 * view, dense accessor and reference work. Rigid frames use XYZW quaternions.
 * One neutral skin with rigid local matrices or unit TRS, indexed triangles and simple
 * materials. Only source TRS joints can animate, by LINEAR/STEP rotation or translation.
 * Nodes use GLB order (-1 root). Channels match source clip tracks in seconds.
 * Throws on unsupported data or cancellation. The caller must dispose the returned pair.
 */
async function loadRigPair(
  source: Input,
  receiver: Input,
  clipIndex: number,
  signal?: Readonly<AbortSignal>
): Promise<Pair> {
  signal?.throwIfAborted()
  const input = readRig(source, clipIndex)
  const neutral = readRig(receiver)
  const preview = new Preview()
  try {
    const first = await preview.decode(input, signal)
    const clip = at(first.animations, clipIndex)
    check(clip.tracks.length === input.channels.length, 'Rig clip channel mismatch')
    const second = await preview.decode(neutral, signal)
    signal?.throwIfAborted()
    return {
      source: {...first, clip, channels: input.channels},
      receiver: second,
      dispose: preview.dispose
    }
  } catch (error) {
    preview.dispose()
    throw error
  }
}
export {loadRigPair}
