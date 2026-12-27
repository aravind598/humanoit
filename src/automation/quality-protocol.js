import {z} from 'zod'
import {summaryFields} from '../conform/diagnostic-schema.js'

const metres = z.number().min(-1e6).max(1e6)
const xyz = z.tuple([metres, metres, metres])
const componentId = z.string().min(1).max(256)
const mask = z.array(z.int().min(0).max(4294967295)).length(32).nullable()
const code = z.enum([
  'nonManifold',
  'degenerate',
  'invalidWeights',
  'uvOverlap',
  'unresolvedMaps',
  'invalidPbr',
  'ignoredAlpha',
  'textureWithoutUV',
  'thinShell',
  'jointOutsideBounds',
  'shoulderAsymmetry',
  'proportion',
  'contact',
  'penetration',
  'attachment',
  'attributeChange',
  'outlineChange',
  'boundsChange'
])
const profile = z.strictObject({
  bounds: z.tuple([xyz, xyz]),
  vertices: z.int().nonnegative(),
  triangles: z.int().nonnegative(),
  joints: z.int().nonnegative().nullable(),
  morphs: z.int().nonnegative().nullable(),
  uv: z.int().nonnegative(),
  normal: z.boolean(),
  tangent: z.boolean(),
  materials: z.int().nonnegative(),
  pbr: z
    .array(
      z.tuple([
        z.number().nullable(),
        z.number().nullable(),
        z.number().nullable(),
        z.enum(['OPAQUE', 'MASK', 'BLEND']),
        z.boolean(),
        z.array(z.string().max(64)).max(16),
        xyz.nullable()
      ])
    )
    .max(8),
  masks: z.tuple([mask, mask, mask])
})
const historyEntry = z.strictObject({scope: z.string().max(80), codes: z.array(code).max(18)})
const limit = z.number().min(0).max(1000)
const meshId = componentId.regex(/^(?:body|figure(?:\/\d+)*|node:\d+\/primitive:\d+)$/)
const partId = z.string().regex(/^p[0-9a-f]{16}-[0-9]+$/)
const qualityComponent = z.strictObject({
  id: meshId,
  expectedPartId: partId.optional(),
  against: meshId.optional(),
  reference: profile.optional(),
  select: z
    .strictObject({
      componentVertex: z.int().nonnegative().optional(),
      material: z.int().nonnegative().optional(),
      near: z.strictObject({point: xyz, radius: limit}).optional(),
      creaseDegrees: z.number().min(0).max(180).optional()
    })
    .optional(),
  attachment: z
    .strictObject({vertex: z.int().nonnegative(), joint: z.string().max(64), maxDistance: limit})
    .optional(),
  jointMargin: limit.optional(),
  minThickness: limit.optional(),
  shoulderTolerance: limit.optional(),
  waistHipRange: z.tuple([limit, limit]).optional(),
  history: z.array(historyEntry).max(8).optional()
})
const qualityQuery = z.strictObject({
  components: z.array(qualityComponent).min(1).max(4),
  playbackFrames: z.int().min(1).max(6).optional()
})
const n = z.int().nonnegative(),
  value = z.number(),
  maybe = value.nullable(),
  pair = z.tuple([n, n]),
  box = z.tuple([xyz, xyz])
const ids = z.array(n).max(8),
  words = z.array(z.string().max(64)).max(32)
const unavailable = z.strictObject({unavailable: z.string()})
const span = z.strictObject({metres: value, face: n, opposite: n})
const depth = z.strictObject({face: n, depth: value, point: xyz, target: xyz})
const mount = z.strictObject({vertex: n, joint: z.string(), distance: value, limit: value})
const silhouette = z.strictObject({front: maybe, side: maybe, top: maybe})
const attribute = z.union([n, z.boolean(), z.null()])
const changes = z.record(
  z.string().max(32),
  z.union([z.literal(true), z.strictObject({current: attribute, reference: attribute})])
)
const deviation = z.strictObject({samples: n, rms: value, max: value, vertex: n}).nullable()
const comparison = z.strictObject({
  changed: changes,
  boundsDelta: box,
  silhouettes: silhouette,
  surface: z.strictObject({currentToReference: deviation, referenceToCurrent: deviation}).nullable()
})
const evidence = z.union([
  value,
  ids,
  z.array(pair).max(4),
  z.strictObject({slot: n, key: z.string().optional()}),
  span,
  depth,
  mount,
  silhouette,
  box,
  changes,
  z.array(z.strictObject({joint: z.string().nullable(), position: xyz})).max(6)
])
const finding = z.strictObject({
  id: meshId,
  code,
  confidence: z.string(),
  severity: z.enum(['review', 'error']),
  evidence,
  faces: ids,
  vertices: ids,
  expected: z.string(),
  action: z.string()
})
const geometry = z.strictObject({
  nonManifold: ids,
  degenerate: ids,
  peakCrease: z.strictObject({degrees: value, faces: pair, edge: pair}).nullable(),
  selection: z.strictObject({
    matches: n,
    faces: z.array(z.strictObject({face: n, vertices: z.tuple([n, n, n]), degrees: value})).max(12)
  }),
  normalSpan: z.strictObject({rays: n, minSpan: span.nullable(), method: z.string()})
})
const area = z.strictObject({
  samples: n,
  sourceAreaM2: value,
  estimatedInsideM2: value,
  deepest: depth.nullable(),
  examples: z.array(z.strictObject({face: n, inside: n})).max(8),
  method: z.string()
})
const frame = z.strictObject({
  id: meshId,
  codes: words,
  unknown: words,
  bounds: box,
  contact: z.boolean().nullable(),
  depth: maybe,
  edgeChange: maybe,
  degenerate: n,
  attachment: maybe
})
const matrix = z.array(value).length(16)
const finish = z.strictObject({
  metallic: maybe,
  roughness: maybe,
  opacity: maybe,
  mode: z.enum(['OPAQUE', 'MASK', 'BLEND']),
  doubleSided: z.boolean(),
  channels: words,
  color: xyz.nullable()
})
const qualityReport = z.union([
  unavailable.extend({id: meshId}),
  z.strictObject({
    id: meshId,
    profile,
    findings: z.array(finding).max(8),
    omitted: n,
    unknown: words,
    recommendations: z.array(z.string()).max(8),
    history: z.array(historyEntry).max(8),
    partId: partId.nullable(),
    size: xyz,
    region: z.string().nullable(),
    side: z.enum(['left', 'right']).nullable(),
    role: z.string().max(64).nullable(),
    parent: z.string().nullable(),
    localMatrix: matrix,
    worldMatrix: matrix,
    label: z.string(),
    against: meshId.nullable(),
    highlight: z.string().uuid().optional(),
    frame,
    geometry,
    comparison: comparison.nullable(),
    area: z.union([unavailable, area]).nullable(),
    mount: z.union([unavailable, mount]).nullable(),
    finishes: z.array(finish).max(8),
    changes: z.strictObject({comparable: z.boolean(), added: words, returned: words, cleared: words}),
    ...summaryFields
  })
])
const playback = z.union([
  unavailable.extend({time: value.optional()}),
  z.strictObject({time: value, components: z.array(z.union([unavailable, frame])).max(4)})
])
const qualityResult = z.strictObject({
  version: z.literal(1),
  units: z.literal('m'),
  source: z.enum(['editor', 'glb']),
  reports: z.array(qualityReport).max(4),
  playback: z.array(playback).max(8)
})

export {qualityQuery, qualityResult}
