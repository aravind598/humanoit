import {addGarment, createWardrobe} from '../../src/clothing/wardrobe.js'
import {checkWardrobeSize} from '../../src/clothing/wardrobe-size.js'
import {nearestSamples} from '../../src/state/normal-fit.js'
import {topology} from '../../src/math/mesh.js'
import {z} from 'zod'

type Point = readonly [number, number, number]
interface Piece {
  readonly indices: readonly number[]
  readonly positions: readonly number[]
  readonly region: string
}
interface Edge {
  readonly ends: readonly [string, string]
  readonly key: string
  /** Triangles that walk the edge from the first end to the second, and back. */
  readonly uses: readonly [number, number]
}
type Same = (point: string) => string
type SplitIdentity = 'matching' | 'unchecked'
interface Match {
  readonly cut: boolean
  readonly joined: readonly Edge[]
  readonly left: readonly Edge[]
  readonly rimKeys: ReadonlySet<string>
  readonly unmatched: readonly Edge[]
}
// The fields of a natively read project mesh that the join compares. Cloning keeps the others.
type Mesh = Readonly<{
  type: string
  geometry: Readonly<{anchor?: string}>
  regions: Readonly<{whole: Readonly<{fit: object}>}>
}>
// Joint is the command's joint or garment argument.
// Whole is the surface as exported before the split. Its open edges may stay open.
type Packets = Readonly<{joint: string; part: Mesh; rest: Mesh; whole?: Mesh | undefined}>

// Millimetres. The same distance as the garment seam weld in src/clothing/leg-bind.js.
const digits = 3,
  geometry = z.object({
    parts: z.array(
      z.looseObject({indices: z.array(z.number()), positions: z.array(z.number()), region: z.string()})
    )
  }),
  lanes = {last: 2, triangle: 3, xyz: 3},
  piecesOf = (mesh: unknown): readonly Piece[] => geometry.parse(mesh).parts,
  /**
   * Converter split regions name the source, side and face-mask digest.
   * Matching tags do not prove coverage after edits; external packets may have no tag.
   * @param {readonly Piece[]} kept - Remainder regions.
   * @param {readonly Piece[]} added - Regions being rejoined.
   * @returns {SplitIdentity} Whether both packets have matching split tags.
   */
  checkSplitIdentity = (kept: readonly Piece[], added: readonly Piece[]): SplitIdentity => {
    const names = new Set(kept.map(({region}) => region)),
      tag = /^(?<source>p[\da-f]{16}-\d+)-(?<side>[rm])(?<mask>[\da-f]{12})$/u,
      restTag = kept.length === 1 ? tag.exec(kept.at(0)?.region ?? '')?.groups : undefined,
      partTag = added.length === 1 ? tag.exec(added.at(0)?.region ?? '')?.groups : undefined
    if (added.some(({region}) => names.has(region))) {
      throw new Error('Both packets use the same region name. Rename the region of the rebuilt part.')
    }
    if (!restTag || !partTag) {
      return 'unchecked'
    }
    if (restTag.source !== partTag.source) {
      throw new Error(
        'The split packets name different sources. Choose the matching selected and rest packets.'
      )
    }
    if (restTag.mask !== partTag.mask || restTag.side === partTag.side) {
      throw new Error(
        'The split packets name different masks or sides. Choose the matching selected and rest packets.'
      )
    }
    return 'matching'
  },
  place = (point: string): Point => {
    const [x = 0, y = 0, depth = 0] = point.split(' ').map(Number)
    return [x, y, depth]
  },
  pointOf = (positions: readonly number[], vertex: number): string =>
    positions.slice(vertex * lanes.xyz, (vertex + 1) * lanes.xyz).join(' '),
  // The same geometric triangle can have different indices, UVs, region names or winding.
  triangleKeys = function* triangleKeys(pieces: readonly Piece[]): Generator<string, void, unknown> {
    for (const {indices, positions} of pieces) {
      for (let corner = 0; corner < indices.length; corner += lanes.triangle) {
        const points = indices
          .slice(corner, corner + lanes.triangle)
          .map(vertex => pointOf(positions, vertex))
        if (new Set(points).size === lanes.triangle) {
          points.sort((left, right) => (left < right ? -1 : Number(left > right)))
          yield points.join('|')
        }
      }
    }
  },
  sides = 2,
  tolerance = 0.01,
  total = ({uses: [along, against]}: Edge): number => along + against,
  /**
   * List edges by position, because UV seams and regions repeat vertices.
   * @param {readonly Piece[]} pieces - Native mesh parts.
   * @param {Same} same - The point that a point counts as. A face collapsed by it has no edges.
   * @returns {readonly Edge[]} Each edge once.
   */
  edgesOf = (pieces: readonly Piece[], same: Same = String): readonly Edge[] => {
    const edges = new Map<string, Edge>()
    for (const {indices, positions} of pieces) {
      const points = indices.map(vertex => same(pointOf(positions, vertex))),
        corners = points.filter((_point, corner) => {
          const first = corner - (corner % lanes.triangle)
          return new Set(points.slice(first, first + lanes.triangle)).size === lanes.triangle
        })
      for (const [corner, from] of corners.entries()) {
        const turn = corner % lanes.triangle === lanes.last ? -lanes.last : 1,
          to = corners[corner + turn] ?? from,
          ends = from < to ? ([from, to] as const) : ([to, from] as const),
          key = ends.join('|'),
          [along, against] = edges.get(key)?.uses ?? [0, 0]
        edges.set(key, {ends, key, uses: from < to ? [along + 1, against] : [along, against + 1]})
      }
    }
    return [...edges.values()]
  },
  rimOf = (edges: readonly Edge[]): readonly Edge[] => edges.filter(edge => total(edge) === 1),
  pointsOf = (rim: readonly Edge[]): readonly string[] => [...new Set(rim.flatMap(({ends}) => ends))],
  // Reject points outside a cube of half-width limit (mm) before computing the Euclidean distance.
  // Callers compare that distance to the tolerance. Scanning in input order keeps the first tie.
  nearest = (
    [x, y, depth]: Point,
    others: readonly Point[],
    limit = tolerance
  ): Readonly<{distance: number; other?: Point}> => {
    let best: Readonly<{distance: number; other?: Point}> = {distance: Infinity}
    for (const other of others) {
      const dx = other[0] - x
      if (Math.abs(dx) <= limit && Math.abs(other[1] - y) <= limit && Math.abs(other[2] - depth) <= limit) {
        const distance = Math.hypot(dx, other[1] - y, other[2] - depth)
        if (distance < best.distance) {
          best = {distance, other}
        }
      }
    }
    return best
  },
  // Directed gap in mm. Visit each unmatched vertex once on this side of the cut.
  largestGap = (edges: readonly Edge[], opposite: readonly Point[]): number => {
    if (edges.length === 0) {
      return 0
    }
    // Welding can expose a cut on a side that had no open edges to measure against.
    if (opposite.length === 0) {
      return Infinity
    }
    // The native point index gives an upper bound, including points beyond the snap tolerance.
    // Only a possible new maximum needs a full check in the same units and precision as snapping.
    const lookup = nearestSamples(opposite.flat())
    let largest = 0
    for (const end of pointsOf(edges)) {
      const point = place(end),
        matches: readonly unknown[] = lookup(point, 0, 1),
        [index] = matches,
        other = typeof index === 'number' ? opposite[index] : undefined,
        bound = other ? Math.hypot(other[0] - point[0], other[1] - point[1], other[2] - point[2]) : Infinity
      if (bound > largest) {
        largest = Math.max(largest, nearest(point, opposite, bound).distance)
      }
    }
    return largest
  },
  // Every point stays within the tolerance of the one it counts as, so a chain of close points cannot close a hole.
  weld = (points: readonly string[]): Same => {
    const kept: Point[] = [],
      same = new Map<string, string>()
    for (const point of points) {
      const {distance, other} = nearest(place(point), kept)
      if (other && distance <= tolerance) {
        same.set(point, other.join(' '))
      } else {
        kept.push(place(point))
      }
    }
    return point => same.get(point) ?? point
  },
  validateEdgeUses = (joined: readonly Edge[]): void => {
    if (joined.some(edge => total(edge) > sides)) {
      throw new Error('More than two triangles would share an edge. The joined mesh is not manifold.')
    }
    if (joined.some(edge => edge.uses.includes(sides))) {
      throw new Error('Two triangles walk a shared edge the same way. Make every face point outward.')
    }
  },
  /** A ring already fills its vertex neighbourhood; another disconnected fan cannot join it. */
  hasDisconnectedRing = (link: Readonly<ReadonlyMap<string, readonly string[]>>): boolean => {
    const visited = new Set<string>()
    let rings = false,
      components = 0
    const visit = (root: string): boolean => {
      const pending = [root]
      visited.add(root)
      let closed = true
      while (pending.length > 0) {
        const next = pending.pop()
        if (next === undefined) {
          break
        }
        const adjacent = link.get(next) ?? []
        closed &&= adjacent.length === sides
        for (const point of adjacent) {
          if (!visited.has(point)) {
            visited.add(point)
            pending.push(point)
          }
        }
      }
      return closed
    }
    for (const root of link.keys()) {
      if (!visited.has(root)) {
        const closed = visit(root)
        components += 1
        if (components > 1 && (rings || closed)) {
          return true
        }
        rings ||= closed
      }
    }
    return false
  },
  /** Build only one indexed vertex's link, merging exact neighbour positions across UV splits. */
  vertexLink = (
    points: readonly string[],
    neighbors: Readonly<Pick<Uint32Array, 'at'>>,
    vertex: number,
    start: number,
    end: number
  ): Readonly<ReadonlyMap<string, readonly string[]>> => {
    const centre = points.at(vertex),
      link = new Map<string, string[]>()
    for (let corner = start; corner < end; corner += sides) {
      const left = neighbors.at(corner),
        right = neighbors.at(corner + 1),
        first = left === undefined ? undefined : points.at(left),
        second = right === undefined ? undefined : points.at(right)
      // Ignore degenerate triangles just as the geometric edge counter does.
      if (
        first !== undefined &&
        second !== undefined &&
        first !== second &&
        first !== centre &&
        second !== centre
      ) {
        for (const [from, to] of [
          [first, second],
          [second, first]
        ] as const) {
          const adjacent = link.get(from) ?? []
          adjacent.push(to)
          link.set(from, adjacent)
        }
      }
    }
    return link
  },
  /**
   * Check each indexed centre independently. Equal positions alone do not imply a shared index.
   * @param {Readonly<Piece>} piece - One snapped or welded region in native millimetres.
   */
  validateVertexLinks = ({indices, positions, region}: Readonly<Piece>): void => {
    const count = positions.length / lanes.xyz,
      {offsets, neighbors} = topology(count, indices),
      points = Array.from({length: count}, (_unused, vertex) => pointOf(positions, vertex))
    for (let vertex = 0; vertex < count; vertex += 1) {
      const start = offsets.at(vertex) ?? 0,
        end = offsets.at(vertex + 1) ?? 0
      // A closed ring takes three triangles; a disconnected fan takes at least one more.
      if (end - start >= 8 && hasDisconnectedRing(vertexLink(points, neighbors, vertex, start, end))) {
        throw new Error(
          `A non-manifold vertex in region ${JSON.stringify(region.slice(0, 80))} at index ${String(vertex)} has disconnected incident faces.`
        )
      }
    }
  },
  matchOf = (
    kept: readonly Piece[],
    moved: readonly Piece[],
    whole: readonly Piece[],
    own: readonly Edge[]
  ): Match => {
    const compare = (same?: Same): Match => {
        const joined = edgesOf([...kept, ...moved], same),
          left = rimOf(joined),
          ownKeys = new Set(rimOf(edgesOf(whole, same)).map(({key}) => key)),
          rimKeys = new Set(rimOf(edgesOf(kept, same)).map(({key}) => key))
        return {
          cut: [...rimKeys].some(key => !ownKeys.has(key)),
          joined,
          left,
          rimKeys,
          unmatched: left.filter(({key}) => !ownKeys.has(key))
        }
      },
      exact = compare()
    if (exact.unmatched.length === 0) {
      return exact
    }
    // Rounding noise can split a seam. Close points count as one only when the exact points do not match.
    // Nearby open points of the whole surface merge too, or noise only it holds would excuse a real hole.
    const open = pointsOf(exact.left),
      centres = open.map(point => place(point)),
      near = pointsOf(own).filter(point => nearest(place(point), centres).distance <= tolerance),
      rounded = compare(weld([...open, ...near]))
    if (rounded.cut && rounded.unmatched.length === 0) {
      // Rounding can hide a thin triangle. Its exact edges still go into the saved packet.
      validateEdgeUses(exact.joined)
    }
    return rounded
  },
  validateJoined = (joined: readonly Edge[], kept: readonly Piece[], moved: readonly Piece[]): void => {
    validateEdgeUses(joined)
    // Opposite copies pair every edge but cannot enclose the rebuilt surface.
    const remainderFaces = new Set(triangleKeys(kept))
    for (const face of triangleKeys(moved)) {
      if (remainderFaces.has(face)) {
        throw new Error(
          'The rebuilt part duplicates a remainder triangle. Rebuild that side without overlapping the remainder.'
        )
      }
    }
    for (const piece of [...kept, ...moved]) {
      validateVertexLinks(piece)
    }
  },
  sameFrame = (first: Mesh, second: Mesh): boolean =>
    first.type === second.type &&
    first.geometry.anchor === second.geometry.anchor &&
    JSON.stringify(first.regions.whole.fit) === JSON.stringify(second.regions.whole.fit),
  /**
   * Put a rebuilt part back beside its remainder in one native packet. Nothing is filled or stretched.
   * @param {Packets} packets - Joint or garment, remainder, rebuilt part, and the whole surface when it
   *   has openings of its own.
   * @param {string} label - Name of the joined layer.
   * @returns {object} Serialized one-item wardrobe, open edges and split-tag correspondence.
   */
  joinParts = (
    {joint, part: added, rest: kept, whole}: Packets,
    label: string
  ): Readonly<{bytes: Uint8Array; openEdges: number; splitIdentity: SplitIdentity}> => {
    if (!sameFrame(kept, added)) {
      throw new Error('Join two packets with the same mesh type, joint and rigid fit.')
    }
    // The whole surface can excuse open edges or supply snap points only in the same fitted frame.
    if (whole !== undefined && !sameFrame(kept, whole)) {
      throw new Error('The third packet must have the same mesh type, joint and rigid fit as the remainder.')
    }
    const addedPieces = piecesOf(added.geometry),
      keptPieces = piecesOf(kept.geometry),
      splitIdentity = checkSplitIdentity(keptPieces, addedPieces),
      before = edgesOf(keptPieces),
      rim = rimOf(before),
      wholePieces = whole === undefined ? [] : piecesOf(whole.geometry),
      surface = edgesOf(wholePieces),
      surfaceKeys = new Set(surface.map(({key}) => key)),
      own = rimOf(surface),
      restPoints = pointsOf(rim).map(point => place(point)),
      // The remainder comes first, so a cut point snaps to it.
      targets = [...restPoints, ...pointsOf(own).map(point => place(point))],
      snapped = new Map<string, Point>()
    if (joint !== (kept.type === 'projectGarment' ? 'garment' : kept.geometry.anchor)) {
      throw new Error("The joint or garment argument does not match the packets. Give the remainder's own.")
    }
    // The original surface must contain the remainder's edges. Split tags
    // are checked separately because closed components can disappear
    // without leaving unmatched edges.
    if (whole !== undefined && before.some(({key}) => !surfaceKeys.has(key))) {
      throw new Error(
        'The third packet does not hold the whole remainder. Give the surface as exported before the split.'
      )
    }
    for (const point of pointsOf(rimOf(edgesOf(addedPieces)))) {
      const {distance, other} = nearest(place(point), targets)
      if (other && distance <= tolerance) {
        snapped.set(point, other)
      }
    }
    const moved = addedPieces.map(piece =>
        Object.assign(globalThis.structuredClone(piece), {
          positions: Array.from({length: piece.positions.length / lanes.xyz}, (_value, vertex) => {
            const point = pointOf(piece.positions, vertex)
            return snapped.get(point) ?? place(point)
          }).flat()
        })
      ),
      {cut, joined, left, rimKeys, unmatched} = matchOf(keptPieces, moved, wholePieces, own)
    if (!cut) {
      throw new Error('There is no cut to join: the remainder has no open edge that the surface closes.')
    }
    if (unmatched.length > 0) {
      const partPoints = pointsOf(rimOf(edgesOf(moved))).map(point => place(point)),
        restEdges = unmatched.filter(({key}) => rimKeys.has(key)),
        partEdges = unmatched.filter(({key}) => !rimKeys.has(key)),
        remaining = restEdges.length,
        largest = Math.max(largestGap(restEdges, partPoints), largestGap(partEdges, restPoints)),
        // A closed part has no open point to measure to.
        gap =
          partPoints.length === 0
            ? 'The rebuilt part has no open edge.'
            : `Largest distance: ${largest.toFixed(digits)} mm.`,
        hint =
          whole === undefined
            ? ' If the surface had openings of its own, add the whole surface from before the split.'
            : ''
      throw new Error(
        `The boundaries do not match within ${String(tolerance)} mm. Unmatched edges: ${String(remaining)} in the remainder, ${String(unmatched.length - remaining)} in the part. ${gap}${hint}`
      )
    }
    validateJoined(joined, keptPieces, moved)
    const wardrobe = createWardrobe()
    addGarment(
      wardrobe,
      kept.type,
      Object.assign(globalThis.structuredClone(kept), {
        geometry: Object.assign(globalThis.structuredClone(kept.geometry), {
          parts: [...keptPieces, ...moved]
        }),
        // A new layer. The native constructor assigns the ID.
        id: '',
        name: label,
        regions: Object.assign(globalThis.structuredClone(added.regions), kept.regions)
      })
    )
    return {bytes: checkWardrobeSize(wardrobe).bytes, openEdges: left.length, splitIdentity}
  }

export {type Mesh, joinParts, validateVertexLinks}
