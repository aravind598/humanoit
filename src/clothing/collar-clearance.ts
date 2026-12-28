import {bodyColliders} from './cloth-contact.js'
import {isFields} from './rigid-seat.ts'
import {z} from 'zod'

/** The contact tree of the sleeves. `closest` stores the nearest offset and face normal on the tree. */
interface Sleeve {
  readonly closest: (x: number, y: number, z: number, limit: number, exclude: null) => boolean
  readonly dx: number
  readonly dy: number
  readonly dz: number
  readonly nx: number
  readonly ny: number
  readonly nz: number
}

type Point = readonly [x: number, y: number, z: number]

// The collar is a closed ribbon of rings with 20 points each. Its first ring is repeated as the last.
const rings = 256,
  turns = 20,
  // The outer face, from the rolled lower edge to the middle.
  outerStart = 4,
  outerEnd = 9,
  // In metres. The unfitted body keeps at least 1.2 mm here, so its collar never moves.
  clearance = 0.001,
  // How far from a collar point the sleeve is looked for, in metres.
  search = 0.03,
  // The number of rings over which a lift fades out.
  fade = 24,
  // A finished cut. Positions are in metres in the fitting pose, three numbers per vertex.
  cutShape = z.object({
    groups: z.array(z.object({count: z.number(), name: z.string(), start: z.number()})),
    indices: z.instanceof(Uint32Array),
    positions: z.instanceof(Float32Array),
    regions: z.array(z.string())
  }),
  bodyShape = z.object({jointNames: z.array(z.string())}),
  frameShape = z.object({joints: z.instanceof(Float32Array)})

function pointAt(list: Readonly<ArrayLike<number>>, index: number): Point {
  const at = 3 * index
  return [list[at] ?? Number.NaN, list[at + 1] ?? Number.NaN, list[at + 2] ?? Number.NaN]
}

function isSleeve(value: unknown): value is Sleeve {
  return isFields(value) && typeof value.closest === 'function'
}

// The caller's collider list is untyped, and its only entry is the sleeves.
function sleeveOf(colliders: unknown): Sleeve {
  if (Array.isArray(colliders)) {
    const surface: unknown = colliders.at(0)
    if (isFields(surface) && isSleeve(surface.tree)) {
      return surface.tree
    }
  }
  throw new TypeError('Missing sleeves.')
}

// How far one ring's outer face is short of clearing the sleeve.
function shortfall(sleeve: Sleeve, face: readonly Point[], shoulder: number): number {
  let need = 0
  for (const [x, y, z] of face) {
    if (x > shoulder && sleeve.closest(x, y, z, search, null)) {
      const gap = sleeve.dx * sleeve.nx + sleeve.dy * sleeve.ny + sleeve.dz * sleeve.nz
      need = Math.max(need, clearance - gap)
    }
  }
  return need
}

// The largest nearby shortfall, faded with the distance around the ribbon.
function liftAt(needs: readonly number[], ring: number): number {
  let lift = 0
  for (const [other, need] of needs.entries()) {
    const apart = Math.abs(other - ring),
      near = Math.min(1, Math.min(apart, rings - apart) / fade)
    lift = Math.max(lift, need * (1 - near * near) ** 2)
  }
  return lift
}

/**
 * Move the exposed shoulder of the sweater's folded collar off a sleeve that is fuller than the block the
 * collar was drawn for. Each ring moves whole, straight away from the arm, so the roll keeps its
 * thickness. A collar that already clears its sleeve keeps every point.
 */
function clearCollar(item: unknown, cut: unknown, body: unknown, frame: unknown): void {
  if (!isFields(item) || item.type !== 'sweater') {
    return
  }
  const {groups, indices, positions, regions} = cutShape.parse(cut),
    {jointNames} = bodyShape.parse(body),
    {joints} = frameShape.parse(frame),
    {count, start: from} = groups.find(group => group.name === 'sleeves') ?? {count: 0, start: 0},
    sleeve = sleeveOf(bodyColliders({triangles: indices.slice(from, from + count)}, {positions})),
    first = regions.indexOf('neckline'),
    arm = pointAt(joints, jointNames.indexOf('upperarm_l')),
    elbow = pointAt(joints, jointNames.indexOf('lowerarm_l')),
    faces = Array.from({length: rings}, (_, ring) =>
      Array.from({length: outerEnd - outerStart}, (_turn, turn) =>
        pointAt(positions, first + ring * turns + outerStart + turn)
      )
    ),
    needs = faces.map((face: readonly Point[]) => shortfall(sleeve, face, arm[0]))
  for (let ring = 0; ring <= rings; ring += 1) {
    const lift = liftAt(needs, ring % rings)
    if (lift > 0) {
      const start = first + ring * turns,
        [x, y, z] = pointAt(positions, start + outerEnd - 1),
        along = (x - arm[0]) / (elbow[0] - arm[0]),
        up = y - arm[1] - along * (elbow[1] - arm[1]),
        out = z - arm[2] - along * (elbow[2] - arm[2]),
        scale = lift / Math.hypot(up, out)
      for (let vertex = start; vertex < start + turns; vertex += 1) {
        const [px, py, pz] = pointAt(positions, vertex)
        positions.set([px, py + up * scale, pz + out * scale], 3 * vertex)
      }
    }
  }
}

export {clearCollar}
