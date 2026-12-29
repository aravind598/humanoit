import {readStaticPart, splitFaces} from '../../scripts/fit/part-source.ts'
import assert from 'node:assert/strict'
import {findIslands, surfaceIslands} from '../../scripts/fit/part-islands.ts'
import {proposeFaces} from '../../scripts/fit/part-rule.ts'
import {inspectGLB} from '../../scripts/inspect-glb.mjs'
import {linearPng} from '../../src/platform/linear-png.js'
import {writeGlb} from '../../src/rig/sparse.js'
import {z} from 'zod'

const corners = Object.values({first: 0, second: 2, third: 1}),
  huge = 1e40,
  inspected = z.object({id: z.string(), partId: z.string().nullable()}),
  levels = {half: 0.5, none: 0, quarter: 0.25, whole: 1},
  // The mirrored instance hangs under a moved and non-uniformly scaled parent.
  lift = {atX: 10, atY: 20, atZ: 30},
  mirror = {atX: -1, atY: 1, atZ: 1},
  mirrored = 'node:1/primitive:0',
  page = z.object({rows: z.tuple([inspected])}),
  paintFactors = {
    baseColorFactor: [levels.half, levels.quarter, levels.none, levels.whole],
    metallicFactor: 0,
    roughnessFactor: 0.25
  },
  plain = 'node:0/primitive:0',
  primitive = 'meshes.0.primitives.0',
  /** @type {(bytes: unknown, id?: string) => z.infer<typeof inspected>} */
  selectRow = (bytes, id = plain) => {
    const {
      rows: [row]
    } = page.parse(inspectGLB(bytes, {id}))
    return row
  },
  shift = {atX: 1, atY: 2, atZ: 3},
  shortUvs = Object.values({aU: 65_535, aV: 0, bU: 0, bV: 65_535, cU: 13_107, cV: 52_428}),
  stretch = {atX: 2, atY: 3, atZ: 4},
  // A unit quaternion.
  tilt = Object.values({atX: 0.1, atY: 0.1, atZ: 0.7, turnW: 0.7}),
  // A right triangle in node-local metres, corners a, b and c.
  triangle = Object.values({aX: 0, aY: 0, aZ: 0, bX: 0.25, bY: 0, bZ: 0, cX: 0, cY: 0.5, cZ: 0}),
  unchecked = {id: plain, partId: 'p0000000000000000-0'},
  uvAttribute = `${primitive}.attributes.TEXCOORD_0`,
  uvs = Object.values({aU: 0.125, aV: 0.25, bU: 0.375, bV: 0.5, cU: 0.625, cV: 0.75}),
  vertexFloats = new Float32Array([...triangle, ...uvs, ...Array.from(uvs, () => Number.NaN)]),
  vertexShorts = new Uint16Array(shortUvs),
  // Buffer views 0 to 4: positions, float UVs, NaN UVs, normalized short UVs, byte indices.
  vertexStream = new Uint8Array([
    ...new Uint8Array(vertexFloats.buffer),
    ...new Uint8Array(vertexShorts.buffer),
    ...corners
  ]),
  // One triangle mesh, instanced as is and again mirrored in X then moved.
  wholeScene = {
    accessors: [
      {bufferView: 0, componentType: 5126, count: 3, type: 'VEC3'},
      {bufferView: 1, componentType: 5126, count: 3, type: 'VEC2'},
      {bufferView: 4, componentType: 5121, count: 3, type: 'SCALAR'},
      {bufferView: 3, componentType: 5123, count: 3, normalized: true, type: 'VEC2'}
    ],
    asset: {version: '2.0'},
    bufferViews: [
      {buffer: 0, byteLength: 36},
      {buffer: 0, byteLength: 24, byteOffset: 36},
      {buffer: 0, byteLength: 24, byteOffset: 60},
      {buffer: 0, byteLength: 12, byteOffset: 84},
      {buffer: 0, byteLength: 3, byteOffset: 96}
    ],
    buffers: [{byteLength: vertexStream.byteLength}],
    materials: [{pbrMetallicRoughness: paintFactors}],
    meshes: [{primitives: [{attributes: {POSITION: 0}}]}],
    nodes: [
      {mesh: 0},
      {mesh: 0, scale: Object.values(mirror), translation: Object.values(shift)},
      {children: Object.values({only: 1}), scale: Object.values(stretch), translation: Object.values(lift)}
    ],
    scene: 0,
    scenes: [{nodes: Object.values({first: 0, second: 2})}]
  },
  /** @type {(edits?: Readonly<Record<string, unknown>>, image?: Readonly<Iterable<number>>) => Uint8Array<ArrayBuffer>} */
  writeTriangles = (edits = {}, image = new Uint8Array()) => {
    const json = z.instanceof(Object).parse(globalThis.structuredClone(wholeScene))
    for (const [path, value] of Object.entries(edits)) {
      const keys = path.split('.'),
        last = keys.pop() ?? path
      let target = json
      for (const key of keys) {
        target = z.instanceof(Object).parse(Reflect.get(target, key))
      }
      Reflect.set(target, last, value)
    }
    return writeGlb(json, new Uint8Array([...vertexStream, ...image]))
  }

// Read world metres in source order and report a mirrored instance.
{
  const bytes = writeTriangles(),
    material = {color: [levels.whole, levels.whole, levels.whole], metalness: 1, roughness: 1},
    // Mirrored and shifted by its node, then stretched and lifted by the parent.
    moved = Object.values({aX: 12, aY: 26, aZ: 42, bX: 11.5, bY: 26, bZ: 42, cX: 12, cY: 27.5, cZ: 42}),
    original = new Uint8Array(bytes),
    surfaces = [plain, mirrored].map(id => readStaticPart(bytes, selectRow(bytes, id))),
    triangles = Uint32Array.from({length: corners.length}, (_value, vertex) => vertex)
  assert.deepEqual(
    surfaces,
    [
      {material, positions: new Float32Array(triangle), reflected: false, triangles},
      {material, positions: new Float32Array(moved), reflected: true, triangles}
    ],
    'world surfaces of both instances'
  )
  assert.deepEqual(bytes, original, 'the source bytes stay unchanged')
}

// An unsupported neighbour neither blocks nor renumbers a supported primitive.
{
  const fullScale = Math.max(...shortUvs),
    glb = writeTriangles({
      'meshes.0.primitives': [
        {attributes: {COLOR_0: 0, POSITION: 0}},
        {attributes: {POSITION: 0, TEXCOORD_0: 1}, indices: 2, material: 0}
      ]
    }),
    picked = selectRow(glb, 'node:0/primitive:1'),
    short = writeTriangles({[uvAttribute]: 3}),
    surface = readStaticPart(glb, picked)
  assert.throws(() => readStaticPart(glb, selectRow(glb)), /COLOR_0/u, 'the vertex-coloured neighbour')
  assert.match(String(picked.partId), /-1$/u, 'the second primitive keeps its order')
  assert.deepEqual(
    surface.material,
    {color: [levels.half, levels.quarter, levels.none], metalness: 0, roughness: 0.25},
    'fixture material factors'
  )
  assert.deepEqual(surface.triangles, new Uint32Array(corners), 'source index order')
  assert.deepEqual(surface.uv, new Float32Array(uvs), 'float texture coordinates')
  assert.deepEqual(
    readStaticPart(short, selectRow(short)).uv,
    Float32Array.from(shortUvs, value => value / fullScale),
    'normalized short texture coordinates'
  )
}

// Reject stale, unlisted and oversized sources.
{
  const row = selectRow(writeTriangles(), mirrored),
    stale = [
      {input: {id: plain, partId: row.partId}},
      {edits: {'nodes.0.name': 'Changed'}, input: row},
      {edits: {'scenes.0.nodes': Object.values({parent: 2})}, input: unchecked},
      {input: {id: 'node:00/primitive:0', partId: unchecked.partId}}
    ],
    tooLong = 134_217_729
  for (const {edits, input} of stale) {
    const bytes = writeTriangles(edits)
    assert.throws(() => readStaticPart(bytes, input), /stale/iu, JSON.stringify({edits, input}))
  }
  assert.throws(() => readStaticPart(new Uint8Array(tooLong), row), /128 MiB/u, 'oversized file')
}

// Reject each unsupported declaration by its own field, before identity.
{
  const unsupported = {
    'accessors.0.componentType': 5123,
    'accessors.0.sparse': {},
    'materials.0.alphaMode': 'BLEND',
    'materials.0.emissiveFactor': [levels.whole, levels.none, levels.none],
    'materials.0.extensions': {},
    'materials.0.pbrMetallicRoughness.baseColorFactor': [shift.atY, levels.none, levels.none, levels.whole],
    'materials.0.pbrMetallicRoughness.baseColorTexture': {},
    'materials.0.pbrMetallicRoughness.metallicFactor': 2,
    'materials.0.pbrMetallicRoughness.roughnessFactor': -1,
    'meshes.0.extensions': {},
    [`${primitive}.attributes.COLOR_0`]: 0,
    [`${primitive}.attributes.JOINTS_0`]: 0,
    [`${primitive}.attributes.WEIGHTS_0`]: 0,
    [`${primitive}.extensions`]: {},
    [`${primitive}.mode`]: 1,
    [`${primitive}.targets`]: [{}],
    'nodes.0.extensions': {EXT_mesh_gpu_instancing: {}},
    'nodes.0.skin': 0
  }
  for (const [path, value] of Object.entries(unsupported)) {
    const bytes = writeTriangles({[`${primitive}.material`]: 0, [path]: value}),
      field = new RegExp(`"${String(path.split('.').at(mirror.atX))}"`, 'u')
    assert.throws(() => readStaticPart(bytes, unchecked), field, path)
  }
}

// Reject bad addresses and counts before identity.
{
  const asIndexed = `${primitive}.indices`,
    cases = [
      {id: 'node:7/primitive:0', reason: /received undefined/u},
      {id: 'node:0/primitive:7', reason: /received undefined/u},
      {edits: {[`${primitive}.material`]: 7}, reason: /received undefined/u},
      {edits: {'accessors.0.count': 0}, reason: /too_small/u},
      {edits: {'accessors.2.count': 0, [asIndexed]: 2}, reason: /too_small/u},
      {edits: {'accessors.0.count': 2}, reason: /Incomplete triangle/u},
      {edits: {'accessors.2.count': 2, [asIndexed]: 2}, reason: /Incomplete triangle/u},
      {edits: {'accessors.0.count': 800_001}, reason: /More than 800,000 source vertices/u},
      {edits: {'accessors.2.count': 900_003, [asIndexed]: 2}, reason: /More than 300,000 source triangles/u},
      {edits: {'accessors.1.count': 2, [uvAttribute]: 1}, reason: /UV count/u},
      {edits: {'accessors.1.componentType': 5123, [uvAttribute]: 1}, reason: /invalid_union/u},
      {edits: {'accessors.1.normalized': true, [uvAttribute]: 1}, reason: /invalid_union/u},
      {edits: {'accessors.0.normalized': true}, reason: /"normalized"/u}
    ]
  for (const {edits, id = plain, reason} of cases) {
    const bytes = writeTriangles(edits)
    assert.throws(
      () => readStaticPart(bytes, {id, partId: unchecked.partId}),
      reason,
      JSON.stringify({edits, id})
    )
  }
}

// Reject bad decoded values and unidentifiable files, using the inspector's own row.
{
  const flat = Object.values({atX: 1, atY: 0, atZ: 1}),
    narrow = Object.values({atX: 0.000244140625, atY: 1, atZ: 1}),
    refused = [
      {edits: {'accessors.0.count': 2, [`${primitive}.indices`]: 2}, reason: /out of range/u},
      {edits: {'nodes.0.scale': [levels.none, mirror.atY, mirror.atZ]}, reason: /not invertible/u},
      {edits: {'nodes.0.scale': [huge, mirror.atY, mirror.atZ]}, reason: /Non-finite/u},
      {edits: {'accessors.1.bufferView': 2, [uvAttribute]: 1}, reason: /Non-finite/u},
      {edits: {animations: [{}]}, reason: /received null/u},
      {edits: {animations: {a: 1}}, reason: /received null/u},
      {edits: {extensionsUsed: {a: 1}}, reason: /received null/u},
      {edits: {extensionsUsed: ['KHR_example']}, reason: /received null/u},
      {
        edits: {'meshes.0.primitives': [{attributes: {POSITION: 0}}, {attributes: {POSITION: 0}, mode: 1}]},
        reason: /received null/u
      },
      // Flattening between two rotations leaves a determinant of rounding noise, not zero.
      {
        edits: {'nodes.1.rotation': tilt, 'nodes.2.rotation': tilt, 'nodes.2.scale': flat},
        id: mirrored,
        reason: /not invertible/u
      }
    ],
    sheared = writeTriangles({'nodes.1.rotation': tilt, 'nodes.2.scale': narrow})
  assert.ok(readStaticPart(sheared, selectRow(sheared, mirrored)).reflected, 'thin and sheared is accepted')
  for (const {edits, id = plain, reason} of refused) {
    const bytes = writeTriangles(edits),
      row = selectRow(bytes, id)
    assert.throws(() => readStaticPart(bytes, row), reason, JSON.stringify(edits))
  }
}

// Split faces in source order whatever the mask order, and refuse a mask without exactly one valid reading.
{
  // Two faces share vertices 0 and 2. The third repeats their positions in a real file but shares no index.
  const [all, first, others, outer] = ['0,1,2,0,2,3,4,5,6', '0,1,2', '0,2,3,4,5,6', '0,1,2,4,5,6'].map(list =>
      list.split(',').map(Number)
    ),
    part = {partId: 'p0123456789abcdef-1', triangles: all ?? []},
    refused = {
      '': /each side/u,
      '"0"': /repeated, out of range/u,
      '-1': /repeated, out of range/u,
      '0,': /JSON/u,
      '0,1,2': /each side/u,
      '0.0': /Ambiguous/u,
      '0],"faces":[1': /Ambiguous/u,
      '0],"side":["rest"': /unrecognized_keys/u,
      '1,1': /repeated, out of range/u,
      1.5: /repeated, out of range/u,
      3: /repeated, out of range/u,
      '[0]': /repeated, out of range/u
    },
    spokes = {partId: part.partId, triangles: Array.from('012023034', Number)},
    /** @type {(faces: string, id?: string) => string} */
    write = (faces, id = part.partId) => `{\n  "faces": [${faces}],\n  "id": "${id}"\n}\n`
  assert.deepEqual(splitFaces(part, write('0')), {
    faces: [levels.none],
    rest: others,
    selected: first,
    sharedVertices: 2
  })
  assert.deepEqual(splitFaces(part, write('2, 0')).selected, outer)
  // Both faces of the other spokes reuse vertex 0, which still counts once.
  assert.partialDeepStrictEqual(splitFaces(spokes, write('0')), {sharedVertices: 2})
  assert.deepEqual(splitFaces(part, write('2, 0')), splitFaces(part, write('0,2')))
  for (const [faces, reason] of Object.entries(refused)) {
    assert.throws(() => splitFaces(part, write(faces)), reason, faces)
  }
  // Another part of the same file, then the same part of older bytes.
  for (const id of ['p0123456789abcdef-0', 'p0000000000000000-1']) {
    assert.throws(() => splitFaces(part, write('0', id)), /Wrong or stale/u, id)
  }
}

// Group faces by shared vertex index alone, in order of each island's first face.
{
  const limit = 1000,
    /** @type {(text: string) => readonly (readonly number[])[]} */
    group = text => findIslands(text.split(' ').map(Number)),
    /** @type {(count: number) => readonly number[]} */
    loose = count => Array.from({length: count * corners.length}, (_value, vertex) => vertex)
  assert.deepEqual(group('0 1 2 3 4 5 2 1 6'), [Object.values({a: 0, b: 2}), [levels.whole]])
  // One shared corner connects, and a later face can bridge two islands.
  assert.equal(group('0 1 2 2 3 4').length, levels.whole)
  assert.equal(group('0 1 2 3 4 5 2 6 3').length, levels.whole)
  assert.equal(findIslands(loose(limit)).length, limit)
  assert.throws(() => findIslands(loose(limit + levels.whole)), /too fragmented/u)
  // A long chain stays fast. Without path splitting this takes over ten seconds.
  const budget = 5000,
    chain = Array.from({length: 120_000}, (_value, corner) => {
      const face = Math.floor(corner / corners.length)
      return face + Number(corner % corners.length === 0)
    }),
    start = Date.now()
  assert.equal(findIslands(chain).length, levels.whole)
  assert.ok(Date.now() - start < budget)
}

// Only a surface over the limit by vertex index joins faces along equal edge positions.
{
  const turn = 2 * Math.PI,
    /** @type {(segments: number, x?: number, z?: number) => number[]} */
    flat = (segments, x = 0, z = 0) =>
      // A closed double cone with every corner its own vertex.
      Array.from({length: segments}, (_value, at) => {
        /** @type {(step: number) => number[]} */
        const rim = step => {
            const angle = ((step % segments) / segments) * turn
            return [x + Math.cos(angle), Math.sin(angle), z]
          },
          [from, to] = [rim(at), rim(at + 1)]
        return [[x, 0, z + 1], from, to, [x, 0, z - 1], to, from].flat()
      }).flat(),
    /** @type {(positions: readonly number[]) => {positions: readonly number[], triangles: number[]}} */
    surface = positions => ({
      positions,
      triangles: Array.from({length: positions.length / 3}, (_value, at) => at)
    }),
    /** @type {(positions: readonly number[]) => unknown[]} */
    joined = positions => {
      const {byPosition, islands} = surfaceIslands(surface(positions))
      return [byPosition, islands.map(faces => faces.length)]
    },
    under = surface(flat(500))
  assert.deepEqual(surfaceIslands(under), {byPosition: false, islands: findIslands(under.triangles)})
  assert.deepEqual(joined(flat(501)), [true, [1002]])
  assert.deepEqual(joined([...flat(251), ...flat(251, 10)]), [true, [502, 502]])
  // The top point of one is the bottom point of the other.
  assert.deepEqual(joined([...flat(251), ...flat(251, 0, 2)]), [true, [502, 502]])
  // Loose faces, then faces whose only shared edge has no length.
  for (const second of [1, 0]) {
    const loose = Array.from({length: 1001}, (_value, at) => {
      const x = second * at * 10
      return [x, 0, 0, x + second, 0, 0, at, 1, 0]
    }).flat()
    assert.throws(() => surfaceIslands(surface(loose)), /too fragmented/u)
  }

  // Asked to join, a surface under the limit joins by edge position too. Otherwise it lists as before.
  const /** @type {readonly (readonly number[])[]} */
    quads = ['0132', '4675', '0451', '2376', '0264', '1573'].map(quad => Array.from(quad, Number)),
    /** @type {(corner: number, at: number) => number[]} */
    place = (corner, at) => [at + (corner % 2), Math.floor(corner / 2) % 2, Math.floor(corner / 4)],
    // Two triangles for each quad. A soup repeats every corner, the other shares them inside a quad.
    /** @type {(soup: boolean, at?: number) => number[]} */
    cube = (soup, at = 0) =>
      quads.flatMap(quad =>
        (soup ? [0, 1, 2, 0, 2, 3] : [0, 1, 2, 3]).flatMap(side => place(Number(quad[side]), at))
      ),
    /** @type {(positions: readonly number[], size: number) => {positions: readonly number[], triangles: number[]}} */
    shared = (positions, size) => ({
      positions,
      triangles: Array.from({length: positions.length / 3 / size}, (_value, quad) =>
        [0, 1, 2, 0, 2, 3].map(side => quad * size + side)
      ).flat()
    }),
    /** @type {(input: Readonly<{positions: readonly number[], triangles: readonly number[]}>) => unknown[]} */
    both = input => {
      const {islands} = surfaceIslands({...input, joinEdges: true})
      return [surfaceIslands(input).islands, islands.map(faces => faces.length)]
    },
    each = Array.from({length: 12}, (_value, face) => [face]),
    pairs = Array.from({length: 6}, (_value, quad) => [quad * 2, quad * 2 + 1])
  assert.deepEqual(both(surface(cube(true))), [each, [12]])
  assert.deepEqual(both(shared(cube(false), 4)), [pairs, [12]])
  assert.deepEqual(both(shared([...cube(false), ...cube(false, 5)], 4))[1], [12, 12])
  // One shared corner: the far corner of the first is the near corner of the second.
  const touching = cube(false).map(value => value + 1)
  assert.deepEqual(both(shared([...cube(false), ...touching], 4))[1], [12, 12])
}

// Carry one embedded base color texture with native map coordinates, and refuse what would move or lose it.
{
  const clamp = 33_071,
    mirrorRepeat = 33_648,
    nearest = 9728,
    // Every fixture UV sits at least half a texel inside a 4 by 2 image.
    png = linearPng(Uint8Array.from('01234567', Number), 4, 2),
    // A JPEG frame, scan and end without pixel data: the reader checks structure and leaves decoding to the editor.
    jpeg = Uint8Array.from('255,216,255,192,0,11,8,0,2,0,4,1,1,17,0,255,218,0,2,255,217'.split(','), Number),
    limits = {bytes: 1_124_982, pixels: 512, source: 4096},
    // V runs bottom-up: 1 minus the source value.
    flipped = [0.125, 0.75, 0.375, 0.5, 0.625, 0.25],
    paint = `materials.0.pbrMetallicRoughness.baseColorTexture`,
    /** @type {(image?: Readonly<Iterable<number>> & Readonly<{length: number}>, edits?: Readonly<Record<string, unknown>>) => Readonly<Uint8Array>} */
    textured = (image = png, edits = {}) =>
      writeTriangles(
        {
          'bufferViews.5': {buffer: 0, byteLength: image.length, byteOffset: vertexStream.byteLength},
          'buffers.0.byteLength': vertexStream.byteLength + image.length,
          images: [{bufferView: 5, mimeType: 'image/png'}],
          'materials.0': {pbrMetallicRoughness: {...paintFactors, baseColorTexture: {index: 0}}},
          'meshes.0.primitives.0': {attributes: {POSITION: 0, TEXCOORD_0: 1}, material: 0},
          samplers: [{}],
          textures: [{sampler: 0, source: 0}],
          ...edits
        },
        image
      ),
    /** @type {(bytes: unknown, id?: string) => import('../../scripts/fit/part-source.ts').StaticPart} */
    read = (bytes, id = plain) => readStaticPart(bytes, selectRow(bytes, id)),
    original = textured(),
    bytes = new Uint8Array(original),
    surface = read(original),
    moved = read(
      textured(png, {
        extensionsRequired: ['KHR_texture_transform'],
        extensionsUsed: ['KHR_texture_transform'],
        [`${paint}.extensions`]: {KHR_texture_transform: {offset: [0.25, 0], scale: [0.5, 0.5]}}
      })
    )
  assert.deepEqual(surface.texture, {bytes: png, mime: 'image/png'}, 'only the image, unchanged')
  assert.deepEqual(surface.uv, new Float32Array(flipped), 'flipped coordinates')
  assert.ok(!('omitted' in surface))
  assert.deepEqual(original, bytes, 'the source bytes stay unchanged')
  assert.deepEqual(moved.uv, new Float32Array([0.3125, 0.875, 0.4375, 0.75, 0.5625, 0.625]), 'transformed')
  assert.deepEqual(read(original, mirrored).uv, surface.uv, 'mirroring turns faces, not coordinates')
  assert.ok(read(original, mirrored).reflected)
  for (const wrap of [clamp, mirrorRepeat]) {
    const inside = textured(png, {samplers: [{wrapS: wrap, wrapT: wrap}]})
    assert.deepEqual(read(inside).uv, surface.uv, 'inside the edges')
  }
  assert.equal(read(textured(jpeg, {'images.0.mimeType': 'image/jpeg'})).texture?.mime, 'image/jpeg', 'JPEG')
  assert.equal(
    read(textured(linearPng(new Uint8Array(limits.pixels), limits.pixels, 1))).texture?.mime,
    'image/png'
  )
  /** @type {(size: number) => Uint8Array} */
  const padded = size =>
    new Uint8Array([...png.slice(0, -12), ...new Uint8Array(size - png.length), ...png.slice(-12)])
  assert.equal(read(textured(padded(limits.bytes))).texture?.bytes.length, limits.bytes, 'largest file')
  // A packet cannot hold these. They stay readable for listing and masks, and are marked for the exporter.
  for (const image of [
    padded(limits.bytes + 1),
    linearPng(new Uint8Array(limits.pixels + 1), limits.pixels + 1, 1)
  ]) {
    assert.deepEqual(read(textured(image)).texture, {bytes: image, mime: 'image/png', oversized: true})
  }

  for (const [mimeType, file] of Object.entries({'image/jpeg': jpeg, 'image/png': png})) {
    const exported = textured(new Uint8Array([...file, 0, 0, 0]), {'images.0.mimeType': mimeType})
    assert.equal(read(exported).texture?.mime, mimeType, 'padded as three.js exports it')
  }

  // Images elsewhere in the file leave an untextured part, and its identity, alone.
  const neighbor = textured(png, {
    'meshes.0.primitives': [{attributes: {POSITION: 0, TEXCOORD_0: 1}}, {attributes: {POSITION: 0}, mode: 1}]
  })
  assert.throws(() => read(neighbor), /received null/u, 'a line neighbor still blocks the file')
  const bare = textured(png, {'meshes.0.primitives.0': {attributes: {POSITION: 0, TEXCOORD_0: 1}}})
  assert.deepEqual(read(bare).uv, new Float32Array(uvs), 'raw coordinates without a texture')
  assert.ok(!('texture' in read(bare)))

  // Maps a packet cannot carry are named, and their images are never read.
  const maps = ['emissiveTexture', 'metallicRoughnessTexture', 'normalTexture', 'occlusionTexture'],
    extra = textured(png, {
      'materials.0.emissiveTexture': {index: 0},
      'materials.0.normalTexture': {index: 0},
      'materials.0.occlusionTexture': {index: 0},
      'materials.0.pbrMetallicRoughness.metallicRoughnessTexture': {index: 0}
    })
  assert.deepEqual(read(extra).omitted, maps)

  const transform = `${paint}.extensions`,
    declared = {extensionsUsed: ['KHR_texture_transform']},
    wide = {KHR_texture_transform: {scale: [2, 2]}},
    refused = [
      {
        edits: {...declared, [transform]: {KHR_texture_transform: {rotation: 0.5}}},
        reason: /rotation is not supported/u
      },
      {edits: {...declared, [transform]: {KHR_texture_transform: {texCoord: 1}}}, reason: /set 0/u},
      {edits: {[transform]: {KHR_other: {}}}, reason: /unrecognized_keys/u},
      {edits: {[transform]: {KHR_texture_transform: {}}}, reason: /Declare KHR_texture_transform/u},
      {edits: {[`${paint}.texCoord`]: 1}, reason: /set 0/u},
      {edits: {'meshes.0.primitives.0.attributes': {POSITION: 0}}, reason: /needs TEXCOORD_0/u},
      {edits: {'images.0': {mimeType: 'image/png', uri: 'skin.png'}}, reason: /Invalid query|embedded|GLB/u},
      {edits: {'images.0.mimeType': 'image/webp'}, reason: /PNG or JPEG/u},
      {edits: {'images.0.mimeType': 'image/jpeg'}, reason: /declared image type/u},
      {edits: {'materials.0.baseColorTexture': {index: 0}}, reason: /"baseColorTexture"/u},
      {image: png.slice(0, 24), reason: /truncated/u},
      {image: png.slice(0, -12), reason: /truncated/u},
      {edits: {'images.0.mimeType': 'image/jpeg'}, image: jpeg.slice(0, -2), reason: /truncated/u},
      {edits: {'textures.0.extensions': {}}, reason: /"extensions"/u},
      {edits: {'samplers.0.magFilter': nearest}, reason: /linear magnification/u},
      {edits: {...declared, 'samplers.0.wrapS': clamp, [transform]: wide}, reason: /image edge/u},
      {edits: {...declared, 'samplers.0.wrapT': mirrorRepeat, [transform]: wide}, reason: /image edge/u},
      {edits: {'bufferViews.5.byteLength': limits.bytes}, reason: /PNG or JPEG/u},
      {image: new Uint8Array(png.slice(0, 16)), reason: /PNG or JPEG/u},
      {image: linearPng(new Uint8Array(limits.source + 1), limits.source + 1, 1), reason: /4096 px/u},
      // Half a texel inside at 1024 px, but not at the 512 px a packet holds.
      {
        edits: {
          ...declared,
          'samplers.0.wrapS': clamp,
          [transform]: {KHR_texture_transform: {offset: [-0.1243, 0]}}
        },
        image: linearPng(new Uint8Array(limits.pixels * 2 * 4), limits.pixels * 2, 4),
        reason: /image edge/u
      }
    ]
  for (const {edits, image, reason} of refused) {
    const file = textured(image, edits)
    assert.throws(() => read(file), reason, JSON.stringify({edits}))
  }
}

// Propose the raised cap of a seamless disc by box and by crease growth, the same way on every run.
{
  const cap = {rings: 4, segments: 16},
    rim = Math.PI / Number('3'),
    rings = 8,
    /** @type {(ring: number, segment: number) => readonly number[]} - A 60 degree spherical cap, then a flat skirt. */
    place = (ring, segment) => {
      const tilted = (rim * Math.min(ring, cap.rings)) / cap.rings,
        turn = (Math.PI * 2 * (segment % cap.segments)) / cap.segments,
        radius = Math.sin(tilted) + Math.max(ring - cap.rings, 0)
      return [radius * Math.cos(turn), Math.cos(tilted) - Math.cos(rim), radius * Math.sin(turn)]
    },
    /** @type {(ring: number, segment: number) => readonly (readonly (readonly number[])[])[]} */
    cell = (ring, segment) => {
      const [near, beside, far, across] = [
        place(ring, segment),
        place(ring, segment + 1),
        place(ring + 1, segment + 1),
        place(ring + 1, segment)
      ]
      return ring === 0
        ? [[near, far, across]]
        : [
            [near, beside, far],
            [near, far, across]
          ]
    },
    /** @type {readonly Readonly<{face: readonly (readonly number[])[], raised: boolean}>[]} */
    // Outer rings come first, so the authored faces are not simply the first ones.
    built = Array.from({length: rings}, (_value, at) => rings - 1 - at).flatMap(ring =>
      Array.from({length: cap.segments}, (_value, segment) => segment).flatMap(segment =>
        cell(ring, segment).map(face => ({face, raised: ring < cap.rings}))
      )
    ),
    authored = built.flatMap(({raised}, face) => (raised ? [face] : [])),
    // Every triangle owns its vertices, as in a flat shaded export. The seamless copy shares them by index.
    split = {
      positions: Float32Array.from(built.flatMap(({face}) => face.flat())),
      triangles: Array.from({length: built.length * corners.length}, (_value, vertex) => vertex)
    },
    keys = split.triangles.map(vertex =>
      String(split.positions.slice(vertex * corners.length, (vertex + 1) * corners.length))
    ),
    seamless = {positions: split.positions, triangles: keys.map(key => keys.indexOf(key))},
    // Just above the skirt, which lies at height 0.
    above = {
      box: [
        [-2, 0.001, -2],
        [2, 1, 2]
      ]
    },
    grown = {degrees: 30, seed: authored[0]},
    /** @type {(faces: readonly number[]) => Readonly<Record<string, readonly number[]>>} */
    differ = faces => ({
      extra: faces.filter(face => !authored.includes(face)),
      missed: authored.filter(face => !faces.includes(face))
    }),
    chord = 2 * Math.sin(rim) * Math.sin(Math.PI / cap.segments)
  for (const surface of [seamless, split]) {
    for (const rule of [above, grown]) {
      const found = proposeFaces(surface, rule)
      assert.deepEqual(differ(found.faces), {extra: [], missed: []}, JSON.stringify(rule))
      assert.equal(found.pieces, 1)
      assert.ok(Math.abs(found.boundaryMetres - cap.segments * chord) < 1e-5, 'the length of the rim')
      assert.deepEqual(proposeFaces(surface, rule), found, 'a repeat run')
    }
  }
  // A crease limit above the rim's angle leaks over the whole surface, which the mask check refuses.
  assert.equal(proposeFaces(seamless, {...grown, degrees: 70}).faces.length, built.length)
  // A reversed neighbor is crossed as flat. A third face on an edge or a collapsed neighbor stops growth.
  const flat = {
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1, 0, 1, 0]),
    triangles: [0, 1, 2, 1, 2, 3]
  }
  assert.deepEqual(proposeFaces(flat, {degrees: 1, seed: 0}).faces, [0, 1])
  assert.deepEqual(
    proposeFaces({...flat, triangles: [...flat.triangles, 1, 2, 4]}, {degrees: 180, seed: 0}).faces,
    [0]
  )
  // The last vertex lies on the shared edge, so the neighbor has no area.
  const collapsed = {
    positions: Float32Array.from([...flat.positions, 0.5, 0, 0.5]),
    triangles: [0, 1, 2, 1, 2, 5]
  }
  assert.deepEqual(proposeFaces(collapsed, {degrees: 180, seed: 0}).faces, [0])
  const loose = {
      positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 0, 1, 2, 0, 0, 3, 0, 0, 2, 0, 1]),
      triangles: [0, 1, 2, 3, 4, 5]
    },
    around = {
      box: [
        [-1, -1, -1],
        [4, 1, 2]
      ]
    }
  assert.equal(proposeFaces(loose, around).pieces, 2)
  assert.throws(() => proposeFaces({...flat, triangles: [0, 0, 1]}, {degrees: 1, seed: 0}), /no area/u)
  for (const rule of [
    null,
    {},
    {...above, ...grown},
    {box: [[0, 0, 0]]},
    {
      box: [
        [1, 0, 0],
        [0, 1, 1]
      ]
    },
    {
      box: [
        [0, 0, 0],
        [1, 1, null]
      ]
    },
    {degrees: 181, seed: 0},
    {degrees: -1, seed: 0},
    {degrees: 30, seed: 0.5},
    {degrees: 30, seed: built.length},
    {degrees: Number.NaN, seed: 0}
  ]) {
    assert.throws(() => proposeFaces(seamless, rule), JSON.stringify(rule))
  }
}
