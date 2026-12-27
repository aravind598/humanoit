import assert from 'node:assert/strict'
import {Box3, ExtrudeGeometry, Shape, Vector3, OrthographicCamera} from 'three'
import {writeGlb} from '../../src/rig/sparse.js'

// Authored in mm around the suspension point. The narrow V joins the pendant.
function necklaceGlb({missingTab = false, scale = 1, offsetMm = 0, wrongDye = false, steps = 1} = {}) {
  const shape = new Shape()
  shape.moveTo(-18, 0)
  shape.lineTo(-15, 0)
  shape.lineTo(0, -19)
  shape.lineTo(15, 0)
  shape.lineTo(18, 0)
  shape.lineTo(3, -21)
  shape.lineTo(8, -26)
  if (!missingTab) {
    shape.lineTo(14, -26)
    shape.lineTo(14, -32)
    shape.lineTo(8, -32)
  }
  shape.lineTo(0, -40)
  shape.lineTo(-8, -26)
  shape.lineTo(-3, -21)
  shape.closePath()
  const geometry = new ExtrudeGeometry(shape, {depth: 4, bevelEnabled: false, steps})
  const metres = scale / 1000
  geometry.translate(0, 0, -2).scale(metres, metres, metres)
  geometry.computeBoundingBox()
  const positions = geometry.getAttribute('position')
  const bytes = new Uint8Array(positions.array.buffer)
  const bounds = geometry.boundingBox
  assert.ok(bounds)
  return writeGlb(
    {
      asset: {version: '2.0'},
      scene: 0,
      scenes: [{nodes: [0]}],
      nodes: [{name: 'Necklace', mesh: 0, translation: [offsetMm / 1000, 0, 0]}],
      meshes: [{primitives: [{attributes: {POSITION: 0}, material: 0}]}],
      materials: [
        {
          pbrMetallicRoughness: {
            metallicFactor: 0,
            baseColorFactor: wrongDye ? [0.05, 0.1, 0.8, 1] : [0.8, 0.45, 0.08, 1]
          }
        }
      ],
      buffers: [{byteLength: bytes.length}],
      bufferViews: [{buffer: 0, byteLength: bytes.length, target: 34962}],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          type: 'VEC3',
          count: positions.count,
          min: bounds.min.toArray(),
          max: bounds.max.toArray()
        }
      ]
    },
    bytes
  )
}

// Only this provider boundary is simulated. Invalid calls and retries count too.
/** @param {string} partId */
function necklaceProvider(partId, {wrongScale = false} = {}) {
  let calls = 0
  return {
    get calls() {
      return calls
    },
    /** @param {{partId:string, views:string[]}} request */
    generate(request) {
      calls++
      assert.equal(calls, 1, 'unexpected retry')
      assert.deepEqual(request, {partId, views: ['front', 'left']})
      return necklaceGlb({steps: 2, scale: wrongScale ? 1.25 : 1})
    }
  }
}

// Coordinates are metres in the original joint frame. Do not recenter or rescale.
// Use extrema on the two suspension ends, pendant bottom and right-hand tab.
/** @param {Iterable<Vector3>} points */
function necklaceMeasurements(points) {
  const vertices = Array.from(points)
  assert.ok(vertices.length && vertices.every(point => point.toArray().every(Number.isFinite)))
  /** @param {'x'|'y'} axis @param {1|-1} direction @param {Vector3[]} candidates */
  function edgeBounds(axis, direction, candidates) {
    let extreme = -Infinity
    for (const point of candidates) extreme = Math.max(extreme, direction * point[axis])
    // Use a 1 mm band so slight rotation cannot exclude the opposite corner.
    const edge = new Box3()
    for (const point of candidates) {
      if (extreme - direction * point[axis] <= 0.001) edge.expandByPoint(point)
    }
    return edge
  }
  const top = edgeBounds('y', 1, vertices)
  const anchor = top.getCenter(new Vector3())
  const ends = vertices.filter(point => top.containsPoint(point))
  const left = new Box3().setFromPoints(ends.filter(point => point.x < anchor.x))
  const right = new Box3().setFromPoints(ends.filter(point => point.x > anchor.x))
  const tip = edgeBounds('y', -1, vertices).getCenter(new Vector3())
  const pendant = vertices.filter(point => point.y < anchor.y - 0.018)
  assert.ok(pendant.length, 'missing pendant')
  const tab = edgeBounds('x', 1, pendant).getCenter(new Vector3())
  const depth = new Box3().setFromPoints(pendant).getSize(new Vector3()).z
  const lengthMm = anchor.distanceTo(tip) * 1000
  const errorsMm = {
    left: left.getCenter(new Vector3()).distanceTo(new Vector3(-0.0165, 0, 0)) * 1000,
    right: right.getCenter(new Vector3()).distanceTo(new Vector3(0.0165, 0, 0)) * 1000,
    depth: Math.abs(depth - 0.004) * 1000,
    anchor: anchor.length() * 1000,
    tip: tip.distanceTo(new Vector3(0, -0.04, 0)) * 1000,
    tab: tab.distanceTo(new Vector3(0.014, -0.029, 0)) * 1000,
    length: Math.abs(lengthMm - 40)
  }
  return {lengthMm, errorsMm, passed: Object.values(errorsMm).every(error => error <= 1)}
}

/** @typedef {{view:'front'|'left'|'threeQuarter', cameraKey:string, mask:Uint8Array}} Capture */
/** @param {Capture} approved @param {Capture} observed */
function compareNecklaceMasks(approved, observed) {
  assert.equal(observed.view, approved.view)
  const camera = necklaceCamera(approved.view)
  const expectedKey = JSON.stringify([camera.matrixWorld.elements, camera.projectionMatrix.elements])
  assert.equal(approved.cameraKey, expectedKey)
  assert.equal(observed.cameraKey, approved.cameraKey)
  assert.equal(approved.mask.length, 512 * 512)
  assert.equal(observed.mask.length, approved.mask.length)
  let intersection = 0
  let union = 0
  let expected = 0
  for (let i = 0; i < approved.mask.length; i++) {
    const reference = approved.mask[i] !== 0
    const actual = observed.mask[i] !== 0
    if (reference) expected++
    if (reference && actual) intersection++
    if (reference || actual) union++
  }
  assert.ok(expected, 'empty reference')
  const iou = intersection / union
  return {iou, passed: iou >= (approved.view === 'left' ? 0.95 : 0.97)}
}

// Fixed orthographic crop in the anchor frame. Only pass front and left to the provider.
const necklaceCameras = Object.freeze({
  front: 0,
  left: -90,
  threeQuarter: 45
})

/** @param {keyof typeof necklaceCameras} view */
function necklaceCamera(view) {
  const yaw = (necklaceCameras[view] * Math.PI) / 180
  const camera = new OrthographicCamera(-0.032, 0.032, 0.032, -0.032, 0.01, 1)
  camera.position.set(0.2 * Math.sin(yaw), -0.02, 0.2 * Math.cos(yaw))
  camera.lookAt(0, -0.02, 0)
  camera.updateMatrixWorld()
  return camera
}

/** Mean absolute RGB channel difference on fixed reference interior pixels.
 * @param {Uint8Array} reference @param {Uint8Array} actual @param {Uint8Array} interior
 */
function necklaceColorError(reference, actual, interior) {
  assert.equal(reference.length, interior.length * 4)
  assert.equal(actual.length, reference.length)
  const expectedPixels = new DataView(reference.buffer, reference.byteOffset, reference.byteLength)
  const actualPixels = new DataView(actual.buffer, actual.byteOffset, actual.byteLength)
  let samples = 0
  let total = 0
  for (let i = 0; i < interior.length; i++) {
    if (!interior[i]) continue
    for (let channel = 0; channel < 3; channel++) {
      const offset = i * 4 + channel
      total += Math.abs(expectedPixels.getUint8(offset) - actualPixels.getUint8(offset))
      samples++
    }
  }
  assert.ok(samples, 'empty interior')
  return total / samples
}

export {
  compareNecklaceMasks,
  necklaceCamera,
  necklaceCameras,
  necklaceColorError,
  necklaceGlb,
  necklaceMeasurements,
  necklaceProvider
}
