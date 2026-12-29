import {Matrix4, Vector3} from 'three'
import {writeGlb} from '../../src/rig/sparse.js'
import {at, local, map, q, v, world} from './poses.ts'

type Fixture = Readonly<{source: Uint8Array; receiver: Uint8Array; map: typeof map}>
function makeRig(receiver: boolean): Uint8Array {
  const views: object[] = [],
    accessors: object[] = [],
    bin: number[] = []
  function data(type: string, size: number, values: readonly number[], short = false): number {
    const bytes = short ? new Uint16Array(values) : new Float32Array(values)
    const columns = Array.from({length: size}, (_, j) => values.filter((_, i) => i % size === j))
    const bufferView = views.length
    views.push({buffer: 0, byteLength: bytes.byteLength, byteOffset: bin.length})
    bin.push(...new Uint8Array(bytes.buffer))
    while (bin.length % 4 !== 0) {
      bin.push(0)
    }
    accessors.push({
      bufferView,
      type,
      count: values.length / size,
      componentType: short ? 5123 : 5126,
      min: columns.map((c: readonly number[]) => Math.fround(Math.min(...c))),
      max: columns.map((c: readonly number[]) => Math.fround(Math.max(...c)))
    })
    return bufferView
  }
  const bind = world(receiver, 0),
    frames = local(bind),
    joints = Object.values(map.pairs).map(({source}) => source)
  if (receiver) {
    joints.push(14)
  }
  const bone = (i: number): Matrix4 => {
    const f = at(bind, i)
    return new Matrix4().compose(v(f.position), q(f), new Vector3(1, 1, 1))
  }
  const inverse = joints.flatMap(j => bone(j).invert().toArray())
  const inverseBindMatrices = data('MAT4', 16, inverse)
  const xyz: number[] = [],
    skin: number[] = [],
    weights: number[] = []
  function vertex(point: readonly number[], a: number, b = a, blend = 0): void {
    xyz.push(...point)
    skin.push(joints.indexOf(a), joints.indexOf(b), 0, 0)
    weights.push(1 - blend, blend, 0, 0)
  }
  const elbow = v(at(bind, 6).position),
    span = v(at(bind, 7).position).sub(elbow)
  const normal = new Vector3(-span.y, span.x, 0).normalize()
  // Vertices 0–2 are the weighted patch. Sole contact points are 3 and 6.
  const helper = receiver ? 14 : 7
  const patch = (t: number, h: number): number[] =>
    elbow.clone().addScaledVector(span, t).addScaledVector(normal, h).toArray()
  vertex(patch(0.25, 0.036), 6, helper, receiver ? 0.5 : 0.25)
  vertex(patch(0.5, -0.033), 6, helper, receiver ? 1 : 0.5)
  vertex(patch(0.75, 0.03), receiver ? 14 : 6, 7, receiver ? 0.5 : 0.75)
  for (const foot of [10, 13]) {
    const p = v(at(bind, foot).position)
    vertex([p.x, 0, p.z], foot)
    vertex([p.x + 0.08, 0, p.z], foot)
    vertex([p.x, 0.06, p.z], foot)
  }
  // Narrow triangular ribbons keep the skeleton readable in the viewer without relying on textures.
  for (const [start, end] of [
    [8, 4],
    [11, 4],
    [2, 3],
    [3, 5],
    [5, 6],
    [8, 9],
    [9, 10],
    [11, 12],
    [12, 13]
  ] as const) {
    const a = v(at(bind, start).position),
      b = v(at(bind, end).position),
      edge = b.clone().sub(a)
    const side = new Vector3(-edge.y, edge.x, 0)
    if (side.lengthSq() === 0) {
      side.set(1, 0, 0)
    }
    side.normalize().multiplyScalar(0.025)
    vertex(a.clone().sub(side).toArray(), start)
    vertex(a.add(side).toArray(), start)
    vertex(b.toArray(), end)
  }
  const count = xyz.length / 3
  const uv = Array.from({length: count * 2}, (_, i) => (i % 3) / 2),
    triangles = Array.from({length: count}, (_, i) => i)
  const attributes = {
    POSITION: data('VEC3', 3, xyz),
    WEIGHTS_0: data('VEC4', 4, weights),
    JOINTS_0: data('VEC4', 4, skin, true),
    TEXCOORD_0: data('VEC2', 2, uv),
    COLOR_0: data('VEC3', 3, Array.from({length: count}, () => [0.3, 0.6, 0.8]).flat())
  }
  const body = {attributes, indices: data('SCALAR', 1, triangles, true), material: 0}
  const tip = data('VEC3', 3, [-0.02, 0, 0, 0.02, 0, 0, 0, 0.055, 0])
  const marker = {attributes: {POSITION: tip}, indices: data('SCALAR', 1, [0, 1, 2], true), material: 1}
  const meshes = [{primitives: [body]}, {primitives: [marker]}]
  const nodes = frames.map(({position, rotation}, i) => {
    const children = frames.flatMap((f, j) => (f.parent === i ? [j] : []))
    const name = (receiver ? 'Target' : 'Source') + String(i)
    const mesh = Number(i !== 0)
    return {
      name,
      translation: position,
      rotation,
      children: children.length > 0 ? children : undefined,
      mesh: i === 0 || i === frames.length - 1 ? mesh : undefined,
      skin: i === 0 ? 0 : undefined
    }
  })
  const animations: object[] = []
  if (!receiver) {
    const seconds = Array.from({length: 61}, (_, i) => i / 60)
    const rows = seconds.map(t => local(world(false, t)))
    const input = data('SCALAR', 1, seconds)
    const channels = joints.map((node, sampler) => ({
      sampler,
      target: {node, path: node === 1 ? 'translation' : 'rotation'}
    }))
    const samplers = joints.map(i => {
      const values = rows.flatMap(row => (i === 1 ? at(row, i).position : at(row, i).rotation))
      const output = i === 1 ? data('VEC3', 3, values) : data('VEC4', 4, values)
      return {input, interpolation: 'LINEAR', output}
    })
    animations.push({channels, samplers, name: 'Step'})
  }
  const materials = [
    {name: 'Linen', doubleSided: true},
    {name: 'Badge', doubleSided: true, pbrMetallicRoughness: {baseColorFactor: [1, 0.5, 0.1, 1]}}
  ]
  const scene = {asset: {version: '2.0'}, scene: 0, scenes: [{nodes: [0, 1]}], nodes, meshes, materials}
  const skins = [{joints, inverseBindMatrices, skeleton: 1}],
    buffers = [{byteLength: bin.length}]
  const doc = {
    ...scene,
    skins,
    animations: receiver ? undefined : animations,
    accessors,
    bufferViews: views,
    buffers
  }
  return writeGlb(doc, new Uint8Array(bin))
}
/** Generate fresh test-only GLBs. Joint node IDs start at one, skin palette slots at zero. */
function rigFixture(): Fixture {
  return {source: makeRig(false), receiver: makeRig(true), map: globalThis.structuredClone(map)}
}
export {rigFixture}
export {mappedPose} from './poses.ts'
