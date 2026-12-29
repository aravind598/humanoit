import {Vector3} from 'three'
import {liftCrotch} from '../../src/clothing/crotch-lift.ts'

/** @type {(label: string, passed: boolean) => void} */
const verify = (label, passed) => {
  if (!passed) {
    throw new Error(label)
  }
}

/** @typedef {Readonly<{front: boolean}> & ReadonlyArray<ReadonlyArray<Readonly<{p: Readonly<Vector3>}>>>} Panel */

// A flat-fronted body filling everything behind z = 30 mm. Its nearest face either points out of the body
// or, as in the folded thigh groove, reads the wrong way for a point inside it.
const front = 0.03,
  // Depths below the front, in metres: within reach and deep, shallow, and beyond the 60 mm march.
  deep = 0,
  shallow = 0.02,
  buried = -0.03,
  /** @type {(facing: number) => unknown} */
  body = facing => {
    const tree = {
      closest: (/** @type {number} */ _x, /** @type {number} */ _y, /** @type {number} */ z) => {
        tree.dz = z - front
        return true
      },
      dx: 0,
      dy: 0,
      dz: 0,
      encloses: (/** @type {number} */ _x, /** @type {number} */ _y, /** @type {number} */ z) => z < front,
      nx: 0,
      ny: 0,
      nz: facing
    }
    return [{tree}]
  },
  /** @type {(rows: Panel, row: number, column: number) => Vector3} */
  point = (rows, row, column) => rows[row]?.[column]?.p ?? new Vector3(Number.NaN),
  /** @type {(isFront: boolean) => Panel} */
  panel = isFront => {
    const rows = Array.from({length: 57}, () =>
        Array.from({length: 57}, () => ({p: new Vector3(0, 0, deep)}))
      ),
      made = Object.assign(rows, {front: isFront})
    point(made, 30, 1).setZ(shallow)
    point(made, 30, 2).setZ(buried)
    return made
  },
  /** @type {(rows: Panel) => string} */
  places = rows => JSON.stringify(rows.map(row => row.map(entry => entry.p.toArray())))

const lifted = panel(true),
  rear = panel(false),
  rearBefore = places(rear)
liftCrotch([lifted, rear], body(-1))
const moved = point(lifted, 46, 20)
verify('a deep point moves forward out of the body', moved.z >= front && moved.z < front + 0.002)
verify('and down by as much as forward', Math.abs(moved.y + moved.z) < 1e-9 && moved.x === 0)
verify(
  'a shallow point is left to settle',
  point(lifted, 30, 1).z === shallow && point(lifted, 30, 1).y === 0
)
verify('a point out of reach stays', point(lifted, 30, 2).z === buried)
verify('rows away from the fork stay', point(lifted, 29, 0).z === deep && point(lifted, 47, 0).z === deep)
verify('the outer columns stay', point(lifted, 30, 21).z === deep)
verify('rear panels stay', places(rear) === rearBefore)

const readable = panel(true),
  before = places(readable)
liftCrotch([readable], body(1))
verify('a body whose faces read correctly is untouched', places(readable) === before)
