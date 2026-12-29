import {type Mesh, joinParts, validateVertexLinks} from './part-join.ts'
import {addGarment, createWardrobe, normalizeWardrobe} from '../../src/clothing/wardrobe.js'
import {checkWardrobeSize} from '../../src/clothing/wardrobe-size.js'
import {normals} from '../../src/math/mesh.js'
import {z} from 'zod'

interface Piece {
  readonly indices: readonly number[]
  readonly positions: readonly number[]
  readonly region: string
  readonly uv?: readonly number[]
}
type Bytes = Readonly<ArrayLike<number>> & Readonly<Iterable<number>>
// The joined packet's bytes, the three packets it came from, and whether to smooth the seam.
type Sides = Readonly<{
  bytes: Bytes
  part: unknown
  rest: unknown
  whole: unknown
  smooth: boolean
}>
type Seam = Readonly<{bytes: Bytes; note: string; sharedVertices: number}>
type Packets = Readonly<{joint: string; part: Mesh; rest: Mesh; whole?: Mesh | undefined}>
type Joined = Readonly<{bytes: Readonly<Uint8Array>; note: string; report: string}>
type Edges = ReadonlyMap<string, Readonly<{back: string; from: number; to: number}>>
type Pairs = readonly (readonly [number, number])[]
type Packet = Readonly<{geometry: Readonly<{parts: readonly Piece[]}>; regions: Finishes}>
type Finishes = Readonly<Record<string, Readonly<Record<string, unknown>>>>
type Layer = Readonly<{geometry: Packet['geometry']; regions: Finishes; type: string}>
// Why the two sides stay two parts, or the finish and region the one part would take.
type Verdict = string | Readonly<{finish: object; region: string; surface: Piece}>

const lanes = {triangle: 3, uv: 2, xyz: 3},
  first = 0,
  last = 1,
  // UV thousandths, as packets store them. The normals are unit vectors, so 0.01 is about half a degree.
  tolerance = 0.01,
  packet = z.looseObject({
    geometry: z.looseObject({
      parts: z.array(
        z.looseObject({
          indices: z.array(z.number()),
          positions: z.array(z.number()),
          region: z.string(),
          uv: z.array(z.number()).exactOptional()
        })
      )
    }),
    regions: z.record(z.string(), z.record(z.string(), z.unknown()))
  }),
  joined = z.object({items: z.tuple([z.looseObject({type: z.string(), name: z.string()})])}),
  named = z.looseObject({name: z.unknown()}),
  pointOf = (piece: Piece, vertex: number): string =>
    piece.positions.slice(vertex * lanes.xyz, (vertex + last) * lanes.xyz).join(' '),
  // Each triangle side in walking order, by position.
  edgesOf = (piece: Piece): Edges =>
    new Map(
      piece.indices.map((from, corner) => {
        const start = corner - (corner % lanes.triangle),
          to = Number(piece.indices.at(start + ((corner + last) % lanes.triangle))),
          here = pointOf(piece, from),
          there = pointOf(piece, to)
        return [`${here}|${there}`, {back: `${there}|${here}`, from, to}]
      })
    ),
  uvOf = ({uv = []}: Piece, vertex: number): readonly number[] =>
    uv.slice(vertex * lanes.uv, (vertex + last) * lanes.uv),
  sameUv = (one: readonly number[], two: readonly number[]): boolean =>
    one.every((value, lane) => Math.abs(value - Number(two.at(lane))) <= tolerance),
  // Pair part vertices with remainder vertices along the cut, only where the whole surface used one vertex
  // for both triangles of a cut edge and the two UVs agree. Its creases and UV seams stay split.
  pairsOf = (part: Piece, rest: Piece, surface: Piece): Pairs => {
    const before = edgesOf(surface),
      across = edgesOf(rest),
      found: (readonly [number, number])[] = []
    for (const [key, {back, from, to}] of edgesOf(part)) {
      const other = across.get(back),
        here = before.get(key),
        there = before.get(back)
      if (other && here && there) {
        for (const [vertex, partner, one, two] of [
          [from, other.to, here.from, there.to],
          [to, other.from, here.to, there.from]
        ] as const) {
          if (one === two && sameUv(uvOf(part, vertex), uvOf(rest, partner))) {
            found.push([vertex, partner])
          }
        }
      }
    }
    // A part vertex that faces two remainder vertices stays on its own.
    const pairs = new Map(found),
      torn = new Set(
        found.filter(([vertex, partner]) => pairs.get(vertex) !== partner).map(([vertex]) => vertex)
      )
    return [...pairs].filter((pair: readonly [number, number]) => !torn.has(pair[0]))
  },
  // One part, the remainder first. Unpaired part vertices follow the remainder's.
  weldOf = (part: Piece, rest: Piece, pairs: Pairs): Piece => {
    const partners = new Map(pairs),
      positions = [...rest.positions],
      uv = [...(rest.uv ?? [])],
      moved = Array.from({length: part.positions.length / lanes.xyz}, (_value, vertex) => {
        const partner = partners.get(vertex)
        if (typeof partner === 'number') {
          return partner
        }
        positions.push(...part.positions.slice(vertex * lanes.xyz, (vertex + last) * lanes.xyz))
        uv.push(...uvOf(part, vertex))
        return positions.length / lanes.xyz - last
      }),
      piece = {
        indices: [...rest.indices, ...part.indices.map(vertex => Number(moved.at(vertex)))],
        positions,
        region: rest.region
      }
    if (rest.uv) {
      return Object.assign(piece, {uv})
    }
    return piece
  },
  // Whether sharing the vertices turns any corner's normal. A flat cut shows no seam.
  turns = (part: Piece, rest: Piece, welded: Piece): boolean => {
    const count = rest.positions.length / lanes.xyz,
      apart = [...rest.indices, ...part.indices.map(vertex => vertex + count)],
      split = normals([...rest.positions, ...part.positions], apart),
      shared = normals(welded.positions, welded.indices),
      axes = Array.from({length: lanes.xyz}, (_value, lane) => lane)
    return welded.indices.some((vertex, corner) =>
      axes.some(
        lane =>
          Math.abs(
            Number(split.at(Number(apart.at(corner)) * lanes.xyz + lane)) -
              Number(shared.at(vertex * lanes.xyz + lane))
          ) > tolerance
      )
    )
  },
  // A region's finish without its name. Numbers count as float32, the precision a glTF round trip keeps.
  finishOf = ({regions}: Packet, {region}: Piece): string =>
    JSON.stringify({...regions[region], name: ''}, (_key, value: unknown) =>
      typeof value === 'number' ? Math.fround(value) : value
    ),
  judge = ({part, rest, whole}: Sides): Verdict => {
    if (whole === undefined) {
      return 'The seam stays: add the whole surface from before the split to smooth it.'
    }
    const kept = packet.parse(rest),
      added = packet.parse(part),
      before = packet.parse(whole),
      sole = [kept, added, before].every(({geometry}: Packet) => geometry.parts.length === last),
      one = kept.geometry.parts.at(first),
      two = added.geometry.parts.at(first),
      surface = before.geometry.parts.at(first)
    if (!sole || !one || !two || !surface || Boolean(one.uv) !== Boolean(two.uv)) {
      return 'The seam stays: smoothing needs one mesh part in each packet, all with or without UVs.'
    }
    if (finishOf(kept, one) !== finishOf(added, two)) {
      return 'The finishes differ, so both parts are kept. Their seam stays, as documented.'
    }
    const {name} = named.parse(before.regions[surface.region]),
      // The whole's numbers were never rounded. A side repainted since the split keeps the remainder's.
      from =
        finishOf(before, surface) === finishOf(kept, one)
          ? before.regions[surface.region]
          : kept.regions[one.region]
    return {finish: {...from, name}, region: surface.region, surface}
  },
  // The joined layer: its two parts are the remainder, then the rebuilt part snapped onto it.
  layerOf = (bytes: Bytes): Layer => {
    const text = new globalThis.TextDecoder().decode(Uint8Array.from(bytes)),
      // The reader puts the packed textures back.
      [item] = joined.parse(normalizeWardrobe(JSON.parse(text))).items
    return {...item, ...packet.parse(item)}
  },
  // Write the joined layer again with one part.
  rewrite = (bytes: Bytes, piece: Piece, finish: object): Bytes => {
    const layer = layerOf(bytes),
      {geometry, regions, type} = layer,
      wardrobe = createWardrobe()
    addGarment(wardrobe, type, {
      ...layer,
      geometry: {...geometry, parts: [piece]},
      // A new layer. The native constructor assigns the ID.
      id: '',
      regions: {...regions, [piece.region]: finish}
    })
    return checkWardrobeSize(wardrobe).bytes
  },
  // One smoothed part when asked for, else the join as it was, naming the option when it would help.
  smoothSeam = (sides: Sides): Seam => {
    const {bytes, smooth} = sides,
      found = judge(sides),
      asIs = {bytes, note: '', sharedVertices: first}
    if (typeof found === 'string') {
      if (smooth) {
        return {...asIs, note: `${found}\n`}
      }
      return asIs
    }
    const {parts} = layerOf(bytes).geometry,
      rest = parts.at(first),
      part = parts.at(last)
    if (!rest || !part) {
      return asIs
    }
    const pairs = pairsOf(part, rest, found.surface),
      welded = {...weldOf(part, rest, pairs), region: found.region}
    if (smooth) {
      // The weld can close two previously open fans on one remainder index.
      if (pairs.length > first) {
        validateVertexLinks(welded)
      }
      return {bytes: rewrite(bytes, welded, found.finish), note: '', sharedVertices: pairs.length}
    }
    if (pairs.length > first && turns(part, rest, welded)) {
      return {...asIs, note: 'Add --smooth-seam to shade across the cut as the whole surface did.\n'}
    }
    return asIs
  },
  /** The join command: every check of joinParts runs first, then the seam is smoothed if asked. */
  joinSmooth = (packets: Packets, label: string, smooth: boolean): Joined => {
    const {bytes: apart, openEdges, splitIdentity} = joinParts(packets, label),
      {part, rest, whole} = packets,
      {bytes, note, sharedVertices} = smoothSeam({bytes: apart, part, rest, smooth, whole}),
      report = {openEdges, splitIdentity}
    // The report only grows when the option is used.
    if (smooth) {
      Object.assign(report, {sharedVertices})
    }
    return {bytes: Uint8Array.from(bytes), note, report: `${JSON.stringify(report)}\n`}
  }

export {joinSmooth}
