import {BufferAttribute, BufferGeometry, Triangle, Vector3} from 'three'
import {MeshBVH} from 'three-mesh-bvh'

/*
 * A fit can collapse a thumb to a stub that still sits on the scan, so the fit to scan distances stay
 * low. This names the fitted region nearest to scan surface that lies outside the fit and farther than
 * the limit. Lengths are centimetres; notes report millimetres.
 */
type Fields = Readonly<Record<string, unknown>>
/** The fitted body surface and the skin weights that name its regions. */
type Numbers = Readonly<ArrayLike<number>>
type Skin = Readonly<{
  jointIds: Numbers
  jointNames: readonly unknown[]
  offsets: Numbers
  positions: Numbers
  triangles: Numbers
  weights: Numbers
}>

const axes = 3,
  // A smaller gap is ordinary: clothing, hair and skin detail.
  limitMm = 20,
  mostNotes = 8,
  none = 0,
  noteLength = 120,
  sampleLimit = 8192,
  // The first matching joint name prefix names the region.
  regions: readonly (readonly [string, string])[] = [
    ['^thumb', 'thumb'],
    ['metacarpal|^hand|^wrist', 'hand'],
    ['^(?:index|middle|ring|pinky)_', 'finger'],
    ['toe', 'toes'],
    ['^(?:foot|ball|ankle)', 'foot'],
    ['^lowerarm', 'forearm'],
    ['^(?:upperarm|clavicle)', 'upper arm'],
    ['^calf', 'lower leg'],
    ['^thigh', 'upper leg'],
    ['^(?:head|neck|FACIAL)', 'head'],
    ['^(?:spine|pelvis)', 'torso']
  ],
  isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null,
  isList = (value: unknown): value is Numbers => Array.isArray(value) || ArrayBuffer.isView(value),
  skinOf = (body: unknown, fit: unknown): Skin | undefined => {
    if (!isFields(body) || !isFields(fit)) {
      return undefined
    }
    const {jointIds, jointNames, offsets, triangles, weights} = body,
      positions = fit.reconstructedPositionsCm
    return Array.isArray(jointNames) &&
      isList(jointIds) &&
      isList(offsets) &&
      isList(positions) &&
      isList(triangles) &&
      isList(weights)
      ? {jointIds, jointNames, offsets, positions, triangles, weights}
      : undefined
  },
  // "Left thumb" for the joint with the most weight on a vertex.
  regionOf = ({jointIds, jointNames, offsets, weights}: Skin, vertex: number): string => {
    let joint = none,
      most = none
    for (let at = offsets[vertex] ?? none; at < (offsets[vertex + 1] ?? none); at += 1) {
      if ((weights[at] ?? none) > most) {
        most = weights[at] ?? none
        joint = jointIds[at] ?? none
      }
    }
    const name = String(jointNames[joint]),
      region =
        regions.find(([pattern]: readonly [string, string]) => new RegExp(pattern, 'u').test(name))?.[1] ??
        'body',
      side = /_l(?:_|$)/u.test(name) ? 'Left ' : /_r(?:_|$)/u.test(name) ? 'Right ' : ''
    return side === '' ? `${region.slice(none, 1).toUpperCase()}${region.slice(1)}` : `${side}${region}`
  },
  // Used scan vertices thinned evenly, always with the farthest one already measured.
  samples = (triangles: Numbers, worst: unknown): number[] => {
    const used = [...new Set(Array.from(triangles))],
      stride = Math.ceil(used.length / (sampleLimit - 1)),
      ids = used.filter((_vertex, order) => order % stride === none)
    return typeof worst === 'number' ? [...ids, worst] : ids
  },
  // Negative when the triangles face inward, so that outside still means away from the body.
  facing = ({positions, triangles}: Skin): number => {
    const first = new Vector3(),
      second = new Vector3(),
      third = new Vector3()
    let volume = none
    for (let at = none; at < triangles.length; at += axes) {
      first.fromArray(positions, (triangles[at] ?? none) * axes)
      second.fromArray(positions, (triangles[at + 1] ?? none) * axes)
      third.fromArray(positions, (triangles[at + 2] ?? none) * axes)
      volume += first.dot(second.cross(third))
    }
    return Math.sign(volume)
  },
  // The farthest uncovered millimetres per region.
  uncovered = (skin: Skin, scan: Numbers, ids: readonly number[]): Map<string, number> => {
    const {positions, triangles} = skin,
      tree = new MeshBVH(
        new BufferGeometry()
          .setAttribute('position', new BufferAttribute(Float32Array.from(positions), axes))
          .setIndex(new BufferAttribute(Uint32Array.from(triangles), 1)),
        {indirect: true}
      ),
      face = new Triangle(),
      hit = {distance: none, faceIndex: none, point: new Vector3()},
      normal = new Vector3(),
      outward = facing(skin),
      point = new Vector3(),
      worst = new Map<string, number>()
    for (const id of ids) {
      if (tree.closestPointToPoint(point.fromArray(scan, id * axes), hit) && hit.distance * 10 > limitMm) {
        const corners = [none, 1, 2].map(corner => triangles[hit.faceIndex * axes + corner] ?? none)
        face.a.fromArray(positions, (corners[0] ?? none) * axes)
        face.b.fromArray(positions, (corners[1] ?? none) * axes)
        face.c.fromArray(positions, (corners[2] ?? none) * axes)
        // Surface inside the fit, such as a mouth cavity, is not missed coverage.
        if (face.getNormal(normal).dot(point.sub(hit.point)) * outward > none) {
          const spot = new Vector3(),
            distanceTo = (vertex: number): number =>
              spot.fromArray(positions, vertex * axes).distanceToSquared(hit.point),
            nearest = [...corners]
          nearest.sort((one, other) => distanceTo(one) - distanceTo(other))
          const region = regionOf(skin, nearest[0] ?? none)
          worst.set(region, Math.max(worst.get(region) ?? none, hit.distance * 10))
        }
      }
    }
    return worst
  },
  worstFirst = (worst: Readonly<ReadonlyMap<string, number>>): readonly string[] => {
    const found = [...worst]
    found.sort((one: readonly [string, number], other: readonly [string, number]) => other[1] - one[1])
    return found
      .slice(none, mostNotes)
      .map(([region, mm]: readonly [string, number]) =>
        `${region}: up to ${String(Math.round(mm))} mm of the scan is not covered.`.slice(none, noteLength)
      )
  },
  noteList = (body: unknown, fit: unknown, target: unknown, distances: Fields): readonly string[] => {
    const skin = skinOf(body, fit)
    if (!skin || !isFields(target) || target.variant !== 'combined') {
      return []
    }
    const {positionsCm, triangles} = target,
      {reverseGaps, worstScanIndex} = distances
    return isList(positionsCm) &&
      isList(triangles) &&
      isFields(reverseGaps) &&
      Number(reverseGaps.maxMm) > limitMm
      ? worstFirst(uncovered(skin, positionsCm, samples(triangles, worstScanIndex)))
      : []
  },
  /**
   * Name the fitted regions that leave scan surface uncovered and keep the notes on the distances.
   * @param {unknown} body - Fitted body with triangles and sparse skin weights.
   * @param {unknown} fit - Fit result with reconstructedPositionsCm.
   * @param {unknown} target - Scan target with variant, positionsCm and triangles.
   * @param {unknown} distances - Measured distances with reverseGaps and worstScanIndex.
   * @returns {readonly string[]} One warning per region, worst first; none when covered or unmeasured.
   */
  coverageNotes = (body: unknown, fit: unknown, target: unknown, distances: unknown): readonly string[] => {
    if (!isFields(distances)) {
      return []
    }
    const notes = noteList(body, fit, target, distances)
    Object.assign(distances, {coverageNotes: notes})
    return notes
  },
  /** @type {(distances: unknown) => readonly string[]} - Review lines for notes kept on distances. */
  coverageLines = (distances: unknown): readonly string[] => {
    const notes: unknown = isFields(distances) ? distances.coverageNotes : undefined
    return Array.isArray(notes) && notes.length > none
      ? [...notes.map(String), 'Hair, clothing, a stand or inner surfaces can also cause this.']
      : []
  }

export {coverageLines, coverageNotes}
