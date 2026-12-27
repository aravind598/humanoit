import {auditGLB, inspectGLB} from '../../scripts/inspect-glb.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {Mesh, MeshStandardMaterial, Vector3} from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {
  compareNecklaceMasks,
  necklaceCamera,
  necklaceColorError,
  necklaceGlb,
  necklaceMeasurements,
  necklaceProvider
} from '../fixtures/necklace.mjs'

/** @param {Uint8Array} bytes */
async function readPoints(bytes) {
  const {scene} = await new GLTFLoader().parseAsync(bytes.slice().buffer, '')
  assert.equal(scene.children.length, 1)
  const [mesh] = scene.children
  assert.ok(mesh instanceof Mesh)
  assert.equal(mesh.name, 'Necklace')
  // A fully metallic surface hides dye differences under diffuse-only test lighting.
  assert.ok(mesh.material instanceof MeshStandardMaterial)
  assert.equal(mesh.material.metalness, 0)
  const positions = mesh.geometry.getAttribute('position')
  return Array.from({length: positions.count}, (_, index) =>
    mesh.localToWorld(new Vector3().fromBufferAttribute(positions, index))
  )
}

const request = {partId: 'piece-17', views: ['front', 'left']}

test('GLB landmark checks detect translation and missing shape independently', async () => {
  const intact = await readPoints(necklaceGlb())
  const offset = await readPoints(necklaceGlb({offsetMm: 12}))
  const shifted = necklaceMeasurements(offset)
  assert.equal(shifted.passed, false)
  assert.ok(Math.abs(shifted.errorsMm.anchor - 12) < 0.001)
  assert.ok(shifted.errorsMm.length < 0.001)
  const missing = necklaceMeasurements(await readPoints(necklaceGlb({missingTab: true})))
  assert.equal(missing.passed, false)
  assert.ok(missing.errorsMm.tab > 5)
  assert.ok(missing.errorsMm.tip < 0.001)
  assert.equal(necklaceMeasurements(intact).passed, true)
  assert.throws(() => necklaceMeasurements([]))
  assert.throws(() => necklaceMeasurements([new Vector3(NaN, 0, 0)]))
})

test('landmarks reject a flattened or narrowed necklace and tolerate small rotations', async () => {
  const points = await readPoints(necklaceGlb())
  const flat = points.map(point => point.clone().setZ(0))
  const narrow = points.map(point => (point.y === 0 ? point.clone().setX(point.x / 2) : point))
  const twisted = points.map(point =>
    point.y === 0 ? point.clone().setZ(point.z + Math.sign(point.x) * 0.012) : point
  )
  assert.equal(necklaceMeasurements(twisted).passed, false)
  const axis = new Vector3(0, 0, 1)
  const rotated = points.map(point => point.clone().applyAxisAngle(axis, Math.PI / 1800))
  assert.equal(necklaceMeasurements(flat).passed, false)
  assert.equal(necklaceMeasurements(narrow).passed, false)
  assert.equal(necklaceMeasurements(rotated).passed, true)
})

test('one local response yields a 40 mm pendant and a 125% response fails before fit', async () => {
  for (const wrongScale of [false, true]) {
    const provider = necklaceProvider(request.partId, {wrongScale})
    assert.equal(provider.calls, 0)
    const measured = necklaceMeasurements(await readPoints(provider.generate(request)))
    assert.equal(provider.calls, 1)
    assert.equal(measured.passed, !wrongScale)
    assert.ok(measured.errorsMm.anchor < 0.001)
    assert.ok(Math.abs(measured.lengthMm - (wrongScale ? 50 : 40)) < 0.001)
    assert.ok(Math.abs(measured.errorsMm.length - (wrongScale ? 10 : 0)) < 0.001)
  }
})

test('provider counts attempted retries even when rejected', () => {
  const provider = necklaceProvider(request.partId)
  provider.generate(request)
  assert.throws(() => provider.generate(request), /retry/)
  assert.equal(provider.calls, 2)
})

test('provider rejects the distractor, missing profile and held-out information', () => {
  for (const changes of [
    {partId: 'piece-18'},
    {views: ['front']},
    {views: ['front', 'left', 'threeQuarter']},
    {camera: necklaceCamera('threeQuarter')}
  ]) {
    const provider = necklaceProvider(request.partId)
    assert.throws(() => provider.generate({...request, ...changes}))
    assert.equal(provider.calls, 1)
  }
})

test('fixed orthographic views enforce calibrated mask thresholds and matching camera keys', () => {
  for (const view of /** @type {const} */ (['front', 'left', 'threeQuarter'])) {
    const camera = necklaceCamera(view)
    const cameraKey = JSON.stringify([camera.matrixWorld.elements, camera.projectionMatrix.elements])
    const mask = new Uint8Array(512 * 512).fill(1, 0, 100)
    const approved = {view, cameraKey, mask}
    const threshold = view === 'left' ? 95 : 97
    const actual = {...approved, mask: mask.slice().fill(0, threshold)}
    assert.deepEqual(compareNecklaceMasks(approved, actual), {iou: threshold / 100, passed: true})
    actual.mask[threshold - 1] = 0
    assert.equal(compareNecklaceMasks(approved, actual).passed, false)
    assert.throws(() => compareNecklaceMasks(approved, {...actual, cameraKey: 'changed'}))
    assert.throws(() => compareNecklaceMasks({...approved, mask: mask.slice().fill(0)}, actual))
    const recentered = {...approved, cameraKey: 'changed'}
    assert.throws(() => compareNecklaceMasks(recentered, recentered))
    const tip = new Vector3(0, -0.04, 0).project(camera)
    assert.ok(Math.abs(tip.y + 0.625) < 1e-6)
  }
})

test('a color-only fault remains visible inside an unchanged silhouette', () => {
  const interior = Uint8Array.of(0, 1)
  const original = Uint8Array.of(0, 0, 0, 255, 160, 80, 40, 255)
  const repeat = original.slice().fill(255, 0, 4)
  assert.equal(necklaceColorError(original, repeat, interior), 0)
  repeat[4] = 40
  assert.equal(necklaceColorError(original, repeat, interior), 40)
  assert.throws(() => necklaceColorError(original, repeat, interior.slice().fill(0)))
})

test('normalized profiles can hide a 12 mm shift and a 25% scale error', () => {
  const approved = necklaceGlb()
  const original = approved.slice()
  const id = 'node:0/primitive:0'
  const query = {components: [{id}], referenceIds: [id]}
  const identities = new Set()
  for (const options of [{}, {offsetMm: 12}, {scale: 1.25}, {wrongDye: true}]) {
    const bytes = necklaceGlb(options)
    const {fingerprint} = inspectGLB(bytes)
    const [report] = auditGLB(bytes, query, approved).reports
    assert.ok(report && 'comparison' in report && report.comparison)
    assert.equal(report.partId, 'p' + fingerprint + '-0')
    identities.add(report.partId)
    const {silhouettes, boundsDelta, changed} = report.comparison
    assert.ok(silhouettes.front !== null && silhouettes.front > 0.97)
    if (options.offsetMm) assert.ok(Math.abs(boundsDelta[0][0] - 0.012) < 1e-6)
    if (options.scale) assert.ok(Math.abs(boundsDelta[0][1] + 0.01) < 1e-6)
    assert.equal(Boolean(changed.materialFactors), Boolean(options.wrongDye))
  }
  assert.equal(identities.size, 4)
  assert.deepEqual(approved, original)
})
