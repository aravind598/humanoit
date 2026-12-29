import {Box3, BufferAttribute, Matrix3, Matrix4, Vector3} from 'three'
import {either, idSchema, keepSide, readSides, spread, tally} from './part-profile.js'
import {glbScene} from './geometry.js'
import {referencedVertices} from './vertex-use.js'
import {z} from 'zod'

/** @template {object} V @typedef {import('./part-profile.js').Measure<V>} Measure */
/** @typedef {import('./part-profile.js').Bounds} Bounds */
/** @typedef {Readonly<{lanes: number, values: Readonly<ArrayLike<number>>}>} Lanes World unit directions or raw UVs. */
/** @typedef {Readonly<Record<string, Measure<Lanes>>>} Attributes By glTF name. */
/** @typedef {import('./part-profile.js').Surface & Readonly<{attributes?: Attributes}>} Surface */
/** @typedef {Readonly<Record<string, readonly number[] | null>>} Maps Image sizes by texture channel. */
/** @typedef {import('./part-profile.js').Material} Material */
/** @typedef {import('./part-profile.js').Side} Side */
/** @typedef {Readonly<{bytes: Readonly<ArrayLike<number> & {byteLength: number}>, id: string, inspect: (bytes: unknown, query: Readonly<{id: string}>) => unknown}>} Selection */
/** @typedef {{candidate: string, reference: string, units: string, version: number, unknown: Record<string, string>, boundsDelta?: number[][],
 *   scaleRatio?: (number | string)[], material?: Record<'bindings' | 'factors', string[]>, displacement?: Record<'maximum' | 'rms' | 'vertices', number>,
 *   attributes?: Record<string, Record<'maximum' | 'rms' | 'vertices', number> | {unknown: string}>,
 *   counts?: Record<'reference' | 'candidate', Readonly<Record<string, number>>>, outline?: Record<'front' | 'side' | 'top', number | string>,
 *   distanceToReference?: Record<'maximum' | 'rms' | 'samples' | 'vertex', number>, distanceToCandidate?: Record<'maximum' | 'rms' | 'samples' | 'vertex', number>}} Comparison */
class Part {
  static limits = {corners: 3, cutoff: 0.5, flat: 1e-6, missing: -1, none: 0, one: 1, uv: 2}
  /** @type {Readonly<Record<string, number>>} */
  static lanes = {NORMAL: 3, TANGENT: 4}
  static matrix = z.instanceof(Matrix4)
  static index = z.int().nonnegative()
  static optional = Part.index.optional()
  static number = z.number()
  static single = Part.number.overwrite(Math.fround).pipe(Part.number)
  static amount = Part.single.default(Part.limits.one)
  static record = z.record(z.string(), z.unknown()).readonly()
  static triple = z.tuple([Part.number, Part.number, Part.number]).readonly()
  /** @type {z.ZodType<(bytes: unknown, query: Readonly<{id: string}>) => unknown>} */
  static inspect = z.custom(value => typeof value === 'function')
  static input = z.strictObject({bytes: z.instanceof(Uint8Array), id: idSchema, inspect: Part.inspect})
  static rows = {rows: z.array(z.looseObject({id: z.string()}).readonly())}
  static report = z.object({source: z.literal('glb'), version: z.literal(Part.limits.one)}).extend(Part.rows)
  static bounds = z.tuple([Part.triple, Part.triple]).readonly()
  static maps = {maps: z.record(z.string(), z.array(Part.number).readonly().nullable()).readonly()}
  static skin = z.object({joints: Part.index}).nullish()
  static totals = {morphCount: Part.index, skin: Part.skin, triangles: Part.index}
  static counts = {invalidVertices: Part.index, vertices: Part.index, worldBounds: Part.bounds}
  static row = z
    .object(Part.counts)
    .extend({material: z.object(Part.maps)})
    .extend(Part.totals)
  static links = {indices: Part.optional, material: Part.optional, targets: z.unknown().optional()}
  static uses = {attributes: z.record(z.string(), Part.index), extensions: Part.record.default({})}
  static primitive = z.object(Part.uses).extend(Part.links)
  static lists = {
    materials: z.array(Part.record).default([]),
    meshes: z.array(z.object({primitives: z.array(Part.primitive)})).default([]),
    nodes: z.array(z.object({mesh: Part.optional, skin: Part.optional}))
  }
  // Material settings, with the glTF defaults for omitted ones and 32-bit numbers as renderers use.
  static offset = z.tuple([Part.single, Part.single]).readonly().default([Part.limits.none, Part.limits.none])
  static scale = z.tuple([Part.single, Part.single]).readonly().default([Part.limits.one, Part.limits.one])
  static turn = Part.single.default(Part.limits.none)
  static shift = {offset: Part.offset, rotation: Part.turn, scale: Part.scale, texCoord: Part.optional}
  static transform = z.object(Part.shift).readonly().prefault({})
  static moved = z.looseObject({KHR_texture_transform: Part.transform}).readonly().prefault({})
  static set = Part.index.default(Part.limits.none)
  static sampled = {extensions: Part.moved, scale: Part.amount, strength: Part.amount, texCoord: Part.set}
  static slot = z.object(Part.sampled).extend({index: Part.index}).readonly().optional()
  static glow = z.tuple([Part.single, Part.single, Part.single]).readonly()
  static color = z.tuple([Part.single, Part.single, Part.single, Part.single]).readonly()
  static white = Part.color.default([Part.limits.one, Part.limits.one, Part.limits.one, Part.limits.one])
  static pbr = {baseColorFactor: Part.white, metallicFactor: Part.amount, roughnessFactor: Part.amount}
  static images = {baseColorTexture: Part.slot, metallicRoughnessTexture: Part.slot}
  static scalars = {
    alphaCutoff: Part.single.default(Part.limits.cutoff),
    alphaMode: z.enum(['OPAQUE', 'MASK', 'BLEND']).default('OPAQUE'),
    doubleSided: z.boolean().default(false),
    emissiveFactor: Part.glow.default([Part.limits.none, Part.limits.none, Part.limits.none]),
    emissiveTexture: Part.slot,
    extensions: Part.record.default({}),
    normalTexture: Part.slot,
    occlusionTexture: Part.slot,
    pbrMetallicRoughness: z.looseObject(Part.pbr).extend(Part.images).readonly().prefault({})
  }
  static settings = z.object(Part.scalars).readonly()
  /** @param {unknown} input - The measurePart request. */
  constructor(input) {
    const {bytes, id, inspect} = Part.input.parse(input),
      [node = Part.limits.missing, order = Part.limits.missing] = (id.match(/\d+/gu) ?? []).map(Number),
      scene = glbScene(bytes),
      tree = z.object(Part.lists).parse(scene.raw),
      {mesh = Part.limits.missing, skin} = tree.nodes[node] ?? {},
      {primitives} = tree.meshes[mesh] ?? {primitives: []}
    this.primitive = primitives[order] ?? {attributes: {}, extensions: {}}
    this.skinned = typeof skin === 'number'
    this.index = node
    this.materials = tree.materials
    this.id = id
    this.report = inspect(bytes, {id})
    this.scene = scene
  }
  row() {
    const {rows} = Part.report.safeParse(this.report).data ?? {rows: []},
      found = rows.find(entry => entry.id === this.id),
      row = Part.row.safeParse(found).data
    if (!found) {
      return 'The report is unusable or does not list this component.'
    }
    if ('unavailable' in found) {
      return 'The inspector could not measure this component.'
    }
    if (!row) {
      return 'The report has no usable measurements for this component.'
    }
    if (row.invalidVertices > Part.limits.none) {
      return 'Some vertices are not finite.'
    }
    return row
  }
  /** @type {() => Measure<Surface>} */
  surface() {
    const {primitive, scene} = this
    if (this.skinned || 'targets' in primitive) {
      return {unknown: 'Skin or morph targets: a matched pose is needed.'}
    }
    try {
      const {POSITION = Part.limits.missing} = primitive.attributes,
        positions = scene.values(POSITION, Part.limits.corners),
        /** @type {{attributes: Attributes, index: ArrayLike<number>, positions: ArrayLike<number>}} */
        value = {attributes: this.shading(positions.length / Part.limits.corners), index: [], positions}
      if ('indices' in primitive) {
        value.index = scene.values(primitive.indices, Part.limits.one, 'index')
      }
      scene.pose(this.index, primitive, positions)
      return {value}
    } catch {
      return {unknown: 'Positions or indices could not be decoded.'}
    }
  }
  /** @type {(vertices: number) => Attributes} */
  shading(vertices) {
    const names = Object.keys(this.primitive.attributes),
      compared = names.filter(name => /^(?:NORMAL|TANGENT|TEXCOORD_[0-7])$/u.test(name)),
      /** @type {[string, Measure<Lanes>][]} */
      entries = compared.map(name => [name, this.attribute(name, vertices)])
    // The inspector lists eight UV sets too. One entry for the rest keeps a small file's output small.
    if (names.some(name => /^TEXCOORD_(?![0-7]$)\d+$/u.test(name))) {
      entries.push(['TEXCOORD_8+', {unknown: 'Only UV sets 0 to 7 are compared.'}])
    }
    return Object.fromEntries(entries)
  }
  /** @type {(name: string, vertices: number) => Measure<Lanes>} */
  attribute(name, vertices) {
    const {[name]: accessor = Part.limits.missing} = this.primitive.attributes,
      {[name]: lanes = Part.limits.uv} = Part.lanes,
      matrix = Part.matrix.parse(this.scene.matrix(this.index))
    const unusable = {unknown: 'Values are unreadable, not finite, of zero length or not one per vertex.'}
    try {
      const values = this.scene.values(accessor, lanes),
        value = new BufferAttribute(values, lanes)
      // As shaders do: normals by the inverse transpose, tangents by the matrix, handedness unchanged.
      if (name === 'NORMAL') {
        value.applyNormalMatrix(new Matrix3().getNormalMatrix(matrix))
      } else if (name === 'TANGENT') {
        value.transformDirection(matrix)
      }
      if (value.count === vertices && Part.usable({lanes, values})) {
        return {value: {lanes, values}}
      }
      return unusable
    } catch {
      // Caught per attribute, so the others are still compared.
      return unusable
    }
  }
  /** @type {(data: Lanes) => boolean} - Finite, and no direction collapsed to zero. */
  static usable = ({lanes, values}) => {
    const direction = new Vector3()
    return Array.prototype.every.call(
      values,
      (value, at) =>
        Number.isFinite(value) &&
        (lanes === Part.limits.uv || at % lanes || direction.fromArray(values, at).lengthSq())
    )
  }
  /** @type {(set: number, vertices: number) => boolean} */
  hasUV(set, vertices) {
    const {[`TEXCOORD_${set}`]: accessor = Part.limits.missing} = this.primitive.attributes
    try {
      const pairs = this.scene.values(accessor, Part.limits.uv)
      return pairs.length === vertices * Part.limits.uv && pairs.every(value => Number.isFinite(value))
    } catch {
      return false
    }
  }
  /** @type {(maps: Maps, vertices: number) => Measure<Material>} */
  material(maps, vertices) {
    const {attributes, extensions, material: number = this.materials.length} = this.primitive,
      colored = Object.keys(attributes).some(at => at.startsWith('COLOR_')),
      // An omitted index reads as the glTF default material.
      material = Part.settings.parse(this.materials.at(number) ?? {}),
      others = [extensions, material.extensions].flatMap(bag => Object.keys(bag))
    if ('material' in this.primitive && number >= this.materials.length) {
      return {unknown: 'The material index is missing.'}
    }
    if (colored || others.length > Part.limits.none || 'extensions' in material.pbrMetallicRoughness) {
      return {unknown: 'Vertex colors, primitive extensions and material extensions are not compared.'}
    }
    return this.bindings(material, maps, vertices)
  }
  /** @type {(material: z.infer<typeof Part.settings>, maps: Maps, vertices: number) => Measure<Material>} */
  bindings(material, maps, vertices) {
    const {emissiveTexture, normalTexture, occlusionTexture, pbrMetallicRoughness: pbr} = material,
      {baseColorTexture, metallicRoughnessTexture} = pbr,
      {alphaCutoff, alphaMode, doubleSided, emissiveFactor: emissive} = material,
      {baseColorFactor: baseColor, metallicFactor: metallic, roughnessFactor: roughness} = pbr,
      {scale: normalScale} = normalTexture ?? {scale: Part.limits.one},
      {strength: occlusionStrength} = occlusionTexture ?? {strength: Part.limits.one},
      base = {alphaCutoff, alphaMode, baseColor, doubleSided, emissive, metallic, roughness},
      /** @type {Record<string, unknown>} */
      bindings = {},
      factors = Object.assign(base, {normalScale, occlusionStrength}),
      slots = {baseColorTexture, emissiveTexture, metallicRoughnessTexture, normalTexture, occlusionTexture}
    for (const [channel, slot] of Object.entries(slots)) {
      if (slot) {
        const {offset, rotation, scale, texCoord = slot.texCoord} = slot.extensions.KHR_texture_transform
        if (Object.keys(slot.extensions).length > Part.limits.one) {
          return {unknown: `The ${channel} has an extension that is not compared.`}
        }
        if (!maps[channel] || !this.hasUV(texCoord, vertices)) {
          return {unknown: `The ${channel} image or UV set is missing or unreadable.`}
        }
        bindings[channel] = {offset, rotation, scale, texCoord}
      }
    }
    return {value: {bindings, factors}}
  }
  /** @type {(size: number, other: number, slack: number) => number | string} */
  static ratio = (size, other, slack) => {
    if (size > slack) {
      return (other * Number(other > slack)) / size
    }
    if (other > slack) {
      return 'unknown'
    }
    return Part.limits.one
  }
  /** @type {(reference: Bounds, candidate: Bounds) => {value: object}} */
  static boundsChange = ([min, max], [low, high]) => {
    const box = new Box3(new Vector3(...min), new Vector3(...max)),
      other = new Box3(new Vector3(...low), new Vector3(...high)),
      size = box.getSize(new Vector3()),
      // Rotation round-off: an extent within 1e-6 of the largest absolute coordinate counts as flat.
      slack = Part.limits.flat * Math.max(...[...min, ...max, ...low, ...high].map(at => Math.abs(at))),
      span = other.getSize(new Vector3())
    return {
      value: {
        boundsDelta: [other.min.sub(box.min).toArray(), other.max.sub(box.max).toArray()],
        scaleRatio: size.toArray().map((extent, axis) => Part.ratio(extent, span.getComponent(axis), slack))
      }
    }
  }
  /** @type {(reference: Surface, candidate: Surface) => Measure<object>} */
  static vertexChange = ({attributes = {}, index, positions}, candidate) => {
    if (positions.length !== candidate.positions.length) {
      return {unknown: 'Vertex correspondence changed.'}
    }
    const same = Array.prototype.every.call(index, (value, at) => value === candidate.index[at])
    if (!same || index.length !== candidate.index.length) {
      return {unknown: 'Face correspondence changed.'}
    }
    const selection = referencedVertices(
      index.length > 0 ? index : null,
      positions.length / Part.limits.corners
    )
    if (!selection.valid) {
      return {unknown: 'Face correspondence is invalid.'}
    }
    const {ids} = selection
    return {
      value: {
        attributes: Part.attributeChange(attributes, candidate.attributes ?? {}, ids),
        displacement: Part.distances(positions, candidate.positions, ids)
      }
    }
  }
  /** @type {(first: Attributes, second: Attributes, ids: Readonly<ArrayLike<number | undefined>> | null) => object} - An attribute neither side has is left out. */
  static attributeChange = (first, second, ids) => {
    const missing = {unknown: 'The attribute is missing.'},
      names = new Set([...Object.keys(first), ...Object.keys(second)])
    return Object.fromEntries(
      [...names].map(name => [
        name,
        either(first[name] ?? missing, second[name] ?? missing, (a, b) => Part.gaps(a, b, ids))
      ])
    )
  }
  /** @type {(first: Lanes, second: Lanes, ids: Readonly<ArrayLike<number | undefined>> | null) => object} - Euclidean distance over all lanes. */
  static gaps = ({lanes, values}, other, ids) => {
    const vertices = ids?.length ?? values.length / lanes,
      {maximum, rms} = spread(vertices, at => {
        let sum = Part.limits.none
        const vertex = ids?.[at] ?? at
        for (let lane = vertex * lanes; lane < (vertex + Part.limits.one) * lanes; lane += Part.limits.one) {
          sum += ((values[lane] ?? Number.NaN) - (other.values[lane] ?? Number.NaN)) ** Part.limits.uv
        }
        return sum
      })
    return {maximum, rms, vertices}
  }
  /** @type {(first: Readonly<ArrayLike<number>>, second: Readonly<ArrayLike<number>>, ids: Readonly<ArrayLike<number | undefined>> | null) => object} */
  static distances = (first, second, ids) => {
    const from = new Vector3(),
      to = new Vector3(),
      vertices = ids?.length ?? first.length / Part.limits.corners,
      {maximum, rms} = spread(vertices, at =>
        from
          .fromArray(first, (ids?.[at] ?? at) * Part.limits.corners)
          .distanceToSquared(to.fromArray(second, (ids?.[at] ?? at) * Part.limits.corners))
      )
    return {maximum, rms, vertices}
  }
  /** @type {(first: Material, second: Material) => {value: object}} */
  static materialChange = (first, second) => {
    /** @type {(key: keyof Material) => string[]} */
    const changed = key => {
        const names = new Set([...Object.keys(first[key]), ...Object.keys(second[key])])
        return [...names].filter(id => JSON.stringify(first[key][id]) !== JSON.stringify(second[key][id]))
      },
      masked = [first, second].some(side => side.factors.alphaMode === 'MASK'),
      visible = changed('factors').filter(name => masked || name !== 'alphaCutoff')
    return {value: {material: {bindings: changed('bindings'), factors: visible}}}
  }
  /** @type {(input: Selection) => Side} */
  static measure = input => {
    const part = new Part(input),
      row = part.row()
    if (typeof row === 'string') {
      const unknown = {unknown: row}
      return keepSide(part.id, unknown, {counts: unknown, material: unknown, worldBounds: unknown})
    }
    return keepSide(part.id, part.surface(), {
      counts: {value: tally(part.materials.length, part.primitive, row)},
      material: part.material(row.material.maps, row.vertices),
      worldBounds: {value: row.worldBounds}
    })
  }
  /** @type {(reference: Side, candidate: Side) => Comparison} */
  static compare = (reference, candidate) => {
    const {areas, first, now, old, second} = readSides(reference, candidate),
      vertices = either(old.surface, now.surface, Part.vertexChange),
      outcomes = Object.assign(areas, {
        attributes: vertices,
        bounds: either(first.worldBounds, second.worldBounds, Part.boundsChange),
        displacement: vertices,
        material: either(first.material, second.material, Part.materialChange)
      }),
      /** @type {Comparison} */
      result = {candidate: second.id, reference: first.id, units: 'm', unknown: {}, version: 1}
    for (const [area, outcome] of Object.entries(outcomes)) {
      if ('unknown' in outcome) {
        result.unknown[area] = outcome.unknown
      } else {
        Object.assign(result, outcome.value)
      }
    }
    return result
  }
}

/**
 * Compare two `measurePart` results, candidate against reference: metres, unitless ratios, counts, changed names
 * and, in `attributes`, UV, normal and tangent differences.
 * A side survives `JSON.parse(JSON.stringify(side))`, but then has no surface for `attributes`, `displacement` or,
 * as the reference, `distanceToReference`.
 * @param {Side} reference - The approved side.
 * @param {Side} candidate - The changed side.
 * @returns {Comparison} Unmeasured areas are left out and explained in `unknown`.
 * @throws {z.ZodError} For data that is not a side.
 */
const compareParts = Part.compare,
  /**
   * Measure one GLB primitive in world metres, Y up. Its arguments are not changed.
   * @param input - GLB bytes, `node:N/primitive:M` (96 max) and the inspector, such as `inspectGLB`.
   * @returns {Side} Plain bounded data. Each part is a value or why it is unknown.
   * @throws {Error} For an invalid request or ID, bytes that are not a GLB or malformed material fields, and whatever `inspect` throws.
   */
  measurePart = Part.measure

export {compareParts, measurePart}
