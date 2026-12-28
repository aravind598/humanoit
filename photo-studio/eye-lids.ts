// Where an exported eye points and how far its lids are open, measured from the meshes.
import {Box3, Mesh, Vector2, Vector3} from 'three/webgpu'

// Globe width in mm, as in src/portrait/iris.js.
const diameter = 26.18
const perMetre = 1000
// Columns across the opening at which the lid margins are kept.
const columns = 33
// Column spacing in mm while looking for the corners, and how far out to look.
const step = 0.4
const reach = 16
// Narrowest gap in mm that counts as open, and the heights searched.
const narrowest = 0.3
const lowest = -12
const highest = 10
// Skin this far in mm from the eye's axis, or behind the globe's front, hides nothing.
const window = 20
const nearest = 2
const behind = 0.3

interface Frame {
  // World position of the globe's centre.
  readonly centre: Readonly<Vector3>
  // World directions of the texture's u and v, and out of the eye.
  readonly x: Readonly<Vector3>
  readonly y: Readonly<Vector3>
  readonly z: Readonly<Vector3>
}

interface Lids {
  // Ends of the opening in mm along x.
  readonly from: number
  readonly to: number
  // Top and bottom margin in mm along y, evenly spaced from `from` to `to`.
  readonly margins: readonly Readonly<Vector2>[]
}

type Triangle = readonly [Readonly<Vector2>, Readonly<Vector2>, Readonly<Vector2>]

function isMesh(node: unknown): node is Mesh {
  return node instanceof Mesh
}

function asMesh(node: unknown): Mesh {
  if (isMesh(node)) {
    return node
  }
  throw new TypeError('Expected a mesh')
}

function worldVertices(node: unknown): Readonly<Vector3>[] {
  const mesh = asMesh(node)
  const {count} = mesh.geometry.getAttribute('position')
  return Array.from({length: count}, (_, index) =>
    mesh.getVertexPosition(index, new Vector3()).applyMatrix4(mesh.matrixWorld)
  )
}

// The eye's texture is projected flat along its gaze, so u and v give its axes whatever the pose.
function eyeFrame(mesh: unknown): Frame {
  const uv = asMesh(mesh).geometry.getAttribute('uv')
  const points = worldVertices(mesh)
  const centre = new Box3().setFromPoints(points).getCenter(new Vector3())
  const x = new Vector3()
  const y = new Vector3()
  for (const [index, point] of points.entries()) {
    const offset = point.clone().sub(centre)
    x.addScaledVector(offset, uv.getX(index) - 1 / 2)
    y.addScaledVector(offset, uv.getY(index) - 1 / 2)
  }
  x.normalize()
  const z = x.clone().cross(y).normalize()
  return {centre, x, y: z.clone().cross(x), z}
}

// Vertex of the skin in the eye's own millimetres, when it can cover the globe from the front.
function cover(point: Readonly<Vector3>, {centre, x, y, z}: Frame): Vector2 | undefined {
  const offset = point.clone().sub(centre).multiplyScalar(perMetre)
  const across = offset.dot(x)
  const up = offset.dot(y)
  const globe = Math.sqrt(Math.max(0, (diameter / 2) ** 2 - across ** 2 - up ** 2))
  const front = offset.dot(z) > Math.max(nearest, globe - behind)
  if (front && Math.abs(across) < window && Math.abs(up) < window) {
    return new Vector2(across, up)
  }
  return undefined
}

function triangles(skin: unknown, frame: Frame): Triangle[] {
  const points = worldVertices(skin).map(point => cover(point, frame))
  const index = asMesh(skin).geometry.getIndex()
  const count = index?.count ?? points.length
  const found: Triangle[] = []
  for (let start = 0; start < count; start += 3) {
    const [a, b, c] = [start, start + 1, start + 2].map(at => points[index?.getX(at) ?? at])
    if (a && b && c) {
      found.push([a, b, c])
    }
  }
  return found
}

// The heights one triangle covers on a column, as (low, high).
function span([a, b, c]: Triangle, column: number): Readonly<Vector2> | undefined {
  const heights: number[] = []
  for (const [start, end] of [
    [a, b],
    [b, c],
    [c, a]
  ] as const) {
    if ((start.x - column) * (end.x - column) <= 0 && start.x !== end.x) {
      heights.push(start.y + ((end.y - start.y) * (column - start.x)) / (end.x - start.x))
    }
  }
  if (heights.length > 0) {
    return new Vector2(Math.min(...heights), Math.max(...heights))
  }
  return undefined
}

// The widest uncovered stretch of a column, as (top, bottom). Both are zero where it is shut.
function gap(skin: readonly Triangle[], column: number): Vector2 {
  const covered = skin.flatMap(triangle => span(triangle, column) ?? [])
  covered.sort((first, second) => first.x - second.x)
  const best = new Vector2()
  let edge = lowest
  for (const {x: low, y: high} of covered) {
    if (Math.min(low, highest) - edge > best.x - best.y) {
      best.set(Math.min(low, highest), edge)
    }
    edge = Math.max(edge, high)
  }
  return best
}

// Nothing when the skin leaves no opening in front of the eye.
function lidMargins(skin: readonly unknown[], frame: Frame): Lids | undefined {
  const near = skin.flatMap(mesh => triangles(mesh, frame))
  const open: number[] = []
  for (let column = -reach; column <= reach; column += step) {
    const {x: top, y: bottom} = gap(near, column)
    if (top - bottom > narrowest) {
      open.push(column)
    }
  }
  const from = open.at(0)
  const to = open.at(-1)
  if (near.length === 0 || from === undefined || to === undefined || to === from) {
    return undefined
  }
  // Sampled just inside the corners, where the column still crosses the opening.
  const inset = (to - from) / perMetre
  const margins = Array.from({length: columns}, (_, index) =>
    gap(near, from + inset + ((to - from - inset * 2) * index) / (columns - 1))
  )
  return {from, to, margins}
}

export {diameter, eyeFrame, isMesh, lidMargins}
export type {Frame, Lids}
