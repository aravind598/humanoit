import {addGarment, createWardrobe, packWardrobe} from '../../src/clothing/wardrobe.js'
import {budget, readStaticPart, splitFaces} from './part-source.ts'
import {readFile, realpath, stat, writeFile} from 'node:fs/promises'
import {Box3, Color} from 'three'
import {checkWardrobeSize} from '../../src/clothing/wardrobe-size.js'
import {evidenceFolder} from '../trial-review.mjs'
import {surfaceIslands} from './part-islands.ts'
import {joinSmooth} from './part-seam.ts'
import type {Mesh} from './part-join.ts'
import {linearPng} from '../../src/platform/linear-png.js'
import path from 'node:path'
import {proposeFaces} from './part-rule.ts'
import {Unzlib} from 'fflate'
import {readMesh} from '../../src/clothing/project-parts.ts'
import {z} from 'zod'

type Numbers = Readonly<ArrayLike<number>>
// A readonly view of StaticPart: the readonly parameter rule rejects its typed arrays.
interface Surface {
  readonly material: Readonly<{
    color: readonly [number, number, number]
    metalness: number
    roughness: number
  }>
  readonly omitted?: readonly string[]
  readonly positions: Numbers
  readonly reflected: boolean
  readonly texture?: Readonly<{bytes: Numbers & Readonly<Iterable<number>>; mime: string; oversized?: true}>
  readonly triangles: Readonly<Iterable<number>>
  readonly uv?: Numbers
}
type Result = Readonly<{bytes: Readonly<Uint8Array> | string | null; note?: string; report: string}>
type Choice = Readonly<{joint: string; label: string; region: string}>

// The native reader silently truncates longer labels. Packets use millimetres and UV thousandths.
const bounds = {
    arguments: 2,
    label: 80,
    megapixels: 17,
    matte: 0,
    start: 0,
    tag: 12,
    thousand: 1000,
    verb: 3
  },
  checkout = path.join(import.meta.dirname, '../..'),
  usage =
    'Use: source.glb COMPONENT_ID PART_ID to list islands, source.glb COMPONENT_ID PART_OR_ISLAND_ID joint|garment "Label" new.garment.json [mask.json selected|rest], source.glb COMPONENT_ID PART_ID propose RULE_JSON new.mask.json, or rest.garment.json join part.garment.json joint|garment "Label" new.garment.json [whole-before-split.garment.json]. Add --shrink to shrink an oversized texture on export, --paint-ready to prepare an untextured UV0 for painting on export, --join-edges to a listing to join faces that share an edge position, or --smooth-seam to a join to shade across the cut.',
  command = z.tuple(
    [
      z.string(),
      z.string(),
      z.string(),
      z.string().optional(),
      // The native reader counts UTF-16 units, which zod's max() does not.
      z
        .string()
        .trim()
        .min(1, 'Give a label.')
        .refine(text => text.length <= bounds.label, 'Use a label up to 80 characters.')
        .optional(),
      z.string().endsWith('.garment.json', 'Name the output *.garment.json.').optional(),
      z.string().optional(),
      z.enum(['selected', 'rest']).optional()
    ],
    usage
  ),
  proposal = z.tuple(
    [
      z.string(),
      z.string(),
      z.string().regex(/^p[\da-f]{16}-\d+$/u, 'Propose from a whole part, not an island.'),
      z.literal('propose'),
      z.string(),
      z.string().endsWith('.mask.json', 'Name the output *.mask.json.'),
      z.never().optional(),
      z.never().optional()
    ],
    usage
  ),
  fileSize = z.object({
    size: z.number().max(budget.bytes, 'Use a GLB up to 128 MiB. The file was not read.')
  }),
  lanes = {lastTwo: 2, rgba: 4, triangle: 3, uv: 2, xyz: 3},
  maskSize = z.object({
    size: z.number().max(budget.maskBytes, 'Use a mask up to 2 MB. The file was not read.')
  }),
  /**
   * @param {Surface} surface - World surface in metres.
   * @param {string} region - Native region name.
   * @returns {object} Native mesh part holding only the drawn vertices, in first-use order.
   */
  nativePart = (
    {positions, reflected, triangles, uv}: Surface,
    region: string
  ): {indices: number[]; positions: number[]; region: string; uv?: number[]} => {
    const drawn = [...new Set(triangles)],
      renumbered = new Map(drawn.map((vertex, slot) => [vertex, slot])),
      scaled = (values: Numbers, width: number): number[] =>
        drawn.flatMap(vertex =>
          Array.from(
            {length: width},
            (_value, lane) => Number(values[vertex * width + lane]) * bounds.thousand
          )
        ),
      wound = Array.from(triangles, vertex => Number(renumbered.get(vertex))),
      written = {indices: wound, positions: scaled(positions, lanes.xyz), region}
    // A mirrored node turns faces inside out. Swap the last two corners of every triangle.
    if (reflected) {
      for (let second = 1; second < wound.length; second += lanes.triangle) {
        wound.splice(second, lanes.lastTwo, ...wound.slice(second, second + lanes.lastTwo).toReversed())
      }
    }
    if (uv) {
      return Object.assign(written, {uv: scaled(uv, lanes.uv)})
    }
    return written
  },
  // Playwright already ships pngjs and jpeg-js, but without types, so what they return is checked here.
  codecs = {path: 'playwright-core/lib/utilsBundle'},
  decoder = z.custom<(file: unknown, options?: object) => unknown>(value => typeof value === 'function'),
  decoders = z.object({
    PNG: z.custom<object>(value => typeof value === 'function'),
    jpegjs: z.object({decode: decoder})
  }),
  raster = z.object({data: z.instanceof(Uint8Array), height: z.int().positive(), width: z.int().positive()}),
  // A decoder's own message names its internals, not the texture.
  attempt = (decode: () => unknown): unknown => {
    try {
      return decode()
    } catch (error) {
      throw new Error('The texture image is damaged or unsupported.', {cause: error})
    }
  },
  // PNG layout in bytes: an 8 byte signature, then chunks of length, type, data and checksum.
  png = {
    color: 25,
    depth: 24,
    frame: 12,
    height: 20,
    idat: 0x49444154,
    ihdr: 0x49484452,
    interlace: 20,
    start: 8,
    step: 4096,
    type: 4,
    width: 16
  },
  // Samples per pixel for each PNG color type.
  samples = new Map([
    [0, 1],
    [2, 3],
    [3, 1],
    [4, 2],
    [6, 4]
  ]),
  // Bytes a zlib stream inflates to, or any number past the limit.
  inflatedSize = (bytes: Numbers & Readonly<Iterable<number>>, limit: number): number => {
    const stream = Uint8Array.from(bytes)
    let size = 0
    const inflater = new Unzlib((chunk: Readonly<{length: number}>) => {
        size += chunk.length
      }),
      pieces = Math.ceil(stream.length / png.step)
    for (const piece of Array.from({length: pieces}, (_value, index) => index)) {
      if (size > limit) {
        break
      }
      const at = piece * png.step
      inflater.push(stream.subarray(at, at + png.step), piece === pieces - 1)
    }
    return size
  },
  /**
   * Check a PNG before pngjs sees it. pngjs inflates an interlaced image with no limit, takes its size from the
   * last header, and fills missing rows from uninitialised memory.
   * @param {Numbers} bytes - Embedded PNG whose first header the inspector read.
   */
  checkPng = (bytes: Numbers & Readonly<Iterable<number>>): void => {
    const file = Uint8Array.from(bytes),
      view = new DataView(file.buffer),
      data: Uint8Array[] = []
    for (let at = png.start; at + png.start <= file.length; at += png.frame + view.getUint32(at)) {
      const type = view.getUint32(at + png.type),
        later = type === png.ihdr && at > png.start
      if (later || (type === png.ihdr && file[at + png.interlace] !== 0)) {
        throw new Error('Save the texture as a PNG without interlacing.')
      }
      if (type === png.idat) {
        data.push(file.subarray(at + png.start, at + png.start + view.getUint32(at)))
      }
    }
    const bits =
        view.getUint32(png.width) * Number(file[png.depth]) * Number(samples.get(Number(file[png.color]))),
      // Each row is a filter byte and its samples.
      rows = view.getUint32(png.height) * (Math.ceil(bits / png.start) + 1),
      // Fed a little at a time, so a stream that holds far more than the header says stops early.
      found = attempt(() => inflatedSize(globalThis.Buffer.concat(data), rows))
    if (found !== rows) {
      throw new Error('The texture image is damaged or unsupported.')
    }
  },
  /**
   * Average the texels each packet texel covers. UVs are relative to the image, so they still reach the same place.
   * @param {Surface['texture']} texture - Oversized PNG or JPEG.
   * @returns {object} An RGB PNG of at most 512 px per side, which always fits the byte limit, and a report.
   */
  shrink = async ({
    bytes,
    mime
  }: NonNullable<Surface['texture']>): Promise<
    Readonly<{note: string; texture: NonNullable<Surface['texture']>}>
  > => {
    const {PNG, jpegjs} = decoders.parse(await import(codecs.path)),
      file = globalThis.Buffer.from(bytes),
      isPng = mime === 'image/png'
    if (isPng) {
      checkPng(bytes)
    }
    const read = isPng
      ? z.object({read: decoder}).parse(Reflect.get(PNG, 'sync')).read
      : (source: unknown): unknown => jpegjs.decode(source, {maxResolutionInMP: bounds.megapixels})
    const {data, height, width} = raster.parse(attempt(() => read(file))),
      across = Math.min(width, budget.texturePixels),
      down = Math.min(height, budget.texturePixels),
      texels = new Uint8Array(across * down * lanes.xyz)
    for (let at = 0; at < texels.length; at += 1) {
      const lane = at % lanes.xyz,
        column = Math.floor(at / lanes.xyz) % across,
        row = Math.floor(at / lanes.xyz / across),
        left = column * width,
        right = (column + 1) * width,
        top = row * height,
        bottom = (row + 1) * height
      let sum = 0
      /*
       * Scale each axis by the output size so overlap lengths are exact integers.
       * Every output texel then covers width * height units, including edge slivers.
       */
      for (let y = Math.floor(top / down); y * down < bottom; y += 1) {
        const coveredHeight = Math.min(bottom, (y + 1) * down) - Math.max(top, y * down)
        for (let x = Math.floor(left / across); x * across < right; x += 1) {
          const coveredWidth = Math.min(right, (x + 1) * across) - Math.max(left, x * across)
          sum += Number(data[(y * width + x) * lanes.rgba + lane]) * coveredWidth * coveredHeight
        }
      }
      texels[at] = Math.round(sum / (width * height))
    }
    return {
      note: `Texture saved as PNG at ${[across, down].join(' x ')} px, was ${[width, height].join(' x ')}.\n`,
      texture: {bytes: linearPng(texels, across, down, lanes.xyz), mime: 'image/png'}
    }
  },
  /**
   * @param {Surface} surface - Whole part or one side of its mask.
   * @param {Choice} choice - Region ID, joint or garment, and label.
   * @returns {Uint8Array} Serialized one-item wardrobe.
   */
  packet = (surface: Surface, {joint, label, region}: Choice): Readonly<Uint8Array> => {
    const {color, metalness, roughness} = surface.material,
      // A dropped metallic map would leave its factor, 1 by default, to turn the whole part metallic.
      metal = surface.omitted?.includes('metallicRoughnessTexture') === true ? bounds.matte : metalness,
      {texture} = surface,
      finish = {
        material: {
          color: `#${new Color().setRGB(...color).getHexString()}`,
          metalness: metal,
          roughness,
          // One repeat per UV unit. The native default tiles four times.
          ...(texture && {
            colorMap: `data:${texture.mime};base64,${globalThis.Buffer.from([...texture.bytes]).toString('base64')}`,
            mapScale: 1
          })
        }
      },
      geometry = {parts: [nativePart(surface, region)], version: 1},
      wardrobe = createWardrobe()
    let type = 'projectGarment'
    if (joint !== 'garment') {
      type = 'projectProp'
      Object.assign(geometry, {anchor: joint})
    }
    // The native constructor validates geometry and rigid labels.
    addGarment(wardrobe, type, {
      geometry,
      name: label,
      regions: {[region]: finish, whole: finish}
    })
    return checkWardrobeSize(wardrobe).bytes
  },
  // The two sides of one face set share a hash. The ID fits the native 40-character region limit.
  hash = async (faces: readonly number[]): Promise<string> => {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', globalThis.Buffer.from(String(faces)))
    return globalThis.Buffer.from(digest).toString('hex').slice(bounds.start, bounds.tag)
  },
  /**
   * @param {string} owner - Part ID.
   * @param {object} surface - Positions and source-order corners of the part.
   * @returns {object} Each island, named like the mask that selects it, and what to say about a join by
   *   position. A part in one piece keeps its own ID.
   */
  listIslands = async (
    owner: string,
    surface: Parameters<typeof surfaceIslands>[0]
  ): Promise<
    Readonly<{islands: readonly Readonly<{faces: readonly number[]; id: string}>[]; note: string}>
  > => {
    const {byPosition, islands} = surfaceIslands(surface),
      named = await Promise.all(
        islands.map(async faces => ({
          faces,
          id: islands.length === 1 ? owner : `${owner}-m${await hash(faces)}`
        }))
      ),
      reason = surface.joinEdges === true ? '' : 'More than 1,000 islands by vertex index. ',
      joined = `${reason}Faces that share an edge position were joined.\n`
    return {islands: named, note: byPosition ? joined : ''}
  },
  // Today's islands come first, so their IDs resolve as before. Then those that --join-edges lists.
  findIsland = async (
    wanted: string,
    surface: Parameters<typeof surfaceIslands>[0]
  ): Promise<Readonly<{faces: readonly number[] | undefined; note: string}>> => {
    const [owner = wanted] = wanted.split('-m'),
      today = await listIslands(owner, surface),
      {islands, note} = today.islands.some(island => island.id === wanted)
        ? today
        : await listIslands(owner, {...surface, joinEdges: true})
    return {faces: islands.find(island => island.id === wanted)?.faces, note}
  },
  typed = globalThis.process.argv.slice(bounds.arguments),
  flags = new Set([
    '--shrink',
    '--paint-ready',
    '--join-edges',
    ...(typed.includes('join') ? ['--smooth-seam'] : [])
  ]),
  words = typed.filter(word => !flags.has(word)),
  paintReady = typed.includes('--paint-ready'),
  joinEdges = typed.includes('--join-edges'),
  // When proposing, the label slot holds the rule and the output slot the new mask.
  [source, id, partId, joint, label, output, maskFile, side] = (
    words[bounds.verb] === 'propose' ? proposal : command
  ).parse(words),
  // Only folders can be resolved. The exclusive write below refuses an existing file or link.
  resolvedFolder = typeof output === 'string' && (await evidenceFolder(path.dirname(output), checkout)),
  // Resolved once, so the checked file is the one read.
  resolvedMask = typeof maskFile === 'string' && (await realpath(maskFile)),
  // Private inputs stay outside checkouts too.
  resolvedSource = await realpath(source),
  tags = {rest: 'r', selected: 'm'}

if (paintReady && (id === 'join' || joint === 'propose' || typeof output !== 'string')) {
  throw new Error('Use --paint-ready only when exporting a GLB part.')
}

// On Windows a colon in the file name writes an alternate data stream. The base name excludes any drive letter.
if (typeof output === 'string' && path.basename(output).includes(':')) {
  throw new Error('Name the output without a colon.')
}
// The real path, so a link cannot lead into a checkout.
await evidenceFolder(path.dirname(resolvedSource), checkout)
// A joint is given for an export, a join and a proposal, so only a listing has none.
if (joinEdges && typeof joint === 'string') {
  throw new TypeError(
    'Use --join-edges only to list islands. An island ID from that list exports without it.'
  )
}

const convert = async (): Promise<Result> => {
  fileSize.parse(await stat(resolvedSource))
  const [owner = partId] = partId.split('-m')
  // Listing takes a part ID, and export needs both a joint and an output.
  if (typeof joint !== typeof output || (typeof output !== 'string' && owner !== partId)) {
    throw new TypeError(usage)
  }

  const read = readStaticPart(await readFile(resolvedSource), {id, paintReady, partId: owner}),
    triangles = [...read.triangles],
    worldBounds = (faces: readonly number[]): readonly (readonly number[])[] => {
      const corners = faces.flatMap(face =>
          triangles.slice(face * lanes.triangle, (face + 1) * lanes.triangle)
        ),
        {max, min} = new Box3().setFromArray(
          corners.flatMap(vertex =>
            Array.from(read.positions.subarray(vertex * lanes.xyz, (vertex + 1) * lanes.xyz))
          )
        )
      return [min.toArray(), max.toArray()]
    }

  let maskText: string | null = null,
    note = '',
    region = partId,
    report = '',
    surface: Surface = read
  if (typeof output !== 'string') {
    const listed = await listIslands(owner, {joinEdges, positions: read.positions, triangles})
    ;({note} = listed)
    for (const {faces, id: island} of listed.islands) {
      report += `${JSON.stringify({id: island, triangles: faces.length, worldBounds: worldBounds(faces)})}\n`
    }
  }
  if (typeof resolvedMask === 'string') {
    if (!side) {
      throw new Error('Choose the selected or rest side of the mask.')
    }
    if (owner !== partId) {
      throw new Error('Choose an island or a mask, not both.')
    }
    await evidenceFolder(path.dirname(resolvedMask), checkout)
    maskSize.parse(await stat(resolvedMask))
    maskText = await readFile(resolvedMask, 'utf8')
  } else if (owner !== partId) {
    const found = await findIsland(partId, {positions: read.positions, triangles})
    ;({note} = found)
    if (!found.faces) {
      throw new Error('Unknown island. List the islands of this part again.')
    }
    maskText = JSON.stringify({faces: found.faces, id: owner})
  }
  if (joint === 'propose') {
    const rule: unknown = JSON.parse(String(label)),
      {boundaryMetres, faces, pieces} = proposeFaces({positions: read.positions, triangles}, rule)
    // JSON.parse keeps the last of two equal keys. A valid rule holds no strings, so each key owns two quotes.
    if (String(label).split('"').length - 1 !== 2 * Object.keys(z.looseObject({}).parse(rule)).length) {
      throw new Error('Write each rule key once.')
    }
    maskText = JSON.stringify({faces, id: owner})
    // The same check the export runs refuses an empty or whole selection.
    const {sharedVertices} = splitFaces({partId: owner, triangles}, maskText)
    report = `${JSON.stringify({
      boundaryMetres,
      id: `${owner}-m${await hash(faces)}`,
      pieces,
      sharedVertices,
      triangles: faces.length,
      worldBounds: worldBounds(faces)
    })}\n`
  } else if (typeof maskText === 'string') {
    const {
      [side ?? 'selected']: corners,
      faces,
      sharedVertices
    } = splitFaces({partId: owner, triangles}, maskText)
    region = `${owner}-${tags[side ?? 'selected']}${await hash(faces)}`
    report = `${JSON.stringify({id: region, sharedVertices, triangles: corners.length / lanes.triangle})}\n`
    surface = Object.assign(read, {triangles: corners})
  }
  if (typeof joint === 'string' && typeof label === 'string') {
    if (joint === 'propose') {
      return {bytes: String(maskText), report}
    }
    if (surface.texture?.oversized) {
      if (!typed.includes('--shrink')) {
        throw new Error('The texture exceeds 512 px per side or 1.1 MB. Resize it or add --shrink.')
      }
      const smaller = await shrink(surface.texture)
      note += smaller.note
      surface = {...surface, texture: smaller.texture}
    }
    const bytes = packet(surface, {joint, label, region})
    if (surface.omitted) {
      const zeroed = surface.omitted.includes('metallicRoughnessTexture') ? ' Metalness was set to 0.' : ''
      return {bytes, note: `${note}Omitted maps: ${surface.omitted.join(', ')}.${zeroed}\n`, report}
    }
    return {bytes, note, report}
  }
  return {bytes: null, note, report}
}
// A join only runs in this CLI process. Keep the decoder out of the editor and unpainted joins.
const checkTextures = async (items: readonly Mesh[]): Promise<void> => {
  const maps = new Set<string>()
  for (const item of items) {
    // Packing separately keeps each input's byte budget independent. Decode shared maps just once.
    const active: readonly string[] = packWardrobe({items: [item]})?.maps ?? []
    for (const uri of active) {
      maps.add(uri)
    }
  }
  if (maps.size === 0) {
    return
  }
  const {default: sharp} = await import('sharp').catch(() => {
    throw new Error('Run npm ci with the optional packages for this platform before joining painted meshes.')
  })
  sharp.block({operation: ['VipsForeignLoad']})
  sharp.unblock({
    operation: ['VipsForeignLoadJpegBuffer', 'VipsForeignLoadPngBuffer', 'VipsForeignLoadWebpBuffer']
  })
  const checkMap = async (uri: string): Promise<void> => {
    const [header, encoded = ''] = uri.split(',')
    try {
      const bytes = globalThis.Buffer.from(globalThis.atob(encoded), 'latin1')
      const image = sharp(bytes, {failOn: 'warning', limitInputPixels: budget.texturePixels ** 2})
      const {format} = await image.metadata()
      if (header !== `data:image/${format};base64`) {
        throw new TypeError('Wrong texture format.')
      }
      await image.raw().toBuffer()
    } catch {
      throw new Error('Check the damaged or unsupported texture and retry with a PNG, JPEG or WebP image.')
    }
  }
  // Keep just one decode in flight, even if the packets contain many different images.
  await [...maps].reduce(async (previous: Readonly<Promise<void>>, uri: string) => {
    await previous
    await checkMap(uri)
  }, Promise.resolve())
}

const readPacket = async (file: string): ReturnType<typeof readMesh> => {
    // The real path, so a link cannot lead into a checkout.
    const resolved = await realpath(file)
    await evidenceFolder(path.dirname(resolved), checkout)
    const {size} = await stat(resolved),
      // The native reader checks the size before reading and never echoes the file's text.
      mesh = await readMesh({
        name: resolved,
        size,
        text: async () => {
          const text = await readFile(resolved, 'utf8')
          return text
        }
      })
    return mesh
  },
  joinPackets = async (): Promise<Result> => {
    if (
      typeof joint !== 'string' ||
      typeof label !== 'string' ||
      typeof output !== 'string' ||
      typeof side === 'string'
    ) {
      throw new TypeError(usage)
    }
    const [rest, part, whole] = await Promise.all([
      readPacket(source),
      readPacket(partId),
      typeof maskFile === 'string' ? readPacket(maskFile) : undefined
    ])
    const joined = joinSmooth({joint, part, rest, whole}, label, typed.includes('--smooth-seam'))
    await checkTextures(whole ? [rest, part, whole] : [rest, part])
    return joined
  }

const result = await (id === 'join' ? joinPackets() : convert())
if (typeof resolvedFolder === 'string' && typeof output === 'string' && result.bytes !== null) {
  await writeFile(path.join(resolvedFolder, path.basename(output)), result.bytes, {flag: 'wx', mode: 0o600})
}
if (typeof result.note === 'string') {
  globalThis.process.stderr.write(result.note)
}
globalThis.process.stdout.write(result.report)
