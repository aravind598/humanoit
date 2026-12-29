import {BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3} from 'three'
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
  sampleLimit = 8192,
  /*
   * A point is outside the fit when this many of the slightly skewed rays from it leave without a hit. A
   * collapsed digit can be inside out, so triangle winding cannot tell; an opening such as parted lips
   * lets out at most one.
   */
  escapes = 2,
  rays: readonly (readonly [number, number, number])[] = [
    [1, 0.13, 0.07],
    [-1, 0.11, -0.05],
    [0.09, 1, 0.15],
    [-0.07, -1, 0.12],
    [0.14, -0.06, 1],
    [-0.12, 0.08, -1]
  ],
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
  samples = (triangles: Numbers, vertexCount: number, worst: unknown): number[] => {
    const used = new Uint8Array(vertexCount)
    for (let corner = none; corner < triangles.length; corner += 1) {
      used[triangles[corner] ?? none] = 1
    }
    const found = [...used.keys()].filter(vertex => used[vertex] === 1),
      stride = Math.ceil(found.length / (sampleLimit - 1)),
      ids = found.filter((_vertex, order) => order % stride === none)
    return typeof worst === 'number' ? [...ids, worst] : ids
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
      hit = {distance: none, faceIndex: none, point: new Vector3()},
      point = new Vector3(),
      ray = new Ray(),
      worst = new Map<string, number>(),
      isOutside = (): boolean => {
        ray.origin.copy(point)
        return (
          rays.filter(([x, y, z]: readonly [number, number, number]) => {
            ray.direction.set(x, y, z).normalize()
            return !tree.raycastFirst(ray, DoubleSide)
          }).length >= escapes
        )
      }
    for (const id of ids) {
      // Surface inside the fit, such as a mouth cavity, is not missed coverage.
      if (
        tree.closestPointToPoint(point.fromArray(scan, id * axes), hit) &&
        hit.distance * 10 > limitMm &&
        isOutside()
      ) {
        const corners = [none, 1, 2].map(corner => triangles[hit.faceIndex * axes + corner] ?? none),
          spot = new Vector3(),
          distanceTo = (vertex: number): number =>
            spot.fromArray(positions, vertex * axes).distanceToSquared(hit.point)
        corners.sort((one, other) => distanceTo(one) - distanceTo(other))
        const region = regionOf(skin, corners[0] ?? none)
        worst.set(region, Math.max(worst.get(region) ?? none, hit.distance * 10))
      }
    }
    return worst
  },
  worstFirst = (worst: Readonly<ReadonlyMap<string, number>>): readonly string[] => {
    const found = [...worst]
    found.sort((one: readonly [string, number], other: readonly [string, number]) => other[1] - one[1])
    return found
      .slice(none, mostNotes)
      .map(
        ([region, mm]: readonly [string, number]) =>
          `${region}: up to ${String(Math.round(mm))} mm of the scan is not covered.`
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
      ? worstFirst(
          uncovered(skin, positionsCm, samples(triangles, positionsCm.length / axes, worstScanIndex))
        )
      : []
  },
  /**
   * Name the fitted regions that leave scan surface uncovered. A failure here must not lose a good fit,
   * so it is logged and gives no notes.
   * @param {unknown} body - Fitted body with triangles and sparse skin weights.
   * @param {unknown} fit - Fit result with reconstructedPositionsCm.
   * @param {unknown} target - Scan target with variant, positionsCm and triangles.
   * @param {unknown} distances - Measured distances with reverseGaps and worstScanIndex.
   * @returns {readonly string[]} One warning per region, worst first; none when covered or unmeasured.
   */
  coverageNotes = (body: unknown, fit: unknown, target: unknown, distances: unknown): readonly string[] => {
    try {
      return isFields(distances) ? noteList(body, fit, target, distances) : []
    } catch (error) {
      globalThis.console.warn('The scan coverage check failed.', error)
      return []
    }
  },
  // A copy with the notes, typed as what came in; a failed measurement passes through.
  withCoverage = <Measured>(body: unknown, fit: unknown, target: unknown, distances: Measured): Measured =>
    isFields(distances)
      ? {...distances, coverageNotes: coverageNotes(body, fit, target, distances)}
      : distances,
  /** @type {(distances: unknown) => readonly string[]} - Review lines for notes kept on distances. */
  coverageLines = (distances: unknown): readonly string[] => {
    const notes: unknown = isFields(distances) ? distances.coverageNotes : undefined
    return Array.isArray(notes) && notes.length > none
      ? [
          ...notes.map(String),
          'Measured at 100% Body delta. Hair, clothing, a stand or inner surfaces can also cause this.'
        ]
      : []
  },
  /** @type {(distances: unknown) => string} - The status once distances are measured. */
  readyNotice = (distances: unknown): string => {
    const {above5, coverageNotes: notes} = isFields(distances) ? distances : {},
      text = `Ready for review. ${Number(above5).toLocaleString('en-US')} points are over 5 mm from the scan.`
    return Array.isArray(notes) && notes.length > none ? `${text} ${String(notes[0])}` : text
  }

export {coverageLines, coverageNotes, readyNotice, withCoverage}
