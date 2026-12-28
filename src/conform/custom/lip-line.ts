import {DoubleSide, Ray, Vector3} from 'three'
import {indexed, scanSurface} from './missed-scan.ts'
import {MeshBVH} from 'three-mesh-bvh'
import {lipSeam} from '../../lips/seam.js'

/*
 * The face refinement pulls neighbouring lip vertices to opposite lips, or into the scan's mouth, which leaves
 * a ragged lip line with teeth showing through. Where the scan's lips are closed, both lips of the seam get one
 * smooth displacement and the lip rim and mouth pocket follow it. A scan with parted lips is left as fitted.
 * Lengths are centimetres.
 */
type Template = Readonly<{
  base: ArrayLike<number>
  topology: Readonly<{neighbors: ArrayLike<number>; offsets: ArrayLike<number>}>
  vertexCount: number
}>
type Fit = Readonly<{flip?: boolean; second?: unknown; target: unknown; weld?: boolean}>
/** Spreads the displacement of known vertices over the others, as `extendSeam` does. */
type Extend = (
  body: Template,
  known: Readonly<ArrayLike<number>>,
  detail: Readonly<ArrayLike<number>>,
  iterations: number,
  rings: number
) => ArrayLike<number>
/** Head displacement, edited in place. */
type Detail = ArrayLike<number> & Readonly<{set: (values: ArrayLike<number>, offset: number) => void}>
type Paths = readonly (readonly number[])[]

const axes = 3,
  // Welded head range; `presets.js` has it too but loads private tables.
  faceVertexCount = 24_049,
  // Scan this far behind the seam counts as an open mouth; teeth can sit just behind parted lips.
  behind = 0.05,
  // The lips are parted if the scan is open over a taller stretch than this. On the closed scans measured it
  // stayed under 0.14, and with lips 2 mm apart it was 0.19 or more.
  // ponytail: tuned on two MakeHuman heads; a noisier closed scan reads as parted and keeps its fit.
  parted = 0.165,
  // Corner to corner width of the fitted mouth that the ray lengths were measured at; they scale with it.
  mouthWidth = 4.8,
  // Head vertices this near the seam move with it.
  rim = 0.3,
  // Spread along the lip line of the shared displacement.
  spread = 0.15,
  // Rays start this far in front of the seam and scan this far above and below the fitted lip line, in these
  // steps.
  standOff = 3,
  reach = 0.3,
  step = 0.01,
  // Only the middle of the mouth is probed; the lips meet at the corners on any scan.
  middle = 0.75,
  // Template vertices at the front of the upper and lower lip, which give the mouth's forward direction.
  upperFront = 12_104,
  lowerFront = 12_071,
  none = 0,
  across = (body: Template, vertex: number): number => body.base[axes * vertex] ?? none,
  // The head vertex nearest to the reflection of a left side vertex.
  mirrored = ({base}: Template, vertex: number): number => {
    const at = (from: number, axis: number): number => base[axes * from + axis] ?? none
    let best = vertex,
      least = Infinity
    for (let other = none; other < faceVertexCount; other += 1) {
      const distance = Math.hypot(
        at(other, 0) + at(vertex, 0),
        at(other, 1) - at(vertex, 1),
        at(other, 2) - at(vertex, 2)
      )
      if (distance < least) {
        least = distance
        best = other
      }
    }
    return best
  },
  isTemplate = (value: unknown): value is Template =>
    typeof value === 'object' &&
    value !== null &&
    'base' in value &&
    'topology' in value &&
    'vertexCount' in value,
  isFit = (value: unknown): value is Fit => typeof value === 'object' && value !== null && 'target' in value,
  isNumbers = (value: unknown): value is ArrayLike<number> =>
    ArrayBuffer.isView(value) || Array.isArray(value),
  // Upper and lower seam, each from the right corner to the left corner.
  seamPaths = (body: Template): Paths =>
    lipSeam.map((path: readonly number[]) => {
      const right = path.slice(1).map(vertex => mirrored(body, vertex))
      right.reverse()
      right.push(...path)
      return right
    }),
  // The lip rim around the seam, and the mouth pocket that a walk over the head cannot reach without it.
  mouth = (body: Template, seam: readonly number[]): Uint8Array => {
    const {base, topology, vertexCount} = body,
      inside = new Uint8Array(vertexCount),
      reached = new Uint8Array(vertexCount),
      point = new Vector3(),
      other = new Vector3(),
      queue = [0]
    for (let vertex = none; vertex < faceVertexCount; vertex += 1) {
      point.fromArray(base, axes * vertex)
      inside[vertex] = Number(seam.some(id => point.distanceTo(other.fromArray(base, axes * id)) < rim))
    }
    reached[0] = 1
    for (const vertex of queue) {
      const end = topology.offsets[vertex + 1] ?? none
      for (let at = topology.offsets[vertex] ?? none; at < end; at += 1) {
        const next = topology.neighbors[at] ?? none
        if (reached[next] === none && inside[next] === none) {
          reached[next] = 1
          queue.push(next)
        }
      }
    }
    for (let vertex = none; vertex < faceVertexCount; vertex += 1) {
      if (reached[vertex] === none) {
        inside[vertex] = 1
      }
    }
    return inside
  },
  // Whether the scan's lips are apart: rays from the front pass between them.
  isParted = (body: Template, fit: Fit, posed: Readonly<ArrayLike<number>>, paths: Paths): boolean => {
    const welded: unknown = scanSurface(fit.second ?? fit.target, fit.weld !== false, fit.flip === true)
    if (
      typeof welded !== 'object' ||
      welded === null ||
      !('positions' in welded) ||
      !('triangles' in welded)
    ) {
      throw new TypeError('Missing scan surface.')
    }
    const tree = new MeshBVH(indexed(welded.positions, welded.triangles), {indirect: true}),
      at = (vertex: number): Vector3 => new Vector3().fromArray(posed, axes * vertex),
      corner = paths[0]?.at(-1) ?? none,
      left = at(corner),
      right = at(paths[0]?.[0] ?? none),
      side = left.clone().sub(right).normalize(),
      forward = at(upperFront).add(at(lowerFront)).sub(left).sub(right)
    forward.addScaledVector(side, -forward.dot(side)).normalize()
    const up = forward.clone().cross(side),
      back = forward.clone().negate(),
      scale = left.distanceTo(right) / mouthWidth,
      probed = paths.flat().filter(vertex => Math.abs(across(body, vertex)) < middle * across(body, corner))
    return probed.some(vertex => {
      let run = 0
      for (let height = -reach * scale; height <= reach * scale; height += step * scale) {
        const origin = at(vertex)
            .addScaledVector(up, height)
            .addScaledVector(forward, standOff * scale),
          hit = tree.raycastFirst(new Ray(origin, back), DoubleSide)
        run = hit === null || hit.distance > (standOff + behind) * scale ? run + step * scale : none
        if (run > parted * scale) {
          return true
        }
      }
      return false
    })
  },
  // One displacement for both lips: the Gaussian average along the lip line.
  average = (
    body: Template,
    seam: readonly number[],
    total: Readonly<ArrayLike<number>>,
    vertex: number
  ): number[] => {
    const sum = [none, none, none]
    let weights = none
    for (const other of seam) {
      const weight = Math.exp(-(((across(body, other) - across(body, vertex)) / spread) ** 2))
      weights += weight
      for (const [axis, value] of sum.entries()) {
        sum[axis] = value + weight * (total[axes * other + axis] ?? none)
      }
    }
    return sum.map(value => value / weights)
  },
  /**
   * Close the lip line of a face fit whose scan has closed lips. Nothing happens without a face fit.
   * The untyped solver's values arrive as unknown.
   * @param {unknown} body - Template with base positions and topology.
   * @param {unknown} fit - The scan fit's target surfaces, weld and flip.
   * @param {() => ArrayLike<number>} pose - Fitted head positions in scan space.
   * @param {unknown} face - Face fit displacement, rest frame, or nothing.
   * @param {Detail} detail - Surface refinement displacement, rest frame; edited in place.
   * @param {Extend} extend - `extendSeam`, passed in because its module loads private tables.
   */
  closeLips = (
    body: unknown,
    fit: unknown,
    pose: () => Readonly<ArrayLike<number>>,
    face: unknown,
    detail: Detail,
    extend: Extend
  ): void => {
    if (!isNumbers(face)) {
      return
    }
    if (!isTemplate(body) || !isFit(fit)) {
      throw new TypeError('Missing lip line input.')
    }
    const paths = seamPaths(body)
    if (isParted(body, fit, pose(), paths)) {
      return
    }
    const seam = [...new Set(paths.flat())],
      inside = mouth(body, seam),
      known = inside.map(value => 1 - value),
      total = Float32Array.from(detail, (value, index) => value + (face[index] ?? none)),
      shift = total.slice()
    for (const vertex of seam) {
      shift.set(average(body, seam, total, vertex), axes * vertex)
      known[vertex] = 1
    }
    const filled = extend(body, known, shift, 30, 200)
    for (let vertex = none; vertex < faceVertexCount; vertex += 1) {
      if (inside[vertex] === 1) {
        const source = known[vertex] === 1 ? shift : filled,
          first = axes * vertex
        detail.set(
          [0, 1, 2].map(axis => (source[first + axis] ?? none) - (face[first + axis] ?? none)),
          first
        )
      }
    }
  }

export {closeLips}
