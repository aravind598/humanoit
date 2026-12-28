import {diagnosticResult} from './diagnostic-schema.js'
import {diagnose} from './diagnostics.js'
import {Box3, Triangle, Vector3} from 'three'
import {z as schema} from 'zod'

/** @typedef {Readonly<{index?: ArrayLike<number> | null | undefined, world: ArrayLike<number>}>} Surface */

/** Face IDs behind a row's degenerate and non-manifold counts. */
class FaceDefects {
  static limits = {area: 1e-14, corners: 3, pair: 2, shown: 8, step: 1, zero: 0}
  /** @type {import('zod').ZodType<ArrayLike<number>>} */
  static numbers = schema.custom(value => Array.isArray(value) || ArrayBuffer.isView(value))
  static row = schema.object({
    topology: schema.object({degenerate: schema.number(), nonManifoldEdges: schema.number()})
  })
  static surface = schema.object({index: FaceDefects.numbers.nullish(), world: FaceDefects.numbers})
  /** @param {Surface} surface - World space, in metres, of an already validated surface. */
  constructor({index, world}) {
    const {corners} = FaceDefects.limits
    this.index = index ?? Array.from({length: world.length / corners}, (_unused, id) => id)
    this.world = world
  }
  /**
   * @param {unknown} audit - Result of `diagnose`.
   * @param {unknown} row - Inspector row with its topology counts.
   * @param {unknown} surface - World positions and optional index.
   * @returns {unknown} The validated audit, with `defects` if the counts show any.
   */
  static attach(audit, row, surface) {
    const checked = diagnosticResult.parse(audit)
    if ('layout' in checked) {
      const {degenerate, nonManifoldEdges} = FaceDefects.row.parse(row).topology
      if (degenerate + nonManifoldEdges > FaceDefects.limits.zero) {
        Object.assign(checked, {defects: new FaceDefects(FaceDefects.surface.parse(surface)).examples()})
      }
    }
    return checked
  }
  /**
   * @param {number} face - Face ID.
   * @returns {readonly number[]} One key per edge by shared vertex index, or none for a face `inspectSurface` counts as collapsed.
   */
  edges(face) {
    const {area, corners, step} = FaceDefects.limits,
      ids = Array.from({length: corners}, (_unused, corner) => this.index[face * corners + corner] ?? corner),
      [first, second, third] = ids.map(id => new Vector3().fromArray(this.world, id * corners))
    if (new Triangle(first, second, third).getArea() <= area) {
      return []
    }
    // The key is unique per vertex pair, because world holds more values than there are vertices.
    return ids.map((id, corner) => {
      const next = ids[(corner + step) % corners] ?? id
      return Math.min(id, next) * this.world.length + Math.max(id, next)
    })
  }
  /** @returns {{degenerate: readonly number[], nonManifold: readonly number[]}} Lowest face IDs, at most eight each. */
  examples() {
    const {corners, pair, shown, step, zero} = FaceDefects.limits,
      faces = Array.from({length: this.index.length / corners}, (_unused, face) => face),
      /** @type {Map<number, number>} - Faces per edge. */
      uses = new Map()
    for (const key of faces.flatMap(face => this.edges(face))) {
      uses.set(key, (uses.get(key) ?? zero) + step)
    }
    return {
      degenerate: faces.filter(face => this.edges(face).length === zero).slice(zero, shown),
      nonManifold: faces
        .filter(face => this.edges(face).some(key => (uses.get(key) ?? zero) > pair))
        .slice(zero, shown)
    }
  }
}

// Never forward arbitrary scene metadata, URLs or file paths.
export const label = s => (typeof s === 'string' && /^[\p{L}\p{N} _().-]{1,64}$/u.test(s) ? s : null)
const finite = p => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)
const bounds = b => (b.isEmpty() ? null : [b.min.toArray(), b.max.toArray()])

export function inspectSurface(
  {local, world, index, bind, reference = 'rest-world to posed-world'},
  query,
  detail
) {
  const count = local.length / 3,
    corners = index?.length ?? count
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3(),
    q = new Vector3()
  const localBox = new Box3(),
    worldBox = new Box3(),
    region = new Box3()
  const point = query.point && new Vector3(...query.point)
  const window = query.region && new Box3(...query.region.map(v => new Vector3(...v)))
  let invalidVertices = 0,
    peak = 0,
    sum = 0,
    samples = 0,
    inside = 0
  for (let i = 0; i < world.length; i += 3) {
    a.fromArray(local, i)
    b.fromArray(world, i)
    if (!finite(a) || !finite(b)) {
      invalidVertices++
      continue
    }
    localBox.expandByPoint(a)
    worldBox.expandByPoint(b)
    if (window?.containsPoint(b)) {
      inside++
      region.expandByPoint(b)
    }
    if (bind && finite(c.fromArray(bind, i))) {
      const d = b.distanceToSquared(c)
      peak = Math.max(peak, d)
      sum += d
      samples++
    }
  }
  const result = {
    vertices: count,
    triangles: Math.floor(corners / 3),
    invalidVertices,
    localBounds: bounds(localBox),
    worldBounds: bounds(worldBox),
    coordinateDelta: samples
      ? {reference, samples, max: Math.sqrt(peak), rms: Math.sqrt(sum / samples)}
      : null
  }
  if (!detail) {
    return result
  }
  if (window) {
    result.region = {vertices: inside, worldBounds: bounds(region)}
  }
  const landmarks = (query.vertices ?? []).map(i =>
    i < count && finite(a.fromArray(world, i * 3)) ? a.toArray() : null
  )
  result.landmarks = landmarks
  if (landmarks.length === 2 && landmarks.every(Boolean)) {
    result.distance = a.fromArray(landmarks[0]).distanceTo(b.fromArray(landmarks[1]))
  }
  if (corners > 1200000) {
    return {...result, unavailable: 'Triangle analysis exceeds 400k faces.'}
  }
  const edges = new Map(),
    triangle = new Triangle(a, b, c)
  let invalidIndices = 0,
    degenerate = 0,
    skipped = 0,
    nearest = null
  let maxEdgeLengthChange = null
  function length(data, i, j) {
    const x = data[i] - data[j],
      y = data[i + 1] - data[j + 1],
      z = data[i + 2] - data[j + 2]
    return Math.sqrt(x * x + y * y + z * z)
  }
  function edge(i, j) {
    const key = Math.min(i, j) * count + Math.max(i, j)
    const prior = edges.get(key) ?? 0
    if (bind && !prior) {
      const change = Math.abs(length(world, i * 3, j * 3) - length(bind, i * 3, j * 3))
      if (Number.isFinite(change)) {
        maxEdgeLengthChange = Math.max(maxEdgeLengthChange ?? 0, change)
      }
    }
    edges.set(key, prior + 1)
  }
  for (let k = 0; k + 2 < corners; k += 3) {
    const i = index ? index[k] : k,
      j = index ? index[k + 1] : k + 1,
      l = index ? index[k + 2] : k + 2
    const bad = Number(i >= count) + Number(j >= count) + Number(l >= count)
    invalidIndices += bad
    if (
      bad ||
      !finite(a.fromArray(world, i * 3)) ||
      !finite(b.fromArray(world, j * 3)) ||
      !finite(c.fromArray(world, l * 3))
    ) {
      skipped++
      continue
    }
    if (triangle.getArea() <= 1e-14) {
      degenerate++
      continue
    }
    edge(i, j)
    edge(j, l)
    edge(l, i)
    if (point) {
      triangle.closestPointToPoint(point, q)
      const distance = point.distanceTo(q)
      if (!nearest || distance < nearest.distance) {
        nearest = {distance, world: q.toArray(), triangle: k / 3, indices: [i, j, l]}
      }
    }
  }
  let boundaryEdges = 0,
    nonManifoldEdges = 0
  for (const n of edges.values()) {
    if (n === 1) {
      boundaryEdges++
    }
    if (n > 2) {
      nonManifoldEdges++
    }
  }
  result.maxEdgeLengthChange = maxEdgeLengthChange
  result.topology = {
    invalidIndices,
    skipped,
    degenerate,
    boundaryEdges,
    nonManifoldEdges,
    trailingCorners: corners % 3
  }
  if (point) {
    result.nearest = nearest
  }
  return result
}

export function report(source, items, query) {
  const {id, offset = 0} = query
  const audit = query.audit || query.budget || query.against || query.zone || query.poses || query.baseline
  if ((query.vertices || query.point || query.region || audit) && !id) {
    throw Error('Select a component ID first.')
  }
  if (query.region?.[0].some((n, i) => n > query.region[1][i])) {
    throw Error('Invalid region bounds.')
  }
  const page = id ? items.filter(x => x.id === id) : items.slice(offset, offset + 8)
  let budget = 1500000
  const rows = page.map(({read, ...row}) => {
    if (!read) {
      return row
    }
    if ((budget -= row.vertices) < 0) {
      return {...row, unavailable: 'Page vertex budget exceeded. Select a smaller component.'}
    }
    try {
      let surface
      const result = {
        ...row,
        ...read(
          !!id,
          audit
            ? data => {
                surface = data
              }
            : null
        )
      }
      if (surface) {
        try {
          Object.assign(result, {
            audit: FaceDefects.attach(diagnose(source, result, surface, query, items), result, surface)
          })
        } catch {
          Object.assign(result, {audit: {unavailable: 'Could not analyse this surface.'}})
        }
      }
      return result
    } catch {
      return {...row, unavailable: 'Unsupported or malformed geometry.'}
    }
  })
  return {
    version: 1,
    source,
    units: 'm',
    axes: 'Y up',
    confidence:
      'CPU geometry only. Open seams and boundaries can be intentional. Unsigned distances do not establish collision freedom.',
    count: items.length,
    next: !id && offset + rows.length < items.length ? offset + rows.length : null,
    rows,
    ...(id && !rows.length && {unavailable: 'Unknown component ID.'})
  }
}
