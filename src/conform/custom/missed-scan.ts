import {BufferAttribute, BufferGeometry, Triangle, Vector3} from 'three'
import {MeshBVH} from 'three-mesh-bvh'
import {prepareSurface} from './runtime.js'
import {scanRole} from './regions.js'
import {facesWith, pointsNear} from './near-points.ts'

/*
 * The scan fit matches template points to the scan only. A template finger inside a longer scan finger, a
 * heel inside a longer foot or a thumb resting on its neighbour is then already "matched", and nothing
 * reports or pulls it to the scan surface it misses. This adds the opposite match for the hands and feet:
 * scan points between `reach` and `farthestMiss` from the template pull the closest template vertex toward them.
 * Toes are so close together that the closest one is often a neighbour, so toes are matched from where they
 * would be with both feet lined up. A foot without a clean outline in the scan gets no opposite match.
 * Lengths are centimetres.
 */
type Fields = Readonly<Record<string, unknown>>
type Call = (...args: readonly unknown[]) => unknown
/** One missed scan point: template vertex, its weight, goal position and unit direction to the scan. */
type Row = readonly [
  vertex: number,
  share: number,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number
]
/** Adds a solver row per missed scan point and returns how many. */
type Cover = (
  positions: unknown,
  normals: unknown,
  compatibility: unknown,
  strength: unknown,
  tolerance: unknown,
  add: unknown
) => number

/** One template foot: its vertices, leg and toe influence on each vertex and the parts that give its direction. */
type Foot = Readonly<{
  big: readonly number[]
  heel: readonly number[]
  leg: ArrayLike<number>
  little: readonly number[]
  toe: ArrayLike<number>
  vertices: readonly number[]
}>
/** Extent of the front of a foot: from the big toe's side to the little toe's side, and its tip. */
type Extent = Readonly<{inner: number; outer: number; tip: number}>
/** A point seen from the foot: toward the little toe, and ahead of where its front starts. */
type Spot = Readonly<{ahead: number; beside: number}>

const axes = 3,
  // Weight of the scan to template match against the template to scan match.
  balance = 2,
  // Farther scan points belong to something else, such as a held object or a plinth.
  farthestMiss = 3,
  // Scan points this near a foot give the scan foot's outline.
  footSearch = 6,
  // The front of a foot starts here, from the middle of the heel and arch to the middle of the outer toes.
  frontStart = 0.75,
  // A scan foot this much narrower or wider than the template's front is not a clean outline.
  leastRatio = 0.7,
  mostRatio = 1.4,
  // The large heel and sole drag the small toes off their place, so they pull less and the toes more.
  soleBalance = 1.5,
  toeBalance = 10,
  // The web beside the thumb follows only a stronger pull. More on all fingers folds a hand near a cuff or prop.
  thumbBalance = 5,
  // A foot that starts this near the scan's has its toes in place already, and keeps the plain weight.
  inPlace = 0.5,
  // Lining up a smaller difference than this only shuffles the toes.
  linedUp = 0.2,
  // A plinth or floor is a level surface larger than two feet (square centimetres) at the bottom of the scan, with
  // nothing of the scan reaching below it farther than half a foot's width beside it. For a scan this tall.
  adult = 175,
  levelCosine = 0.95,
  standArea = 300,
  standBeside = 5,
  standHeight = 9,
  standStep = 0.5,
  none = 0,
  // Nearer scan points count as covered, so a body that already fits keeps its result.
  reach = 0.1,
  // Dense scans are thinned to about the template's own point count.
  sampleLimit = 55_000,
  isCall = (value: unknown): value is Call => typeof value === 'function',
  isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null,
  numeric = (value: unknown): number => {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value
    }
    throw new TypeError('Invalid missed scan value.')
  },
  isList = (value: unknown): value is ArrayLike<number> => Array.isArray(value) || ArrayBuffer.isView(value),
  floats = (value: unknown): Float32Array => {
    if (value instanceof Float32Array) {
      return value
    }
    throw new TypeError('Missing missed scan points.')
  },
  indexed = (positions: unknown, triangles: unknown): BufferGeometry => {
    if (triangles instanceof Uint32Array || triangles instanceof Int32Array) {
      return new BufferGeometry()
        .setAttribute('position', new BufferAttribute(floats(positions), axes))
        .setIndex(new BufferAttribute(Uint32Array.from(triangles), 1))
    }
    throw new TypeError('Missing missed scan triangles.')
  },
  // Vertices used by a triangle, thinned evenly.
  samples = (count: number, corners: ArrayLike<number>): number[] => {
    const used = new Uint8Array(count)
    for (let corner = none; corner < corners.length; corner += 1) {
      used[corners[corner] ?? none] = 1
    }
    const ids = [...used.keys()].filter(vertex => used[vertex] === 1),
      stride = Math.ceil(ids.length / sampleLimit)
    return ids.filter((_vertex, order) => order % stride === none)
  },
  // Influence of the named bones on each template vertex; none for a template without bones.
  influenceOf = (template: Fields, bones: string): number[] => {
    const {jointIds, jointNames, offsets, vertexCount, weights} = template
    if (!Array.isArray(jointNames) || !isList(offsets) || !isList(jointIds) || !isList(weights)) {
      return []
    }
    const pattern = new RegExp(`^(?:${bones})$`, 'u'),
      chosen = jointNames.map(name => pattern.test(String(name)))
    return Array.from({length: numeric(vertexCount)}, (_value, vertex) => {
      let sum = none
      for (let at = offsets[vertex] ?? none; at < (offsets[vertex + 1] ?? none); at += 1) {
        sum += chosen[jointIds[at] ?? none] ? (weights[at] ?? none) : none
      }
      return sum
    })
  },
  // The template's feet by bone influence.
  feetOf = (template: Fields): Foot[] =>
    ['l', 'r']
      .map((side): Foot => {
        const share = (bones: string): number[] => influenceOf(template, `(?:${bones})_(?:\\d+_)?${side}`),
          most = (bones: string): number[] =>
            share(bones).flatMap((sum, vertex) => (sum > 0.5 ? [vertex] : []))
        return {
          big: most('bigtoe'),
          heel: most('foot'),
          leg: share('(?:calf|ankle)[^ ]*|foot|ball|[a-z]+toe'),
          little: most('littletoe'),
          toe: share('[a-z]+toe'),
          vertices: most('foot|ball|[a-z]+toe')
        }
      })
      .filter(({big, heel, little}) => big.length > none && heel.length > none && little.length > none),
  outline = (spots: readonly Spot[]): Extent => {
    let inner = Infinity,
      outer = -Infinity,
      tip = none
    for (const {ahead, beside} of spots) {
      if (ahead >= none) {
        inner = Math.min(inner, beside)
        outer = Math.max(outer, beside)
        tip = Math.max(tip, ahead)
      }
    }
    return {inner, outer, tip}
  },
  middle = (positions: ArrayLike<number>, ids: readonly number[]): Vector3 => {
    const point = new Vector3(),
      sum = new Vector3()
    for (const id of ids) {
      sum.add(point.fromArray(positions, id * axes))
    }
    return sum.divideScalar(ids.length)
  },
  // Directions of a foot toward its little toe and ahead, and where its front starts along the second.
  directionOf = (
    foot: Foot,
    positions: ArrayLike<number>
  ): Readonly<{across: Vector3; forward: Vector3; start: number}> => {
    const big = middle(positions, foot.big),
      little = middle(positions, foot.little),
      heel = middle(positions, foot.heel),
      forward = big.clone().lerp(little, 0.5).sub(heel),
      start = heel.addScaledVector(forward, frontStart).dot(forward.normalize()),
      across = little.sub(big)
    across.addScaledVector(forward, -across.dot(forward)).normalize()
    return {across, forward, start}
  },
  // Whether part of the scan reaches below a level surface beside it, as feet do next to a step or a stool.
  hasBeside = (
    positions: ArrayLike<number>,
    corners: ArrayLike<number>,
    flat: readonly number[],
    top: number,
    unit: number
  ): boolean => {
    const point = new Vector3(),
      tree = new MeshBVH(indexed(Float32Array.from(positions), Uint32Array.from(flat)), {indirect: true})
    return [...new Set(Array.from(corners))].some(id => {
      point.fromArray(positions, id * axes)
      const isBelow = point.y < top - standStep * unit
      return isBelow && (tree.closestPointToPoint(point.setY(top))?.distance ?? none) > standBeside * unit
    })
  },
  // Upward facing triangles below a height, grouped into levels: their corners and area.
  levelSurfaces = (
    positions: ArrayLike<number>,
    corners: ArrayLike<number>,
    up: number,
    below: number,
    step: number
  ): Readonly<{areas: ReadonlyMap<number, number>; flats: ReadonlyMap<number, readonly number[]>}> => {
    const areas = new Map<number, number>(),
      flats = new Map<number, number[]>(),
      normal = new Vector3(),
      triangle = new Triangle()
    for (let corner = none; corner < corners.length; corner += axes) {
      triangle.a.fromArray(positions, (corners[corner] ?? none) * axes)
      triangle.b.fromArray(positions, (corners[corner + 1] ?? none) * axes)
      triangle.c.fromArray(positions, (corners[corner + 2] ?? none) * axes)
      if (triangle.getNormal(normal).y / up > 1 && triangle.a.y < below) {
        const level = Math.round(triangle.a.y / step),
          flat = flats.get(level) ?? []
        flat.push(corners[corner] ?? none, corners[corner + 1] ?? none, corners[corner + 2] ?? none)
        flats.set(level, flat)
        areas.set(level, (areas.get(level) ?? none) + triangle.getArea())
      }
    }
    return {areas, flats}
  },
  /**
   * Leave a plinth or floor out of the scan: the soles would spread over it and the toes stick to it.
   * @template Scan
   * @param {Scan} scan - Scan surface with positions and triangles.
   * @param {unknown} flip - Whether the triangles face inward.
   * @returns {Scan} The scan above its stand, or the same scan without one.
   */
  withoutStand = <Scan>(scan: Scan, flip: unknown): Scan => {
    if (!isFields(scan) || !isList(scan.positions) || !isList(scan.triangles)) {
      return scan
    }
    const corners = Uint32Array.from(scan.triangles),
      positions = Float32Array.from(scan.positions),
      up = flip === true ? -levelCosine : levelCosine
    let highest = -Infinity,
      lowest = Infinity
    for (let height = 1; height < positions.length; height += axes) {
      highest = Math.max(highest, positions[height] ?? none)
      lowest = Math.min(lowest, positions[height] ?? none)
    }
    const unit = (highest - lowest) / adult
    let floor = -Infinity
    const heightOf = (id: number): number => positions[id * axes + 1] ?? none,
      {areas, flats} = levelSurfaces(positions, corners, up, lowest + standHeight * unit, standStep * unit)
    for (const [level, flat] of flats) {
      if ((areas.get(level) ?? none) > standArea * unit ** 2) {
        let top = -Infinity
        for (const id of flat) {
          top = Math.max(top, heightOf(id))
        }
        if (top > floor && !hasBeside(positions, corners, flat, top, unit)) {
          floor = top
        }
      }
    }
    if (floor === -Infinity) {
      return scan
    }
    const kept = corners.filter((_id, index) => {
      const first = index - (index % axes)
      return corners.subarray(first, first + axes).some(id => heightOf(id) > floor)
    })
    return {...scan, triangles: kept}
  },
  // The welded scan without its stand, for both match directions.
  scanSurface = (scan: unknown, weld: boolean, flip: boolean): ReturnType<typeof prepareSurface> =>
    prepareSurface(withoutStand(scan, flip), weld, flip),
  // Weight of each template vertex in the scan to template match: thumbs and toes pull more than the rest.
  strengthsFor = (template: Fields, count: number, feet: readonly Foot[]): Float32Array => {
    const strengths = new Float32Array(count).fill(balance)
    for (const [vertex, thumb] of influenceOf(template, 'thumb.*').entries()) {
      if (thumb > none) {
        strengths[vertex] = thumbBalance
      }
    }
    for (const {leg, toe} of feet) {
      for (const vertex of strengths.keys()) {
        if ((leg[vertex] ?? none) > none) {
          strengths[vertex] = soleBalance + (toeBalance - soleBalance) * (toe[vertex] ?? none)
        }
      }
    }
    return strengths
  },
  // Largest difference between two feet's extents.
  gapBetween = (own: Extent, other: Extent): number =>
    Math.max(
      Math.abs(other.inner - own.inner),
      Math.abs(other.outer - own.outer),
      Math.abs(other.tip - own.tip)
    ),
  // The corner of a triangle closest to a point.
  closestCorner = (
    positions: ArrayLike<number>,
    corners: ArrayLike<number>,
    face: number,
    to: Readonly<{x: number; y: number; z: number}>
  ): number => {
    let best = none,
      least = Infinity
    for (let at = face * axes; at < (face + 1) * axes; at += 1) {
      const vertex = corners[at] ?? none,
        distance = new Vector3().fromArray(positions, vertex * axes).distanceToSquared(to)
      if (distance < least) {
        best = vertex
        least = distance
      }
    }
    return best
  },
  matcher = (template: Fields, fit: Fields, weight: Call): Cover => {
    const surface = indexed(new Float32Array(numeric(template.vertexCount) * axes), template.triangles),
      welded: unknown = scanSurface(fit.target, fit.weld === true, fit.flip === true),
      scan = isFields(welded) ? indexed(welded.positions, welded.triangles) : new BufferGeometry(),
      place = surface.getAttribute('position'),
      source = scan.getAttribute('position'),
      influences = Float32Array.from({length: place.count}, (_value, vertex) => numeric(weight(vertex))),
      faces = surface.index?.array ?? [],
      active = facesWith(faces, vertex => influences[vertex] !== none),
      sides = new Map(
        feetOf(template).map(foot => {
          const members = new Set(foot.vertices)
          return [foot, facesWith(faces, vertex => members.has(vertex))]
        })
      )
    scan.computeVertexNormals()
    const actual = new Vector3(),
      clean = new Set(sides.keys()),
      corner = new Vector3(),
      facing = scan.getAttribute('normal'),
      goal = new Vector3(),
      hit = {distance: none, faceIndex: none, point: new Vector3()},
      moved = new Set<Foot>(),
      normal = new Vector3(),
      point = new Vector3(),
      points = samples(source.count, scan.index?.array ?? []),
      pull = new Vector3(),
      strengths = strengthsFor(template, place.count, [...clean])
    let tree: MeshBVH | undefined = undefined
    const pointsWithin = (corners: readonly number[], distance: number): readonly number[] =>
        pointsNear(points, source.array, place.array, corners, distance),
      // The closest template vertex within the distance; the tree's limit only prunes boxes.
      nearest = (id: number, search: number): number | undefined =>
        tree?.closestPointToPoint(point.fromBufferAttribute(source, id), hit, none, search) &&
        hit.distance <= search
          ? closestCorner(place.array, faces, hit.faceIndex, hit.point)
          : undefined
    // Line the toes up with the scan foot's. An unclean foot is left out from then on; one in place stays plain.
    const lineUp = (
      foot: Foot,
      data: ArrayLike<number>,
      isMatch: (id: number, vertex: number) => boolean
    ): void => {
      const {across, forward, start} = directionOf(foot, data),
        members = new Set(foot.vertices),
        spot = (): Spot => ({ahead: point.dot(forward) - start, beside: point.dot(across)}),
        seen: Spot[] = []
      for (const id of pointsWithin(sides.get(foot) ?? [], footSearch)) {
        const vertex = nearest(id, footSearch)
        if (vertex !== undefined && members.has(vertex) && isMatch(id, vertex)) {
          seen.push(spot())
        }
      }
      const other = outline(seen),
        own = outline(
          foot.vertices.map(vertex => {
            point.fromArray(data, vertex * axes)
            return spot()
          })
        ),
        longer = other.tip / own.tip,
        wider = (other.outer - other.inner) / (own.outer - own.inner),
        gap = gapBetween(own, other),
        isClean = Math.min(longer, wider) > leastRatio && Math.max(longer, wider) < mostRatio
      if (!isClean || (gap < inPlace && !moved.has(foot))) {
        clean.delete(foot)
        for (const vertex of strengths.keys()) {
          if ((foot.leg[vertex] ?? none) > none) {
            strengths[vertex] = isClean ? balance : none
          }
        }
      } else if (gap > linedUp) {
        moved.add(foot)
        for (const vertex of foot.vertices) {
          const share = foot.toe[vertex] ?? none
          point.fromArray(data, vertex * axes)
          const {ahead, beside} = spot()
          point
            .addScaledVector(across, share * (other.inner + wider * (beside - own.inner) - beside))
            .addScaledVector(forward, share * (longer - 1) * Math.max(none, ahead))
          place.setXYZ(vertex, point.x, point.y, point.z)
        }
        tree?.refit()
      }
    }
    return (positions, normals, compatibility, strength, tolerance, add) => {
      const farthest = Math.min(numeric(tolerance), farthestMiss),
        leastCosine = numeric(compatibility),
        rows: Row[] = [],
        data = floats(positions),
        templateNormals = floats(normals),
        isMatch = (id: number, vertex: number): boolean =>
          normal.fromArray(templateNormals, vertex * axes).dot(corner.fromBufferAttribute(facing, id)) >=
          leastCosine
      if (!isCall(add)) {
        throw new TypeError('Missing scan solver.')
      }
      place.array.set(data)
      if (tree) {
        tree.refit()
      } else {
        tree = new MeshBVH(surface, {indirect: true})
      }
      for (const foot of clean) {
        lineUp(foot, data, isMatch)
      }
      let total = none
      for (const id of pointsWithin(active, farthest)) {
        const vertex = nearest(id, farthest)
        if (vertex !== undefined) {
          const influence = influences[vertex] ?? none,
            share = influence * (strengths[vertex] ?? none)
          total += influence
          goal.fromBufferAttribute(place, vertex).add(point).sub(hit.point)
          pull.subVectors(goal, actual.fromArray(data, vertex * axes))
          if (share > none && pull.length() > reach && isMatch(id, vertex)) {
            pull.normalize()
            rows.push([vertex, share, goal.x, goal.y, goal.z, pull.x, pull.y, pull.z])
          }
        }
      }
      for (const [vertex, share, x, y, z, nx, ny, nz] of rows) {
        add(vertex, x, y, z, (numeric(strength) / total) * share, nx, ny, nz)
      }
      return rows.length
    }
  },
  /**
   * Prepare the scan to template match for one solver stage.
   * @param {unknown} template - Template body with vertexCount and triangles.
   * @param {unknown} fit - Prepared fit with the target surface, weld and flip.
   * @param {unknown} weight - Influence of the stage on a template vertex.
   * @param {unknown} names - Region mask names.
   * @param {unknown} mask - Region mask of the stage; only the hands and feet or digits stage adds rows.
   * @returns {Cover} The match, to call once per solver iteration.
   */
  missedScan = (template: unknown, fit: unknown, weight: unknown, names: unknown, mask: unknown): Cover => {
    const name: unknown = Array.isArray(names) ? names[numeric(mask)] : undefined
    // A separate head scan uses the fingers and toes mask in this stage.
    const role: unknown = typeof name === 'string' ? scanRole(name) : undefined
    if (role !== 'handsAndFeet' && role !== 'digits') {
      return () => none
    }
    if (isFields(template) && isFields(fit) && isCall(weight)) {
      return matcher(template, fit, weight)
    }
    throw new TypeError('Missing missed scan input.')
  }

export {indexed, influenceOf, missedScan, scanSurface, withoutStand}
