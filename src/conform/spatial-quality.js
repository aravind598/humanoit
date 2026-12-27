import {DoubleSide, Ray, Triangle, Vector3} from 'three'
import {inside, prepareSurface} from './surface-clearance.js'

const at = (surface, k) => (surface.index ? surface.index[k] : k)
const count = surface => Math.floor((surface.index?.length ?? surface.world.length / 3) / 3)
function triangle(surface, i, triangleBuffer) {
  const k = i * 3
  triangleBuffer.a.fromArray(surface.world, 3 * at(surface, k))
  triangleBuffer.b.fromArray(surface.world, 3 * at(surface, k + 1))
  triangleBuffer.c.fromArray(surface.world, 3 * at(surface, k + 2))
  return triangleBuffer
}

// Dihedral angle is a local crease indicator. Never weld coincident vertices.
/**
 * @param {import('./character-quality.js').Surface} surface
 * @param {{componentVertex?:number,material?:number,creaseDegrees?:number,
 *   near?:{point:[number,number,number],radius:number}}} [select]
 * @param {boolean} [closed]
 */
function spatial(surface, select = {}, closed = false) {
  const faceCount = count(surface),
    vertices = surface.world.length / 3
  const edges = new Map(),
    normals = new Float32Array(faceCount * 3),
    angles = new Float32Array(faceCount)
  const parent = Int32Array.from({length: vertices}, (_, i) => i)
  function root(i) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  const triangleBuffer = new Triangle(),
    normal = new Vector3(),
    probe = new Vector3(),
    direction = new Vector3()
  const repeated = new Set(),
    nonManifold = [],
    degenerate = []
  let peak = null
  for (let i = 0; i < faceCount; i++) {
    triangle(surface, i, triangleBuffer)
    if (triangleBuffer.getArea() <= 1e-14) {
      if (degenerate.length < 8) degenerate.push(i)
      continue
    }
    triangleBuffer.getNormal(normal).toArray(normals, i * 3)
    for (let j = 0; j < 3; j++) {
      const a = at(surface, 3 * i + j),
        b = at(surface, 3 * i + ((j + 1) % 3))
      parent[root(b)] = root(a)
      const key = Math.min(a, b) * vertices + Math.max(a, b),
        other = edges.get(key)
      if (other === undefined) {
        edges.set(key, i)
        continue
      }
      if (repeated.has(key) && nonManifold.length < 8) nonManifold.push(i)
      repeated.add(key)
      const degrees =
        (Math.acos(
          Math.max(
            -1,
            Math.min(
              1,
              probe
                .fromArray(normals, 3 * other)
                .normalize()
                .dot(normal)
            )
          )
        ) *
          180) /
        Math.PI
      angles[i] = Math.max(angles[i], degrees)
      angles[other] = Math.max(angles[other], degrees)
      if (!peak || degrees > peak.degrees) peak = {degrees, faces: [other, i], edge: [a, b]}
    }
  }
  const tree = closed ? prepareSurface(surface) : null,
    faces = []
  const point = select.near && new Vector3(...select.near.point)
  let matches = 0,
    minSpan = null,
    rays = 0
  for (let i = 0; i < faceCount; i++) {
    if (
      select.componentVertex != null &&
      (select.componentVertex >= vertices || root(at(surface, 3 * i)) !== root(select.componentVertex))
    )
      continue
    if (select.material != null && select.material !== surface.materialAt?.(i)) continue
    if (select.creaseDegrees != null && angles[i] < select.creaseDegrees) continue
    triangle(surface, i, triangleBuffer)
    if (triangleBuffer.getArea() <= 1e-14) continue
    if (point && triangleBuffer.closestPointToPoint(point, probe).distanceTo(point) > select.near.radius)
      continue
    if (matches++ < 12)
      faces.push({face: i, vertices: [0, 1, 2].map(j => at(surface, i * 3 + j)), degrees: angles[i]})
    if (!tree || (matches - 1) % Math.max(1, Math.ceil(faceCount / 128)) !== 0) continue
    triangleBuffer.getMidpoint(probe)
    triangleBuffer.getNormal(normal)
    for (const sign of [1, -1]) {
      rays++
      const hit = tree.raycastFirst(
        new Ray(probe, direction.copy(normal).multiplyScalar(sign)),
        DoubleSide,
        1e-7
      )
      if (hit && (!minSpan || hit.distance < minSpan.metres))
        minSpan = {metres: hit.distance, face: i, opposite: hit.faceIndex}
    }
  }
  return {
    nonManifold,
    degenerate,
    peakCrease: peak,
    selection: {matches, faces},
    normalSpan: {
      rays,
      minSpan,
      method: closed
        ? 'Sampled normal chord. Nearby shells and concavities can shorten it.'
        : 'Unavailable for open or invalid surfaces.'
    }
  }
}

// Pick by area within each stratum. A fixed midpoint aliases alternating inside/outside faces.
// This estimates source surface area inside the target, not intersection volume.
function penetration(surface, tree, closed, limit) {
  if (!closed) return {unavailable: 'Inside area requires a closed target.'}
  if (!tree) return {unavailable: 'Target exceeds acceleration budget.'}
  const faceCount = count(surface),
    strata = Math.min(faceCount, limit),
    triangleBuffer = new Triangle(),
    probe = new Vector3(),
    hit = {}
  let total = 0,
    area = 0,
    samples = 0,
    deepest = null
  const examples = [],
    budget = {remaining: 500000}
  let seed = 123456789
  for (let k = 0; k < strata; k++) {
    const start = Math.floor((faceCount * k) / strata),
      end = Math.floor((faceCount * (k + 1)) / strata)
    let weight = 0
    for (let j = start; j < end; j++) weight += triangle(surface, j, triangleBuffer).getArea()
    total += weight
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    let remainingArea = (weight * seed) / 4294967296
    let i = start
    while (i < end - 1) {
      remainingArea -= triangle(surface, i, triangleBuffer).getArea()
      if (remainingArea < 0) break
      i++
    }
    triangle(surface, i, triangleBuffer)
    let within = 0
    for (const corner of [triangleBuffer.a, triangleBuffer.b, triangleBuffer.c]) {
      triangleBuffer.getMidpoint(probe).lerp(corner, 0.5)
      samples++
      const withinShell = inside(tree, probe, budget)
      if (withinShell == null) return {unavailable: 'Parity work limit reached.'}
      if (!withinShell || !tree.closestPointToPoint(probe, hit) || hit.distance <= 1e-7) continue
      within++
      if (!deepest || hit.distance > deepest.depth)
        deepest = {face: i, depth: hit.distance, point: probe.toArray(), target: hit.point.toArray()}
    }
    if (within && examples.length < 8) examples.push({face: i, inside: within})
    area += (weight * within) / 3
  }
  return {
    samples,
    sourceAreaM2: total,
    estimatedInsideM2: Math.min(total, area),
    deepest,
    examples,
    method: 'Stratified triangle quadrature and two-ray parity. Thin intersections can be missed.'
  }
}

export {penetration, spatial}
