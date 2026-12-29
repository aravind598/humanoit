import {compareParts, measurePart} from '../../src/conform/quality-profile.js'
import assert from 'node:assert/strict'
import fixture from '../fixtures/part-comparison.json' with {type: 'json'}
import {inspectGLB} from '../../scripts/inspect-glb.mjs'
import {linearPng} from '../../src/platform/linear-png.js'
import {spawn} from 'node:child_process'
import {traceSurface} from '../../src/conform/part-profile.js'
import {writeGlb} from '../../src/rig/sparse.js'
import {z} from 'zod'

// Node runs this synchronous module as a single test. A failed assertion names its case.
// A patch replaces properties of the base part's records, section by section.
/** @typedef {'attributes' | 'document' | 'material' | 'node' | 'pbr' | 'primitive' | 'remove' | 'slot'} Section */
/** @typedef {Readonly<Partial<Record<Section, object>>>} Patch */
/** @typedef {Readonly<ArrayLike<number> & Iterable<number>>} Chunk */
/** @typedef {Readonly<{status: number | null, stderr: string, stdout: string}>} Result */
/** @typedef {Readonly<{corners: readonly number[], points: readonly number[], node?: Readonly<object>}>} Mesh */
/** @type {Record<number, Uint16ArrayConstructor>} */
const KINDS = {5123: Uint16Array},
  /** @type {{accessors: readonly Readonly<{componentType: number, count: number, normalized?: boolean, type: string, values: readonly unknown[]}>[]}} */
  {accessors} = fixture,
  broken = () => {
    throw new Error('inspector failed')
  },
  /** @type {(chunks: readonly Readonly<ArrayLike<number> & Iterable<number>>[]) => number[]} */
  bytesOf = chunks => chunks.flatMap(chunk => [...chunk]),
  /** @type {Readonly<ArrayLike<number> & Iterable<number>>[]} */
  frames = [
    ...accessors.map(({componentType, values}) => {
      const Words = KINDS[componentType] ?? Float32Array
      return new Uint8Array(new Words(values.map(Number)).buffer)
    }),
    // The base part's image, in the buffer view after the accessors.
    linearPng(new Uint8Array(fixture.pixels), fixture.pixels, fixture.pixels)
  ],
  id = 'node:0/primitive:0',
  // A side of one indexed mesh, placed by its node.
  /** @type {(mesh: Mesh) => ReturnType<typeof measurePart>} */
  make = ({corners, points, node = {}}) => {
    const indices = new Uint8Array(new Uint32Array(corners).buffer),
      positions = new Uint8Array(new Float32Array(points).buffer),
      tree = {
        accessors: [
          {bufferView: 0, componentType: 5126, count: points.length / fixture.decimals, type: 'VEC3'},
          {bufferView: 1, componentType: 5125, count: corners.length, type: 'SCALAR'}
        ],
        asset: {version: '2.0'},
        bufferViews: [
          {buffer: 0, byteLength: positions.length, byteOffset: 0},
          {buffer: 0, byteLength: indices.length, byteOffset: positions.length}
        ],
        buffers: [{byteLength: positions.length + indices.length}],
        meshes: [{primitives: [{attributes: {POSITION: 0}, indices: 1}]}],
        nodes: [Object.assign(globalThis.structuredClone(node), {mesh: 0})]
      },
      whole = new Uint8Array(bytesOf([positions, indices]))
    return measurePart({bytes: writeGlb(tree, whole), id, inspect: inspectGLB})
  },
  /** @type {(patch?: Patch) => Uint8Array} */
  model = (patch = {}) => {
    const base = globalThis.structuredClone(fixture.base),
      binary = new Uint8Array(bytesOf(frames)),
      {attributes, document, material, node, pbr, primitive, slot} = base,
      tree = {
        accessors: [
          // The values are in the binary chunk, so JSON drops them here.
          ...accessors.map((accessor, bufferView) =>
            Object.assign(globalThis.structuredClone(accessor), {bufferView, values: undefined})
          ),
          fixture.sparseAccessor
        ],
        bufferViews: frames.map(({length}, order) => {
          const byteOffset = bytesOf(frames.filter((chunk, at) => at < order)).length
          return {buffer: 0, byteLength: length, byteOffset}
        }),
        buffers: [{byteLength: binary.length}],
        materials: [material],
        meshes: [{primitives: [primitive]}],
        nodes: [node, {}]
      }
    Object.assign(primitive, {attributes}, patch.primitive)
    Object.assign(attributes, patch.attributes)
    Object.assign(node, patch.node)
    Object.assign(pbr, {baseColorTexture: Object.assign(slot, patch.slot)}, patch.pbr)
    Object.assign(material, {pbrMetallicRoughness: pbr}, patch.material)
    for (const key of Object.keys(patch.remove ?? {})) {
      for (const record of [material, primitive, tree]) {
        Reflect.deleteProperty(record, key)
      }
    }
    return writeGlb(Object.assign(tree, document, patch.document), binary)
  },
  // Runs Node with the chunks on stdin and reports how it exited.
  /** @type {(args: readonly string[], chunks: readonly Chunk[], verify: (result: Result) => void) => void} */
  run = (args, chunks, verify) => {
    const child = spawn(globalThis.process.execPath, [...args]),
      errors = z.array(z.string()).parse([]),
      output = z.array(z.string()).parse([])
    child.stdout.on('data', chunk => {
      output.push(String(chunk))
    })
    child.stderr.on('data', chunk => {
      errors.push(String(chunk))
    })
    // The command stops reading early when it refuses its input. Windows reports that closed pipe as EOF.
    child.stdin.on(
      'error',
      /** @type {(error: Readonly<object>) => void} */
      error => {
        assert.match(String(Reflect.get(error, 'code')), /^(?:EPIPE|EOF)$/u)
      }
    )
    child.on('close', status => {
      verify({status, stderr: errors.join(''), stdout: output.join('')})
    })
    for (const chunk of chunks) {
      child.stdin.write(chunk)
    }
    child.stdin.end()
  },
  // The solid with some of its corners, points or node replaced, here or by a named mesh.
  /** @type {(change: Readonly<Partial<Mesh>> | string) => ReturnType<typeof measurePart>} */
  morph = change => {
    const mesh = globalThis.structuredClone(fixture.solid),
      /** @type {Readonly<Record<string, Readonly<Partial<Mesh>>>>} */
      named = fixture.meshes
    if (typeof change === 'string') {
      return make(Object.assign(mesh, named[change]))
    }
    return make(Object.assign(mesh, change))
  },
  pulled = morph('pulled'),
  /** @type {(key: string, held: unknown) => unknown} */
  rounded = (key, held) => {
    if (typeof held === 'number') {
      return Number(held.toFixed(fixture.decimals))
    }
    return held
  },
  shape = make(fixture.solid),
  /** @type {(patch?: Patch, part?: string) => ReturnType<typeof measurePart>} */
  side = (patch, part = id) => measurePart({bytes: model(patch), id: part, inspect: inspectGLB}),
  /** @type {z.ZodType<ReturnType<typeof measurePart>>} */
  sideSchema = z.custom(),
  sections = z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  wantSchema = z.record(z.string(), z.union([z.string(), z.array(z.number())])),
  shadedRow = z.object({patch: sections, reference: sections, want: wantSchema}),
  shadedList = {attributes: z.record(z.string(), z.number()), rows: z.array(shadedRow), unusable: z.string()},
  shadedSchema = z.object(shadedList),
  skinned = side(fixture.skinned),
  source = model(),
  start = side(),
  stored = JSON.stringify(start),
  tenth = side(fixture.distant, 'node:4/primitive:0'),
  tripled = side(fixture.tripled),
  twin = side(fixture.second, 'node:0/primitive:1'),
  untouched = [...source]

// Each row: a patch (and a reference patch, if not the base part).
// Expected: the bounds change and scale ratio, then the largest and RMS displacement.
for (const row of fixture.moves) {
  const {patch, reference, bounds, distances} = row,
    context = JSON.stringify(patch),
    {boundsDelta, displacement, scaleRatio, unknown} = compareParts(side(reference), side(patch))
  assert.deepEqual(unknown, {}, context)
  assert.equal(`${String(boundsDelta)}|${String(scaleRatio)}`, bounds, context)
  assert.ok(displacement)
  assert.equal(
    `${String(displacement.maximum)},${displacement.rms.toFixed(fixture.decimals)}`,
    distances,
    context
  )
  assert.equal(String(displacement.vertices), '3')
}

// Each row: a patch (and a reference patch, if not the base part), then the changed factors and bindings.
for (const row of fixture.factors) {
  const {patch, reference, factors, bindings} = row,
    approved = side(reference),
    changed = side(patch),
    context = JSON.stringify(patch),
    {material, unknown} = compareParts(approved, changed)
  assert.deepEqual(unknown, {}, context)
  assert.ok(material)
  assert.equal(`${String(material.factors)}|${String(material.bindings)}`, `${factors}|${bindings}`, context)
  assert.deepEqual(compareParts(changed, approved).material, material, context)
}

// Each row: a patch and why material cannot be compared. Geometry is still compared.
for (const {patch, reason} of fixture.materialGaps) {
  const changed = side(patch),
    context = JSON.stringify(patch),
    result = compareParts(start, changed)
  assert.deepEqual(result.unknown, {material: `Candidate: ${reason}`}, context)
  assert.ok(result.boundsDelta, context)
  assert.ok(result.displacement, context)
  assert.deepEqual(compareParts(changed, start).unknown, {material: `Reference: ${reason}`}, context)
  assert.equal('material' in compareParts(changed, changed), false, context)
}
for (const patch of fixture.malformed) {
  assert.throws(() => side(patch), z.ZodError, JSON.stringify(patch))
}

// Each row: a patch and why displacement cannot be measured. Bounds are still compared.
// Where the surface is untraced, there are also no outline or distances.
for (const {patch, reason, untraced} of fixture.gaps) {
  const changed = side(patch),
    context = JSON.stringify(patch),
    result = compareParts(start, changed),
    unmet = ['attributes', 'displacement'],
    /** @type {(why: string) => object} */
    wanted = why => Object.fromEntries(unmet.map(area => [area, why]))
  if (untraced === true) {
    unmet.push('distanceToCandidate', 'distanceToReference', 'outline')
  }
  assert.deepEqual(result.unknown, wanted(reason), context)
  assert.equal('displacement' in result, false, context)
  assert.ok(result.boundsDelta, context)
  assert.ok(result.scaleRatio, context)
  assert.ok(result.material, context)
  assert.deepEqual(
    compareParts(changed, start).unknown,
    wanted(reason.replace('Candidate: ', 'Reference: ')),
    context
  )
}

// UV, normal and tangent values. Each row patches a part with normals and tangents, and lists what changed:
// the largest and RMS distance, or why that attribute is unknown. Every other attribute reads as unchanged.
for (const {attributes: shading, rows, unusable} of [shadedSchema.parse(fixture.shaded)]) {
  /** @type {(change: Patch) => ReturnType<typeof measurePart>} */
  const build = change =>
    side(Object.assign(globalThis.structuredClone(change), {attributes: {...shading, ...change.attributes}}))
  for (const row of rows) {
    const {reference = {}, patch = {}, want} = row,
      context = JSON.stringify(row),
      {attributes = {}} = compareParts(build(reference), build(patch)),
      seen = z.record(z.string(), z.unknown()).parse(JSON.parse(JSON.stringify(attributes), rounded))
    for (const [name, got] of Object.entries(seen)) {
      const {[name]: change = [0, 0]} = want
      if (typeof change === 'string') {
        assert.deepEqual(got, {unknown: change.replace('unusable', unusable)}, context)
      } else {
        const [maximum, rms] = change
        assert.deepEqual(got, {maximum, rms, vertices: 3}, context)
      }
    }
    assert.ok(
      Object.keys(want).every(name => name in seen),
      context
    )
  }
}

// A complete result. The second primitive is read, not the first.
assert.deepEqual(compareParts(start, twin), fixture.complete)
// A part beyond the inspector's first page of eight rows is still found.
assert.deepEqual(compareParts(start, tenth).unknown, {})
// A joint scaled 3x changes the posed bounds.
for (const {boundsDelta, scaleRatio} of [compareParts(skinned, tripled)]) {
  assert.equal(`${String(boundsDelta)}|${String(scaleRatio)}`, '0,0,0,2,2,0|3,3,1')
}
// Each row: two meshes, changed from the solid, and the areas of the comparison to check.
for (const {from = {}, to, want} of fixture.cases) {
  const result = compareParts(morph(from), morph(to)),
    seen = z.record(z.string(), z.unknown()).parse(JSON.parse(JSON.stringify(result), rounded))
  for (const [area, expected] of Object.entries(want)) {
    assert.deepEqual(seen[area], expected, JSON.stringify({area, from, to}))
  }
}

// Counts are read from skinned and morphed parts too.
for (const {patch, counts: added} of fixture.counted) {
  const {counts} = compareParts(start, side(patch))
  assert.ok(counts)
  assert.deepEqual(counts.candidate, Object.assign(globalThis.structuredClone(counts.reference), added))
}

// A side kept as JSON compares like the live one, except where the reference surface is needed.
for (const text of [JSON.stringify(shape)]) {
  const kept = sideSchema.parse(JSON.parse(text)),
    live = compareParts(shape, pulled),
    unbounded = Object.assign(globalThis.structuredClone(kept), {worldBounds: {unknown: 'Gone.'}})
  Reflect.deleteProperty(live, 'attributes')
  Reflect.deleteProperty(live, 'displacement')
  Reflect.deleteProperty(live, 'distanceToReference')
  Object.assign(live.unknown, {
    attributes: fixture.absent,
    displacement: fixture.absent,
    distanceToReference: fixture.absent
  })
  assert.deepEqual(compareParts(kept, pulled), live)
  // A kept candidate has no surface either, so nothing reads as unmoved.
  assert.equal(
    compareParts(shape, kept).unknown.displacement,
    fixture.absent.replace('Reference', 'Candidate')
  )
  // An outline is never reported without bounds.
  assert.equal(compareParts(unbounded, pulled).unknown.outline, 'Reference: Gone.')
}

// Samples are at most 512 vertices that a face uses. An unused vertex, here the first, is skipped.
for (const {corners, first, heavy, samples, unused} of [fixture.limits]) {
  const many = make({
      corners: Array.from({length: corners}, (empty, at) => at + first),
      points: [unused, Array.from({length: corners / fixture.decimals}, () => fixture.meshes.flat.points)]
        .flat()
        .flat()
    }),
    over = morph({corners: Array.from({length: heavy}, () => fixture.meshes.flat.corners).flat()}),
    {distanceToReference} = compareParts(many, many),
    {displacement, unknown} = compareParts(over, over)
  assert.ok(distanceToReference)
  assert.equal(distanceToReference.samples, samples)
  assert.ok('value' in many.samples)
  assert.ok(many.samples.value.every(({vertex}) => vertex >= first))
  // Beyond 200,000 faces there is no outline or sample, but displacement still works.
  assert.deepEqual(Object.keys(unknown), ['distanceToCandidate', 'distanceToReference', 'outline'])
  assert.ok(displacement)
}

// Surfaces that cannot be traced. An empty index means sequential corners.
for (const surface of fixture.untraceable) {
  assert.ok('unknown' in traceSurface(surface), JSON.stringify(surface))
}
assert.ok('value' in traceSurface({index: [], positions: fixture.meshes.flat.points}))

// Invalid kept data throws. Each row replaces text of the stored side; long lists are built here.
for (const [text = '', replacement = ''] of fixture.badSides) {
  const changed = stored.replace(text, replacement),
    kept = sideSchema.parse(JSON.parse(changed))
  assert.notEqual(changed, stored, text)
  assert.throws(() => compareParts(kept, start), z.ZodError, replacement)
  assert.throws(() => compareParts(start, kept), z.ZodError, replacement)
}
for (const {tooLong, tooMany} of [fixture.limits]) {
  for (const samples of [
    {value: []},
    {value: Array.from({length: tooMany}, () => ({vertex: 0, world: fixture.limits.unused}))},
    {unknown: 'x'.repeat(tooLong)}
  ]) {
    const kept = sideSchema.parse(Object.assign(JSON.parse(stored), {samples}))
    assert.throws(() => compareParts(kept, start), z.ZodError)
  }
}
assert.equal(JSON.stringify(start), stored)

for (const row of fixture.refused) {
  const {id: part = id, patch, reason, report} = row,
    unknown = {unknown: reason},
    values = {counts: unknown, material: unknown, outline: unknown, samples: unknown, worldBounds: unknown},
    wanted = Object.assign(values, {id: part, version: 1})
  if (report) {
    Object.assign(report, {rows: [{id: part}]})
  }
  /** @type {Parameters<typeof measurePart>[0]['inspect']} Refusal needs deliberately unusable reports. */
  let inspect = inspectGLB
  if ('report' in row) {
    inspect = () => report
  }
  assert.deepEqual(measurePart({bytes: model(patch), id: part, inspect}), wanted, reason)
}

// Nothing is changed, and invalid requests or a failing inspector throw.
measurePart({bytes: source, id, inspect: inspectGLB})
assert.deepEqual([...source], untouched)
for (const change of [...fixture.requests, {bytes: untouched}, {bytes: new Uint8Array()}]) {
  const request = {bytes: source, id, inspect: inspectGLB}
  assert.throws(() => measurePart(Object.assign(request, change)))
}
assert.throws(() => measurePart({bytes: source, id, inspect: broken}), /inspector failed/u)

/*
 * A part buried in a closed body is never clear from the body's side, at rest or in a probe that keeps
 * it inside. A probe that turns the body away from the part, or across it, measures zero.
 */
{
  const {document, expected, query} = fixture.buried,
    /** @type {typeof accessors} */
    all = fixture.buried.accessors,
    /** @type {Readonly<ArrayLike<number> & Iterable<number>>[]} */
    arrays = all.map(({componentType, values}) => {
      const Words = KINDS[componentType] ?? Float32Array
      return new Uint8Array(new Words(values.map(Number)).buffer)
    }),
    binary = new Uint8Array(bytesOf(arrays)),
    clearance = z.object({insideSamples: z.number().nullable()}),
    layout = {
      accessors: all.map(({componentType, count, type}, bufferView) => ({
        bufferView,
        componentType,
        count,
        type
      })),
      bufferViews: arrays.map(({length}, order) => {
        const byteOffset = bytesOf(arrays.filter((chunk, at) => at < order)).length
        return {buffer: 0, byteLength: length, byteOffset}
      }),
      buffers: [{byteLength: binary.length}]
    },
    probe = z.object({clearance}).readonly(),
    reply = z.object({audit: z.object({clearance, poses: z.array(probe)})}),
    sample = writeGlb(Object.assign(layout, document), binary),
    {
      rows: [{audit}]
    } = z.object({rows: z.tuple([reply])}).parse(inspectGLB(sample, query))
  assert.deepEqual(
    {
      posed: audit.poses.map(pose => pose.clearance.insideSamples),
      rest: audit.clearance.insideSamples
    },
    expected
  )
}

// The command, as a child process. Its stdin is the candidate file, then the reference.
{
  const bad = model(fixture.command.other),
    {command} = fixture,
    compare = 'scripts/compare-glb.mjs',
    huge = new Uint8Array(command.header),
    /** @type {Map<string, readonly Chunk[]>} */
    inputs = new Map(
      Object.entries({
        // More than 256 MiB, sent in 1 MiB chunks.
        flood: Array.from({length: command.flood}, () => new Uint8Array(command.mebibyte)),
        hugeFirst: [huge],
        hugeSecond: [source, huge],
        none: [],
        one: [source],
        pair: [source, source],
        short: [source, huge.subarray(command.lengthAt)],
        three: [source, source, source],
        trailing: [source, source, huge],
        truncated: [source, source.subarray(command.start, command.cut)],
        unreadableBoth: [bad, bad],
        unreadableCandidate: [bad, source],
        unreadableReference: [source, bad]
      })
    ),
    /** @type {z.ZodType<readonly Readonly<{changes: object, patch?: Patch, selected?: string}>[]>} */
    resultSchema = z.custom(),
    results = resultSchema.parse(command.results)
  new DataView(huge.buffer).setUint32(command.lengthAt, command.declared, true)
  for (const [name, patch] of Object.entries({buffer: command.buffer, image: command.image})) {
    inputs.set(name, [model(patch), source])
  }

  // Each row: a candidate and its selection against the base file, then the authored changes.
  for (const {patch, selected = id, changes} of results) {
    const changed = side(patch, selected),
      query = JSON.stringify({candidate: selected, reference: id}),
      wanted = Object.assign(globalThis.structuredClone(command.identical), {candidate: selected}, changes)
    run([compare, query], [model(patch), source], ({status, stderr, stdout}) => {
      assert.deepEqual({status, stderr}, command.success, query)
      assert.equal(stdout, `${JSON.stringify(compareParts(start, changed))}\n`, query)
      assert.deepEqual(JSON.parse(stdout, rounded), wanted, JSON.stringify(patch))
    })
  }
  // A well-formed ID that the file does not list measures nothing and names the side.
  for (const [name, label] of Object.entries({candidate: 'Candidate', reference: 'Reference'})) {
    const ids = Object.assign(globalThis.structuredClone(command.pair), {[name]: command.stale}),
      reason = `${label}: The report is unusable or does not list this component.`,
      unknown = Object.fromEntries(command.areas.map(area => [area, reason])),
      wanted = Object.assign(globalThis.structuredClone(ids), {units: 'm', unknown, version: 1})
    run([compare, JSON.stringify(ids)], [source, source], ({status, stderr, stdout}) => {
      assert.deepEqual({status, stderr}, command.success, name)
      assert.deepEqual(JSON.parse(stdout), wanted, name)
    })
  }
  // Each row: a query (none when omitted), the named input and the only line printed.
  for (const {query, input, message} of command.failures) {
    const args = [compare],
      stderr = `${String(Reflect.get(command.messages, message))}\n`
    if (typeof query === 'string') {
      args.push(query)
    }
    run(args, inputs.get(input) ?? [], result => {
      assert.deepEqual(
        result,
        Object.assign(globalThis.structuredClone(command.failure), {stderr}),
        `${input} ${String(query)}`
      )
    })
  }
  // The ordinary inspector still prints its own report and nothing else.
  run(['scripts/inspect-glb.mjs', JSON.stringify({id})], [source], result => {
    const stdout = `${JSON.stringify(inspectGLB(source, {id}))}\n`
    assert.deepEqual(result, Object.assign(globalThis.structuredClone(command.success), {stdout}))
  })
}

// Shared position and UV storage does not make the other primitive part of this surface.
/** @typedef {Readonly<{data: Chunk, type: string, componentType: number, count: number}>} SharedAccessor */
/**
 * @param {readonly number[]} values - Values in one accessor.
 * @param {'VEC2' | 'VEC3' | 'SCALAR'} type - GLB accessor shape.
 * @returns {SharedAccessor}
 */
function sharedAccessor(values, type) {
  const lanes = {SCALAR: 1, VEC2: 2, VEC3: 3}[type]
  return {
    data: new Uint8Array((type === 'SCALAR' ? new Uint32Array(values) : new Float32Array(values)).buffer),
    type,
    componentType: type === 'SCALAR' ? 5125 : 5126,
    count: values.length / lanes
  }
}

/** @param {Readonly<{shift?: number, uvShift?: number, separate?: boolean, reflected?: boolean, moved?: boolean, invalid?: boolean}>} options */
function sharedMesh({
  shift = 0,
  uvShift = 0,
  separate = false,
  reflected = false,
  moved = false,
  invalid = false
} = {}) {
  const extent = 1 / 32
  /** @param {number} x - Horizontal world offset, metres. */
  const square = x => [x, 0, 0, x + extent, 0, 0, x + extent, extent, 0, x, extent, 0]
  const first = square(moved ? extent : 0),
    second = square(1 / 16 + shift),
    uv = [0.25, 0.25, 0.75, 0.25, 0.75, 0.75, 0.25, 0.75],
    firstUV = uv.map((value, lane) => value - (moved && lane % 2 === 0 ? 0.125 : 0)),
    secondUV = uv.map((value, lane) => value - (lane % 2 === 0 ? uvShift : 0)),
    triangle = [0, 1, 2, 0, 2, 3],
    firstIndices = invalid ? triangle.with(5, 99) : triangle,
    /** @type {readonly SharedAccessor[]} */
    coordinates = separate
      ? [
          sharedAccessor(first, 'VEC3'),
          sharedAccessor(firstUV, 'VEC2'),
          sharedAccessor(second, 'VEC3'),
          sharedAccessor(secondUV, 'VEC2')
        ]
      : [sharedAccessor([...first, ...second], 'VEC3'), sharedAccessor([...firstUV, ...secondUV], 'VEC2')],
    attributes = separate ? {POSITION: 2, TEXCOORD_0: 3} : {POSITION: 0, TEXCOORD_0: 1},
    cornerAccessor = coordinates.length,
    /** @type {readonly SharedAccessor[]} */
    parts = [
      ...coordinates,
      sharedAccessor(firstIndices, 'SCALAR'),
      sharedAccessor(
        triangle.map(value => value + (separate ? 0 : 4)),
        'SCALAR'
      )
    ]
  let offset = 0
  const bufferViews = parts.map(({data}) => {
      const view = {buffer: 0, byteOffset: offset, byteLength: data.length}
      offset += data.length
      return view
    }),
    bytes = new Uint8Array(bytesOf(parts.map(({data}) => data)))
  return writeGlb(
    {
      asset: {version: '2.0'},
      accessors: parts.map(({type, componentType, count}, bufferView) => ({
        type,
        componentType,
        count,
        bufferView
      })),
      buffers: [{byteLength: bytes.length}],
      bufferViews,
      materials: [{}, {}],
      meshes: [
        {
          primitives: [
            {attributes: {POSITION: 0, TEXCOORD_0: 1}, indices: cornerAccessor, material: 0},
            {attributes, indices: cornerAccessor + 1, material: 1}
          ]
        }
      ],
      nodes: [{mesh: 0, scale: [reflected ? -1 : 1, 1, 1]}]
    },
    bytes
  )
}

/** @param {Readonly<ArrayLike<number> & {byteLength: number}>} bytes */
function measureShared(bytes, component = id) {
  return measurePart({bytes, id: component, inspect: inspectGLB})
}

const selectedRow = z.object({
  rows: z.array(
    z.object({
      worldBounds: z.array(z.array(z.number())),
      region: z.object({vertices: z.number()}),
      vertices: z.number()
    })
  )
})
for (const separate of [false, true]) {
  const approved = sharedMesh({separate}),
    candidate = sharedMesh({separate, shift: 0.25, uvShift: 0.125}),
    before = candidate.slice(),
    report = selectedRow.parse(
      inspectGLB(candidate, {
        id,
        region: [
          [0.062, 0, -0.001],
          [0.4, 0.04, 0.001]
        ]
      })
    ),
    change = compareParts(measureShared(approved), measureShared(candidate))
  assert.deepEqual(report.rows.at(0)?.worldBounds, [
    [0, 0, 0],
    [1 / 32, 1 / 32, 0]
  ])
  assert.equal(report.rows.at(0)?.region.vertices, 0)
  assert.equal(report.rows.at(0)?.vertices, separate ? 4 : 8)
  assert.deepEqual(change.scaleRatio, [1, 1, 1])
  assert.deepEqual(change.displacement, {maximum: 0, rms: 0, vertices: 4})
  assert.deepEqual(change.attributes?.TEXCOORD_0, {maximum: 0, rms: 0, vertices: 4})
  assert.deepEqual(candidate, before)
}

const shifted = compareParts(measureShared(sharedMesh()), measureShared(sharedMesh({moved: true})))
assert.deepEqual(shifted.displacement, {maximum: 1 / 32, rms: 1 / 32, vertices: 4})
assert.deepEqual(shifted.attributes?.TEXCOORD_0, {maximum: 0.125, rms: 0.125, vertices: 4})
const otherId = 'node:0/primitive:1',
  otherChange = compareParts(
    measureShared(sharedMesh(), otherId),
    measureShared(sharedMesh({moved: true}), otherId)
  )
assert.deepEqual(otherChange.displacement, {maximum: 0, rms: 0, vertices: 4})
assert.deepEqual(otherChange.attributes?.TEXCOORD_0, {maximum: 0, rms: 0, vertices: 4})
const reflected = compareParts(
  measureShared(sharedMesh({reflected: true})),
  measureShared(sharedMesh({reflected: true, shift: 0.25}))
)
assert.deepEqual(reflected.scaleRatio, [1, 1, 1])
assert.deepEqual(reflected.displacement, {maximum: 0, rms: 0, vertices: 4})
const sequential = side({remove: {indices: true}})
assert.deepEqual(compareParts(sequential, sequential).displacement, {maximum: 0, rms: 0, vertices: 3})
const invalidShared = measureShared(sharedMesh({invalid: true}))
assert.equal(
  compareParts(invalidShared, invalidShared).unknown.displacement,
  'Face correspondence is invalid.'
)
assert.equal(
  compareParts(measureShared(sharedMesh()), measureShared(sharedMesh({separate: true}))).unknown.displacement,
  'Vertex correspondence changed.'
)

const cliReference = sharedMesh(),
  cliCandidate = sharedMesh({shift: 0.25, uvShift: 0.125}),
  cliRegion = [
    [0.062, 0, -0.001],
    [0.4, 0.04, 0.001]
  ],
  selectedPoints = z.object({
    rows: z.array(
      z.object({
        landmarks: z.array(z.array(z.number())),
        nearest: z.object({indices: z.array(z.number())})
      })
    )
  }),
  neighbor = selectedPoints
    .parse(
      inspectGLB(cliReference, {
        id: otherId,
        vertices: [4, 5],
        point: [1 / 16, 0, 0]
      })
    )
    .rows.at(0)
assert.deepEqual(neighbor?.landmarks, [
  [1 / 16, 0, 0],
  [3 / 32, 0, 0]
])
assert.deepEqual(neighbor.nearest.indices, [4, 5, 6])
run(
  ['scripts/inspect-glb.mjs', JSON.stringify({id, region: cliRegion})],
  [cliCandidate],
  ({status, stderr, stdout}) => {
    assert.equal(status, 0, stderr)
    const row = selectedRow.parse(JSON.parse(stdout)).rows.at(0)
    assert.deepEqual(row?.worldBounds, [
      [0, 0, 0],
      [1 / 32, 1 / 32, 0]
    ])
    assert.equal(row.region.vertices, 0)
  }
)
run(
  ['scripts/compare-glb.mjs', JSON.stringify({candidate: id, reference: id})],
  [cliCandidate, cliReference],
  ({status, stderr, stdout}) => {
    assert.equal(status, 0, stderr)
    const result = z
      .object({
        scaleRatio: z.array(z.number()),
        displacement: z.record(z.string(), z.number()),
        attributes: z.record(z.string(), z.record(z.string(), z.number()))
      })
      .parse(JSON.parse(stdout))
    assert.deepEqual(result.scaleRatio, [1, 1, 1])
    assert.deepEqual(result.displacement, {maximum: 0, rms: 0, vertices: 4})
    assert.deepEqual(result.attributes.TEXCOORD_0, {maximum: 0, rms: 0, vertices: 4})
  }
)
