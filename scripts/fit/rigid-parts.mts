import {addGarment, createWardrobe} from '../../src/clothing/wardrobe.js'
import {budget, readStaticPart, splitFaces} from './part-source.ts'
import {readFile, realpath, stat, writeFile} from 'node:fs/promises'
import {Box3, Color} from 'three'
import {checkWardrobeSize} from '../../src/clothing/wardrobe-size.js'
import {evidenceFolder} from '../trial-review.mjs'
import {findIslands} from './part-islands.ts'
import path from 'node:path'
import {proposeFaces} from './part-rule.ts'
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
  readonly texture?: Readonly<{bytes: Readonly<Iterable<number>>; mime: string}>
  readonly triangles: Readonly<Iterable<number>>
  readonly uv?: Numbers
}
type Choice = Readonly<{joint: string; label: string; region: string}>

// The native reader silently truncates longer labels. Packets use millimetres and UV thousandths.
const bounds = {arguments: 2, label: 80, matte: 0, start: 0, tag: 12, thousand: 1000, verb: 3},
  checkout = path.join(import.meta.dirname, '../..'),
  usage =
    'Use: source.glb COMPONENT_ID PART_ID to list islands, source.glb COMPONENT_ID PART_OR_ISLAND_ID joint|garment "Label" new.garment.json [mask.json selected|rest], or source.glb COMPONENT_ID PART_ID propose RULE_JSON new.mask.json',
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
  lanes = {lastTwo: 2, triangle: 3, uv: 2, xyz: 3},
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
  words = globalThis.process.argv.slice(bounds.arguments),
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

// The real path, so a link cannot lead into a checkout.
await evidenceFolder(path.dirname(resolvedSource), checkout)
fileSize.parse(await stat(resolvedSource))

const [owner = partId] = partId.split('-m')
// Listing takes a part ID, and export needs both a joint and an output.
if (typeof joint !== typeof output || (typeof output !== 'string' && owner !== partId)) {
  throw new TypeError(usage)
}

const read = readStaticPart(await readFile(resolvedSource), {id, partId: owner}),
  triangles = [...read.triangles],
  // The two sides of one face set share a hash. The ID fits the native 40-character region limit.
  hash = async (faces: readonly number[]): Promise<string> => {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', globalThis.Buffer.from(String(faces)))
    return globalThis.Buffer.from(digest).toString('hex').slice(bounds.start, bounds.tag)
  },
  // An island is named like the mask that selects it. A part in one piece keeps its own ID.
  listIslands = async (): Promise<readonly Readonly<{faces: readonly number[]; id: string}>[]> => {
    const islands = findIslands(triangles),
      named = await Promise.all(
        islands.map(async faces => ({
          faces,
          id: islands.length === 1 ? owner : `${owner}-m${await hash(faces)}`
        }))
      )
    return named
  },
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
  region = partId,
  report = '',
  surface: Surface = read
if (typeof output !== 'string') {
  for (const {faces, id: island} of await listIslands()) {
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
  const chosen = (await listIslands()).find(island => island.id === partId)
  if (!chosen) {
    throw new Error('Unknown island. List the islands of this part again.')
  }
  maskText = JSON.stringify({faces: chosen.faces, id: owner})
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
if (
  typeof resolvedFolder === 'string' &&
  typeof output === 'string' &&
  typeof joint === 'string' &&
  typeof label === 'string'
) {
  const written = joint === 'propose' ? String(maskText) : packet(surface, {joint, label, region})
  await writeFile(path.join(resolvedFolder, path.basename(output)), written, {flag: 'wx', mode: 0o600})
  if (joint !== 'propose' && surface.omitted) {
    const zeroed = surface.omitted.includes('metallicRoughnessTexture') ? ' Metalness was set to 0.' : ''
    globalThis.process.stderr.write(`Omitted maps: ${surface.omitted.join(', ')}.${zeroed}\n`)
  }
}
globalThis.process.stdout.write(report)
