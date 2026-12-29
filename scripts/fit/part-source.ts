import {Matrix4, Vector3} from 'three'
import {glbScene} from '../../src/conform/geometry.js'
import {budget} from './part-budget.ts'
import {inspectGLB} from '../inspect-glb.mjs'
import {z} from 'zod'

interface StaticPart {
  /** Source material maps a packet cannot carry. */
  readonly omitted?: readonly string[]
  readonly positions: Float32Array
  readonly triangles: Uint32Array
  /** An oversized image exceeds what a packet may hold and must be shrunk first. */
  readonly texture?: Readonly<{bytes: Uint8Array; mime: string; oversized?: true}>
  /** Raw glTF UV0 by default. With a texture or explicit paint-ready export: V runs bottom-up. */
  readonly uv?: Float32Array
  readonly reflected: boolean
  readonly material: Readonly<{
    color: readonly [number, number, number]
    metalness: number
    roughness: number
  }>
}

interface Declared {
  readonly count: number
  readonly indices?: number | undefined
  readonly material: StaticPart['material']
  readonly nodeIndex: number
  readonly omitted: readonly string[]
  readonly paint?: Paint | undefined
  readonly position: number
  readonly uv?: number | undefined
}

interface Paint {
  readonly mime: string
  readonly offset: readonly [number, number]
  readonly scale: readonly [number, number]
  readonly view: Readonly<{byteLength: number; byteOffset: number}>
  /** Sampler wrap modes of U and V. */
  readonly wrap: readonly [number, number]
}

interface Split {
  /** Selected source faces, ascending. */
  readonly faces: readonly number[]
  readonly rest: readonly number[]
  readonly selected: readonly number[]
  readonly sharedVertices: number
}

type Values = (accessorIndex: number, lanes: number, kind?: string) => unknown

const absent = z.never().optional(),
  address = /^node:(?<node>\d+)\/primitive:(?<primitive>\d+)$/u,
  array = z.array(z.unknown()),
  /**
   * @param {unknown} value - Decoded float accessor, checked in place.
   * @returns {Float32Array} The same array, every component finite.
   */
  checkFinite = (value: unknown): Float32Array => {
    const numbers = z.instanceof(Float32Array).parse(value)
    if (!numbers.every(number => Number.isFinite(number))) {
      throw new Error('Non-finite coordinates.')
    }
    return numbers
  },
  codes = {
    byte: 5121,
    clamp: 33_071,
    float: 5126,
    int: 5125,
    linear: 9729,
    mirror: 33_648,
    pngStart: 0x89,
    repeat: 10_497,
    short: 5123,
    triangles: 4
  },
  coordinateFormat = z.union([
    z.object({componentType: z.literal(codes.float), normalized: z.literal(false).optional()}),
    z.object({componentType: z.literal([codes.byte, codes.short]), normalized: z.literal(true)})
  ]),
  coordinates = z.object({count: z.int(), sparse: absent, type: z.literal('VEC2')}).and(coordinateFormat),
  counted = z.object({
    count: z.int().positive(),
    normalized: z.literal(false).optional(),
    sparse: absent
  }),
  document = z.object({
    accessors: array,
    extensionsUsed: array.default([]),
    bufferViews: array.default([]),
    images: array.default([]),
    materials: array.default([]),
    meshes: array,
    nodes: array,
    samplers: array.default([]),
    textures: array.default([])
  }),
  fraction = z.number().min(0).max(1),
  glb = z
    .instanceof(Uint8Array)
    .refine(({length}: Readonly<{length: number}>) => length <= budget.bytes, 'Use a GLB up to 128 MiB.'),
  index = z.int().nonnegative(),
  indexed = counted.extend({
    componentType: z.literal([codes.byte, codes.short, codes.int]),
    count: z.int().positive(),
    type: z.literal('SCALAR')
  }),
  side = z.int().positive().max(budget.sourcePixels, 'Resize the texture to 4096 px or less per side.'),
  pixels = z.tuple([side, side], 'Use an embedded PNG or JPEG texture.'),
  // The last bytes of a whole file: PNG's IEND chunk and JPEG's end marker.
  endings = {length: 11, jpeg: '255,217', png: '73,69,78,68,174,66,96,130'},
  // The inspector reads these from the PNG or JPEG header, and reports null for anything else.
  listed = z.object({
    material: z
      .object({
        maps: z.object({
          baseColorTexture: z.unknown().optional()
        })
      })
      .optional(),
    partId: z.string().nullable()
  }),
  bufferView = z.object({byteLength: z.int().positive(), byteOffset: index.default(0)}),
  image = z.object({
    bufferView: index,
    mimeType: z.enum(['image/png', 'image/jpeg'], 'Use an embedded PNG or JPEG texture.')
  }),
  wrapMode = z.literal([codes.clamp, codes.mirror, codes.repeat]).default(codes.repeat),
  sampler = z.object({
    magFilter: z.literal(codes.linear, 'Only linear magnification is supported.').optional(),
    wrapS: wrapMode,
    wrapT: wrapMode
  }),
  texture = z.object({extensions: absent, sampler: index.optional(), source: index}),
  pair = z.tuple([z.number(), z.number()]),
  textureInfo = z.object({
    extensions: z
      .strictObject({
        KHR_texture_transform: z
          .object({
            offset: pair.default([0, 0]),
            // Rotation is out of scope, so only an unrotated transform is accepted.
            rotation: z.literal(0, 'Texture rotation is not supported.').optional(),
            scale: pair.default([1, 1]),
            texCoord: index.optional()
          })
          .optional()
      })
      .prefault({}),
    index,
    texCoord: index.default(0)
  }),
  key = z.object({
    id: z.string().max(budget.keyLength),
    paintReady: z.boolean().default(false),
    partId: z.string().regex(/^p[\da-f]{16}-\d+$/u)
  }),
  lanes = {triangle: 3, uv: 2, xyz: 3},
  // Both textured and newly paint-ready packets use the same bottom-up V coordinate.
  nativeUv = (value: number, axis: number): number => (axis === 0 ? value : 1 - value),
  // Elements stay unknown: a per-element schema would report every bad one.
  mask = z.strictObject({faces: array, id: z.string()}),
  material = z.object({
    alphaMode: z.literal('OPAQUE').optional(),
    // Not glTF here. The inspector would take the image size from it instead of the copied image's.
    baseColorTexture: absent,
    emissiveFactor: z.tuple([z.literal(0), z.literal(0), z.literal(0)]).optional(),
    emissiveTexture: z.unknown().optional(),
    extensions: absent,
    normalTexture: z.unknown().optional(),
    occlusionTexture: z.unknown().optional(),
    pbrMetallicRoughness: z
      .object({
        baseColorFactor: z.tuple([fraction, fraction, fraction, fraction]).default([1, 1, 1, 1]),
        baseColorTexture: textureInfo.optional(),
        metallicFactor: fraction.default(1),
        metallicRoughnessTexture: z.unknown().optional(),
        roughnessFactor: fraction.default(1)
      })
      .prefault({})
  }),
  mesh = z.object({extensions: absent, primitives: array}),
  node = z.object({extensions: absent, mesh: index, skin: absent}),
  ordinal = z.coerce.number().pipe(index),
  page = z.object({rows: z.array(listed)}),
  place = z.tuple([z.string(), ordinal, ordinal]),
  /**
   * @param {unknown} transform - World matrix of the node.
   * @returns {Matrix4} The same matrix, invertible.
   */
  placeFrame = (transform: unknown): Matrix4 => {
    const matrix = z.instanceof(Matrix4).parse(transform),
      scale = new Vector3().setFromMatrixScale(matrix)
    // Relative to the column lengths: a flattened basis leaves rounding noise, not zero, at any scale.
    if (!(Math.abs(matrix.determinant()) > budget.flatness * scale.x * scale.y * scale.z)) {
      throw new Error('The node transform is not invertible.')
    }
    return matrix
  },
  /**
   * @param {unknown} value - Decoded node-local positions, overwritten in place.
   * @param {unknown} transform - World matrix of the node.
   * @returns {Float32Array} The positions in world metres.
   */
  placePositions = (value: unknown, transform: unknown): Float32Array => {
    const matrix = z.instanceof(Matrix4).parse(transform),
      numbers = z.instanceof(Float32Array).parse(value),
      point = new Vector3()
    for (let offset = 0; offset < numbers.length; offset += lanes.xyz) {
      point.fromArray(numbers, offset).applyMatrix4(matrix).toArray(numbers, offset)
    }
    return checkFinite(numbers)
  },
  points = counted.extend({componentType: z.literal(codes.float), type: z.literal('VEC3')}),
  // NORMAL, TANGENT, doubleSided, names and any further UV, colour, joint or weight sets (TEXCOORD_1,
  // COLOR_1, JOINTS_1 and so on) are ignored on purpose. Native rendering regenerates normals and draws both sides.
  primitive = z.object({
    attributes: z.object({
      COLOR_0: absent,
      JOINTS_0: absent,
      POSITION: index,
      TEXCOORD_0: index.optional(),
      WEIGHTS_0: absent
    }),
    extensions: absent,
    indices: index.optional(),
    material: index.optional(),
    mode: z.literal(codes.triangles).optional(),
    targets: absent
  }),
  /**
   * @param {Declared} part - Validated declarations.
   * @param {Values} values - Accessor decoder of the parsed source.
   * @returns {Uint32Array} Source-order triangle corners, each a valid vertex index.
   */
  readCorners = ({count, indices}: Declared, values: Values): Uint32Array => {
    if (typeof indices !== 'number') {
      return Uint32Array.from({length: count}, (_value, vertex) => vertex)
    }
    const triangles = z.instanceof(Uint32Array).parse(values(indices, 1, 'index'))
    if (triangles.some(vertex => vertex >= count)) {
      throw new Error('A triangle index is out of range.')
    }
    return triangles
  },
  /**
   * @param {unknown} raw - Untrusted GLB JSON.
   * @param {unknown} binding - Parsed base color texture reference.
   * @returns {Paint} Where the image lies and how it is sampled.
   */
  readPaint = (raw: unknown, binding: unknown): Paint => {
    const {bufferViews, extensionsUsed, images, samplers, textures} = document.parse(raw),
      {extensions, index: slot, texCoord} = textureInfo.parse(binding),
      moved = extensions.KHR_texture_transform,
      {offset = [0, 0], scale = [1, 1], texCoord: override = texCoord} = moved ?? {},
      {sampler: chosen, source} = texture.parse(textures[slot]),
      {bufferView: view, mimeType: mime} = image.parse(images[source]),
      {wrapS, wrapT} = sampler.parse(typeof chosen === 'number' ? samplers[chosen] : {})
    // Viewers ignore an undeclared extension, so applying it would shift the texture against them.
    if (moved && !extensionsUsed.includes('KHR_texture_transform')) {
      throw new Error('Declare KHR_texture_transform in extensionsUsed.')
    }
    if (override !== 0) {
      throw new Error('Only texture coordinate set 0 is supported.')
    }
    return {mime, offset, scale, view: bufferView.parse(bufferViews[view]), wrap: [wrapS, wrapT]}
  },
  /**
   * Apply the texture transform, then turn V bottom-up. A clamped or mirrored axis samples like the native
   * repeat wrap only at least half a texel inside the image as a packet holds it, up to 512 px per side.
   * Smaller mipmaps can still bleed.
   * @param {Readonly<{uv?: unknown; triangles: Readonly<Iterable<number>>}>} surface - Decoded coordinates and addressed corners.
   * @param {Paint} paint - Transform and wrap modes.
   * @param {readonly number[]} size - Image width and height as the inspector read them.
   * @returns {Float32Array} Native map coordinates.
   */
  placeUvs = (
    {uv: source, triangles}: Readonly<{uv?: unknown; triangles: Readonly<Iterable<number>>}>,
    {offset, scale, wrap}: Paint,
    size: readonly number[]
  ): Float32Array => {
    /*
     * Accessors may be shared by neighboring primitives. Transform and check every coordinate for
     * finiteness, but only drawn vertices sample this primitive's texture.
     */
    const referenced = new Set(triangles)
    return checkFinite(
      z
        .instanceof(Float32Array)
        .parse(source)
        .map((value, at) => {
          const axis = at % lanes.uv,
            moved = value * Number(scale.at(axis)) + Number(offset.at(axis)),
            margin = budget.halfTexel / Math.min(Number(size.at(axis)), budget.texturePixels)
          if (
            wrap[axis] !== codes.repeat &&
            referenced.has(Math.floor(at / lanes.uv)) &&
            (moved < margin || moved > 1 - margin)
          ) {
            throw new Error('Clamped or mirrored texture coordinates reach the image edge.')
          }
          return nativeUv(moved, axis)
        })
    )
  },
  /**
   * Check the addressed instance from its JSON declarations alone, before anything is decoded.
   * @param {unknown} raw - Untrusted GLB JSON.
   * @param {string} id - Inspector component address.
   * @returns {Declared} Accessor indices and material of the selected primitive.
   */
  readDeclared = (raw: unknown, id: string): Declared => {
    const [, nodeIndex, primitiveIndex] = place.parse(address.exec(id)),
      {accessors, materials, meshes, nodes} = document.parse(raw),
      chosen = mesh.parse(meshes[node.parse(nodes[nodeIndex]).mesh]).primitives[primitiveIndex],
      {attributes, indices, material: slot} = primitive.parse(chosen),
      {POSITION: position, TEXCOORD_0: uv} = attributes,
      {count} = points.parse(accessors[position]),
      drawn = typeof indices === 'number' ? indexed.parse(accessors[indices]).count : count,
      {emissiveTexture, normalTexture, occlusionTexture, pbrMetallicRoughness} = material.parse(
        typeof slot === 'number' ? materials[slot] : {}
      ),
      {
        baseColorFactor: [red, green, blue],
        baseColorTexture: binding,
        metallicFactor: metalness,
        metallicRoughnessTexture,
        roughnessFactor: roughness
      } = pbrMetallicRoughness,
      maps = {emissiveTexture, metallicRoughnessTexture, normalTexture, occlusionTexture}
    // Plain errors, so the preview shows the reason too.
    if (count > budget.sourceVertices) {
      throw new Error('More than 800,000 source vertices. Split or simplify the source first.')
    }
    if (drawn > budget.sourceTriangles * lanes.triangle) {
      throw new Error('More than 300,000 source triangles. Split or simplify the source first.')
    }
    if (binding && typeof uv !== 'number') {
      throw new Error('A textured part needs TEXCOORD_0.')
    }
    if (typeof uv === 'number' && coordinates.parse(accessors[uv]).count !== count) {
      throw new Error('The UV count differs from the vertex count.')
    }
    if (drawn % lanes.triangle !== 0) {
      throw new Error('Incomplete triangle.')
    }
    return {
      count,
      indices,
      material: {color: [red, green, blue], metalness, roughness},
      nodeIndex,
      omitted: Object.keys(maps).filter(name => Reflect.get(maps, name) !== undefined),
      paint: binding && readPaint(raw, binding),
      position,
      uv
    }
  },
  /**
   * @param {Paint} paint - Declared image and its bytes.
   * @param {unknown} source - Whole GLB.
   * @param {number} start - Offset of its binary chunk.
   * @returns {{bytes: Uint8Array, mime: string}} A copy of the selected image only.
   */
  readImage = ({mime, view}: Paint, source: unknown, start: number): {bytes: Uint8Array; mime: string} => {
    const from = start + view.byteOffset,
      // A plain copy: the command line reads a Buffer, whose slice shares memory and prints as text.
      bytes = new Uint8Array(
        z
          .instanceof(Uint8Array)
          .parse(source)
          .subarray(from, from + view.byteLength)
      )
    if ((bytes[0] === codes.pngStart) !== (mime === 'image/png')) {
      throw new Error('The texture does not match its declared image type.')
    }
    // Without decoding: a truncated file has lost its end. Exporters pad with up to three zeros.
    const written = String(bytes.slice(-endings.length)).replace(/(?:,0){1,3}$/u, '')
    if (!written.endsWith(mime === 'image/png' ? endings.png : endings.jpeg)) {
      throw new Error('The texture image is truncated.')
    }
    return {bytes, mime}
  },
  /**
   * @param {Declared} part - Validated declarations.
   * @param {Readonly<{transform: unknown, values: Values}>} scene - World matrix and accessor decoder.
   * @returns {StaticPart} The decoded surface.
   */
  readDecoded = (
    part: Declared,
    {transform, values}: Readonly<{transform: unknown; values: Values}>
  ): StaticPart => {
    const frame = placeFrame(transform),
      surface = {
        material: part.material,
        ...(part.omitted.length > 0 && {omitted: part.omitted}),
        positions: placePositions(values(part.position, lanes.xyz), frame),
        reflected: frame.determinant() < 0,
        triangles: readCorners(part, values)
      }
    if (typeof part.uv !== 'number') {
      return surface
    }
    return Object.assign(surface, {uv: checkFinite(values(part.uv, lanes.uv))})
  },
  /**
   * Read one inspected primitive as a static surface in world space (metres, Y up).
   * Vertex order, face order and winding stay as in the source, so a reflected consumer must flip winding.
   * @param {unknown} bytes - Operator-supplied binary GLB, never modified.
   * @param {unknown} input - Native inspection row containing both identifiers, optionally paintReady for an untextured export.
   * @returns {StaticPart} Fresh arrays, UV0 as described on StaticPart and linear material factors.
   */
  readStaticPart = (bytes: unknown, input: unknown): StaticPart => {
    const file = glb.parse(bytes),
      given = key.parse(input),
      parsed = glbScene(file),
      part = readDeclared(parsed.raw, given.id),
      // The paired part ID binds the component address to these exact bytes.
      selected = page.parse(inspectGLB(file, {id: given.id})).rows.at(0)
    if (selected?.partId !== given.partId) {
      throw new Error('Unknown or stale selection. Inspect the original GLB again.')
    }
    const surface = readDecoded(part, {transform: parsed.matrix(part.nodeIndex), values: parsed.values})
    if (!part.paint && given.paintReady) {
      if (!surface.uv) {
        throw new Error('Paint-ready export requires UV0.')
      }
      return {...surface, uv: checkFinite(surface.uv.map((value, at) => nativeUv(value, at % lanes.uv)))}
    }
    if (!part.paint) {
      return surface
    }
    const size = pixels.parse(selected.material?.maps.baseColorTexture),
      oversized =
        Math.max(...size) > budget.texturePixels || part.paint.view.byteLength > budget.textureBytes,
      texture = {...readImage(part.paint, file, parsed.offset), ...(oversized && {oversized})},
      uv = placeUvs(surface, part.paint, size)
    return Object.assign(surface, {texture, uv})
  },
  /**
   * Divide a part's triangles between the faces a reviewed mask lists and all others.
   * @param {Readonly<{partId: string, triangles: readonly number[]}>} part - Selected part and its source corners.
   * @param {string} text - Mask JSON, {"id": partId, "faces": [zero-based source triangles]}.
   * @returns {Split} Corners of both sides in source order. Vertices are shared by index, never by position.
   */
  splitFaces = (
    {partId, triangles}: Readonly<{partId: string; triangles: readonly number[]}>,
    text: string
  ): Split => {
    const authored: unknown = JSON.parse(text),
      {faces: wanted, id} = mask.parse(authored),
      chosen = new Set(wanted),
      faces = Array.from({length: triangles.length / lanes.triangle}, (_value, face) => face).filter(face =>
        chosen.has(face)
      ),
      rest = triangles.filter((_vertex, corner) => !chosen.has(Math.floor(corner / lanes.triangle))),
      selected = triangles.filter((_vertex, corner) => chosen.has(Math.floor(corner / lanes.triangle))),
      touched = new Set(selected)
    // JSON.parse keeps the last of two equal keys. Only text that survives a round trip has one reading.
    if (JSON.stringify(authored) !== text.replaceAll(/\s/gu, '')) {
      throw new Error('Ambiguous mask. Write each key once and each face as a plain integer.')
    }
    if (id !== partId) {
      throw new Error('Wrong or stale mask. Its id names another part or older bytes.')
    }
    if (faces.length !== wanted.length) {
      throw new Error('A mask face is repeated, out of range or not a whole number.')
    }
    if (selected.length === 0 || rest.length === 0) {
      throw new Error('Leave at least one face on each side of the mask.')
    }
    return {faces, rest, selected, sharedVertices: new Set(rest.filter(vertex => touched.has(vertex))).size}
  }

export {budget, readStaticPart, splitFaces, type StaticPart}
