import {z} from 'zod'
import {geometryQuery} from '../automation/controls-protocol.js'

// Validate optional diagnostics without changing the published v1 row contract.
const n=z.int().nonnegative(),value=z.number(),point=z.tuple([value,value,value])
const name=z.string().max(64),box=z.tuple([point,point]),pair=z.tuple([n,n])
const unavailable=z.strictObject({unavailable:z.string()})
const island=z.strictObject({vertex:n,vertices:n})
const hit=z.strictObject({vertex:n,distance:value,world:point,targetWorld:point,nearRegion:name.nullable()})
const context={targetLayout:name.optional(),scope:name.optional()}
const clearance=z.union([unavailable.extend(context),z.strictObject({...context,
  triangleContact:z.boolean().nullable(),contactExamples:z.array(pair).max(4),samples:n.max(256),
  nearest:hit.nullable(),insideSamples:n.nullable(),deepest:hit.nullable(),method:z.string()})])
const pose=z.union([unavailable,z.strictObject({
  joint:name,axis:z.enum(['x','y','z']),degrees:value,affected:n,collapsed:n,
  worst:z.strictObject({ratio:value,triangle:n}).nullable(),clearance:clearance.optional()
})])
const overlap=z.union([z.strictObject({complete:z.literal(false),reason:name}),
  z.strictObject({complete:z.boolean(),pairs:n,examples:z.array(pair).max(4)})])
const rig=z.strictObject({
  invalid:n,unweighted:n,maxInfluences:n,weakDominance:n,suspects:z.array(n).max(6),
  bilateral:n,mixedSides:z.array(n).max(6),unusedJoints:n,regions:z.array(name).max(32),
  joints:z.array(z.strictObject({name,region:name.nullable(),world:point.nullable()})).max(32),
  selected:z.strictObject({vertices:n,example:n,bounds:box}).nullable().optional()
  }),
  verdictBounds = {faces: 2, listed: 6, vertices: 1},
  verdictJoint = z.strictObject({distance: value.nonnegative(), name: name.nullable()}),
  verdictKinds = z.enum([
    'attachment',
    'thinShell',
    'jointOutsideBounds',
    'shoulderAsymmetry',
    'proportion'
  ]).options,
  verdictLimit = z.strictObject({
    code: z.enum(verdictKinds),
    exceeded: z.boolean().nullable(),
    faces: z.array(n).max(verdictBounds.faces).optional(),
    joints: z.array(verdictJoint).max(verdictBounds.listed).optional(),
    limit: z.union([value, z.tuple([value, value])]),
    lowerBound: z.boolean().optional(),
    observed: value.nonnegative().nullable(),
    vertices: z.array(n).max(verdictBounds.vertices).optional()
  }),
  verdictReport = z.strictObject({
    checks: z.array(verdictLimit).max(verdictKinds.length),
    requested: geometryQuery.shape.limits.unwrap()
  })
const anatomy=z.strictObject({height:value,chest:value,waist:value,hips:value,waistHipRatio:value.nullable(),
  shoulderHeightDelta:value,landmarks:z.record(name,point)})
const change=z.strictObject({metrics:z.record(name,value.nullable()),landmarks:z.array(point.nullable()).max(8),
  changedRegions:z.array(name).max(64),bounds:box})
/**
 * @typedef {'ignoredAlpha' | 'invalidPbr' | 'textureWithoutUV'} MaterialCode
 * @typedef {Readonly<{color?: readonly number[] | null | undefined, metallic?: number | null | undefined, missingUV: readonly string[], mode: string, opacity: number | null, roughness?: number | null | undefined, slot: number}>} Reading
 * @typedef {Readonly<{field: string, slot?: number, value?: unknown}>} Fault
 * @typedef {Readonly<{readings: readonly Reading[], total: number}>} Finishes
 */

export const diagnosticResult=z.union([unavailable,z.strictObject({
  layout:name,connectivity:z.strictObject({islands:n,unused:n,skipped:n,largest:z.array(island).max(6),smallest:island.nullable()}),
  uv0:z.strictObject({invalidUV:n,collapsedUV:n,outside:n,maxAspect:value.nullable(),texelsPerMetre:value.nullable(),overlap}).nullable(),
  cost:z.strictObject({triangles:n,estimatedDraws:n,rgba8Bytes:n,unresolvedMaps:n,unresolvedBaseColor:z.boolean(),
    materialScanTruncated:z.boolean(),exceeded:z.array(name).max(3).optional()}),
      limits: z.lazy(() => verdictReport).optional(),
  rig:rig.nullable(),anatomy:z.union([anatomy,unavailable]).optional(),clearance:clearance.optional(),
      // The published row contract is open; this optional diagnostic is still checked strictly.
      zoneFaces: z
        .union([
          z.strictObject({
            source: z.enum(['editor', 'glb']),
            id: geometryQuery.shape.id.unwrap(),
            layout: name,
            zone: geometryQuery.shape.zone.unwrap(),
            unavailable: z.string()
          }),
          z.strictObject({
            source: z.enum(['editor', 'glb']),
            id: geometryQuery.shape.id.unwrap(),
            layout: name,
            zone: geometryQuery.shape.zone.unwrap(),
            method: z.literal('dominant-weight'),
            completeFaces: n,
            mixedFaces: n,
            examples: z.array(n).max(8),
            partial: z.boolean()
          })
        ])
        .optional(),
  poseMethod:z.string().optional(),poses:z.array(pose).max(4).optional(),metricNames:z.array(name).length(7),
      // Face IDs, bounded like the eight vertex IDs of a query.
      defects: z
        .strictObject({degenerate: geometryQuery.shape.vertices, nonManifold: geometryQuery.shape.vertices})
        .required()
        .optional(),
  snapshot:geometryQuery.shape.baseline.unwrap(),change:z.union([change,unavailable]).optional()
    })
  ]),
  extents = {bindings: 32, channels: 3, one: 1, rgba: 4, shown: 8, zero: 0},
  finishReading = z.strictObject({
    color: point.nullable().optional(),
    metallic: value.nullable().optional(),
    missingUV: z.array(name).max(extents.bindings),
    mode: z.enum(['OPAQUE', 'MASK', 'BLEND']),
    opacity: value.nullable(),
    roughness: value.nullable().optional(),
    slot: n
  }),
  /** Per-slot material factors and unusable UV selections. A slot without a reading was not read. */
  materialAudit = {
    /**
     * @template {Readonly<{uv: unknown}>} T - The GLB inspector's UV data and reader.
     * @param {object} surface - What the collector receives. Gets the unread material flag.
     * @param {readonly unknown[]} source - Inspector row, parsed glTF JSON and primitive.
     * @param {readonly [Readonly<{resolve: (binding: unknown, maps: object, coordinates: T) => {missing?: boolean}}>, T]} reader - UVs.
     * @returns {{slot: unknown}} The base color binding. The row gets `finishes`.
     */
    attach(surface, [row, file, primitive], [reader, coordinates]) {
      const material = materialAudit.material(file, primitive),
        {pbrMetallicRoughness: pbr} = materialAudit.fields(material),
        {baseColorTexture: slot} = materialAudit.fields(pbr)
      Object.assign(new Object(row), {
        finishes: materialAudit.glb(material, info => reader.resolve(info, {}, coordinates).missing === false)
      })
      Object.assign(surface, {materialScanTruncated: !materialAudit.isObject(material)})
      return {slot}
    },
    /**
     * @param {MaterialCode} code - Material check.
     * @param {Finishes} [measured] - Absent when the inspector read no material.
     * @returns {{lowerBound?: boolean, materials?: readonly Fault[], observed?: number}} No `observed` means unknown.
     */
    check(code, measured) {
      if (!measured) {
        return {}
      }
      const {shown, zero} = materialAudit.limits,
        {readings, total} = measured,
        found = readings.flatMap(reading =>
          materialAudit.faults(code, reading).map(fault => Object.assign(fault, {slot: reading.slot}))
        ),
        partial =
          readings.length < total ||
          (code === 'ignoredAlpha' &&
            readings.some(({mode, opacity}) => mode === 'OPAQUE' && typeof opacity !== 'number'))
      if (partial && found.length === zero) {
        return {}
      }
      return {lowerBound: partial, materials: found.slice(zero, shown), observed: found.length}
    },
    codes: z.enum(['invalidPbr', 'ignoredAlpha', 'textureWithoutUV']).options,
    /**
     * @param {readonly unknown[]} channels - Red, green and blue factors.
     * @returns {readonly unknown[] | number} Three finite numbers, or NaN.
     */
    color(channels) {
      const {length} = channels
      if (length === materialAudit.limits.channels && channels.every(part => Number.isFinite(part))) {
        return channels
      }
      return Number.NaN
    },
    factors: z.enum(['metallic', 'roughness', 'opacity', 'color']).options,
    /**
     * @param {MaterialCode} code - Material check.
     * @param {Reading} reading - One slot.
     * @returns {Fault[]} Offending fields.
     */
    faults(code, reading) {
      const {missingUV, mode, opacity} = reading,
        {one, zero} = materialAudit.limits
      if (code === 'textureWithoutUV') {
        return missingUV.map(field => ({field}))
      }
      if (code === 'ignoredAlpha') {
        // A null opacity is not measured, although null < 1 holds.
        if (mode === 'OPAQUE' && typeof opacity === 'number' && opacity < one) {
          return [{field: 'opacity', value: opacity}]
        }
        return []
      }
      return materialAudit.factors
        .filter(
          field =>
            field in reading &&
            [reading[field]].flat().some(part => typeof part !== 'number' || part < zero || part > one)
        )
        .map(field => ({field, value: reading[field]}))
    },
    /**
     * @param {unknown} input - Candidate object.
     * @returns {Readonly<Record<string, unknown>>} Its fields, or none.
     */
    fields(input) {
      if (materialAudit.isObject(input)) {
        return input
      }
      return {}
    },
    /**
     * Read one glTF material with the glTF defaults, as three's loader does.
     * @param {unknown} material - Parsed JSON material, or an empty object for the default material.
     * @param {(binding: unknown) => boolean} usable - Whether a texture's selected UV set can be read.
     * @returns {unknown} The finishes of one slot, unread if the material is not an object.
     */
    glb(material, usable) {
      const {limits} = materialAudit,
        {one} = limits,
        {alphaMode, extensions = {}, pbrMetallicRoughness: pbr = {}} = materialAudit.fields(material),
        {
          baseColorFactor = [one, one, one, one],
          metallicFactor = one,
          roughnessFactor = one
        } = materialAudit.fields(pbr),
        bags = [material, pbr, ...Object.values(materialAudit.fields(extensions))],
        bindings = bags.flatMap(bag => materialAudit.textures(materialAudit.fields(bag))),
        readable = [extensions, ...bags].every(part => materialAudit.isObject(part))
      if (!readable || bindings.length > limits.bindings) {
        return {readings: [], total: limits.one}
      }
      let rgba = []
      if (Array.isArray(baseColorFactor) && baseColorFactor.length === limits.rgba) {
        rgba = baseColorFactor
      }
      return materialAudit.normalise({
        readings: [
          {
            color: materialAudit.color(rgba.slice(limits.zero, limits.channels)),
            metallic: materialAudit.number(metallicFactor),
            missingUV: bindings.filter(({binding}) => !usable(binding)).map(({field}) => field),
            mode: ['MASK', 'BLEND'].find(mode => mode === alphaMode) ?? 'OPAQUE',
            opacity: materialAudit.number(rgba.at(limits.channels)),
            roughness: materialAudit.number(roughnessFactor),
            slot: limits.zero
          }
        ],
        total: limits.one
      })
    },
    /**
     * @param {unknown} input - Candidate object from a file or a live scene.
     * @returns {input is Readonly<Record<string, unknown>>} Whether it has named fields.
     */
    isObject(input) {
      return input instanceof Object && !Array.isArray(input)
    },
    limits: extents,
    /**
     * @param {unknown} file - Parsed glTF JSON.
     * @param {unknown} primitive - One of its mesh primitives.
     * @returns {unknown} Its material, or the clean default material when it names none.
     */
    material(file, primitive) {
      const {material: id} = materialAudit.fields(primitive),
        {materials} = materialAudit.fields(file)
      if (!('material' in materialAudit.fields(primitive))) {
        return {}
      }
      return Reflect.get(new Object(materials), Number(id))
    },
    /**
     * @param {Readonly<object>} finishes - Readings in which NaN marks an unusable factor.
     * @returns {unknown} The report form: non-finite numbers are null and absent factors are left out.
     */
    normalise(finishes) {
      const text = JSON.stringify(finishes)
      return JSON.parse(text)
    },
    /**
     * @param {unknown} input - A factor that is present.
     * @returns {number} It, or NaN when it is not a number.
     */
    number(input) {
      if (typeof input === 'number') {
        return input
      }
      return Number.NaN
    },
    schema: z.strictObject({readings: z.array(finishReading).max(extents.shown), total: n}),
    /**
     * @param {Readonly<Record<string, unknown>>} holder - An object that may bind textures.
     * @returns {readonly Readonly<{binding: unknown, field: string}>[]} Its glTF texture bindings.
     */
    textures(holder) {
      return Object.keys(holder)
        .filter(field => /^[a-zA-Z]{0,57}Texture$/u.test(field))
        .map(field => ({binding: holder[field], field}))
    }
  },
  /** The limit checks a query can ask for. */
  requestedLimits = {
    codes: verdictKinds,
    input: geometryQuery.shape.limits,
    /** The query field that asks for each limit check. */
    fields: new Map([
      ['attachment', 'attachment'],
      ['jointOutsideBounds', 'jointMargin'],
      ['proportion', 'waistHipRange'],
      ['shoulderAsymmetry', 'shoulderTolerance'],
      ['thinShell', 'minThickness']
    ]),
    /**
     * @param {string} code - A check.
     * @param {object | undefined} requested - The limits a query gave.
     * @returns {boolean} Whether they ask for this check.
     */
    asks(code, requested) {
      return Object.keys(new Object(requested)).some(field => requestedLimits.fields.get(code) === field)
    },
    /**
     * @param {string} code - A limit check.
     * @param {Readonly<{limits?: Readonly<{requested: object, checks: readonly Readonly<{code: string, exceeded?: boolean | null, observed?: number | null}>[]}> | undefined, snapshot?: object | undefined}>} audit - Surface audit.
     * @returns {Readonly<{exceeded?: boolean | null, faces?: readonly number[], joints?: readonly object[], limit?: number | readonly number[], lowerBound?: boolean, observed?: number | null, vertices?: readonly number[]}> | undefined} Nothing for a limit that was not asked for. No numeric `observed` means unknown.
     */
    result(code, {limits, snapshot}) {
      // Without an audit nothing says which limits were asked, so all of them are unknown.
      if (snapshot && !requestedLimits.asks(code, limits?.requested)) {
        return undefined
      }
      const check = limits?.checks.find(entry => entry.code === code)
      // A requested check without a verdict is unknown, whatever else the report says.
      return typeof check?.exceeded === 'boolean' ? check : {}
    },
    /**
     * @param {Readonly<{against: string | null, zone: string | null}>} snapshot - What the audit compared.
     * @param {Readonly<{requested: object}> | undefined} limits - Its limit report.
     * @returns {{against: string | null, zone: string | null, limits?: object}} Limits appear only when asked for.
     */
    scope({against, zone}, limits) {
      const compared = {against, zone}
      return Object.assign(compared, limits && {limits: limits.requested})
    }
  }
