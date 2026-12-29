import {BoxGeometry} from 'three'
import {missedScan, withoutStand} from '../../src/conform/custom/missed-scan.ts'

/*
 * A finger is a closed tube along x, in centimetres. The short template lies inside the longer scan, as in
 * a fit that stops before the fingertip.
 */
const digit = {around: 12, length: 6, longer: 7.5, radius: 0.8, rings: 24, wide: 6},
  /** @type {(length: number, radius: number, shift?: number) => {positions: Float32Array, triangles: Uint32Array}} */
  tube = (length, radius, shift = 0) => {
    const {around, rings} = digit,
      positions = [0, shift, 0, length, shift, 0],
      triangles = []
    for (let ring = 0; ring <= rings; ring += 1) {
      for (let step = 0; step < around; step += 1) {
        const angle = (2 * Math.PI * step) / around
        positions.push((length * ring) / rings, shift + radius * Math.cos(angle), radius * Math.sin(angle))
      }
    }
    for (let step = 0; step < around; step += 1) {
      const last = 2 + rings * around,
        next = (step + 1) % around
      triangles.push(0, 2 + next, 2 + step, 1, last + step, last + next)
      for (let ring = 0; ring < rings; ring += 1) {
        const low = 2 + ring * around,
          high = low + around
        triangles.push(low + step, low + next, high + step, low + next, high + next, high + step)
      }
    }
    return {positions: Float32Array.from(positions), triangles: Uint32Array.from(triangles)}
  },
  template = tube(digit.length, digit.radius),
  // Outward vertex normals of a tube, close enough at the caps.
  normals = Float32Array.from(template.positions.length === 0 ? [] : template.positions, (value, index) => {
    const vertex = Math.floor(index / 3),
      axis = index % 3
    if (vertex < 2) {
      return axis === 0 ? 2 * vertex - 1 : 0
    }
    return axis === 0 ? 0 : value / digit.radius
  }),
  names = ['body_only', 'hands_feet', 'toes_fingers'],
  /** @type {(target: unknown, mask?: number, weight?: number) => readonly (readonly number[])[]} */
  rowsFor = (target, mask = 1, weight = 1) => {
    /** @type {number[][]} */
    const rows = [],
      body = {triangles: template.triangles, vertexCount: template.positions.length / 3},
      cover = missedScan(body, {flip: false, target, weld: true}, () => weight, names, mask)
    cover(template.positions, normals, 0.4, 150, 15, (/** @type {readonly number[]} */ ...row) => {
      rows.push([...row])
    })
    return rows
  },
  /** @type {(passed: boolean, message: string) => void} */
  check = (passed, message) => {
    if (!passed) {
      throw new Error(message)
    }
  }

// The missed tip pulls the end of the template outward along the finger.
{
  const rows = rowsFor(tube(digit.longer, digit.radius)),
    tips = rows.filter(([, x = 0, , , , nx = 0]) => x > digit.length + 0.3 && nx > 0.9)
  check(tips.length > 0, 'A scan fingertip beyond the template must pull it outward.')
  check(
    rows.every(([vertex = 0]) => (template.positions[3 * vertex] ?? 0) > digit.length - 0.5),
    'The covered part of the finger must stay alone.'
  )
}

// A scan in pieces pulls the same points as a whole one: a finger whose tip is cut off, and one of loose triangles.
// The cut finger covers more of the template than the tip does, so the tip looks like a prop beside it.
{
  const finger = tube(digit.longer, digit.radius),
    pulled = (/** @type {unknown} */ scan) =>
      String([...new Set(rowsFor(scan).map(([vertex = 0]) => vertex))].toSorted((one, other) => one - other)),
    /** @type {(pieceOf: (face: number) => number) => {positions: Float32Array, triangles: Uint32Array}} */
    apart = pieceOf => {
      // Every triangle gets its own corners, moved 0.02 mm per piece: only those of one piece weld again.
      const positions = Array.from(finger.triangles).flatMap((vertex, corner) => {
        const [x = 0, y = 0, z = 0] = finger.positions.subarray(3 * vertex, 3 * vertex + 3)
        return [x, y, z + 0.002 * pieceOf(Math.floor(corner / 3))]
      })
      return {
        positions: Float32Array.from(positions),
        triangles: Uint32Array.from(finger.triangles, (_vertex, corner) => corner)
      }
    },
    isTip = (/** @type {number} */ face) =>
      finger.triangles
        .subarray(3 * face, 3 * face + 3)
        .every(vertex => (finger.positions[3 * vertex] ?? 0) > digit.length)
  check(pulled(apart(face => (isTip(face) ? 1 : 0))) === pulled(finger), 'A split scan must pull as a whole.')
  check(pulled(apart(face => face % 7)) === pulled(finger), 'A scan of loose pieces must pull as a whole.')
}

// The same surface, or one closer than 1 mm, adds nothing: a body that already fits keeps its result.
check(rowsFor(template).length === 0, 'A covered scan must add no rows.')
check(
  rowsFor(tube(digit.length + 0.05, digit.radius)).length === 0,
  'A half millimetre miss must add no rows.'
)

// Other stages, points without influence and far objects add nothing.
check(rowsFor(tube(digit.longer, digit.radius), 0).length === 0, 'Only hands and feet are matched back.')
check(rowsFor(tube(digit.longer, digit.radius), -1).length === 0, 'A stage without a region is unchanged.')
check(rowsFor(tube(digit.longer, digit.radius), 1, 0).length === 0, 'Weightless points must stay alone.')
check(rowsFor(tube(digit.length, digit.radius, digit.wide)).length === 0, 'A distant object must be ignored.')

// A separate head scan runs the hands and feet stage under the fingers and toes mask.
check(rowsFor(tube(digit.longer, digit.radius), 2).length > 0, 'Fingers and toes must be matched.')
/*
 * One slanted triangle: its bounding box holds the scan points although the surface is farther away, so
 * only the distance check keeps them out.
 */
const slope = Math.SQRT1_2,
  slanted = {
    normals: Float32Array.of(slope, -slope, 0, slope, -slope, 0, slope, -slope, 0),
    positions: Float32Array.of(0, 0, 0, 10, 10, 0, 0, 0, 10),
    triangles: Uint32Array.of(0, 1, 2)
  },
  /** @type {(miss: number) => number} */
  rowsAt = miss => {
    const off = miss * slope,
      target = {
        positions: Float32Array.of(5 + off, 5 - off, 3, 6 + off, 6 - off, 3, 5 + off, 5 - off, 4),
        triangles: Uint32Array.of(0, 1, 2)
      },
      body = {triangles: slanted.triangles, vertexCount: 3},
      cover = missedScan(body, {flip: false, target, weld: true}, () => 1, names, 1)
    let rows = 0
    cover(slanted.positions, slanted.normals, 0.4, 150, 15, () => {
      rows += 1
    })
    return rows
  }
check(rowsAt(2.9) > 0, 'A miss within the limit must be matched.')
check(rowsAt(3.1) === 0, 'A miss past the limit adds nothing.')

/*
 * A foot of tubes, big toe first, whose scan stands one toe's spacing to the side: the closest scan toe is the
 * neighbour's, so only lining up the feet finds the right one.
 */
const foot = {
    bones: ['foot_l', 'bigtoe_01_l', 'indextoe_01_l', 'middletoe_01_l', 'ringtoe_01_l', 'littletoe_01_l'],
    reach: 10,
    spacing: 2
  },
  /** @type {(aside: number, spacing?: number) => {positions: Float32Array, triangles: Uint32Array}} */
  footAt = (aside, spacing = foot.spacing) => {
    /** @type {number[]} */
    const positions = [],
      /** @type {number[]} */
      triangles = []
    for (const part of foot.bones.keys()) {
      const first = positions.length / 3,
        shape =
          part === 0
            ? tube(foot.reach - 1, 3, aside + 2 * spacing)
            : tube(4, digit.radius, aside + (part - 1) * spacing)
      for (const [index, value] of shape.positions.entries()) {
        positions.push(part > 0 && index % 3 === 0 ? value + foot.reach : value)
      }
      for (const vertex of shape.triangles) {
        triangles.push(first + vertex)
      }
    }
    return {positions: Float32Array.from(positions), triangles: Uint32Array.from(triangles)}
  },
  /** @type {(aside: number, spacing?: number) => Readonly<{moves: readonly (readonly number[])[], strengths: readonly number[]}>} */
  footRows = (aside, spacing) => {
    const own = footAt(0),
      count = own.positions.length / 3,
      each = count / foot.bones.length,
      /** @type {number[][]} */
      moves = foot.bones.map(() => []),
      strengths = foot.bones.map(() => 0),
      body = {
        jointIds: Uint16Array.from({length: count}, (_value, vertex) => Math.floor(vertex / each)),
        jointNames: foot.bones,
        offsets: Uint32Array.from({length: count + 1}, (_value, vertex) => vertex),
        triangles: own.triangles,
        vertexCount: count,
        weights: new Float32Array(count).fill(1)
      },
      facing = Float32Array.from({length: 3 * count}, (_value, index) => normals[index % (3 * each)] ?? 0),
      cover = missedScan(body, {flip: false, target: footAt(aside, spacing), weld: true}, () => 1, names, 1)
    cover(
      own.positions,
      facing,
      0.4,
      150,
      15,
      (/** @type {readonly number[]} */ ...[vertex = 0, , y = 0, , strength = 0]) => {
        const part = Math.floor(vertex / each)
        moves[part]?.push(y - (own.positions[3 * vertex + 1] ?? 0))
        strengths[part] = strength
      }
    )
    return {moves, strengths}
  },
  /** @type {(aside: number) => readonly (readonly number[])[]} */
  toeMoves = aside => footRows(aside).moves.slice(1)
check(
  toeMoves(foot.spacing).every(
    moves => moves.length > 0 && moves.every(move => Math.abs(move - foot.spacing) < 0.5)
  ),
  'Each toe of a misplaced foot must go to its own scan toe.'
)
check(
  toeMoves(0).every(moves => moves.length === 0),
  'The toes of a foot in place must stay alone.'
)

// The large sole must not drag the small toes along.
{
  const [sole = 0, ...toes] = footRows(foot.spacing / 4).strengths
  check(sole > 0 && toes.every(toe => toe > 4 * sole), 'Toes must pull more than the sole.')
}
{
  const [sole = 0, ...toes] = footRows(0.3).strengths
  check(
    sole > 0 && toes.every(toe => toe === sole),
    'Toes that start in place must pull no more than the sole.'
  )
}
// Toes spread this wide stand for a plinth or floor in the outline: such a foot keeps the plain fit.
check(
  footRows(0, 1.6 * foot.spacing).moves.every(moves => moves.length === 0),
  'A foot without a clean outline must stay alone.'
)

// Only what the scan stands on is left out, at any scan size: never the feet, and never a step or stool beside them.
{
  /** @type {(boxes: readonly (readonly number[])[], scale?: number) => {positions: Float32Array, triangles: Uint32Array}} */
  const scanOf = (boxes, scale = 1) => {
      /** @type {number[]} */
      const positions = [],
        /** @type {number[]} */
        triangles = []
      for (const [width, height, depth, x = 0, bottom = 0, z = 0] of boxes) {
        const box = new BoxGeometry(width, height, depth).translate(x, bottom + (height ?? 0) / 2, z),
          first = positions.length / 3
        positions.push(...Array.from(box.getAttribute('position').array, value => value * scale))
        triangles.push(...Array.from(box.index?.array ?? [], id => id + first))
      }
      return {positions: Float32Array.from(positions), triangles: Uint32Array.from(triangles)}
    },
    // Two legs and a trunk with the soles at zero, so on a plinth they touch its top.
    body = [
      [10, 80, 26, -12],
      [10, 80, 26, 12],
      [40, 95, 20, 0, 80]
    ],
    plinth = [60, 4, 60, 0, -4]
  for (const scale of [0.2, 1, 2]) {
    const alone = scanOf(body, scale),
      standing = scanOf([...body, plinth], scale),
      ids = [...alone.triangles],
      soles = ids.filter((_id, index) => {
        const first = index - (index % 3)
        return ids.slice(first, first + 3).some(id => (alone.positions[3 * id + 1] ?? 0) > 0)
      })
    check(withoutStand(alone, false) === alone, 'A scan without a plinth must stay as it is.')
    check(
      String(withoutStand(standing, false).triangles) === String(soles),
      'A plinth must be left out up to its top and no higher.'
    )
    check(
      String(withoutStand({...standing, triangles: standing.triangles.toReversed()}, true).triangles) ===
        String(soles.toReversed()),
      'A plinth must be left out of a scan that faces inward.'
    )
    for (const height of [6, 40]) {
      const beside = scanOf([...body, [40, height, 40, 45]], scale)
      check(withoutStand(beside, false) === beside, 'A step or stool beside the feet must take nothing away.')
    }
  }
}
