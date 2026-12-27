import {Vector3} from 'three'
import {prepareSurface} from './surface-clearance.js'

// Three orthographic binary masks. Shared scale within each model, centred on its bounds.
function silhouette({world, index}, bounds, axes) {
  const size = Math.max(...bounds[1].map((v, i) => v - bounds[0][i]))
  if (!(size > 0)) return null
  const mask = new Uint32Array(32),
    p = new Float64Array(6)
  let steps = 0
  for (let k = 0; k + 2 < (index?.length ?? world.length / 3); k += 3) {
    for (let i = 0; i < 6; i++) {
      const axis = axes[i % 2],
        j = k + (i >> 1)
      p[i] =
        16 +
        (32 * (world[3 * (index ? index[j] : j) + axis] - (bounds[0][axis] + bounds[1][axis]) / 2)) / size
    }
    const [a, b, c, d, e, f] = p
    const det = (c - a) * (f - b) - (d - b) * (e - a)
    if (Math.abs(det) < 1e-10) continue
    const left = Math.max(0, Math.ceil(Math.min(a, c, e) - 0.5)),
      right = Math.min(31, Math.floor(Math.max(a, c, e) - 0.5))
    const top = Math.max(0, Math.ceil(Math.min(b, d, f) - 0.5)),
      bottom = Math.min(31, Math.floor(Math.max(b, d, f) - 0.5))
    for (let y = top; y <= bottom; y++)
      for (let x = left; x <= right; x++) {
        if (++steps > 2000000) return null
        const u = ((x + 0.5 - a) * (f - b) - (y + 0.5 - b) * (e - a)) / det
        const v = ((y + 0.5 - b) * (c - a) - (x + 0.5 - a) * (d - b)) / det
        if (u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9) mask[y] |= 1 << x
      }
  }
  return Array.from(mask)
}

function profile(row, surface) {
  return {
    bounds: row.worldBounds,
    vertices: row.vertices,
    triangles: row.triangles,
    joints: row.skin?.joints ?? null,
    morphs: surface.morphCount ?? row.morphCount ?? null,
    uv: row.uv.length,
    normal: row.normal,
    tangent: row.tangent,
    materials: surface.materialCount ?? surface.finishes?.length ?? 0,
    pbr: (surface.finishes ?? []).map(m => [
      m.metallic,
      m.roughness,
      m.opacity,
      m.mode,
      m.doubleSided,
      m.channels,
      m.color
    ]),
    masks: [
      [0, 1],
      [2, 1],
      [0, 2]
    ].map(axes => silhouette(surface, row.worldBounds, axes))
  }
}

function intersectionOverUnion(a, b) {
  if (!a || !b) return null
  let common = 0,
    total = 0
  for (let i = 0; i < 32; i++)
    for (let j = 0; j < 32; j++) {
      if (a[i] & b[i] & (1 << j)) common++
      if ((a[i] | b[i]) & (1 << j)) total++
    }
  return total ? common / total : null
}

function deviation(a, b) {
  const tree = prepareSurface(b),
    p = new Vector3(),
    hit = {}
  if (!tree) return null
  const n = a.world.length / 3,
    samples = Math.min(n, 512)
  let sum = 0,
    max = -1,
    vertex = null
  for (let i = 0; i < samples; i++) {
    const j = Math.floor((i * n) / samples)
    if (!tree.closestPointToPoint(p.fromArray(a.world, j * 3), hit)) return null
    sum += hit.distance ** 2
    if (hit.distance > max) {
      max = hit.distance
      vertex = j
    }
  }
  return {samples, rms: Math.sqrt(sum / samples), max, vertex}
}

function compareProfiles(a, b, surface, other) {
  const changed = {}
  for (const k of ['vertices', 'triangles', 'joints', 'morphs', 'uv', 'normal', 'tangent', 'materials'])
    if (a[k] !== b[k]) changed[k] = {reference: b[k], current: a[k]}
  if (JSON.stringify(a.pbr) !== JSON.stringify(b.pbr)) changed.materialFactors = true
  const boundsDelta = a.bounds.map((v, k) => v.map((x, i) => x - b.bounds[k][i]))
  const silhouettes = Object.fromEntries(
    ['front', 'side', 'top'].map((key, i) => [key, intersectionOverUnion(a.masks[i], b.masks[i])])
  )
  return {
    changed,
    boundsDelta,
    silhouettes,
    surface: other
      ? {currentToReference: deviation(surface, other), referenceToCurrent: deviation(other, surface)}
      : null
  }
}

export {compareProfiles, profile}
