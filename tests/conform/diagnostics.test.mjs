import test from 'node:test'
import assert from 'node:assert/strict'
import {
  Bone,
  SkinnedMesh,
  Skeleton,
  Vector3,
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  PlaneGeometry,
  Texture
} from 'three'
import {clearance, inside, prepareSurface} from '../../src/conform/surface-clearance.js'
import {diagnosticResult} from '../../src/conform/diagnostic-schema.js'
import {inspectFigure} from '../../src/automation/inspect-figure.js'
import {geometryQuery} from '../../src/automation/controls-protocol.js'

function mesh(points, index, uv) {
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(new Float32Array(points), 3))
  if (index) {
    g.setIndex(index)
  }
  if (uv) {
    g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2))
  }
  return new Mesh(g)
}
function scene(body, other) {
  const group = new Group()
  group.add(body)
  if (other) {
    group.add(other)
  }
  group.updateMatrixWorld()
  const ctx = {stage: {figure: {group, mesh: body, geometry: body.geometry}}, body: {}}
  const audit = args =>
    inspectFigure(ctx, geometryQuery.parse({id: 'body', audit: true, ...args})).rows[0].audit
  return {ctx, audit, group}
}
const other = 'figure/1'
test('two sheets distinguish a positive sampled gap, triangle contact and open surfaces', () => {
  const a = new Mesh(new PlaneGeometry()),
    b = new Mesh(new PlaneGeometry())
  b.position.z = 0.02
  const {group, audit} = scene(a, b)
  const before = audit({against: other, vertices: [0, 1]})
  assert.equal(before.clearance.triangleContact, false)
  assert.equal(before.clearance.insideSamples, null)
  assert(Math.abs(before.clearance.nearest.distance - 0.02) < 1e-6)
  a.position.z = 0.01
  group.updateMatrixWorld()
  const after = audit({against: other, baseline: before.snapshot, vertices: [1]})
  assert(Math.abs(after.change.metrics.sampledGap + 0.01) < 1e-6)
  assert.equal(after.change.landmarks[0][2], 0.01)
  b.rotation.x = Math.PI / 2
  group.updateMatrixWorld()
  assert.equal(audit({against: other}).clearance.triangleContact, true)
  assert(audit({baseline: before.snapshot}).change.unavailable)
})

test('a contained patch can be inside without touching any target triangle', () => {
  const tetra = mesh([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3])
  const patch = mesh([0.1, 0.1, 0.1, 0.15, 0.1, 0.1, 0.1, 0.15, 0.1])
  const {audit} = scene(patch, tetra)
  const {clearance} = audit({against: other})
  assert.equal(clearance.triangleContact, false)
  assert.equal(clearance.insideSamples, 3)
  assert(Math.abs(clearance.deepest.distance - 0.1) < 1e-6)
})

test('islands, singular-value distortion, texture density, budget and overlap', () => {
  const a = mesh(
    [0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0],
    null,
    [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]
  )
  a.material.map = new Texture({width: 256, height: 256})
  const {audit} = scene(a)
  const r = audit({})
  assert.equal(r.connectivity.islands, 2)
  assert.equal(r.uv0.overlap.pairs, 1)
  assert.equal(r.uv0.texelsPerMetre, 256)
  assert.equal(r.uv0.maxAspect, 1)
  assert.equal(r.cost.rgba8Bytes, 262144)
  a.geometry.attributes.uv.setX(1, 0.5)
  assert.equal(audit({}).uv0.maxAspect, 2)
  const plane = scene(new Mesh(new PlaneGeometry())).audit({})
  assert.equal(plane.uv0.overlap.pairs, 0)
  assert.equal(plane.connectivity.islands, 1)
})

test('weighted hand bend moves a subset into a fixed plane without touching the active body', () => {
  const a = mesh([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    b = new Mesh(new PlaneGeometry(4, 4))
  b.position.z = 0.25
  const {ctx, audit} = scene(a, b)
  ctx.body = {
    jointNames: ['pelvis', 'hand_l'],
    parents: [-1, 0],
    skinIndices: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    skinWeights: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]
  }
  ctx.model = {joints: [0, 0, 0, 0, 0.25, 0]}
  const original = a.geometry.attributes.position.array.slice()
  const poses = [-45, 45].map(degrees => ({joint: 'hand_l', axis: 'y', degrees}))
  const r = audit({against: other, poses})
  assert.equal(audit({zone: 'leftHand'}).rig.selected.vertices, 1)
  assert.equal(r.poses[0].affected, 1)
  assert.equal(r.poses[0].clearance.triangleContact, true)
  assert.equal(r.poses[1].clearance.triangleContact, false)
  assert.deepEqual(a.geometry.attributes.position.array, original)
  a.geometry.attributes.position.setX(1, 0.75)
  const diff = audit({against: other, baseline: r.snapshot})
  assert.deepEqual(diff.change.changedRegions, ['leftHand'])
  ctx.body.skinWeights[4] = 0.1
  assert.equal(audit({}).rig.invalid, 1)
  assert.throws(() => geometryQuery.parse({poses: [...poses, ...poses, ...poses]}))
})

test('region-only contact refers to original face IDs and does not report other regions', () => {
  const a = mesh([4, 0, 0, 5, 0, 0, 4, 1, 0, 0, 0, -1, 1, 0, 1, 0, 1, 1])
  const {ctx, audit} = scene(a, new Mesh(new PlaneGeometry(3, 3)))
  ctx.body = {
    jointNames: ['hand_r', 'hand_l'],
    parents: [-1, 0],
    skinIndices: [0, 0, 0, 1, 1, 1].flatMap(i => [i, 0, 0, 0]),
    skinWeights: Array(6).fill([1, 0, 0, 0]).flat()
  }
  ctx.model = {joints: [0, 0, 0, 0, 0, 0]}
  const r = audit({against: other, zone: 'leftHand'}).clearance
  assert.equal(r.contactExamples[0][0], 1)
  assert.equal(r.samples, 3)
  assert.equal(audit({against: other, zone: 'rightHand'}).clearance.triangleContact, false)
})

test('nearest region uses original face IDs after non-identity BVH ordering', () => {
  const world = []
  for (let i = 19; i >= 0; i--) {
    world.push(i * 2, 0, 0, i * 2 + 1, 0, 0, i * 2, 1, 0)
  }
  const tree = prepareSurface({world: new Float64Array(world)})
  assert.notEqual(tree.resolveTriangleIndex(0), 0)
  const patch = {world: new Float64Array([38, 0, 1, 39, 0, 1, 38, 1, 1])}
  const result = clearance(patch, tree, false, i => 'region-' + i)
  assert.equal(result.nearest.nearRegion, 'region-0')
  patch.world[2] = -1
  assert.equal(clearance(patch, tree, false).contactExamples[0][1], 0)
})

test('a degenerate source touching a valid plane gives no contact verdict', () => {
  const {audit} = scene(mesh([0.2, 0.2, 0, 0.2, 0.2, 0, 0.2, 0.2, 0]), new Mesh(new PlaneGeometry()))
  const r = audit({against: other}).clearance
  assert(r.unavailable)
  assert.equal(r.triangleContact, undefined)
})

test('unresolved map reporting is opt-in and preserves ordinary material inventory', () => {
  const a = new Mesh(new PlaneGeometry())
  a.material.map = new Texture()
  const {ctx, audit} = scene(a)
  const [row] = inspectFigure(ctx, {id: 'body'}).rows
  assert.deepEqual(row.materials[0].maps, {})
  assert.equal(row.audit, undefined)
  assert.equal(audit({}).cost.unresolvedMaps, 1)
})

test('parity exhaustion is unknown rather than an outside verdict', () => {
  const tree = prepareSurface({world: new Float32Array([1, -1, -1, 1, 2, -1, 1, 0, 2])})
  assert.equal(inside(tree, new Vector3(), {remaining: 0}), null)
})

test('validate bounded diagnostics and disclose partial multi-material estimates', () => {
  const a = new Mesh(new PlaneGeometry())
  a.material = Array.from({length: 17}, () => a.material.clone())
  a.material[1].map = new Texture()
  const result = scene(a).audit({})
  assert(result.cost.materialScanTruncated && result.cost.unresolvedBaseColor)
  assert.equal(result.cost.unresolvedMaps, 1)
  assert(diagnosticResult.safeParse(result).success)
  result.cost.estimatedDraws = -2
  assert(!diagnosticResult.safeParse(result).success)
})

test('joint probes follow descendants through helper groups', () => {
  const a = new SkinnedMesh(new PlaneGeometry()),
    root = new Bone(),
    helper = new Group(),
    hand = new Bone()
  root.name = 'Root'
  hand.name = 'hand_l'
  a.add(root)
  root.add(helper)
  helper.add(hand)
  a.geometry.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(16).fill(1), 4))
  a.geometry.setAttribute(
    'skinWeight',
    new BufferAttribute(new Float32Array(Array(4).fill([1, 0, 0, 0]).flat()), 4)
  )
  a.bind(new Skeleton([root, hand]))
  const {audit} = scene(new Mesh(new PlaneGeometry()), a)
  const result = audit({id: 'figure/1', poses: [{joint: 'Root', axis: 'x', degrees: 15}]})
  assert.equal(result.poses[0].affected, 4)
})
