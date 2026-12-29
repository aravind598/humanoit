// The portrait look's short fitted hair: fuller cards, a highlight along the strands and light through
// them. Longer cuts already cover the skin, and fuller cards showed their hard edges, so long-hair.ts
// draws them their own way.
// ponytail: one set of constants for every style; export them with the cards to vary them.
import {
  Box3,
  MeshPhysicalMaterial,
  MeshPhysicalNodeMaterial,
  MeshStandardMaterial,
  Node,
  Vector3
} from 'three/webgpu'
import {
  attribute,
  dFdx,
  dFdy,
  diffuseColor,
  exp,
  float,
  materialColor,
  max,
  mix,
  normalize,
  normalView,
  positionView,
  positionViewDirection,
  smoothstep,
  sqrt,
  texture,
  uv,
  vec3,
  vec4
} from 'three/tsl'
import {isMesh} from './eye-lids.ts'
import {eyeName, named} from './eye.ts'
import type {Light} from './skin.ts'

// The material of the editor's exported hair cards.
const hairName = 'Fitted cards'
// A short cut's cards are at most this many eye distances in their longest direction. The editor's short
// cuts measure 3.1 to 3.5 and its shortest other cut, the Bob, 4.3.
// ponytail: eyes set unusually close or wide shift this; export the cut's length class to be exact.
const shortest = 3.85
// The cards are exported nearly see-through, so that skin shows between them: the texture's cover is
// multiplied, and the vertex fade keeps only the last part of each end soft.
const cover = 3
const solidFrom = 0.45
// The darkest and lightest strand, from the texture's own streaks.
const tone = {dark: 0.6, light: 1.5}
// Highlights along a hair: their shift towards the tip or root, width and strength. The first is the
// white glint, the second takes the hair's colour, and the third passes through from behind.
const glint = {shift: -0.07, width: 0.16, strength: 0.008}
const sheen = {shift: 0.14, width: 0.28, strength: 0.1}
const passed = {shift: 0.035, width: 0.2, strength: 0.25}
// How far the light wraps past the card's edge.
const wrap = 0.3

type Scalar = Node<'float'>
type Solid = Node<'vec3'>

function isScalar(node: unknown): node is Scalar {
  return node instanceof Node && 'addAssign' in node
}

function isSolid(node: unknown): node is Solid {
  return node instanceof Node && 'addAssign' in node
}

// The view-space direction in which the card's v grows, which is along the strand.
function along(): Solid {
  const at = uv()
  const across = dFdx(at)
  const down = dFdy(at)
  const area = across.x.mul(down.y).sub(across.y.mul(down.x))
  const direction = dFdy(positionView).mul(across.x).sub(dFdx(positionView).mul(down.x))
  // A card seen edge on has no direction, so a tiny one keeps the normalize finite.
  return normalize(direction.mul(area.sign()).add(vec3(1e-9, 0, 0)))
}

// What one lamp adds on top of the standard lighting. `strand` is the direction of the hair and
// `streak` how bright this strand is.
function shine({lightDirection, lightColor, reflectedLight}: Light, strand: unknown, streak: unknown): void {
  const {directSpecular} = reflectedLight
  if (!isSolid(lightDirection) || !isSolid(lightColor) || !isSolid(directSpecular)) {
    throw new TypeError("Expected the lamp's vector nodes")
  }
  if (!isSolid(strand) || !isScalar(streak)) {
    throw new TypeError("Expected the hair's nodes")
  }
  const lean = strand.dot(lightDirection).add(strand.dot(positionViewDirection))
  const lobe = ({shift, width, strength}: Readonly<typeof glint>): Scalar => {
    const off = lean.sub(shift)
    return exp(off.mul(off).div(-2 * width * width)).mul(strength)
  }
  const tint = sqrt(max(diffuseColor.rgb, 0))
  const facing = normalView
    .dot(lightDirection)
    .add(wrap)
    .div(1 + wrap)
    .clamp()
  const behind = lightDirection.dot(positionViewDirection).negate().clamp()
  const reflected = vec3(lobe(glint))
    .add(tint.mul(lobe(sheen)))
    .mul(facing)
  const through = tint.mul(lobe(passed)).mul(behind.pow(3))
  directSpecular.addAssign(lightColor.mul(reflected.add(through)).mul(streak))
}

// One lamp's Lambert light.
function diffuse({lightDirection, lightColor, reflectedLight}: Light): void {
  const {directDiffuse} = reflectedLight
  if (!isSolid(lightDirection) || !isSolid(lightColor) || !isSolid(directDiffuse)) {
    throw new TypeError("Expected the lamp's vector nodes")
  }
  const facing = normalView.dot(lightDirection).clamp()
  directDiffuse.addAssign(lightColor.mul(facing).mul(diffuseColor.rgb.div(Math.PI)))
}

type LightingModel = ReturnType<MeshPhysicalNodeMaterial['setupLightingModel']>

class HairMaterial extends MeshPhysicalNodeMaterial {
  public streak: Scalar | undefined
  // The view-space direction of the hair.
  public strand: () => Solid = along
  // Diffuse light only, at about a fifth less frame time than the standard lighting.
  public plain = false

  public override setupLightingModel(): LightingModel {
    const model = super.setupLightingModel()
    const standard = model.direct.bind(model)
    const strand = this.strand()
    model.direct = (light: Light, ...rest: readonly unknown[]): void => {
      if (this.plain) {
        diffuse(light)
      } else {
        Reflect.apply(standard, undefined, [light, ...rest])
      }
      if (this.streak) {
        shine(light, strand, this.streak)
      }
    }
    return model
  }
}

// The distance between the two eyeballs of the model that holds `node`, which grows with the head.
function eyeSpan(node: unknown): number | undefined {
  if (!isMesh(node)) {
    return undefined
  }
  let root = node.parent
  while (root?.parent) {
    root = root.parent
  }
  root?.updateMatrixWorld()
  const eyes: Vector3[] = []
  root?.traverse((part: unknown) => {
    if (named(part, eyeName)) {
      eyes.push(new Box3().setFromObject(part).getCenter(new Vector3()))
    }
  })
  // The box around two points has their distance as its diagonal.
  return eyes.length === 2 ? new Box3().setFromPoints(eyes).getSize(new Vector3()).length() : undefined
}

// The longest side of the cards' box in their own frame, in world metres. The head's pose does not
// change it.
function reach(node: unknown): number {
  if (!isMesh(node)) {
    return Infinity
  }
  node.geometry.computeBoundingBox()
  const size = node.geometry.boundingBox?.getSize(new Vector3())
  return size ? Math.max(size.x, size.y, size.z) * node.getWorldScale(new Vector3()).y : Infinity
}

// The editor's fitted cards with their fade, on a model whose eyes tell a short cut from a longer one.
function fittedCards(
  node: unknown
): {readonly material: MeshPhysicalMaterial; readonly short: boolean} | undefined {
  if (!isMesh(node)) {
    return undefined
  }
  const {geometry, material} = node
  if (
    !(material instanceof MeshPhysicalMaterial) ||
    material.name !== hairName ||
    !material.map ||
    !geometry.hasAttribute('color') ||
    geometry.getAttribute('color').itemSize !== 4
  ) {
    return undefined
  }
  const eyes = eyeSpan(node)
  return eyes === undefined ? undefined : {material, short: reach(node) < eyes * shortest}
}

// The fitted cards of a short cut. Returns their material, or nothing for other meshes.
function shortCards(node: unknown): MeshPhysicalMaterial | undefined {
  const cards = fittedCards(node)
  return cards?.short === true ? cards.material : undefined
}

// The look's copy of a short cut's cards. Any other mesh gets none.
function fittedHair(node: unknown): HairMaterial | undefined {
  const material = shortCards(node)
  if (!material?.map) {
    return undefined
  }
  const hair = new HairMaterial()
  // Standard fields only: its own highlight stands in for the anisotropic one.
  Reflect.apply(Reflect.get(MeshStandardMaterial.prototype, 'copy'), hair, [material])
  hair.specularIntensity = 0
  // Three would multiply the vertex colour in after `colorNode`, and its opacity with it.
  hair.vertexColors = false
  const fade = attribute<'vec4'>('color', 'vec4')
  const strands = texture(material.map)
  const streak = strands.r
  const opacity = strands.a
    .mul(cover)
    .min(1)
    .mul(smoothstep(0, solidFrom, fade.a))
  hair.colorNode = vec4(
    fade.rgb.mul(materialColor.rgb).mul(mix(float(tone.dark), float(tone.light), streak)),
    opacity
  )
  hair.streak = streak
  return hair
}

export {along, fittedCards, fittedHair, HairMaterial, shortCards}
