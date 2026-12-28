// The portrait look's short fitted hair: fuller cards, a highlight along the strands and light through
// them. Longer cuts already cover the skin, and fuller cards showed their hard edges, so they are left.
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
import type {Light} from './skin.ts'

// The material of the editor's exported hair cards.
const hairName = 'Fitted cards'
// Cards spanning less than this from top to bottom, in metres, are a short cut.
const shortest = 0.3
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

type LightingModel = ReturnType<MeshPhysicalNodeMaterial['setupLightingModel']>

class HairMaterial extends MeshPhysicalNodeMaterial {
  public streak: Scalar | undefined

  public override setupLightingModel(): LightingModel {
    const model = super.setupLightingModel()
    const standard = model.direct.bind(model)
    const strand = along()
    model.direct = (light: Light, ...rest: readonly unknown[]): void => {
      Reflect.apply(standard, undefined, [light, ...rest])
      if (this.streak) {
        shine(light, strand, this.streak)
      }
    }
    return model
  }
}

// The fitted cards of a short cut, with their fade. Returns their material, or nothing for other meshes.
function shortCards(node: unknown): MeshPhysicalMaterial | undefined {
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
  const height = new Box3().setFromObject(node).getSize(new Vector3()).y
  return height < shortest ? material : undefined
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

export {fittedHair, shortCards}
