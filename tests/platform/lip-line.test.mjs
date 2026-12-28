import {closeLips} from '../../src/conform/custom/lip-line.ts'
import {lipSeam} from '../../src/lips/seam.js'
import {topology} from '../../src/math/mesh.js'

/*
 * A synthetic mouth in centimetres: rings of a flat sheet around the lip line, carrying the real seam ids.
 * The middle ring is the seam, the rings behind it are the mouth pocket, and vertex 0 is on the outer ring.
 */
const axes = 3,
  columns = 24,
  rows = 12,
  half = 2.5,
  head = 24_049,
  upper = lipSeam[0] ?? [],
  lower = lipSeam[1] ?? [],
  used = new Set([0, 12_104, 12_071, ...upper, ...lower]),
  // Vertices outside the sheet stay far from the mouth.
  base = new Float32Array(axes * head).fill(1000)

let spare = 20_000
/** @type {(ring: number, column: number) => number} */
const vertexAt = (ring, column) => {
  const offset = column - columns / 2
  if (ring === 0 && column <= columns && upper[offset] !== undefined) {
    return upper[offset]
  }
  const mirror = columns + columns / 2 - column
  if (ring === 0 && column > columns && lower[mirror] !== undefined) {
    return lower[mirror]
  }
  if (ring === 3 && column === columns / 2) {
    return 12_104
  }
  if (ring === 3 && column === (3 * columns) / 2) {
    return 12_071
  }
  if (ring === rows && column === 0) {
    return 0
  }
  while (used.has(spare)) {
    spare += 1
  }
  used.add(spare)
  return spare
}
const grid = Array.from({length: 2 * rows + 1}, (_unused, index) =>
    Array.from({length: 2 * columns}, (_value, column) => {
      const ring = index - rows,
        above = column <= columns,
        x = half * (2 * (above ? column / columns : 2 - column / columns) - 1),
        corner = column % columns === 0,
        open = Math.max(0, ring) * 0.12,
        sign = above ? 1 : -1,
        vertex = vertexAt(ring, column)
      base.set(
        [
          x + (corner ? Math.sign(x) * open : 0),
          corner ? 0 : sign * (ring > 0 ? open + 0.005 : 0.005),
          ring < 0 ? ring * 0.12 : 0.4 * (1 - (x / half) ** 2) * Math.min(1, open * 2)
        ],
        axes * vertex
      )
      return vertex
    })
  ),
  triangles = Uint32Array.from(
    grid.slice(0, -1).flatMap((/** @type {readonly number[]} */ ring, /** @type {number} */ row) =>
      ring.flatMap((/** @type {number} */ vertex, /** @type {number} */ column) => {
        const next = (column + 1) % ring.length,
          right = ring[next] ?? 0,
          below = grid[row + 1]?.[column] ?? 0,
          diagonal = grid[row + 1]?.[next] ?? 0
        return [vertex, right, below, right, diagonal, below]
      })
    )
  ),
  body = {base, topology: topology(head, triangles), vertexCount: head},
  seamRing = grid[rows] ?? [],
  top = seamRing.slice(1, columns),
  bottom = seamRing.slice(columns + 1).toReversed()
// Same contract as `extendSeam`, which needs private tables to import.
/** @typedef {Readonly<ArrayLike<number>>} Numbers */
/** @type {(template: Readonly<{topology: Readonly<{neighbors: Numbers, offsets: Numbers}>}>, known: Numbers, detail: Numbers) => Float32Array} */
const extend = ({topology: {neighbors, offsets}}, known, detail) => {
  const out = Float32Array.from(detail, (value, index) =>
      known[Math.floor(index / axes)] === 1 ? value : 0
    ),
    free = Array.from({length: head}, (_unused, vertex) => vertex).filter(
      vertex => known[vertex] !== 1 && (offsets[vertex + 1] ?? 0) > (offsets[vertex] ?? 0)
    )
  for (let pass = 0; pass < 300; pass += 1) {
    for (const vertex of free) {
      const start = offsets[vertex] ?? 0,
        around = Array.from(
          {length: (offsets[vertex + 1] ?? 0) - start},
          (_unused, at) => neighbors[start + at] ?? 0
        )
      for (let axis = 0; axis < axes; axis += 1) {
        out[axes * vertex + axis] =
          around.reduce((sum, other) => sum + (out[axes * other + axis] ?? 0), 0) / around.length
      }
    }
  }
  return out
}
// The sheet as a scan, its lower lip lowered by the gap, with an optional tooth surface behind the lips.
/** @type {(gap: number, teeth?: number) => {positions: Float32Array, triangles: Uint32Array}} */
const scanWith = (gap, teeth) => {
  const positions = base.slice()
  for (const ring of grid) {
    for (const vertex of ring.slice(columns + 1)) {
      const u = (positions[axes * vertex] ?? 0) / half
      positions[axes * vertex + 1] = (positions[axes * vertex + 1] ?? 0) - gap * (1 - u * u)
    }
  }
  if (teeth === undefined) {
    return {positions, triangles}
  }
  const slab = [-half, 0.6, -teeth, -half, -0.8, -teeth, half, 0.6, -teeth, half, -0.8, -teeth]
  return {
    positions: Float32Array.from([...positions, ...slab]),
    triangles: Uint32Array.from([...triangles, ...[0, 1, 2, 2, 1, 3].map(corner => head + corner)])
  }
}
/** @type {(gap: number, teeth?: number) => {before: Float32Array, after: Float32Array}} */
const run = (gap, teeth) => {
  const after = new Float32Array(axes * head)
  // Refinement noise: both lips lifted, and neighbouring lip points pulled to opposite lips.
  for (const [order, vertex] of [...top, ...bottom].entries()) {
    after[axes * vertex + 1] = 0.1 + (order % 2 ? 0.08 : -0.08) + (order < top.length ? 0.04 : -0.04)
  }
  const before = after.slice()
  closeLips(
    body,
    {target: scanWith(gap, teeth), weld: false},
    () => base,
    new Float32Array(axes * head),
    after,
    extend
  )
  return {before, after}
}
/** @type {(detail: Numbers, vertex: number) => number} */
const lift = (detail, vertex) => detail[axes * vertex + 1] ?? Number.NaN
/** @type {(detail: Numbers) => number} */
const gapOf = detail =>
  Math.max(...top.map((vertex, order) => Math.abs(lift(detail, vertex) - lift(detail, bottom[order] ?? 0))))
/** @type {(detail: Numbers) => number} */
const jagOf = detail =>
  Math.max(
    ...top.slice(1).map((vertex, order) => Math.abs(lift(detail, vertex) - lift(detail, top[order] ?? 0)))
  )
/** @type {(passed: boolean, message: string) => void} */
const check = (passed, message) => {
  if (!passed) {
    throw new Error(message)
  }
}

const closed = run(0),
  open = run(0.3),
  toothed = run(0.3, 0.06),
  outer = grid.at(-1) ?? []
check(gapOf(closed.before) > 0.1 && jagOf(closed.before) > 0.1, 'the noise splits and roughens the lip line')
check(gapOf(closed.after) < 0.005, 'closed lips meet')
check(jagOf(closed.after) < 0.01, 'the closed lip line is smooth')
check(
  open.after.every((value, index) => value === open.before[index]),
  'parted lips stay exactly as fitted'
)
check(
  toothed.after.every((value, index) => value === toothed.before[index]),
  'parted lips with teeth close behind stay exactly as fitted'
)
// The middle column of a ring in front of the seam, or behind it (negative).
/** @type {(ring: number) => number} */
const followed = ring => lift(closed.after, grid[rows + ring]?.[columns / 2] ?? 0)
check(followed(1) > 0.05, 'the lip rim follows the seam')
check(Math.abs(followed(-6) - 0.1) < 0.02, 'the mouth pocket follows the seam')
check(
  outer.every(vertex =>
    [0, 1, 2].every(axis => closed.after[axes * vertex + axis] === closed.before[axes * vertex + axis])
  ),
  'the face around the mouth stays'
)
