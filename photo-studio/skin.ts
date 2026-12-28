// The portrait look's skin: red light wraps past the shadow edge, a second tighter highlight sits on
// the broad one, pores break it up and the brightest parts roll off.
// ponytail: constants over the whole skin, not curvature or area maps; export those to vary them.
import {Mesh, MeshPhysicalNodeMaterial, MeshStandardMaterial, Node, type Scene} from 'three/webgpu'
import {
  abs,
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
  max,
  min,
  mix,
  mx_noise_float,
  normalize,
  normalView,
  normalViewGeometry,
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

// The name the editor's export gives the baked skin.
const skinName = 'Character surface'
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

// What one lamp adds on top of the standard lighting of skin.
function scatter({lightDirection, lightColor, reflectedLight}: Light): void {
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
  public override setupLightingModel(): LightingModel {
    const model = super.setupLightingModel()
    const standard = model.direct.bind(model)
    model.direct = (light: Light, ...rest: readonly unknown[]): void => {
      Reflect.apply(standard, undefined, [light, ...rest])
      scatter(light)
    }
    return model
  }
}

function skinMaterial(source: unknown): SkinMaterial {
  const material = new SkinMaterial()
  // Standard fields only, as Three's own conversion takes them: maps, colour, sides and the rest.
  Reflect.apply(Reflect.get(MeshStandardMaterial.prototype, 'copy'), material, [source])
  material.ior = ior
  material.normalNode = relief()
  material.outputNode = shoulder()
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

// Dresses every skin mesh, or none. Returns what undoes it.
function dressSkin(scene: Readonly<Pick<Scene, 'traverse'>>): () => void {
  const made = new Map<MeshStandardMaterial, SkinMaterial>()
  const worn: (readonly [Mesh, MeshStandardMaterial, SkinMaterial])[] = []
  scene.traverse((node: unknown) => {
    if (node instanceof Mesh && isSkin(node.material)) {
      const original = node.material
      const material = made.get(original) ?? skinMaterial(original)
      made.set(original, material)
      worn.push([node, original, material])
    }
  })
  // Nothing changes until every material has built.
  for (const [mesh, , material] of worn) {
    mesh.material = material
  }
  return (): void => {
    for (const [mesh, original] of worn) {
      mesh.material = original
    }
    for (const material of made.values()) {
      material.dispose()
    }
  }
}

export {dressSkin}
