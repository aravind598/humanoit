import {Matrix4, Vector3} from 'three'
import {z} from 'zod'
import {glbScene} from '../../src/conform/geometry.js'
import {sampleAnimation} from '../../scripts/inspect-animation.mjs'
import {chunks, writeGlb} from '../../src/rig/sparse.js'
import type {Frame} from './poses.ts'
import type {Sample} from './reference.ts'

type Bytes = Readonly<ArrayLike<number>>
// Rebuild the BIN from decoded accessor values instead of copying the original bytes.
const documentSchema = z.object({
  accessors: z.array(z.object({type: z.string(), componentType: z.number(), bufferView: z.number()})),
  bufferViews: z.array(z.object({byteOffset: z.number().default(0)})),
  meshes: z.array(z.object({primitives: z.array(z.object({attributes: z.record(z.string(), z.number())}))})),
  nodes: z.array(z.object({children: z.array(z.number()).optional()})),
  skins: z.array(z.object({joints: z.array(z.number())})),
  animations: z.array(z.unknown()).optional()
})
/** Re-encode generated GLBs with packed Float32 and Uint16 views. */
function roundTrip(bytes: Bytes): Uint8Array {
  const input = new Uint8Array(bytes)
  const parts = chunks(input),
    scene = glbScene(input),
    doc = documentSchema.parse(parts.json)
  const bin = new Uint8Array(z.instanceof(Uint8Array).parse(parts.bin).byteLength)
  const widths = new Map([
    ['SCALAR', 1],
    ['VEC2', 2],
    ['VEC3', 3],
    ['VEC4', 4],
    ['MAT4', 16]
  ])
  for (const [id, a] of doc.accessors.entries()) {
    const width = widths.get(a.type),
      view = doc.bufferViews.at(a.bufferView)
    if (width === undefined || view === undefined || ![5123, 5126].includes(a.componentType)) {
      throw new Error('Bad fixture metadata')
    }
    const values = scene.values(id, width, 'value')
    const data = a.componentType === 5123 ? new Uint16Array(values) : new Float32Array(values)
    bin.set(new Uint8Array(data.buffer), view.byteOffset)
  }
  const copy = writeGlb(parts.json, bin)
  // Exact JSON and BIN equality includes topology, joint order, materials, UVs and inverse binds.
  if (!input.every((b, i) => b === copy[i]) || input.length !== copy.length) {
    throw new Error('GLB content changed')
  }
  return copy
}

/** Skin a fresh receiver from GLB-order local frames or a saved clip at the given second. */
function readback(bytes: Bytes, pose: readonly Frame[] | number): Sample {
  const targetBytes = new Uint8Array(bytes)
  const scene = glbScene(targetBytes)
  const doc = documentSchema.parse(scene.raw)
  if (doc.skins[0]?.joints.length !== 14 || doc.nodes[7]?.children?.includes(15) !== true) {
    throw new Error('Invalid fixture receiver')
  }
  const primitive = doc.meshes.at(0)?.primitives.at(0)
  if (primitive === undefined) {
    throw new Error('Missing body')
  }
  const {attributes} = primitive

  if (typeof pose === 'number') {
    sampleAnimation(scene, {clip: 0, time: pose})
  } else {
    const nodes = z.array(z.instanceof(Object)).parse(scene.nodes)
    if (pose.length !== nodes.length) {
      throw new Error('Incomplete pose')
    }
    for (const [i, f] of pose.entries()) {
      const node = nodes.at(i)
      if (node === undefined) {
        throw new Error('Missing node')
      }
      Object.assign(node, {translation: f.position, rotation: f.rotation})
    }
  }
  const points = scene.values(attributes['POSITION'], 3, 'position')
  scene.pose(0, {attributes}, points)
  const vertex = (i: number): number[] => Array.from(points.slice(3 * i, 3 * i + 3))
  const origin = (i: number): number[] =>
    new Vector3().setFromMatrixPosition(z.instanceof(Matrix4).parse(scene.matrix(i))).toArray()
  return {
    wrist: origin(7),
    prop: origin(15),
    patch: [0, 1, 2].map(i => vertex(i)),
    leftSole: vertex(3),
    rightSole: vertex(6)
  }
}

export {readback, roundTrip}
