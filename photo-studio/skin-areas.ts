// Finds the lips, lid lines and ears of an exported face from its meshes and colour map.
// Lengths are metres or, scaled to the face, gaps between the eye centres. Unsure means no weight.
import {Color, MeshStandardMaterial, SkinnedMesh, Vector2, Vector3} from 'three/webgpu'
import {asMesh, eyeFrame, type Frame, lidMargins, type Lids} from './eye-lids.ts'

// Distances between eye centres a face can plausibly have.
const apart = {closest: 0.045, widest: 0.085}
// The mouth window, in eye gaps: centre below the eyes, half width and half height.
const mouth = {drop: 1.15, across: 0.5, up: 0.3}
// Least green-to-red step from skin to lip, samples needed and how far off centre the lips may be.
const contrast = 0.05
const samples = 40
const offCentre = 0.12
// The box each ear lies in, in eye gaps from between the eyes: out, down, up and back.
const ear = {inner: 0.85, outer: 2, low: -0.9, high: 0.55, near: -0.4, far: -2.2}
// Metres through: searched, fully thin and not thin at all. Thin points an ear must have.
const flap = {searched: 0.012, thin: 0.003, thick: 0.009, points: 30}
// Across the lower lid's margin in mm: fully marked, gone, how far past the corners and in front of
// the globe's centre.
const under = {full: 0.8, gone: 2, past: 3, front: 2}
// Lip window, upper lid line, thinness and lower lid margin.
const channels = 4
// Lid openings in mm that look like an open eye.
const opening = {short: 18, long: 36, shut: 3, wide: 18}

interface Point {
  readonly slot: number
  readonly index: number
  // World position, and the same in the face's own axes, in eye gaps from between the eyes.
  readonly world: Readonly<Vector3>
  readonly local: Readonly<Vector3>
}

// World directions towards one ear, up and out of the face.
type Face = Pick<Frame, 'x' | 'y' | 'z'> & {readonly gap: number; readonly middle: Frame['centre']}

interface Areas {
  // Per skin mesh, four per vertex: lip window, upper lid line, thinness and lower lid margin. Empty
  // when none is found.
  readonly weights: readonly ArrayLike<number>[]
  // Linear colour of the skin around the mouth, or the material's own without a readable map.
  readonly tone: Readonly<Color>
  // Green over red of skin and of lip, when the map tells them apart.
  readonly lips: {readonly skin: number; readonly lip: number} | undefined
}

type Pixels = Readonly<Pick<ImageData, 'width' | 'height'>> & {readonly data: ArrayLike<number>}

function smooth(from: number, to: number, value: number): number {
  const step = Math.min(1, Math.max(0, (value - from) / (to - from)))
  return step * step * (3 - 2 * step)
}

// The face's own axes, from two eyes a plausible distance apart.
function faceFrame(eyes: readonly Frame[]): Face | undefined {
  const [first, second] = [eyes.at(0), eyes.at(1)]
  if (!first || !second || eyes.length !== 2) {
    return undefined
  }
  const x = second.centre.clone().sub(first.centre)
  const gap = x.length()
  if (gap < apart.closest || gap > apart.widest) {
    return undefined
  }
  const gaze = first.z.clone().add(second.z).normalize()
  const y = gaze.clone().cross(x).normalize()
  if (y.y < 0) {
    x.negate()
    y.negate()
  }
  x.normalize()
  const middle = first.centre.clone().add(second.centre).multiplyScalar(0.5)
  return {gap, middle, x, y, z: x.clone().cross(y)}
}

function pointsOf(node: unknown, slot: number, {gap, middle, x, y, z}: Face): Point[] {
  const mesh = asMesh(node)
  const {count} = mesh.geometry.getAttribute('position')
  return Array.from({length: count}, (_, index) => {
    const world = mesh.getVertexPosition(index, new Vector3()).applyMatrix4(mesh.matrixWorld)
    const offset = world.clone().sub(middle)
    const local = new Vector3(offset.dot(x), offset.dot(y), offset.dot(z)).divideScalar(gap)
    return {slot, index, world, local}
  })
}

function read(image: unknown): Pixels | undefined {
  if ('ImageBitmap' in globalThis && image instanceof globalThis.ImageBitmap) {
    const {width, height} = image
    const canvas = new globalThis.OffscreenCanvas(width, height).getContext('2d', {willReadFrequently: true})
    canvas?.drawImage(image, 0, 0)
    return canvas?.getImageData(0, 0, width, height)
  }
  if (typeof image !== 'object' || image === null) {
    return undefined
  }
  const [data, width, height] = ['data', 'width', 'height'].map((key): unknown => Reflect.get(image, key))
  const bytes = data instanceof Uint8Array || data instanceof Uint8ClampedArray
  return bytes && typeof width === 'number' && typeof height === 'number' ? {data, width, height} : undefined
}

// The map's colour at one vertex, tinted by the material, in linear light.
function colourAt(node: unknown, index: number, pixels: Pixels, tint: Readonly<Color>): Color {
  const uv = asMesh(node).geometry.getAttribute('uv')
  const texel = (value: number, size: number): number =>
    Math.min(size - 1, Math.floor((value - Math.floor(value)) * size))
  const at = 4 * (texel(uv.getX(index), pixels.width) + pixels.width * texel(uv.getY(index), pixels.height))
  const channel = (offset: number): number => (pixels.data[at + offset] ?? 0) / 255
  return new Color(channel(0), channel(1), channel(2)).convertSRGBToLinear().multiply(tint)
}

function greenness({r, g}: Readonly<Color>): number {
  return g / Math.max(r, 0.001)
}

function mean(colours: readonly Readonly<Color>[], from: number, to: number): Color {
  const part = colours.slice(Math.floor(from * colours.length), Math.ceil(to * colours.length))
  const total = part.reduce((sum, colour) => sum.add(colour), new Color(0, 0, 0))
  return total.multiplyScalar(1 / Math.max(1, part.length))
}

// Lip and skin colour around the mouth. Lips must stand out and sit in the middle of the face.
function lipTones(points: readonly Point[], skin: readonly unknown[]): Pick<Areas, 'tone' | 'lips'> {
  const {material} = asMesh(skin[0])
  if (!(material instanceof MeshStandardMaterial)) {
    return {tone: new Color(), lips: undefined}
  }
  const {color, map} = material
  const pixels = map?.channel === 0 ? read(map.image) : undefined
  const near = points.filter(
    ({local}) =>
      Math.abs(local.x) < mouth.across && Math.abs(local.y + mouth.drop) < mouth.up && local.z > -0.1
  )
  if (!pixels || near.length < samples) {
    return {tone: color.clone(), lips: undefined}
  }
  const found: {readonly point: Point; readonly colour: Readonly<Color>}[] = []
  for (const point of near) {
    found.push({point, colour: colourAt(skin[point.slot], point.index, pixels, color)})
  }
  const sorted = Array.from(found, ({colour}) => colour)
  sorted.sort((one: Readonly<Color>, two: Readonly<Color>) => greenness(one) - greenness(two))
  const tone = mean(sorted, 0.55, 0.9)
  const bare = greenness(tone)
  const lip = greenness(mean(sorted, 0.12, 0.3))
  const red = found.filter(({colour}) => (bare - greenness(colour)) / (bare - lip) > 0.6)
  const centre = red.reduce((sum, {point}) => sum + point.local.x, 0) / red.length
  if (bare - lip < contrast || red.length < samples / 2 || Math.abs(centre) > offCentre) {
    return {tone, lips: undefined}
  }
  return {tone, lips: {skin: bare, lip}}
}

function lipWeight({local}: Point): number {
  const reach = Math.hypot(local.x / mouth.across, (local.y + mouth.drop) / mouth.up)
  return (1 - smooth(0.75, 1, reach)) * smooth(-0.3, -0.1, local.z)
}

function openEye({from, to, margins}: Lids): boolean {
  const height = Math.max(...margins.map(({x, y}) => x - y))
  return (
    to - from > opening.short && to - from < opening.long && height > opening.shut && height < opening.wide
  )
}

// The lid margins at one place along the opening, as (top, bottom) in mm. Past the ends it holds.
function marginAt({from, to, margins}: Lids, across: number): Vector2 {
  const slot = Math.min(1, Math.max(0, (across - from) / (to - from))) * (margins.length - 1)
  const low = margins[Math.floor(slot)] ?? new Vector2()
  return new Vector2().lerpVectors(low, margins[Math.ceil(slot)] ?? low, slot % 1)
}

// A band about 2 mm to each side of the lower lid's margin, a little past the corners.
function underWeight({world}: Point, {centre, x, y, z}: Frame, lids: Lids): number {
  const offset = world.clone().sub(centre).multiplyScalar(1000)
  const across = offset.dot(x)
  if (across < lids.from - under.past || across > lids.to + under.past || offset.dot(z) < under.front) {
    return 0
  }
  return 1 - smooth(under.full, under.gone, Math.abs(offset.dot(y) - marginAt(lids, across).y))
}

// A band along the upper lid's margin: 1 on the edge, gone about 3 mm above it.
function lidWeight({world}: Point, {centre, x, y, z}: Frame, lids: Lids): number {
  const offset = world.clone().sub(centre).multiplyScalar(1000)
  const across = offset.dot(x)
  if (across < lids.from || across > lids.to || offset.dot(z) < 4) {
    return 0
  }
  const above = offset.dot(y) - marginAt(lids, across).x
  return smooth(-1.5, -0.3, above) * (1 - smooth(1, 3, above))
}

// World normal of one vertex, turned by its bones.
function normalAt(node: unknown, {index, world}: Point): Vector3 {
  const mesh = asMesh(node)
  const normal = new Vector3().fromBufferAttribute(mesh.geometry.getAttribute('normal'), index)
  const position = mesh.geometry.getAttribute('position')
  if (!(mesh instanceof SkinnedMesh)) {
    return normal.transformDirection(mesh.matrixWorld)
  }
  const stepped = new Vector3().fromBufferAttribute(position, index)
  mesh.applyBoneTransform(index, stepped.addScaledVector(normal, 0.001))
  return stepped.applyMatrix4(mesh.matrixWorld).sub(world).normalize()
}

// How thin the ear is at each point: the nearest skin behind it that faces the other way.
// ponytail: every pair, a few thousand points an ear; bucket them if a denser export stalls the tick.
function thinness(points: readonly Point[], skin: readonly unknown[]): (readonly [Point, number])[] {
  const sides: {readonly point: Point; readonly normal: Readonly<Vector3>}[] = []
  for (const point of points) {
    sides.push({point, normal: normalAt(skin[point.slot], point)})
  }
  const gap = new Vector3()
  const thin: (readonly [Point, number])[] = []
  for (const {point, normal} of sides) {
    let nearest = flap.searched ** 2
    for (const other of sides) {
      const distance = point.world.distanceToSquared(other.point.world)
      if (
        distance < nearest &&
        normal.dot(other.normal) < -0.2 &&
        gap.subVectors(other.point.world, point.world).dot(normal) < 0
      ) {
        nearest = distance
      }
    }
    const weight = 1 - smooth(flap.thin, flap.thick, Math.sqrt(nearest))
    if (weight > 0) {
      thin.push([point, weight])
    }
  }
  return thin
}

function earsOf(points: readonly Point[], skin: readonly unknown[]): (readonly [Point, number])[] {
  return [1, -1].flatMap(side => {
    const inside = points.filter(({local}) => {
      const out = local.x * side
      return (
        out > ear.inner &&
        out < ear.outer &&
        local.y > ear.low &&
        local.y < ear.high &&
        local.z < ear.near &&
        local.z > ear.far
      )
    })
    const thin = thinness(inside, skin)
    return thin.filter(([, weight]) => weight > 0.5).length >= flap.points ? thin : []
  })
}

// Measures the skin around two eyeballs. World matrices must be current.
function skinAreas(skin: readonly unknown[], eyes: readonly unknown[]): Areas {
  const frames = eyes.map(eye => eyeFrame(eye))
  const face = faceFrame(frames)
  const none = {weights: [], tone: new Color(), lips: undefined}
  if (!face || skin.length === 0) {
    return none
  }
  const points = skin.flatMap((mesh, slot) => pointsOf(mesh, slot, face))
  const {tone, lips} = lipTones(points, skin)
  const margins: {readonly frame: Frame; readonly lids: Lids}[] = []
  for (const frame of frames) {
    const lids = lidMargins(skin, frame)
    if (lids && openEye(lids)) {
      margins.push({frame, lids})
    }
  }
  const thin = earsOf(points, skin)
  const weights = skin.map(
    mesh => new Float32Array(asMesh(mesh).geometry.getAttribute('position').count * channels)
  )
  for (const point of points) {
    let lid = 0
    let lower = 0
    for (const {frame, lids} of margins) {
      lid = Math.max(lid, lidWeight(point, frame, lids))
      lower = Math.max(lower, underWeight(point, frame, lids))
    }
    weights[point.slot]?.set([lips ? lipWeight(point) : 0, lid, 0, lower], point.index * channels)
  }
  for (const [{slot, index}, weight] of thin) {
    weights[slot]?.set([weight], index * channels + 2)
  }
  const found = lips !== undefined || margins.length + thin.length > 0
  return found ? {weights, tone, lips} : {...none, tone}
}

export {skinAreas}
export type {Areas}
