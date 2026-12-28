import {BufferAttribute, BufferGeometry, Matrix4, Plane, Ray, Triangle, Vector3} from 'three'
import {MeshBVH} from 'three-mesh-bvh'

/** @typedef {Readonly<{distance: number, facing: number}>} Hit */
/** @typedef {Readonly<Pick<Triangle, 'getBarycoord' | 'getPlane'>>} Face */
/** @typedef {Readonly<{right: number, toward: number, up: number}>} Axes */

// `slack` is barycentric at edges and metres between coincident hits.
const limits = {hits: 128, lone: 1, none: 0, pair: 2, slack: 1e-7},
  // Each parity direction has a spare, for when it grazes an edge or corner.
  rays = [
    {main: {right: 1, toward: 0.193, up: 0.372}, spare: {right: 0.271, toward: 1, up: -0.457}},
    {main: {right: -0.219, toward: 0.411, up: 1}, spare: {right: -1, toward: 0.337, up: -0.613}}
  ].map(
    /** @type {(pair: Readonly<{main: Axes, spare: Axes}>) => {main: Vector3, spare: Vector3}} */
    ({main, spare}) => ({
      main: new Vector3(main.right, main.up, main.toward).normalize(),
      spare: new Vector3(spare.right, spare.up, spare.toward).normalize()
    })
  ),
  /**
   * Coincident faces facing the same way are flush or duplicated shells, or a flipped touching
   * shell. Opposite pairs, such as touching solids, are ordinary crossings.
   * @type {(hits: readonly Hit[]) => boolean}
   */
  sameFacing = hits =>
    hits.some(({distance}) => {
      let facing = limits.none
      for (const other of hits) {
        if (Math.abs(other.distance - distance) <= limits.slack) {
          facing += other.facing
        }
      }
      return Math.abs(facing) > limits.lone
    }),
  /**
   * Parity of one ray. A hit on an edge or corner belongs to several triangles, so it marks the ray
   * `grazed` instead of being counted. `stopped` means the parity is unknown.
   * @type {(tree: Readonly<Pick<MeshBVH, 'shapecast'>>, ray: Readonly<{origin: Readonly<Vector3>, direction: Readonly<Vector3>}>, spent: () => boolean) => {grazed: boolean, odd: boolean, stopped: boolean}}
   */
  trace = (tree, {direction, origin}, spent) => {
    const bary = new Vector3(),
      /** @type {{grazed: boolean, hits: Hit[]}} */
      found = {grazed: false, hits: []},
      plane = new Plane(),
      point = new Vector3(),
      ray = new Ray(origin, direction),
      /** @type {(face: Face) => boolean} - True stops the traversal. */
      visit = face => {
        if (spent()) {
          return true
        }
        // Plane, then barycentric, so shared edges do not leak, barring rounding on needle triangles.
        if (!ray.intersectPlane(face.getPlane(plane), point) || !face.getBarycoord(point, bary)) {
          return false
        }
        const least = Math.min(bary.x, bary.y, bary.z)
        found.grazed = Math.abs(least) <= limits.slack
        if (least > limits.slack) {
          found.hits.push({
            distance: point.distanceTo(origin),
            facing: Math.sign(plane.normal.dot(direction))
          })
        }
        return found.grazed || found.hits.length > limits.hits
      }
    // The traversal stops on a graze, a spent budget or too many hits.
    if (
      tree.shapecast({intersectsBounds: ray.intersectsBox.bind(ray), intersectsTriangle: visit}) ||
      sameFacing(found.hits)
    ) {
      return {grazed: found.grazed, odd: false, stopped: true}
    }
    return {grazed: false, odd: found.hits.length % limits.pair === limits.lone, stopped: false}
  }

// Build private acceleration structures. Never let BVH construction reorder editor indices.
export function prepareSurface({world, index}) {
  const count = world.length / 3,
    corners = index?.length ?? count
  if (
    !corners ||
    corners % 3 ||
    corners > 600000 ||
    count > 250000 ||
    !world.every(Number.isFinite) ||
    index?.some(i => i >= count)
  ) {
    return null
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(world.slice(), 3))
  g.setIndex(
    new BufferAttribute(index ? Uint32Array.from(index) : Uint32Array.from({length: count}, (_, i) => i), 1)
  )
  return new MeshBVH(g, {indirect: true})
}

/**
 * Ray parity: one even ray is outside, two odd rays are inside. A ray that grazes an edge or
 * corner gives way to its spare. Dense overlapping shells can generate unbounded all-hit arrays,
 * so all rays and samples share a work limit. Unknown must never mean outside.
 * @param {MeshBVH} tree - Acceleration structure of a closed surface.
 * @param {Vector3} p - Sample, off the surface.
 * @param {{remaining:number}} budget - Triangle tests left, consumed here.
 * @returns {boolean|null} - `null` past the work limit or 128 hits on a ray, where coincident
 * surfaces face the same way, or when a ray and its spare both meet an edge or corner.
 */
export function inside(tree, p, budget) {
  /** @type {() => boolean} */
  const spent = () => {
    budget.remaining -= limits.lone
    return budget.remaining < limits.none
  }
  for (const {main, spare} of rays) {
    let cast = trace(tree, {direction: main, origin: p}, spent)
    if (cast.grazed) {
      cast = trace(tree, {direction: spare, origin: p}, spent)
    }
    const {odd, stopped} = cast
    if (stopped) {
      return null
    }
    if (!odd) {
      return false
    }
  }
  return true
}

export function clearance(source, target, closed, region) {
  // Pose probes can collapse a triangle even when the original mesh was valid.
  const tri = new Triangle(),
    at = k => source.index?.[k] ?? k
  for (let k = 0; k + 2 < (source.index?.length ?? source.world.length / 3); k += 3) {
    tri.a.fromArray(source.world, 3 * at(k))
    tri.b.fromArray(source.world, 3 * at(k + 1))
    tri.c.fromArray(source.world, 3 * at(k + 2))
    if (tri.getArea() <= 1e-14) {
      return {unavailable: 'Degenerate source face. Contact omitted.'}
    }
  }
  const tree = prepareSurface(source)
  if (!tree || !target) {
    return {
      unavailable:
        'Need finite indexed or sequential triangles within 200k faces and 250k vertices per surface.'
    }
  }
  let checks = 0,
    contact = false
  const examples = []
  tree.bvhcast(target, new Matrix4(), {
    intersectsTriangles(a, b, i, j) {
      if (++checks > 150000) {
        return true
      }
      if (!a.intersectsTriangle(b)) {
        return false
      }
      contact = true
      const face = tree.resolveTriangleIndex(i)
      examples.push([source.faceIds?.[face] ?? face, target.resolveTriangleIndex(j)])
      return examples.length === 4
    }
  })
  const {world, index} = source,
    indices = index ? Array.from(new Set(index)) : null
  const n = indices?.length ?? world.length / 3,
    p = new Vector3(),
    hit = {}
  const budget = {remaining: 500000}
  let nearest = null,
    deepest = null,
    insideSamples = 0,
    samples = 0
  for (let k = 0; k < Math.min(n, 256); k++) {
    const j = Math.floor((k * n) / Math.min(n, 256)),
      i = indices ? indices[j] : j
    p.fromArray(world, i * 3)
    if (!target.closestPointToPoint(p, hit)) {
      continue
    }
    samples++
    // closestPointToPoint already reports the original face, unlike bvhcast.
    const record = () => ({
      vertex: i,
      distance: hit.distance,
      world: p.toArray(),
      targetWorld: hit.point.toArray(),
      nearRegion: region?.(hit.faceIndex) ?? null
    })
    if (!nearest || hit.distance < nearest.distance) {
      nearest = record()
    }
    const within = closed && hit.distance > 1e-7 && inside(target, p, budget)
    if (within === null) {
      closed = false
      deepest = null
    }
    if (within) {
      insideSamples++
      if (!deepest || hit.distance > deepest.distance) {
        deepest = record()
      }
    }
  }
  return {
    triangleContact: contact ? true : checks > 150000 ? null : false,
    contactExamples: examples,
    samples,
    nearest,
    insideSamples: closed ? insideSamples : null,
    deepest,
    method: closed
      ? 'Two-ray parity at sampled source vertices. Depth is unsigned distance to the target.'
      : 'Open, unverified or over-budget target. No inside estimate. Distances are sampled.'
  }
}
