import {existsSync} from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {intersectsViewport} from '../../src/automation/quality-highlight.js'
import {Group, Mesh, MeshStandardMaterial, PlaneGeometry, Vector3} from 'three'
import {writeGlb} from '../../src/rig/sparse.js'
import {auditGLB, inspectGLB} from '../../scripts/inspect-glb.mjs'
import {auditFigure} from '../../src/automation/inspect-figure.js'
import {qualityQuery, qualityResult} from '../../src/automation/quality-protocol.js'

const id = 'node:0/primitive:0',
  against = 'node:1/primitive:0'
const run = (bytes, options = {}) => auditGLB(bytes, {components: [{id, ...options}]}).reports[0]
function fixture({
  staticPart = false,
  degenerate = false,
  uv,
  texture,
  open = false,
  x = 0,
  roughness = 0.4,
  alpha = 1,
  mode = 'LINEAR',
  wide = 1
} = {}) {
  const bin = [],
    accessors = [],
    bufferViews = []
  function add(array, type, count, props = {}) {
    const i = accessors.length
    accessors.push({
      bufferView: i,
      componentType: array instanceof Float32Array ? 5126 : 5123,
      type,
      count,
      ...props
    })
    bufferViews.push({buffer: 0, byteOffset: bin.length, byteLength: array.byteLength})
    bin.push(...new Uint8Array(array.buffer))
    while (bin.length % 4) bin.push(0)
    return i
  }
  const patch = add(new Float32Array([0.1, 0.1, 0.1, 0.2, 0.1, 0.1, 0.1, 0.2, 0.1]), 'VEC3', 3, {
    min: [0.1, 0.1, 0.1],
    max: [0.2, 0.2, 0.1]
  })
  const shell = add(new Float32Array([0, 0, 0, wide, 0, 0, 0, 1, 0, 0, 0, 1]), 'VEC3', 4, {
    min: [0, 0, 0],
    max: [wide, 1, 1]
  })
  const indices = add(new Uint16Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]), 'SCALAR', open ? 9 : 12)
  const input = add(new Float32Array([0, 1]), 'SCALAR', 2, {min: [0], max: [1]})
  const output = add(new Float32Array([0, 0, 0, 2, 0, 0]), 'VEC3', 2)
  const quad = add(new Float32Array([0, 0, 0, 0.05, 0, 0, 0, 0.05, 0, 0.05, 0.05, 0]), 'VEC3', 4, {
    min: [0, 0, 0],
    max: [0.05, 0.05, 0]
  })
  const both = add(new Uint16Array([0, 1, 2, 1, degenerate ? 1 : 3, 2]), 'SCALAR', 6)
  const uvIndex = uv && add(new Float32Array(uv), 'VEC2', 4)
  const doc = {
    asset: {version: '2.0'},
    buffers: [{byteLength: bin.length}],
    accessors,
    bufferViews,
    scene: 0,
    scenes: [{nodes: [0, 1]}],
    nodes: [{mesh: 0, translation: [x, 0, 0]}, {mesh: 1}],
    meshes: [
      {primitives: [{attributes: {POSITION: patch}, material: 0}]},
      {primitives: [{attributes: {POSITION: shell}, indices}]}
    ],
    materials: [{pbrMetallicRoughness: {roughnessFactor: roughness, baseColorFactor: [1, 1, 1, alpha]}}],
    animations: [
      {
        samplers: [{input, output, interpolation: mode}],
        channels: [{sampler: 0, target: {node: 0, path: 'translation'}}]
      }
    ]
  }
  if (staticPart) {
    delete doc.animations
    doc.nodes[0].extras = {role: 'Headpiece'}
    doc.meshes[0].primitives[0] = {attributes: {POSITION: quad}, indices: both, material: 0}
  }
  if (uv) doc.meshes[0].primitives[0].attributes.TEXCOORD_0 = uvIndex
  if (texture) {
    doc.textures = [{source: 0}]
    doc.materials[0].pbrMetallicRoughness.baseColorTexture = texture
  }
  return writeGlb(doc, new Uint8Array(bin))
}

test('inside area and depth, crease and wall samples, selection and repeated regressions', () => {
  const a = run(fixture(), {against})
  assert(Math.abs(a.area.estimatedInsideM2 - 0.005) < 1e-8)
  assert(Math.abs(a.area.deepest.depth - 0.1) < 1e-6)
  assert.equal(a.contact.triangleContact, false)
  const issue = a.findings.find(f => f.code === 'penetration')
  assert.deepEqual(issue.faces, [0])
  assert.deepEqual(issue.vertices, [0, 1, 2])
  assert(issue.expected && issue.action && issue.confidence === 'sampled')
  const noEvidence = run(fixture(), {
    against: 'node:99/primitive:0',
    waistHipRange: [0.7, 0.8],
    shoulderTolerance: 0.01,
    attachment: {vertex: 0, joint: 'Root', maxDistance: 0.1}
  })
  for (const key of ['contact', 'penetration', 'attachment', 'proportion', 'shoulderAsymmetry'])
    assert(noEvidence.unknown.includes(key) && !noEvidence.frame.codes.includes(key))
  const b = run(fixture({x: 3}), {against, history: a.history})
  assert(b.changes.cleared.includes('penetration'))
  const c = run(fixture(), {against, history: b.history})
  assert(c.changes.returned.includes('penetration'))
  const r = run(fixture(), {
    id: against,
    minThickness: 1,
    select: {componentVertex: 1, creaseDegrees: 80, near: {point: [0, 0, 0], radius: 0.01}}
  })
  assert.equal(r.geometry.selection.matches, 3)
  assert(r.geometry.peakCrease.degrees > 90)
  assert(r.geometry.normalSpan.minSpan.metres > 0)
  assert(r.frame.codes.includes('thinShell'))
  assert.equal(run(fixture(), {select: {material: 9}}).geometry.selection.matches, 0)
})

test('paired GLB stdin and export profiles catch geometry and PBR changes', () => {
  const a = fixture(),
    b = fixture({wide: 2, alpha: 0.25, roughness: 0.9})
  const child = spawnSync(
    process.execPath,
    [
      'scripts/inspect-glb.mjs',
      '--audit',
      JSON.stringify({components: [{id: against}, {id}], referenceIds: [against, id]})
    ],
    {input: Buffer.concat([b, a])}
  )
  assert.equal(child.status, 0)
  const [shape, finish] = JSON.parse(child.stdout).reports
  assert(shape.comparison.silhouettes.front < 1)
  assert(shape.comparison.surface.currentToReference.max > 0.99)
  assert.equal(shape.comparison.boundsDelta[1][0], 1)
  assert(finish.frame.codes.includes('ignoredAlpha'))
  assert.equal(finish.comparison.changed.materialFactors, true)
  const repeat = run(b, {reference: run(a).profile})
  assert.equal(repeat.comparison.changed.materialFactors, true)
  assert.equal(repeat.comparison.surface, null)
})

test('real clip time samples distinguish interpolated motion from STEP and reject unsupported keys', () => {
  const options = {components: [{id, against}], times: [0, 0.5, 1]}
  const frames = auditGLB(fixture(), options).playback
  assert(frames[0].components[0].depth > 0)
  assert.equal(frames[1].components[0].depth, null)
  assert(auditGLB(fixture({mode: 'STEP'}), options).playback[1].components[0].depth > 0)
  assert(auditGLB(fixture({mode: 'CUBICSPLINE'}), options).playback[0].unavailable)
  assert.throws(() => auditGLB(fixture(), {components: [{id}], clip: 0}))
  assert.throws(() => auditGLB(fixture(), {...options, times: Array(9).fill(0)}))
})

test('highlights count only projected triangles intersecting the viewport', () => {
  const triangle = [new Vector3(-2, 0, 0), new Vector3(2, 0, 0), new Vector3(0, 2, 0)]
  assert(intersectsViewport(triangle))
  for (const offset of [new Vector3(0, 0, 2), new Vector3(4, 0, 0), new Vector3(Infinity, 0, 0)]) {
    assert(!intersectsViewport(triangle.map(point => point.clone().add(offset))))
  }
})

test('paired reference comparisons are unknown during GLB playback', () => {
  const query = {components: [{id}], referenceIds: [id], times: [0, 1]}
  const {reports, playback} = auditGLB(fixture(), query, fixture({x: 3}))
  assert(reports[0].frame.codes.includes('boundsChange'))
  for (const frame of playback) {
    for (const code of ['attributeChange', 'boundsChange', 'outlineChange'])
      assert(frame.components[0].unknown.includes(code))
  }
})

test('material checks use the selected UV set and incomplete UVs cannot clear history', () => {
  const uv = [0, 0, 1, 0, 0, 1, 0, 0]
  const textured = texture => run(fixture({staticPart: true, uv, texture}))
  const first = textured({index: 0, texCoord: 1})
  assert(first.frame.codes.includes('textureWithoutUV'))
  assert(first.frame.codes.includes('uvOverlap'))
  const override = textured({
    index: 0,
    texCoord: 1,
    extensions: {KHR_texture_transform: {texCoord: 0}}
  })
  assert(!override.frame.codes.includes('textureWithoutUV'))
  for (const last of [NaN, 1, 0]) {
    const broken = fixture({
      staticPart: true,
      degenerate: last === 0,
      uv: [0, 0, 1, 0, 0, 1, last, 0],
      texture: {index: 0, texCoord: 1}
    })
    const next = run(broken, {history: first.history})
    assert(next.changes.comparable)
    assert(next.unknown.includes('uvOverlap'))
    assert(!next.changes.cleared.includes('uvOverlap'))
  }
})

test('invalid factors and missing texture channels preserve valid sibling reports', async () => {
  const group = new Group()
  const material = new MeshStandardMaterial()
  material.roughness = NaN
  material.color.r = Infinity
  material.map = {channel: 1}
  group.add(new Mesh(new PlaneGeometry(), material), new Mesh(new PlaneGeometry()))
  const query = {components: [{id: 'figure/0'}, {id: 'figure/1'}]}
  const ctx = {stage: {figure: {group}}}
  const read = async () => qualityResult.parse(await auditFigure(ctx, query, () => {})).reports
  const [first, sibling] = await read()
  assert(first.frame.codes.includes('invalidPbr'))
  assert(first.frame.codes.includes('textureWithoutUV'))
  assert.equal(first.finishes[0].color, null)
  assert.equal(first.finishes[0].roughness, null)
  assert(sibling.frame)
  material.color.r = 1e7
  assert.equal((await read())[0].finishes[0].color, null)
  material.map.channel = 0
  assert(!(await read())[0].frame.codes.includes('textureWithoutUV'))
})

test('observe editor motion and attachment drift without writes', async () => {
  const group = new Group(),
    body = new Mesh(new PlaneGeometry()),
    other = new Mesh(new PlaneGeometry())
  group.add(body, other)
  group.updateMatrixWorld()
  const ctx = {
    stage: {figure: {group, mesh: body, geometry: body.geometry}},
    motion: {playing: true, time: 0},
    body: {
      jointNames: ['Root'],
      parents: [-1],
      skinIndices: new Uint16Array(16),
      skinWeights: Array(4).fill([1, 0, 0, 0]).flat()
    },
    model: {joints: [-0.5, 0.5, 0]}
  }
  const args = qualityQuery.parse({
    components: [{id: 'figure/1', against: 'body', attachment: {vertex: 0, joint: 'Root', maxDistance: 0.1}}],
    playbackFrames: 1
  })
  const before = group.toJSON()
  const still = await auditFigure(ctx, {...args, playbackFrames: 0}, () => {})
  assert.equal(still.reports[0].mount.distance, 0)
  assert.deepEqual(group.toJSON(), before)
  const moving = auditFigure(ctx, args, () => {})
  setTimeout(() => {
    ctx.motion.time = 1
    other.position.z = 1
    group.updateMatrixWorld()
  }, 25)
  const frame = (await moving).playback[0]
  assert(frame.components[0].codes.includes('attachment'))
  assert.equal(frame.components[0].attachment, 1)
  assert.throws(() => qualityQuery.parse({...args, path: 'anything'}))
})

test('weighted penetration sampling resists alternating face order and unknown is not a recovery', async () => {
  const {penetration} = await import('../../src/conform/spatial-quality.js')
  const {prepareSurface} = await import('../../src/conform/surface-clearance.js')
  const target = prepareSurface({
    world: Float64Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1),
    index: Uint16Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3)
  })
  const world = new Float64Array(1024 * 9)
  for (let i = 0; i < 1024; i++) {
    const x = 0.1 + 2 * (i % 2)
    world.set([x, 0.1, 0.1, x + 0.1, 0.1, 0.1, x, 0.2, 0.1], i * 9)
  }
  const area = penetration({world}, target, true, 512)
  assert(Math.abs(area.estimatedInsideM2 / area.sourceAreaM2 - 0.5) < 0.07)
  const a = run(fixture(), {against})
  const missing = run(fixture({open: true}), {against, history: a.history})
  assert(missing.unknown.includes('penetration'))
  assert(!missing.changes.cleared.includes('penetration'))
  const again = run(fixture(), {against, history: missing.history})
  assert(!again.changes.returned.includes('penetration'))
  assert(!again.changes.added.includes('penetration'))
})

test('highlight bindings are opt-in, reject stale paths and cannot follow a replaced mesh', async () => {
  const {highlight} = await import('../../src/automation/quality-highlight.js')
  const group = new Group(),
    mesh = new Mesh(new PlaneGeometry())
  group.add(mesh)
  const ctx = {stage: {figure: {group}}, motion: {playing: false, time: 0}}
  const query = {components: [{id: 'figure/0'}]},
    audit = () => auditFigure(ctx, query, () => {})
  assert.throws(() => highlight(ctx, {highlight: 'no', faces: [0]}))
  const result = qualityResult.parse(await audit()),
    token = result.reports[0].highlight
  assert(token)
  assert.throws(() => highlight(ctx, {highlight: token, faces: [0, 0]}), /unique/)
  assert.throws(() => highlight(ctx, {highlight: token, faces: [2]}), /triangle/)
  const index = mesh.geometry.index,
    first = index.getX(0)
  index.setX(0, 3)
  assert.throws(() => highlight(ctx, {highlight: token, faces: [0]}), /Triangle changed/)
  index.setX(0, first)
  mesh.geometry.attributes.position.setX(0, 3)
  assert.throws(() => highlight(ctx, {highlight: token, faces: [0]}), /changed/)
  const next = await audit()
  assert.throws(() => highlight(ctx, {highlight: token, faces: [0]}), /fresh/)
  ctx.motion.playing = true
  const replaced = auditFigure(ctx, {...query, playbackFrames: 1}, () => {})
  setTimeout(() => {
    mesh.geometry = new PlaneGeometry(5, 4)
    ctx.motion.time = 0.5
  }, 20)
  assert.match((await replaced).playback[0].unavailable, /Component changed/)
  const playing = auditFigure(ctx, {...query, playbackFrames: 1}, () => {})
  setTimeout(() => {
    ctx.motion.time = 1
    group.remove(mesh)
    group.add(mesh.clone())
  }, 20)
  const report = await playing
  assert(!report.reports[0].highlight)
  assert.match(report.playback[0].unavailable, /changed/)
  ctx.motion.playing = false
  assert.throws(() => highlight(ctx, {highlight: next.reports[0].highlight, faces: [0]}))
  result.reports[0].findings = [{evidence: {blob: 1}}]
  assert(!qualityResult.safeParse(result).success)
})

test('editor profiles track more than eight slots, color, morph and channel identity', async () => {
  const group = new Group(),
    mesh = new Mesh(new PlaneGeometry())
  group.add(mesh)
  mesh.material = Array.from({length: 9}, () => mesh.material.clone())
  mesh.morphTargetInfluences = []
  const ctx = {stage: {figure: {group}}}
  const read = async ref =>
    (await auditFigure(ctx, {components: [{id: 'figure/0', reference: ref}]}, () => {})).reports[0]
  const a = await read()
  assert.equal(a.profile.materials, 9)
  assert(a.unknown.includes('invalidPbr'))
  mesh.morphTargetInfluences.push(0)
  mesh.material[0].color.set(0xff0000)
  const b = await read(a.profile)
  assert(b.comparison.changed.materialFactors)
  assert.deepEqual(b.comparison.changed.morphs, {reference: 0, current: 1})
  assert.throws(() => qualityQuery.parse({components: [{id, reference: {...a.profile, vertices: -1}}]}))
  assert.throws(() =>
    qualityQuery.parse({components: [{id, history: [{scope: 'x', codes: ['a'.repeat(65)]}]}]})
  )
})

test('real binary export preserves the synthetic plane and detects material loss and displacement', async () => {
  const {GLTFExporter} = await import('three/addons/exporters/GLTFExporter.js')
  // Node provides Blob but lacks the browser event interface used by Three's binary writer.
  const previous = globalThis.FileReader
  try {
    globalThis.FileReader = class {
      async readAsArrayBuffer(blob) {
        this.result = await blob.arrayBuffer()
        this.onloadend()
      }
    }
    const group = new Group(),
      mesh = new Mesh(new PlaneGeometry(0.1, 0.1), new MeshStandardMaterial())
    group.add(mesh)
    const ctx = {stage: {figure: {group}}}
    const before = (await auditFigure(ctx, {components: [{id: 'figure/0'}]}, () => {})).reports[0]
    const exporter = new GLTFExporter()
    const write = async () => new Uint8Array(await exporter.parseAsync(mesh, {binary: true}))
    const bytes = await write(),
      saved = bytes.slice()
    const first = run(bytes, {reference: before.profile})
    assert(first.partId)
    const staticRow = run(fixture({staticPart: true}))
    assert.equal(staticRow.role, 'Headpiece')
    assert(!('role' in inspectGLB(fixture({staticPart: true}), {id}).rows[0]))
    assert.equal(staticRow.side, null)
    assert.match(run(bytes, {expectedPartId: staticRow.partId}).unavailable, /binding/)
    assert.equal(run(bytes, {expectedPartId: first.partId}).partId, first.partId)
    assert.equal(first.comparison.silhouettes.front, 1)
    assert.equal(first.comparison.changed.vertices, undefined)
    assert.equal(first.frame.bounds[0][2], 0)
    mesh.position.z = 0.002
    mesh.material.color.set(0xff0000)
    const changed = await write()
    const next = auditGLB(changed, {components: [{id}], referenceIds: [id]}, bytes).reports[0]
    assert.notEqual(next.partId, first.partId)
    assert(next.comparison.changed.materialFactors)
    assert(Math.abs(next.comparison.surface.currentToReference.max - 0.002) < 1e-7)
    assert.deepEqual(bytes, saved)
  } finally {
    if (previous) globalThis.FileReader = previous
    else delete globalThis.FileReader
  }
})

// Optional peer check. Run the same fixture in the combined modular-editor checkout.
test(
  'diagnosis maps to the original primitive, supervised mask, replacement and reopen',
  {
    skip:
      !existsSync(new URL('../../scripts/fit/part-source.js', import.meta.url)) &&
      'Requires modular editor peer'
  },
  async () => {
    const {inspectParts} = await import('../../scripts/fit/part-source.js')
    const {normalizeWardrobe, packWardrobe, replaceProjectPart} =
      await import('../../src/clothing/wardrobe.js')
    const {poseProjectGeometry} = await import('../../src/clothing/project-geometry.js')
    const original = fixture({staticPart: true}),
      copy = original.slice(),
      replacement = fixture({staticPart: true, x: 0.002})
    const row = run(original, {select: {near: {point: [0.01, 0.01, 0], radius: 0.001}}})
    const parts = await inspectParts(original),
      piece = parts.find(p => p.id === row.partId)
    assert(piece)
    assert.equal(row.geometry.selection.matches, 1)
    const faces = row.geometry.selection.faces.map(f => f.face)
    const mask = await piece.partition(faces)
    assert.equal(mask.sharedVertices, 2)
    const candidates = await inspectParts(replacement)
    assert(!candidates.some(p => p.id === row.partId))
    const next = await candidates.find(p => p.id === run(replacement).partId).partition(faces)
    const wardrobe = normalizeWardrobe(mask.selected.packet('head', 'Patch'))
    const before = structuredClone(wardrobe)
    const patch = next.selected.packet('head', 'New').items[0]
    assert.throws(() => replaceProjectPart(wardrobe, next.selected.id, patch))
    assert.throws(() =>
      replaceProjectPart(wardrobe, mask.selected.id, next.selected.packet('neck_01', 'Wrong').items[0])
    )
    assert.deepEqual(wardrobe, before)
    replaceProjectPart(wardrobe, mask.selected.id, patch)
    const reopened = normalizeWardrobe(packWardrobe(wardrobe))
    assert.deepEqual(reopened, wardrobe)
    assert.equal(reopened.items[0].id, mask.selected.id)
    assert.equal(reopened.items[0].geometry.parts[0].region, next.selected.id)
    const rest = {joints: [0, 0, 0], rotations: [0, 0, 0, 1]}
    function posed({items: [item]}, frame) {
      const positions = item.geometry.parts[0].positions.map(n => n / 1000),
        out = new Float32Array(positions.length)
      poseProjectGeometry({positions}, rest, frame, {jointNames: ['head']}, out, item)
      return out
    }
    for (const [frame, dx] of [
      [rest, 0.002],
      [{joints: [0.1, 1, 0.2], rotations: [0, 0, 1, 0]}, -0.002]
    ]) {
      const a = posed(before, frame),
        b = posed(reopened, frame)
      for (let i = 0; i < a.length; i++) assert(Math.abs(b[i] - a[i] - (i % 3 === 0 ? dx : 0)) < 1e-6)
    }
    assert.deepEqual(original, copy)
  }
)
