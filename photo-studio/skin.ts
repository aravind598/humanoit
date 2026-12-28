// The portrait look's skin: red light wraps past the shadow edge, a second tighter highlight sits on
// the broad one, pores break it up and the brightest parts roll off.
// ponytail: constants over the whole skin, not curvature maps; export those to vary them.
import {
  BufferAttribute,
  type BufferGeometry,
  type Mesh,
  MeshPhysicalNodeMaterial,
  MeshStandardMaterial,
  Node,
  type Scene
} from 'three/webgpu'
import {
  abs,
  attribute,
  BRDF_GGX as highlight,
  cross,
  dFdx,
  dFdy,
  diffuseColor,
  exp,
  float,
  fwidth,
  length,
  materialNormal,
  materialColor,
  materialRoughness,
  max,
  min,
  mix,
  mx_noise_float,
  normalize,
  normalView,
  normalViewGeometry,
  normalWorldGeometry,
  output,
  PI,
  positionLocal,
  positionView,
  positionViewDirection,
  roughness,
  sign,
  smoothstep,
  vec3,
  vec4
} from 'three/tsl'
import {isMesh} from './eye-lids.ts'
import {eyeName, named, skinName} from './eye.ts'
import {type Areas, skinAreas} from './skin-areas.ts'

// Lips are glossier. The slit between them is matted so that it does not sparkle.
const lipRoughness = 0.46
// How far up a surface must face to lose its highlight: the slit between the lips, and the lower lid's
// margin. Set while the lamps behind cast no shadow, and not rechecked since they do.
const slitFacing = {from: 0.55, to: 0.85}
const marginFacing = {from: 0.2, to: 0.6}
// How much of the skin's own colour the baked lid line is lifted to, per channel.
const lidFloor = {r: 0.34, g: 0.27, b: 0.25}
// Light through the ears: colour passed, bend towards the normal and strength. Dark skin passes less.
const through = {r: 1.5, g: 0.32, b: 0.2, bend: 0.25, strength: 0.07}
// Index of refraction of skin's surface.
const ior = 1.4
// Per colour channel: how much of the relief is smoothed away, and how far light wraps.
const red = {smooth: 0.5, wrap: 0.12}
const green = {smooth: 0.25, wrap: 0.07}
const blue = {smooth: 0.1, wrap: 0.05}
// The second highlight: its weight, reflectance head on and share of the broad one's roughness.
const oil = {weight: 0.12, f0: 0.028, sharpness: 0.7}
// Pores and the creases between them, per metre, and their depths in metres. Plain noise, as cell
// noise for the pores cost about 5 ms a frame on an integrated GPU.
const pores = {scale: 1100, depth: 0.000_027}
const creases = {scale: 520, depth: 0.000_04}
// Linear radiance where the highlight shoulder starts, and how far above it the output can reach.
const knee = 0.45
const headroom = 0.4

type Scalar = Node<'float'>
type Solid = Node<'vec3'>
type LightingModel = ReturnType<MeshPhysicalNodeMaterial['setupLightingModel']>

// The nodes of one lamp's turn in the lighting model. Three leaves them untyped.
interface Light {
  readonly lightDirection: unknown
  readonly lightColor: unknown
  readonly reflectedLight: {readonly directDiffuse: unknown; readonly directSpecular: unknown}
}

function isColour(node: unknown): node is Solid {
  return node instanceof Node && 'addAssign' in node
}

// What one lamp adds on top of the standard lighting of skin. `behind` is what thin parts let through.
function scatter({lightDirection, lightColor, reflectedLight}: Light, behind: unknown): void {
  const {directDiffuse, directSpecular} = reflectedLight
  if (
    !isColour(lightDirection) ||
    !isColour(lightColor) ||
    !isColour(directDiffuse) ||
    !isColour(directSpecular)
  ) {
    throw new TypeError("Expected the lamp's vector nodes")
  }
  const hard = normalView.dot(lightDirection).clamp()
  const soft = ({smooth, wrap}: Readonly<{smooth: number; wrap: number}>): Scalar =>
    normalize(mix(normalView, normalViewGeometry, smooth))
      .dot(lightDirection)
      .add(wrap)
      .div(1 + wrap)
      .clamp()
  const spread = vec3(soft(red), soft(green), soft(blue)).sub(hard)
  directDiffuse.addAssign(lightColor.mul(spread).mul(diffuseColor.rgb).div(PI))
  const lobe = highlight({
    lightDirection,
    f0: vec3(oil.f0),
    f90: float(1),
    roughness: roughness.mul(oil.sharpness)
  })
  if (!isColour(lobe)) {
    throw new TypeError('Expected the highlight node')
  }
  directSpecular.addAssign(lightColor.mul(hard).mul(oil.weight).mul(lobe))
  if (isColour(behind)) {
    const half = normalize(lightDirection.add(normalView.mul(through.bend)))
    const seen = positionViewDirection.dot(half.negate()).clamp()
    directDiffuse.addAssign(lightColor.mul(behind).mul(seen.mul(seen)))
  }
}

// Pores as a small bump on the mapped normal, faded out where they would be smaller than a pixel.
function relief(): Solid {
  const at = positionLocal.mul(pores.scale)
  const texels = length(fwidth(positionLocal)).mul(pores.scale)
  const fade = float(1).sub(texels.sub(0.35).div(0.65).clamp())
  const height = mx_noise_float(at)
    .mul(pores.depth)
    .add(mx_noise_float(positionLocal.mul(creases.scale)).mul(creases.depth))
    .mul(fade)
  const across = dFdx(positionView)
  const down = dFdy(positionView)
  const mapped = vec3(materialNormal)
  const first = cross(down, mapped)
  const second = cross(mapped, across)
  const area = across.dot(first)
  const gradient = first
    .mul(dFdx(height))
    .add(second.mul(dFdy(height)))
    .mul(sign(area))
  const bumped = normalize(mapped.mul(abs(area)).sub(gradient))
  // Seen almost edge-on, map texels tip away from the camera and shade as black specks.
  const facing = smoothstep(0.05, 0.4, normalViewGeometry.dot(positionViewDirection))
  return normalize(mix(normalViewGeometry, bumped, facing))
}

// A soft shoulder instead of clipping: rim lamps on a bare crown otherwise burn to flat white.
function shoulder(): Node<'vec4'> {
  const peak = max(max(output.r, output.g), max(output.b, 0.0001))
  const over = max(peak.sub(knee), 0)
  const held = min(peak, knee).add(
    float(1)
      .sub(exp(over.div(-headroom)))
      .mul(headroom)
  )
  return vec4(output.rgb.mul(held.div(peak)), output.a)
}

class SkinMaterial extends MeshPhysicalNodeMaterial {
  public behind: Solid | undefined

  public override setupLightingModel(): LightingModel {
    const model = super.setupLightingModel()
    const standard = model.direct.bind(model)
    model.direct = (light: Light, ...rest: readonly unknown[]): void => {
      Reflect.apply(standard, undefined, [light, ...rest])
      scatter(light, this.behind)
    }
    return model
  }
}

// Adds the nodes of the areas that were found; the others stay as the plain skin has them.
function dressAreas(material: unknown, {weights, tone, lips}: Areas): void {
  if (!(material instanceof SkinMaterial) || weights.length === 0) {
    return
  }
  const area = attribute<'vec4'>('portraitArea', 'vec4')
  const base = materialColor.rgb
  // A weight of nothing leaves its term as the plain skin has it.
  const floor = vec3(tone.r * lidFloor.r, tone.g * lidFloor.g, tone.b * lidFloor.b)
  material.colorNode = mix(base, max(base, floor), area.y)
  const passed = smoothstep(0.06, 0.25, float(tone.g)).max(0.15).mul(through.strength)
  material.behind = base
    .mul(vec3(through.r, through.g, through.b))
    .mul(area.z)
    .mul(passed)
  const facingUp = ({from, to}: Readonly<{from: number; to: number}>): Scalar =>
    smoothstep(from, to, normalWorldGeometry.y)
  let shine: Scalar = materialRoughness
  let matte: Scalar = facingUp(marginFacing).mul(area.w)
  if (lips) {
    // The border is where the map's colour has gone most of the way from skin towards lip.
    const tint = float(lips.skin)
      .sub(base.g.div(max(base.r, 0.001)))
      .div(lips.skin - lips.lip)
    const mask = smoothstep(0.32, 0.6, tint.clamp()).mul(area.x)
    shine = mix(materialRoughness, float(lipRoughness), mask)
    matte = max(matte, facingUp(slitFacing).mul(area.x))
  }
  material.roughnessNode = mix(shine, float(1), matte)
  material.specularIntensityNode = float(1).sub(matte)
}

function skinMaterial(source: unknown, areas: Areas): SkinMaterial {
  const material = new SkinMaterial()
  // Standard fields only, as Three's own conversion takes them: maps, colour, sides and the rest.
  Reflect.apply(Reflect.get(MeshStandardMaterial.prototype, 'copy'), material, [source])
  material.ior = ior
  material.normalNode = relief()
  material.outputNode = shoulder()
  dressAreas(material, areas)
  return material
}

// Only the editor's own skin: its name on a plain standard material, so other materials keep theirs.
function isSkin(material: unknown): material is MeshStandardMaterial {
  return (
    material instanceof MeshStandardMaterial &&
    material.type === 'MeshStandardMaterial' &&
    material.name === skinName
  )
}

// Gives each skin geometry its area weights. Returns what takes them off again.
function mark(meshes: readonly unknown[], weights: Areas['weights']): () => void {
  const marked: BufferGeometry[] = []
  for (const [slot, node] of meshes.entries()) {
    const weight = weights.at(slot)
    if (isMesh(node) && weight !== undefined) {
      node.geometry.setAttribute('portraitArea', new BufferAttribute(Float32Array.from(weight), 4))
      marked.push(node.geometry)
    }
  }
  return (): void => {
    for (const geometry of marked) {
      // Three frees only the buffers a geometry still has when disposed, and uploads the rest again.
      geometry.dispose()
      geometry.deleteAttribute('portraitArea')
    }
  }
}

// Dresses every skin mesh, or none. Returns what undoes it.
function dressSkin(scene: Readonly<Pick<Scene, 'traverse' | 'updateMatrixWorld'>>): () => void {
  const skin: Mesh[] = []
  const eyes: Mesh[] = []
  scene.updateMatrixWorld()
  scene.traverse((node: unknown) => {
    if (isMesh(node) && isSkin(node.material)) {
      skin.push(node)
    } else if (named(node, eyeName)) {
      eyes.push(node)
    }
  })
  const areas = skinAreas(skin, eyes)
  const made = new Map<MeshStandardMaterial, SkinMaterial>()
  const worn: (readonly [Mesh, MeshStandardMaterial, SkinMaterial])[] = []
  for (const mesh of skin) {
    const original = mesh.material
    if (isSkin(original)) {
      const material = made.get(original) ?? skinMaterial(original, areas)
      made.set(original, material)
      worn.push([mesh, original, material])
    }
  }
  // Nothing changes until every material has built.
  const unmark = mark(skin, areas.weights)
  for (const [mesh, , material] of worn) {
    mesh.material = material
  }
  return (): void => {
    unmark()
    for (const [mesh, original] of worn) {
      mesh.material = original
    }
    for (const material of made.values()) {
      material.dispose()
    }
  }
}

export {dressSkin, type Light}
