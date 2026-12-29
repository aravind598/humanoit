import {DoubleSide, MathUtils, Ray, Triangle, Vector3} from 'three'
import {clearance, inside, prepareSurface} from './surface-clearance.js'
import {inspectSurface, report} from './inspection.js'
import {MeshBVH} from 'three-mesh-bvh'
import {z} from 'zod'

/**
 * @typedef {Readonly<{creaseDegrees?: number | undefined, material?: number | undefined, near?: Readonly<{point: readonly [number, number, number], radius: number}> | undefined, vertex?: number | undefined}>} Filter
 * @typedef {readonly Readonly<{start: number, count: number, materialIndex?: number | undefined}>[]} Groups
 * @typedef {Unavailable | {matches: number, examples: readonly Readonly<{face: number, vertices: readonly number[]}>[], faces: readonly number[]}} Selection
 * @typedef {Unavailable | {estimatedSquareMetres: number, totalSquareMetres: number, samples: number, faces: readonly number[]}} InsideArea
 * @typedef {Readonly<{world: ArrayLike<number>, index?: ArrayLike<number> | null | undefined, groups?: Groups | undefined}>} Surface - `world` is a Float32Array or Float64Array of XYZ world positions in metres. `index` lists integer triangle corners. `groups` are three.js geometry groups, counted in corners.
 * @typedef {{unavailable: string}} Unavailable
 * @typedef {Readonly<Record<string, number>>} Topology
 * @typedef {Readonly<{face: number, vertices: readonly number[], measuredEdges: number, crease?: Readonly<{degrees: number, neighbor: number}>}>} Face
 * @typedef {Unavailable | {minSpan: Readonly<{face: number, metres: number, opposite: number}>}} Wall
 * @typedef {Unavailable | {contact: boolean | null, inside: number, samples: number, deepest?: Readonly<{depth: number, vertex: number, faces: readonly number[], world: readonly number[], target: readonly number[], targetFace: number}>}} Penetration
 */

class Mesh {
  static limits = {
    area: 1e-14,
    budget: 500_000,
    examples: 12,
    faces: 200_000,
    groups: 256,
    probes: 1024,
    straight: 180,
    half: 0.5,
    offset: 1e-7,
    pair: 2,
    selected: 128,
    shown: 8,
    skew: 0.25,
    stride: 3,
    vertices: 250_000,
    zero: 0
  }
  static deepest = z.object({
    distance: z.number(),
    nearRegion: z.int(),
    targetWorld: z.array(z.number()).readonly(),
    vertex: z.int(),
    world: z.array(z.number()).readonly()
  })
  static clearance = z.union([
    z.object({unavailable: z.string()}),
    z.object({
      deepest: Mesh.deepest.nullable(),
      insideSamples: z.int().nullable(),
      samples: z.int(),
      triangleContact: z.boolean().nullable()
    })
  ])
  // Strict, so a misspelled filter cannot silently select everything.
  static filter = z.strictObject({
    creaseDegrees: z.number().min(Mesh.limits.zero).max(Mesh.limits.straight).optional(),
    material: z.int().nonnegative().optional(),
    near: z
      .strictObject({
        point: z.tuple([z.number(), z.number(), z.number()]),
        radius: z.number().nonnegative()
      })
      .optional(),
    vertex: z.int().nonnegative().optional()
  })
  static groups = z
    .array(
      z.object({
        count: z.int().nonnegative(),
        materialIndex: z.int().optional(),
        start: z.int().nonnegative()
      })
    )
    .min(Number(true))
    .max(Mesh.limits.groups)
  /** Three irrational steps spread probes along the faces and across each one, repeatably. */
  static steps = {across: 0.6710436067, along: 0.8191725134, up: 0.5497004779}
  static undecided = {unavailable: 'Inside test undecided: work limit or ambiguous geometry.'}
  static unselected = {unavailable: 'Choose 1 to 128 distinct face IDs.'}
  /** @param {Readonly<{world: ArrayLike<number>, index: ArrayLike<number>}>} mesh - Validated positions and corners. */
  constructor({index, world}) {
    this.world = world
    this.index = Uint32Array.from(index)
    this.faces = index.length / Mesh.limits.stride
  }
  /** @type {(surface: Surface) => Mesh | Unavailable} - Untrusted input. A mesh only if finite, in range, bounded. */
  static read({world, index}) {
    const {faces, stride, vertices, zero} = Mesh.limits,
      count = world.length / stride,
      {length} = index ?? {length: count}
    if (
      !(world instanceof Float32Array || world instanceof Float64Array) ||
      !Number.isInteger(count) ||
      count > vertices ||
      length <= zero ||
      length > faces * stride ||
      length % stride !== zero ||
      // The BVH stores Float32, where a huge Float64 becomes infinite.
      !world.every(value => Number.isFinite(Math.fround(value))) ||
      // Float64 keeps fractions and NaN visible until checked.
      !Float64Array.from(index ?? []).every(id => Number.isInteger(id) && id >= zero && id < count)
    ) {
      return {unavailable: 'Invalid surface or size limit exceeded.'}
    }
    return new Mesh({index: index ?? Array.from({length: count}, (unused, id) => id), world})
  }
  /**
   * Local shape of selected faces, in the input's world frame and metres. Never mutates it. Coincident vertices
   * are not welded, so split seams read as open. `faces`: 1 to 128 distinct IDs; omitted: up to 128 evenly spaced.
   * @type {(surface: Surface, faces?: readonly number[]) => ReturnType<Mesh['shape']>}
   */
  static inspectShape = (surface, faces) => {
    const mesh = Mesh.read(surface)
    if (!(mesh instanceof Mesh)) {
      return mesh
    }
    return mesh.shape(mesh.select(faces, Mesh.limits.selected))
  }
  /**
   * Sample how far selected faces reach inside a closed target in the same world frame. Never mutates either
   * input. Depth is the unsigned distance in metres from a sampled vertex (at most 256). Samples never certify
   * freedom from collision: `inside: 0` only says no sampled vertex tested inside, and overlapping target
   * shells can hide or invent depth. `contact` covers only `faces`; null means over budget.
   * @type {(surface: Surface, target: Surface, faces: readonly number[]) => Penetration}
   */
  static samplePenetration = (surface, target, faces) => {
    const mesh = Mesh.read(surface),
      other = Mesh.read(target)
    if (!(mesh instanceof Mesh)) {
      return mesh
    }
    if (!(other instanceof Mesh) || !Mesh.closed(other.topology())) {
      return {unavailable: 'Need a valid closed target.'}
    }
    return mesh.penetration(mesh.select(faces, Mesh.limits.zero), other)
  }
  /**
   * Find sound faces that pass every given filter: the island joined to `vertex` by shared vertex indices, a
   * `material` slot of `surface.groups`, metres `near` a world point, and a minimum crease. A face with no
   * measurable crease never passes `creaseDegrees`. `faces` holds up to 128 evenly spaced matches for the probes.
   * @type {(surface: Surface, filter: Filter) => Selection}
   */
  static selectFaces = (surface, filter) => {
    const mesh = Mesh.read(surface),
      {data} = Mesh.filter.safeParse(filter)
    if (!(mesh instanceof Mesh)) {
      return mesh
    }
    if (!data || (data.vertex ?? Mesh.limits.zero) >= mesh.world.length / Mesh.limits.stride) {
      return {unavailable: 'Invalid face filter.'}
    }
    const groups = Mesh.groups.safeParse(surface.groups).data
    if (typeof data.material === 'number' && !groups) {
      return {unavailable: 'Material slots need 1 to 256 valid groups.'}
    }
    return mesh.matching(data, groups ?? [])
  }
  /**
   * Estimate how much of the source surface lies inside a closed target, in square metres, from 1024 repeatable
   * probes spread by area. An estimate, not a volume or proof of clearance: small overlaps can be missed, and
   * overlapping target shells can hide or invent area.
   * @type {(surface: Surface, target: Surface) => InsideArea}
   */
  static estimateInsideArea = (surface, target) => {
    const mesh = Mesh.read(surface),
      other = Mesh.read(target)
    if (!(mesh instanceof Mesh)) {
      return mesh
    }
    if (!(other instanceof Mesh) || !Mesh.closed(other.topology())) {
      return {unavailable: 'Need a valid closed target.'}
    }
    return mesh.insideArea(other)
  }
  /** @type {(topology: Topology) => boolean} - No open, over-shared or unsound faces. */
  static closed(topology) {
    return Object.values(topology).every(value => value === Mesh.limits.zero)
  }
  /** @returns {Topology} Native counts, by shared vertex index. */
  topology() {
    const {index, world} = this,
      counts = inspectSurface({bind: false, index, local: world, world}, {}, true)
    return z.object({topology: z.record(z.string(), z.int())}).parse(counts).topology
  }
  /** @type {(faces: readonly number[] | undefined, omitted: number) => readonly number[]} - None if invalid. */
  select(faces, omitted) {
    const bound = z.int().nonnegative().lt(this.faces),
      size = Math.min(this.faces, omitted),
      spaced = Array.from({length: size}, (unused, sample) => Math.floor((sample * this.faces) / size)),
      valid = z.array(bound).max(Mesh.limits.selected).default(spaced).safeParse(faces).data ?? []
    return valid.filter(() => new Set(valid).size === valid.length)
  }
  /** @type {(face: number) => number[]} - Vertex IDs of an original face. */
  vertices(face) {
    const start = face * Mesh.limits.stride
    return [...this.index.subarray(start, start + Mesh.limits.stride)]
  }
  /** @type {(face: number) => Triangle} - World-space triangle in metres. */
  triangle(face) {
    const [left, middle, right] = this.vertices(face).map(id =>
      new Vector3().fromArray(this.world, id * Mesh.limits.stride)
    )
    return new Triangle(left, middle, right)
  }
  /** @type {(face: number) => Readonly<{end: number, key: number, start: number}>[]} - Directed edges, undirected key. */
  edges(face) {
    const ids = this.vertices(face),
      radix = this.world.length / Mesh.limits.stride
    return ids.map((start, corner) => {
      const end = ids[(corner + Number(true)) % ids.length] ?? start
      return {end, key: Math.min(start, end) * radix + Math.max(start, end), start}
    })
  }
  /** @type {(ids: readonly number[]) => Map<number, number[]>} - Faces on each edge of a selected face only. */
  adjacent(ids) {
    /** @type {Map<number, number[]>} */
    const buckets = new Map(ids.flatMap(face => this.edges(face)).map(({key}) => [key, []]))
    for (let face = Mesh.limits.zero; face < this.faces; face += Number(true)) {
      for (const {key} of this.edges(face)) {
        const bucket = buckets.get(key)
        if (bucket) {
          bucket.push(face)
        }
      }
    }
    return buckets
  }
  /** @type {(filter: Filter, groups: Groups) => Selection} - Filters combine. Cheap ones run first. */
  matching({creaseDegrees, material, near, vertex}, groups) {
    const center = new Vector3().fromArray(near?.point ?? []),
      radius = near?.radius ?? Infinity,
      /** @type {(face: number) => boolean} - Checks a face's own slot and distance. */
      passes = face => {
        const corner = face * Mesh.limits.stride
        return (
          (typeof material !== 'number' ||
            groups.some(
              ({count, materialIndex, start}) =>
                materialIndex === material && corner >= start && corner < start + count
            )) &&
          (!near ||
            this.triangle(face).closestPointToPoint(center, new Vector3()).distanceTo(center) <= radius)
        )
      },
      // Collapsed faces often stitch separate strips together, so they match and join nothing.
      sound = Array.from({length: this.faces}, (unused, face) => face).filter(
        face => this.triangle(face).getArea() > Mesh.limits.area
      ),
      joined = this.joined(sound, vertex).filter(face => passes(face)),
      matches = this.creased(joined, creaseDegrees),
      size = Math.min(matches.length, Mesh.limits.selected),
      spaced = new Set(Array.from({length: size}, (unused, at) => Math.floor((at * matches.length) / size)))
    return {
      examples: matches
        .slice(Mesh.limits.zero, Mesh.limits.examples)
        .map(face => ({face, vertices: this.vertices(face)})),
      faces: matches.filter((face, at) => spaced.has(at)),
      matches: matches.length
    }
  }
  /** @type {(ids: readonly number[], least?: number) => readonly number[]} - Creased by at least `least` degrees. */
  creased(ids, least) {
    if (typeof least !== 'number') {
      return ids
    }
    const buckets = this.adjacent(ids)
    // An unmeasurable crease is NaN here, which never passes.
    return ids.filter(
      face => Number(this.crease(face, key => buckets.get(key) ?? []).crease?.degrees) >= least
    )
  }
  /** @type {(ids: readonly number[], seed?: number) => readonly number[]} - Faces linked to `seed` by shared vertices. */
  joined(ids, seed) {
    if (typeof seed !== 'number') {
      return ids
    }
    const reached = new Set([seed]),
      /** @type {Map<number, number[]>} */
      users = new Map()
    for (const face of ids) {
      for (const id of this.vertices(face)) {
        users.set(id, users.get(id) ?? [])
        users.get(id)?.push(face)
      }
    }
    // A Set also visits what is added during the loop.
    for (const id of reached) {
      for (const next of (users.get(id) ?? []).flatMap(face => this.vertices(face))) {
        reached.add(next)
      }
    }
    return ids.filter(face => this.vertices(face).some(id => reached.has(id)))
  }
  /** @type {(target: Readonly<{index: ArrayLike<number>, world: ArrayLike<number>}>) => InsideArea} - Every probe stands for an equal share of the area. */
  insideArea(target) {
    const {budget, offset, probes, shown, zero} = Mesh.limits,
      areas = Array.from({length: this.faces}, (unused, face) => this.triangle(face).getArea()),
      total = areas.reduce((sum, area) => sum + area, zero),
      tree = z.instanceof(MeshBVH).parse(prepareSurface(target)),
      work = {remaining: budget},
      /** @type {number[]} */
      within = []
    let probe = zero,
      reach = zero
    if (total <= zero) {
      return {unavailable: 'The source has no area.'}
    }
    for (const [face, area] of areas.entries()) {
      reach += area
      while (
        probe < probes &&
        ((probe + ((probe * Mesh.steps.along) % Number(true))) * total) / probes < reach
      ) {
        const point = this.point(face, probe),
          verdict = Number(tree.closestPointToPoint(point)?.distance) > offset && inside(tree, point, work)
        if (typeof verdict !== 'boolean') {
          return Mesh.undecided
        }
        if (verdict) {
          within.push(face)
        }
        probe += Number(true)
      }
    }
    return {
      estimatedSquareMetres: (total * within.length) / probes,
      faces: [...new Set(within)].slice(zero, shown),
      samples: probe,
      totalSquareMetres: total
    }
  }
  /** @type {(face: number, probe: number) => Vector3} - Uniform by area: the root evens out the corner. */
  point(face, probe) {
    const {a: apex, b: left, c: right} = this.triangle(face),
      far = Math.sqrt((probe * Mesh.steps.across + Mesh.limits.half) % Number(true)),
      side = (probe * Mesh.steps.up + Mesh.limits.half) % Number(true)
    return apex.lerp(left.lerp(right, side), far)
  }
  /** @type {(face: number, on: (key: number) => readonly number[]) => Face} - Largest normal angle. */
  crease(face, on) {
    const angles = this.edges(face).flatMap(({end, key, start}) => this.angle(face, {end, start}, on(key))),
      largest = Math.max(...angles.map(angle => angle.degrees)),
      measured = {face, measuredEdges: angles.length, vertices: this.vertices(face)},
      sharpest = angles.find(angle => angle.degrees === largest)
    return Object.assign(measured, sharpest && {crease: sharpest})
  }
  /** @type {(face: number, edge: Readonly<{end: number, start: number}>, bucket: readonly number[]) => readonly Readonly<{degrees: number, neighbor: number}>[]} - Empty if unmeasurable. */
  angle(face, {end, start}, bucket) {
    const adjacent = bucket.find(other => other !== face) ?? face,
      far = this.triangle(adjacent),
      near = this.triangle(face),
      normal = far.getNormal(new Vector3())
    // Same area cutoff as `inspectSurface`: a collapsed face has no normal.
    if (
      bucket.length !== Mesh.limits.pair ||
      near.getArea() <= Mesh.limits.area ||
      far.getArea() <= Mesh.limits.area
    ) {
      return []
    }
    // A neighbor running the edge the same way is wound backwards, so its normal is reversed.
    if (this.edges(adjacent).some(other => other.start === start && other.end === end)) {
      normal.negate()
    }
    return [{degrees: MathUtils.radToDeg(near.getNormal(new Vector3()).angleTo(normal)), neighbor: adjacent}]
  }
  /** @type {(ids: readonly number[], topology: Topology) => Wall} - Shortest chord through the solid. */
  wall(ids, topology) {
    if (!Mesh.closed(topology)) {
      return {unavailable: 'Requires a closed surface.'}
    }
    const budget = {remaining: Mesh.limits.budget},
      bvh = z.instanceof(MeshBVH).parse(prepareSurface(this)),
      /** @type {(face: number, sign: number) => readonly Readonly<{face: number, metres: number, opposite: number, within: boolean | null}>[]} */
      cast = (face, sign) => {
        // Off every median: from the centroid, a box chord runs exactly into the opposite face's diagonal.
        const base = this.triangle(face),
          center = base.a.clone().lerp(base.b, Mesh.limits.skew).lerp(base.c, Mesh.limits.skew),
          direction = base.getNormal(new Vector3()).multiplyScalar(sign),
          hit = bvh.raycastFirst(new Ray(center, direction), DoubleSide, Mesh.limits.offset)
        if (!hit || typeof hit.faceIndex !== 'number') {
          return []
        }
        // The gap between two prongs also has an opposite face. Only a chord through material is a wall.
        center.lerp(hit.point, Mesh.limits.half)
        return [{face, metres: hit.distance, opposite: hit.faceIndex, within: inside(bvh, center, budget)}]
      },
      chords = ids.flatMap(face => [...cast(face, Number(true)), ...cast(face, -Number(true))]),
      kept = chords.filter(chord => Boolean(chord.within)),
      least = Math.min(...kept.map(chord => chord.metres)),
      thinnest = kept.find(chord => chord.metres === least)
    // A partial minimum could overstate the thinnest span.
    if (chords.some(chord => typeof chord.within !== 'boolean')) {
      return Mesh.undecided
    }
    if (!thinnest || ids.some(id => kept.every(chord => chord.face !== id))) {
      return {unavailable: 'A selected face has no chord through the solid.'}
    }
    return {minSpan: {face: thinnest.face, metres: thinnest.metres, opposite: thinnest.opposite}}
  }
  /** @type {(ids: readonly number[]) => Unavailable | {topology: Topology, faces: Face[], wall: Wall}} - Empty ids are invalid. */
  shape(ids) {
    if (ids.length === Mesh.limits.zero) {
      return Mesh.unselected
    }
    const buckets = this.adjacent(ids),
      faces = ids.map(face => this.crease(face, key => buckets.get(key) ?? [])),
      topology = this.topology()
    return {faces, topology, wall: this.wall(ids, topology)}
  }
  /** @type {(ids: readonly number[], target: Readonly<{index: ArrayLike<number>, world: ArrayLike<number>}>) => Penetration} - Empty ids are invalid. */
  penetration(ids, target) {
    if (ids.length === Mesh.limits.zero) {
      return Mesh.unselected
    }
    const source = {index: Uint32Array.from(ids.flatMap(face => this.vertices(face))), world: this.world},
      verdict = clearance(source, prepareSurface(target), true, Number)
    return this.report(ids, Mesh.clearance.parse(verdict))
  }
  /** @type {(ids: readonly number[], result: z.infer<typeof Mesh.clearance>) => Penetration} - Shapes native clearance. */
  report(ids, result) {
    if ('unavailable' in result) {
      return result
    }
    const {deepest, insideSamples, samples, triangleContact: contact} = result
    if (typeof insideSamples !== 'number') {
      return Mesh.undecided
    }
    if (!deepest) {
      return {contact, inside: insideSamples, samples}
    }
    return {contact, deepest: this.locate(ids, deepest), inside: insideSamples, samples}
  }
  /** @type {(ids: readonly number[], sample: z.infer<typeof Mesh.deepest>) => NonNullable<Extract<Penetration, {samples: number}>['deepest']>} - Adds the faces using the vertex. */
  locate(ids, {distance: depth, nearRegion: targetFace, targetWorld: target, vertex, world}) {
    const faces = ids.filter(face => this.vertices(face).includes(vertex))
    return {depth, faces, target, targetFace, vertex, world}
  }
  /**
   * The inspectors' `report`, with the wall measurement in a copy of their query. Diagnostics cannot import
   * it, because this module imports the inspection that imports them.
   * @param {string} source - `editor` or `glb`.
   * @param {unknown} items - Inventory.
   * @param {unknown} query - Caller's query, left unchanged.
   * @returns {ReturnType<typeof report>} Its report.
   */
  static wallReport = (source, items, query) => {
    const copy = globalThis.structuredClone(new Object(query))
    return report(source, items, Object.assign(copy, {wall: Mesh.inspectShape}))
  }
}

export const {estimateInsideArea, inspectShape, samplePenetration, selectFaces, wallReport} = Mesh
