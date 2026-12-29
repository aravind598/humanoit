// The portrait look's longer fitted hair: the same cards, drawn in three steps. Their many layers make
// a lit, blended draw of each one too slow, so (1) the solid parts write depth only, (2) the front
// solid layer is lit, and (3) the soft rest is blended, only where no solid part covers it.
import {
  type BufferAttribute,
  DoubleSide,
  type InterleavedBufferAttribute,
  type Mesh,
  MeshBasicNodeMaterial,
  MeshStandardMaterial,
  type Node
} from 'three/webgpu'
import {
  attribute,
  float,
  materialColor,
  max,
  min,
  normalize,
  normalView,
  positionLocal,
  tangentView,
  texture,
  transformNormalToView,
  vec3,
  vec4
} from 'three/tsl'
import {isMesh} from './eye-lids.ts'
import {along, fittedCards, HairMaterial} from './hair.ts'

// The texture's cover that counts as fully opaque, for dark hair and how much more for pale, and the
// opacity from which a part is solid. Lower values sharpen the strands' edges, which then flicker as the
// view turns, and pale hair shows it most; higher ones blend more layers, which costs time.
const full = 0.85
const paleFull = 0.15
const solid = 0.65
// Below this the soft rest is not drawn at all.
const faint = 0.004
const half = 0.5
// The depth step sits this many depth units back, so that the lit step over the same cards passes it.
const offsetUnits = 4
// How far below the top of the cards, in metres, the head's middle lies.
const headDepth = 0.12
const blend = 0.1
// Streak depth either side of the texture's own colour.
const tone = 0.4
// Pale hair loses up to this share of its highlight and streaks, which would otherwise read as ribbons
// and flicker.
const paleCut = 1
// The vertex colour's brightest channel, in linear light, where paleness starts, and how far it runs.
const dark = 0.05
const paleSpan = 0.4

type Fade = Readonly<Pick<BufferAttribute | InterleavedBufferAttribute, 'count' | 'getX' | 'getY' | 'getZ'>>

// From 0 for dark hair to 1 for pale.
function paleness(colors: Fade): number {
  let sum = 0
  for (let index = 0; index < colors.count; index += 1) {
    sum += Math.max(colors.getX(index), colors.getY(index), colors.getZ(index))
  }
  return Math.min(1, Math.max(0, (sum / colors.count - dark) / paleSpan))
}

// Every card is lit as if it faced out from the head's middle line, so that it hardly matters which of
// two crossing cards is in front.
// ponytail: assumes a head of the standard size, upright in the cards' own frame; measure it from the
// eyes if other heads shade wrongly.
function fromMiddle(node: unknown): Node<'vec3'> {
  if (!isMesh(node)) {
    throw new TypeError('Expected the hair cards')
  }
  node.geometry.computeBoundingBox()
  const {boundingBox} = node.geometry
  if (!boundingBox) {
    throw new TypeError('Expected the box of the hair cards')
  }
  const {min: low, max: high} = boundingBox
  const middle = vec3(
    (low.x + high.x) / 2,
    min(positionLocal.y, float(high.y - headDepth)).sub(
      // Rounded off, or the change from dome to column shows as a band across the hair.
      max(float(blend).sub(positionLocal.y.sub(high.y - headDepth).abs()), 0)
        .pow2()
        .div(4 * blend)
    ),
    (low.z + high.z) / 2
  )
  return transformNormalToView(positionLocal.sub(middle).normalize()).normalize()
}

// Writes the depth of the solid parts and no colour. Transparent only to stay out of the occlusion pass.
function depthStep(): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial()
  material.side = DoubleSide
  material.forceSinglePass = true
  material.transparent = true
  material.colorWrite = false
  material.alphaTest = solid
  material.polygonOffset = true
  material.polygonOffsetUnits = offsetUnits
  return material
}

// The three materials over the same cards. A geometry without tangents gets no highlight, as a
// direction taken from screen derivatives breaks long cards into grey blocks.
function materials(node: unknown): readonly [MeshBasicNodeMaterial, HairMaterial, HairMaterial] | undefined {
  const cards = fittedCards(node)
  if (!isMesh(node) || !cards?.material.map || cards.short) {
    return undefined
  }
  const {material: source} = cards
  const {map} = cards.material
  const fade = attribute<'vec4'>('color', 'vec4')
  const strands = texture(map)
  const pale = paleness(node.geometry.getAttribute('color'))
  const opacity = strands.a
    .div(full + paleFull * pale)
    .min(1)
    .mul(fade.a)
  const calm = 1 - paleCut * pale
  const streaks = strands.r
    .mul(2)
    .sub(1)
    .mul(tone * calm)
    .add(1)
  const colour = fade.rgb.mul(materialColor.rgb).mul(streaks)
  const first = depthStep()
  first.colorNode = vec4(0, 0, 0, opacity)
  // One of the two lit steps: the solid parts, or the soft rest.
  const lit = (core: boolean): HairMaterial => {
    const hair = new HairMaterial()
    // Standard fields only: its own highlight stands in for the anisotropic one.
    Reflect.apply(Reflect.get(MeshStandardMaterial.prototype, 'copy'), hair, [source])
    hair.specularIntensity = 0
    hair.vertexColors = false
    hair.forceSinglePass = true
    hair.depthWrite = false
    hair.plain = true
    hair.normalNode = fromMiddle(node)
    const opaque = opacity.greaterThan(float(solid))
    hair.colorNode = vec4(colour, core ? opaque.select(1, 0) : opaque.select(0, opacity))
    hair.alphaTest = core ? half : faint
    if (node.geometry.hasAttribute('tangent') && calm > 0) {
      hair.streak = strands.r.mul(calm)
      // Turned to run the way the card's v grows, so the tangent's handedness does not matter.
      hair.strand = (): Node<'vec3'> => {
        const axis = normalize(normalView.cross(tangentView))
        return axis.mul(float(axis.dot(along()).sign()))
      }
    }
    return hair
  }
  return [first, lit(true), lit(false)]
}

// Dresses a longer cut's fitted cards. Returns what takes it all off again, or nothing for other meshes.
function dressLongHair(node: unknown): (() => void) | undefined {
  const made = materials(node)
  if (!isMesh(node) || !made) {
    return undefined
  }
  const [depth, lit, soft] = made
  const original = node.material
  // A copy that shares the geometry and pose and hangs from the mesh.
  const layer = (order: number): Mesh => {
    const copy = node.clone(false)
    copy.position.setScalar(0)
    copy.quaternion.identity()
    copy.scale.setScalar(1)
    copy.renderOrder = node.renderOrder + order
    return copy
  }
  // The depth step casts, so that only the solid parts throw a shadow.
  const first = layer(-1)
  Object.assign(first, {material: depth, castShadow: true, receiveShadow: false})
  const second = layer(-half)
  // The hair takes no shadow: between its own thin cards it speckles and flickers.
  Object.assign(second, {material: lit, castShadow: false, receiveShadow: false})
  const {receiveShadow} = node
  node.receiveShadow = false
  node.material = soft
  node.add(first, second)
  return (): void => {
    node.remove(first, second)
    node.material = original
    node.receiveShadow = receiveShadow
    for (const material of made) {
      material.dispose()
    }
  }
}

export {dressLongHair}
