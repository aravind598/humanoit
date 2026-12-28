import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {Group, Mesh, PlaneGeometry} from 'three'
import {inspectFigure} from '../../src/automation/inspect-figure.js'
import {linearPng} from '../../src/platform/linear-png.js'
import {chunks, compactGlb, writeGlb} from '../../src/rig/sparse.js'
import {inspectGLB} from '../../scripts/inspect-glb.mjs'

function fixture(broken = false, external = false) {
  const doc = {
    asset: {version: '2.0'},
    scene: 0,
    scenes: [{nodes: [0, 1, 2]}],
    nodes: [
      {mesh: 0, skin: 0},
      {name: 'Lift', translation: [0, 1, 0]},
      {mesh: 1, translation: [2, 0, 0]}
    ],
    skins: [{joints: [1]}],
    materials: [{name: 'Blue', pbrMetallicRoughness: {baseColorFactor: [0, 0, 1, 1]}}],
    accessors: [],
    bufferViews: []
  }
  const bin = []
  function add(data, type, componentType, count, meta = {}) {
    const i = doc.accessors.length
    doc.accessors.push({bufferView: i, type, componentType, count, ...meta})
    doc.bufferViews.push({buffer: 0, byteOffset: bin.length, byteLength: data.byteLength})
    bin.push(...new Uint8Array(data.buffer))
    while (bin.length % 4) {
      bin.push(0)
    }
    return i
  }
  const POSITION = add(
    new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, broken ? NaN : 0]),
    'VEC3',
    5126,
    4,
    {min: [0, 0, 0], max: [1, 1, 0]}
  )
  const JOINTS_0 = add(new Uint8Array(16), 'VEC4', 5121, 4)
  const WEIGHTS_0 = add(new Float32Array(Array(4).fill([1, 0, 0, 0]).flat()), 'VEC4', 5126, 4)
  const morph = add(new Float32Array(Array(4).fill([0, 0, 1]).flat()), 'VEC3', 5126, 4, {
    min: [0, 0, 1],
    max: [0, 0, 1]
  })
  const faces = broken ? [0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 0, 1, 0, 1, 8, 1, 3, 2] : [0, 1, 2, 1, 3, 2]
  const indices = add(new Uint16Array(faces), 'SCALAR', 5123, faces.length)
  doc.meshes = [
    {
      weights: [0.5],
      extras: {targetNames: ['Push']},
      primitives: [
        {attributes: {POSITION, JOINTS_0, WEIGHTS_0}, indices, targets: [{POSITION: morph}], material: 0}
      ]
    },
    {primitives: [{attributes: {POSITION}, indices}]}
  ]
  if (external) {
    doc.images = [{uri: 'https://invalid.example/test.png'}]
  }
  doc.buffers = [{byteLength: bin.length}]
  return writeGlb(doc, new Uint8Array(bin))
}
const id = 'node:0/primitive:0'
test('rig, morph, separate instance and shared triangle edges', () => {
  const bytes = fixture()
  const {rows} = inspectGLB(bytes)
  assert.equal(rows.length, 5)
  assert.deepEqual(rows[4].worldBounds, [
    [2, 0, 0],
    [3, 1, 0]
  ])
  const [r] = inspectGLB(bytes, {
    id,
    point: [0.5, 1.5, 1],
    vertices: [0, 2],
    region: [
      [0, 1, 0],
      [1, 1, 1]
    ]
  }).rows
  assert.equal(r.material.name, 'Blue')
  assert.equal(r.skin.maxInfluences, 1)
  assert.equal(r.morphs[0].name, 'Push')
  assert.deepEqual(r.landmarks, [
    [0, 1, 0.5],
    [0, 2, 0.5]
  ])
  assert.equal(r.region.vertices, 2)
  assert.equal(r.nearest.distance, 0.5)
  const [face] = inspectGLB(bytes, {id, vertices: r.nearest.indices}).rows
  assert.deepEqual(face.landmarks, [
    [0, 1, 0.5],
    [1, 1, 0.5],
    [0, 2, 0.5]
  ])
  assert.equal(r.distance, 1)
  assert.equal(r.coordinateDelta.max, Math.sqrt(1.25))
  assert.equal(r.topology.boundaryEdges, 4)
  assert.equal(r.topology.nonManifoldEdges, 0)
})
test('malformed geometry diagnostics and closed input schema', () => {
  const [r] = inspectGLB(fixture(true), {id}).rows
  assert.equal(r.invalidVertices, 1)
  assert.equal(r.topology.invalidIndices, 1)
  assert.equal(r.topology.degenerate, 1)
  assert.equal(r.topology.nonManifoldEdges, 3)
  assert.throws(() => inspectGLB(fixture(false, true)))
  assert.throws(() => inspectGLB(fixture(), {vertices: Array(9).fill(0)}))
  assert.throws(() => inspectGLB(fixture(), {path: 'file'}))
})
test('stdin CLI', () => {
  const child = spawnSync(process.execPath, ['scripts/inspect-glb.mjs', JSON.stringify({id})], {
    input: fixture()
  })
  assert.equal(child.status, 0)
  assert.equal(JSON.parse(child.stdout).rows[0].triangles, 2)
})
test('optional independent Khronos validation', async t => {
  const validator = await import('../../output/rig/node_modules/gltf-validator/index.js').catch(e => {
    if (e.code !== 'ERR_MODULE_NOT_FOUND') {
      throw e
    }
  })
  if (!validator) {
    return t.skip('Install QA validator under output/rig')
  }
  for (const broken of [false, true]) {
    const {issues, info} = await validator.default.validateBytes(fixture(broken))
    if (!broken) {
      assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages))
      assert.equal(info.totalTriangleCount, 4)
    } else {
      const codes = issues.messages.map(m => m.code)
      assert(codes.includes('ACCESSOR_INVALID_FLOAT'))
      assert(codes.includes('ACCESSOR_INDEX_OOB'))
    }
  }
})

test('sparse exported morph, UV set and embedded texture dimensions', () => {
  const {json, bin} = chunks(fixture())
  const data = bin.slice()
  data.fill(0, json.bufferViews[3].byteOffset + 12, json.bufferViews[4].byteOffset)
  json.accessors[3].min = [0, 0, 0]
  const packed = compactGlb(writeGlb(json, data))
  assert(chunks(packed).json.accessors[3].sparse)
  assert.deepEqual(inspectGLB(packed, {id, vertices: [0, 1]}).rows[0].landmarks, [
    [0, 1, 0.5],
    [1, 1, 0]
  ])
  const png = linearPng(new Uint8Array(6), 3, 2)
  json.images = [{bufferView: json.bufferViews.length, mimeType: 'image/png'}]
  json.bufferViews.push({buffer: 0, byteOffset: bin.length, byteLength: png.length})
  json.textures = [{source: 0}]
  json.materials[0].pbrMetallicRoughness.baseColorTexture = {index: 0}
  json.meshes[0].primitives[0].attributes.TEXCOORD_0 = json.accessors.length
  json.accessors.push({type: 'VEC2', componentType: 5126, count: 4, bufferView: json.bufferViews.length})
  const end = (bin.length + png.length + 3) & ~3
  json.bufferViews.push({buffer: 0, byteOffset: end, byteLength: 32})
  const bytes = new Uint8Array(end + 32)
  bytes.set(bin)
  bytes.set(png, bin.length)
  json.buffers[0].byteLength = bytes.length
  const [r] = inspectGLB(writeGlb(json, bytes), {id}).rows
  assert.deepEqual(r.uv, ['TEXCOORD_0'])
  assert.deepEqual(r.material.maps.baseColorTexture, [3, 2])
})

test('editor reads existing matrices without modifying buffers or exposing user data', () => {
  const group = new Group(),
    mesh = new Mesh(new PlaneGeometry())
  group.add(mesh)
  mesh.name = 'private/file'
  mesh.userData.note = 'hidden'
  group.position.x = 2
  group.updateMatrixWorld()
  const ctx = {stage: {figure: {group, mesh, geometry: mesh.geometry}}, body: {}}
  ctx.body = {
    jointNames: ['Root'],
    skinIndices: new Uint16Array(16),
    skinWeights: Array(4).fill([1, 0, 0, 0]).flat()
  }
  const before = group.toJSON()
  const a = inspectFigure(ctx, {id: 'body', vertices: [0]})
  assert.deepEqual(a.rows[0].skin.samples, [[['Root', 1]]])
  assert.equal(a.rows[0].landmarks[0][0], 1.5)
  assert(!/hidden|private/.test(JSON.stringify(a)))
  assert.deepEqual(group.toJSON(), before)
  group.position.x++
  group.updateMatrixWorld()
  const b = inspectFigure(ctx, {id: 'body', vertices: [0]})
  assert.equal(b.rows[0].landmarks[0][0] - a.rows[0].landmarks[0][0], 1)
})

test('long UV labels stay bounded and missing skins never look like static geometry', () => {
  const {json, bin} = chunks(fixture())
  json.meshes[0].primitives[0].attributes['TEXCOORD_' + '0'.repeat(10000)] = 0
  const [r] = inspectGLB(writeGlb(json, bin), {id}).rows
  assert.deepEqual(r.uv, [])
  json.nodes[0].skin = 99
  const [bad] = inspectGLB(writeGlb(json, bin), {id}).rows
  assert(bad.unavailable)
  assert.equal(bad.worldBounds, undefined)
})

test('validate joint and weight encoding and unused joint slots', () => {
  const {json, bin} = chunks(fixture())
  const read = () => inspectGLB(writeGlb(json, bin), {id}).rows[0]
  const joints = json.accessors[1],
    weights = json.accessors[2]
  bin[json.bufferViews[1].byteOffset + 1] = 255
  joints.componentType = 5120
  assert(read().unavailable)
  joints.componentType = 5121
  assert.equal(read().skin.invalidWeights, 1)
  bin[json.bufferViews[1].byteOffset + 1] = 0
  joints.normalized = true
  assert(read().unavailable)
  joints.normalized = false
  weights.normalized = true
  assert(read().unavailable)
  weights.componentType = 5121
  weights.normalized = false
  assert(read().unavailable)
})

test('rigid parent motion changes coordinates without stretching edges', () => {
  const {json, bin} = chunks(fixture())
  json.meshes[0].weights = [0]
  json.nodes[1].translation = [0, 0, 0]
  json.nodes.push({children: [0, 1], translation: [3, 0, 0]})
  json.scenes[0].nodes = [3, 2]
  const read = () => inspectGLB(writeGlb(json, bin), {id}).rows[0]
  const r = read()
  assert.equal(r.coordinateDelta.reference, 'bind-local to posed-world')
  assert.equal(r.coordinateDelta.max, 3)
  assert.equal(r.maxEdgeLengthChange, 0)
  json.nodes[1].scale = [2, 2, 2]
  assert(Math.abs(read().maxEdgeLengthChange - Math.SQRT2) < 1e-6)
})

test('GLB audit compares a named skin region across two embedded poses and detects missing image slots', () => {
  const {json, bin} = chunks(fixture())
  json.nodes[1].name = 'hand_l'
  json.materials[0].pbrMetallicRoughness.baseColorTexture = {index: 99}
  const query = {
    id,
    zone: 'leftHand',
    against: 'node:2/primitive:0',
    budget: {triangles: 1},
    poses: [{joint: 'hand_l', axis: 'y', degrees: 90}]
  }
  const run = args => inspectGLB(writeGlb(json, bin), {...query, ...args}).rows[0].audit
  const a = run({})
  assert.equal(a.rig.selected.vertices, 4)
  assert.equal(a.poses[0].affected, 4)
  assert.equal(a.poses[0].clearance.samples, 4)
  assert.equal(a.cost.unresolvedBaseColor, true)
  assert.deepEqual(a.cost.exceeded, ['triangles'])
  json.nodes[1].translation[1] += 0.5
  const b = run({baseline: a.snapshot})
  assert.equal(b.change.bounds[0][1], 0.5)
  assert.deepEqual(b.change.changedRegions, ['leftHand'])
  json.meshes[1].primitives[0].indices = undefined
  assert(run({baseline: a.snapshot}).change.unavailable)
})
