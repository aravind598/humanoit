import {Box3, MathUtils, Triangle, Vector3} from 'three'
import {findIslands, weldCorners} from './part-islands.ts'
import {z} from 'zod'

type Surface = Readonly<{positions: Readonly<ArrayLike<number>>; triangles: readonly number[]}>
type Side = Readonly<{end: number; key: string; start: number}>
interface Proposal {
  /** Length in metres of the edges where a proposed face meets a face left behind. */
  readonly boundaryMetres: number
  /** Proposed source faces, ascending. */
  readonly faces: readonly number[]
  /** Groups of proposed faces that share no position with each other. */
  readonly pieces: number
}

// The area cutoff in square metres is the one `selectFaces` uses.
const limits = {area: 1e-14, half: 180, pair: 2, triangle: 3, xyz: 3},
  point = z.tuple([z.number(), z.number(), z.number()]),
  // Strict, so a misspelled or second rule cannot be ignored.
  rule = z.union([
    z.strictObject({box: z.tuple([point, point])}),
    z.strictObject({degrees: z.number().min(0).max(limits.half), seed: z.int().nonnegative()})
  ]),
  /**
   * Find the faces a caller's rule describes. Nothing is named, repaired or guessed.
   * @param {Surface} surface - World metres and source-order corners from the static part reader.
   * @param {unknown} input - {"box": [min, max]} or {"seed": face, "degrees": largest crossed crease}.
   * @returns {Proposal} Faces for a mask, and measurements to judge the cut by.
   */
  proposeFaces = ({positions, triangles}: Surface, input: unknown): Proposal => {
    const wanted = rule.parse(input),
      at = (vertex: number): Vector3 => new Vector3().fromArray(positions, vertex * limits.xyz),
      welded = weldCorners(positions, triangles),
      faces = Array.from({length: triangles.length / limits.triangle}, (_value, face) => face),
      corners = (face: number): readonly number[] =>
        welded.slice(face * limits.triangle, (face + 1) * limits.triangle),
      shape = (face: number): Triangle => {
        const [first, second, third] = corners(face).map(vertex => at(vertex))
        return new Triangle(first, second, third)
      },
      sides = faces.map((face): readonly Side[] => {
        const own = corners(face)
        return own.map((start, corner) => {
          const end = own[(corner + 1) % limits.triangle] ?? start
          return {end, key: `${String(Math.min(start, end))},${String(Math.max(start, end))}`, start}
        })
      }),
      edges = new Map<string, {metres: number; users: number[]}>(),
      chosen = new Set<number>()
    for (const [face, own] of sides.entries()) {
      for (const {end, key, start} of own) {
        const edge = edges.get(key) ?? {metres: at(start).distanceTo(at(end)), users: []}
        edge.users.push(face)
        edges.set(key, edge)
      }
    }
    if ('box' in wanted) {
      const [low, high] = wanted.box,
        box = new Box3(new Vector3(...low), new Vector3(...high))
      if (box.isEmpty()) {
        throw new Error('Give the box as [min, max].')
      }
      // By centroid, so a face on the border of the region is not lost with its outer corners.
      for (const face of faces) {
        if (box.containsPoint(shape(face).getMidpoint(new Vector3()))) {
          chosen.add(face)
        }
      }
    } else {
      const sound = (face: number): boolean => shape(face).getArea() > limits.area
      if (wanted.seed >= faces.length || !sound(wanted.seed)) {
        throw new Error('The seed is not a face of this part, or it has no area.')
      }
      chosen.add(wanted.seed)
      // A Set also visits what is added during the loop.
      for (const face of chosen) {
        const normal = shape(face).getNormal(new Vector3())
        for (const {end, key, start} of sides[face] ?? []) {
          const users = edges.get(key)?.users ?? [],
            next = users.find(other => other !== face) ?? face
          // An edge of one, three or more faces has no single crease, so growth stops there.
          if (users.length === limits.pair && !chosen.has(next) && sound(next)) {
            const across = shape(next).getNormal(new Vector3())
            // A neighbor running the edge the same way is wound backwards.
            if ((sides[next] ?? []).some(other => other.start === start && other.end === end)) {
              across.negate()
            }
            if (MathUtils.radToDeg(normal.angleTo(across)) <= wanted.degrees) {
              chosen.add(next)
            }
          }
        }
      }
    }
    const kept = faces.filter(face => chosen.has(face))
    let boundaryMetres = 0
    for (const {metres, users} of edges.values()) {
      if (users.some(face => chosen.has(face)) && users.some(face => !chosen.has(face))) {
        boundaryMetres += metres
      }
    }
    return {boundaryMetres, faces: kept, pieces: findIslands(kept.flatMap(face => corners(face))).length}
  }

export {proposeFaces}
