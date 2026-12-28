import type {Vector3} from 'three'

/** A panel's courses from the waist down, each from the centre seam outwards. Positions are in metres. */
type Panel = Readonly<{front?: boolean}> & readonly (readonly Readonly<{p: Readonly<Vector3>}>[])[]

/** The body queries of the contact tree. `closest` stores the nearest offset and face normal on the tree. */
interface Body {
  readonly encloses: (x: number, y: number, z: number) => boolean
  readonly closest: (x: number, y: number, z: number, limit: number, exclude: null) => boolean
  readonly dx: number
  readonly dy: number
  readonly dz: number
  readonly nx: number
  readonly ny: number
  readonly nz: number
}

// The courses and columns around the fork.
const firstRow = 30,
  endRow = 47,
  endColumn = 21,
  // The march, in metres. Shallower points are left to settling, and none moves past the reach.
  step = 0.001,
  reach = 0.06,
  deep = 0.025,
  // Forward and down at 45 degrees.
  slope = Math.SQRT1_2 * step,
  // The same search radius as settling.
  near = 0.056

// Inside the body, yet the nearest face reads as outside, so settling would never push the point out.
function misread(body: Body, {x, y, z}: Readonly<Vector3>): boolean {
  return body.closest(x, y, z, near, null) && body.dx * body.nx + body.dy * body.ny + body.dz * body.nz > 0
}

function isBody(value: unknown): value is Body {
  return (
    typeof value === 'object' &&
    value !== null &&
    'encloses' in value &&
    typeof value.encloses === 'function' &&
    'closest' in value &&
    typeof value.closest === 'function'
  )
}

// The caller's collider list is untyped, and its first entry is the skin.
function skinOf(colliders: unknown): Body {
  if (Array.isArray(colliders)) {
    const skin: unknown = colliders.at(0)
    if (typeof skin === 'object' && skin !== null && 'tree' in skin && isBody(skin.tree)) {
      return skin.tree
    }
  }
  throw new TypeError('Missing body skin.')
}

/**
 * Move buried front points of the Sand shorts out of a full crotch before settling. The folded thigh
 * groove can turn the sign of the nearest face, which strands a course inside the body. A body without
 * that case keeps every point, so its shorts do not change.
 */
function liftCrotch(panels: readonly Panel[], colliders: unknown): void {
  const body = skinOf(colliders),
    moves: (readonly [Readonly<Vector3>, Vector3])[] = []
  let stranded = false
  for (const rows of panels.filter(panel => panel.front === true)) {
    for (const row of rows.slice(firstRow, endRow)) {
      for (const {p} of row
        .slice(0, endColumn)
        .filter(point => body.encloses(point.p.x, point.p.y, point.p.z))) {
        stranded ||= misread(body, p)
        const out = p.clone()
        let travel = 0
        while (travel < reach && body.encloses(out.x, out.y, out.z)) {
          out.y -= slope
          out.z += slope
          travel += step
        }
        if (travel > deep && travel < reach) {
          moves.push([p, out])
        }
      }
    }
  }
  if (stranded) {
    for (const [p, out] of moves) {
      p.copy(out)
    }
  }
}

export {liftCrotch}
