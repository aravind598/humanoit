// The portrait look's eyes: an iris seen through the cornea, shade from the lids and the studio
// lamps reflected in the tear film. A compact take on src/portrait/cornea.js; lengths are in mm.
import {
  DirectionalLight,
  HemisphereLight,
  Material,
  type Mesh,
  MeshBasicNodeMaterial,
  MeshStandardMaterial,
  type Node,
  type Scene,
  Texture,
  Vector3
} from 'three/webgpu'
import {
  cameraPosition,
  clamp,
  cross,
  dot,
  exp,
  float,
  int,
  length,
  max,
  min,
  mix,
  normalize,
  normalWorld,
  positionWorld,
  reflect,
  refract,
  smoothstep,
  sqrt,
  texture,
  uniform,
  uniformArray,
  uv,
  vec2,
  vec3,
  vec4
} from 'three/tsl'
import {diameter, eyeFrame, type Frame, isMesh, lidMargins, type Lids} from './eye-lids.ts'

// The names the editor's export gives the eyeballs and the skin around them.
const eyeName = 'Cornea and iris'
const skinName = 'Character surface'
// The editor's default iris, from src/portrait/iris.js: radius, offset towards the nose and drop.
const irisRadius = 6.04
const irisInset = 0.37
const irisDrop = 1.18
// Depth of the chamber under the cornea.
const chamber = 2.75
const bend = 1 / 1.336

type Scalar = Node<'float'>
type Flat = Node<'vec2'>
type Solid = Node<'vec3'>

// One studio lamp: linear radiance, and the two points that give its direction. They are the live
// vectors of the scene's lamp, so the reflection moves with it.
interface Lamp {
  readonly radiance: Readonly<Vector3>
  readonly position: Readonly<Vector3>
  readonly target: Readonly<Vector3>
}

interface Look {
  readonly frame: Frame
  readonly lids: Lids
  // 1 for the character's left eye, -1 for the right.
  readonly side: number
  readonly lamps: readonly Lamp[]
  readonly ambient: {readonly sky: Readonly<Vector3>; readonly ground: Readonly<Vector3>}
  // The exported material's colour, and its iris map.
  readonly tint: Readonly<Vector3>
  readonly map: unknown
}

function towards({position, target}: Lamp): Solid {
  return normalize(vec3(uniform(position)).sub(vec3(uniform(target))))
}

// The shader of one eye, one method per layer.
class EyeShader {
  readonly #look: Look
  // Towards the camera, and the eye's own axes.
  readonly #view: Solid
  readonly #x: Solid
  readonly #y: Solid
  readonly #z: Solid
  // From the iris centre in mm, how much of it lies under the cornea, and the cornea's normal.
  readonly #flat: Flat
  readonly #corneal: Scalar
  readonly #dome: Solid
  // Distance in mm under the upper lid and over the lower one.
  readonly #above: Scalar
  readonly #below: Scalar
  // 0 at the corners of the opening, 1 between them.
  readonly #between: Scalar
  readonly #wet: Solid
  readonly #mirror: Solid

  public constructor(look: Look) {
    const {frame, lids, side} = look
    this.#look = look
    this.#view = normalize(cameraPosition.sub(positionWorld))
    this.#x = vec3(uniform(frame.x))
    this.#y = vec3(uniform(frame.y))
    this.#z = vec3(uniform(frame.z))
    this.#flat = uv()
      .sub(0.5)
      .mul(diameter)
      .sub(vec2(-irisInset * side, -irisDrop))
    this.#corneal = smoothstep(0.78, 1.12, length(this.#flat).div(irisRadius)).oneMinus()
    const cap = this.#flat.div(irisRadius * 1.39)
    const rise = sqrt(max(0.01, float(1).sub(dot(cap, cap))))
    this.#dome = normalize(this.#x.mul(cap.x).add(this.#y.mul(cap.y)).add(this.#z.mul(rise)))

    const offset = positionWorld.sub(uniform(frame.centre)).mul(1000)
    // Columns run from the nose outwards, and the margins from x = `from` to `to`.
    const [nose, temple] = side > 0 ? [lids.from, lids.to] : [lids.to, lids.from]
    const across = clamp(
      dot(offset, this.#x)
        .sub(nose)
        .div(temple - nose),
      0,
      0.999
    )
    const slot = clamp(
      dot(offset, this.#x)
        .sub(lids.from)
        .div(lids.to - lids.from),
      0,
      0.999
    ).mul(lids.margins.length - 1)
    const list = uniformArray<'vec2'>([...lids.margins], 'vec2')
    const margin = mix(vec2(list.element(int(slot))), vec2(list.element(int(slot).add(1))), slot.fract())
    const height = dot(offset, this.#y)
    this.#above = margin.x.sub(height)
    this.#below = height.sub(margin.y)
    this.#between = smoothstep(0.02, 0.31, across).mul(smoothstep(0.76, 1, across).oneMinus())
    this.#wet = normalize(mix(normalize(normalWorld), this.#dome, this.#corneal))
    this.#mirror = reflect(this.#view.negate(), this.#wet)
  }

  public colour(): Node<'vec4'> {
    const light = this.#light()
    // The last term is the wet line's share of the diffuse light.
    const line = this.#below.sub(0.25).div(0.12)
    const meniscus = light.mul(exp(line.mul(line).negate()).mul(this.#between)).mul(0.08)
    return vec4(this.#pigment().mul(light).add(this.#gloss()).add(meniscus), 1)
  }

  // How far the iris appears to move under the cornea, compared with a head-on view.
  #parallax(): Flat {
    const flat = this.#flat
    const depth = max(0, float(1).sub(dot(flat, flat).div(irisRadius * irisRadius))).mul(chamber)
    const seen = refract(this.#view.negate(), this.#dome, float(bend))
    const ahead = refract(this.#z.negate(), this.#dome, float(bend))
    return vec2(dot(seen, this.#x), dot(seen, this.#y))
      .div(max(0.32, dot(seen, this.#z).negate()))
      .sub(vec2(dot(ahead, this.#x), dot(ahead, this.#y)).div(max(0.32, dot(ahead, this.#z).negate())))
      .mul(depth)
  }

  // The iris and sclera colour, darkened under the lids and reddened into the corners.
  #pigment(): Solid {
    const {map, tint} = this.#look
    const seen = uv().add(this.#parallax().div(diameter))
    const tissue = vec3(uniform(tint)).mul(map instanceof Texture ? vec3(texture(map, seen)) : 1)
    const grey = vec3(dot(tissue, vec3(0.28, 0.59, 0.13)))
    const contact = mix(0.2, 1, smoothstep(-0.6, 4.8, this.#above))
      .mul(mix(0.35, 1, smoothstep(-0.13, 1.87, this.#below)))
      .mul(mix(0.47, 1, this.#between))
    return mix(tissue, grey, this.#corneal.mul(0.14))
      .mul(contact)
      .mul(mix(vec3(1.23, 0.77, 0.74), vec3(1), this.#between))
  }

  // The sky/ground ambient and the lamps, as Three's own diffuse light.
  #light(): Solid {
    const {lamps, ambient} = this.#look
    // The iris is slightly concave, unlike the cornea over it.
    const slope = this.#flat.mul(-0.049)
    const hollow = normalize(this.#x.mul(slope.x).add(this.#y.mul(slope.y)).add(this.#z))
    const normal = normalize(mix(normalize(normalWorld), hollow, this.#corneal))
    let total: Solid = mix(
      vec3(uniform(ambient.ground)),
      vec3(uniform(ambient.sky)),
      normal.y.mul(0.5).add(0.5)
    )
    for (const lamp of lamps) {
      total = total.add(vec3(uniform(lamp.radiance)).mul(max(0, dot(normal, towards(lamp)))))
    }
    return total.div(Math.PI)
  }

  // A softbox seen in the mirror direction for every lamp, placed where that lamp really is.
  #catchlights(): Solid {
    let total: Solid = vec3(0)
    for (const lamp of this.#look.lamps) {
      const axis = towards(lamp)
      const right = normalize(cross(vec3(0, 1, 0), axis))
      const panel = vec2(dot(this.#mirror, right), dot(this.#mirror, cross(axis, right)))
      const distance = length(max(panel.abs().sub(vec2(0.092, 0.053)), vec2(0))).sub(0.051)
      const box = smoothstep(-0.008, 0.019, distance).oneMinus()
      const skirt = exp(dot(panel, panel).mul(-11))
      const facing = smoothstep(0.5, 0.95, dot(this.#mirror, axis))
      const shine = facing.mul(box.mul(25).add(skirt.mul(1.9)))
      total = total.add(vec3(uniform(lamp.radiance)).mul(shine))
    }
    return total
  }

  // What the tear film reflects: the lamps and a cool sky, hidden under the lids.
  #gloss(): Solid {
    const facing = clamp(dot(this.#wet, this.#view), 0, 1)
    const fresnel = facing.oneMinus().pow(5).mul(0.978).add(0.022)
    const sky = vec3(0.68, 0.97, 1.38)
      .mul(smoothstep(-0.18, 0.55, this.#mirror.y))
      .mul(this.#corneal.mul(0.69).add(0.31))
    const shown = smoothstep(-0.27, 0.66, this.#above).mul(smoothstep(-0.19, 0.67, this.#below))
    return this.#catchlights()
      .add(sky)
      .mul(min(0.22, fresnel))
      .mul(shown)
      .mul(mix(0.18, 1, this.#corneal))
  }
}

function named(node: unknown, name: string): node is Mesh {
  return isMesh(node) && node.material instanceof Material && node.material.name === name
}

function linear(colour: Readonly<{r: number; g: number; b: number}>, power = 1): Vector3 {
  return new Vector3(colour.r, colour.g, colour.b).multiplyScalar(power)
}

// Puts the eye material on one eyeball with lids around it. Returns what puts the original back.
function dressEye(
  node: unknown,
  shared: Omit<Look, 'frame' | 'lids' | 'side' | 'tint' | 'map'>,
  skin: readonly unknown[],
  middle: Readonly<Vector3>
): (() => void) | undefined {
  if (!isMesh(node) || !(node.material instanceof MeshStandardMaterial)) {
    return undefined
  }
  const original = node.material
  const frame = eyeFrame(node)
  const lids = lidMargins(skin, frame)
  if (!lids) {
    return undefined
  }
  const side = Math.sign(frame.centre.clone().sub(middle).dot(frame.x)) || 1
  const {color, map, name} = original
  const material = new MeshBasicNodeMaterial()
  material.name = name
  material.colorNode = new EyeShader({...shared, frame, lids, side, tint: linear(color), map}).colour()
  node.material = material
  return (): void => {
    node.material = original
    material.dispose()
  }
}

// Puts the eye material on every eyeball that has lids around it, lit by the lamps now in the scene,
// and leaves all else alone. Returns what puts the originals back.
function dressEyes(scene: Readonly<Pick<Scene, 'traverse' | 'updateMatrixWorld'>>): () => void {
  const skin: Mesh[] = []
  const eyes: unknown[] = []
  const lamps: Lamp[] = []
  let ambient: Look['ambient'] = {sky: new Vector3(), ground: new Vector3()}
  scene.updateMatrixWorld()
  scene.traverse((node: unknown) => {
    if (node instanceof DirectionalLight) {
      const {color, intensity, position, target} = node
      lamps.push({radiance: linear(color, intensity), position, target: target.position})
    } else if (node instanceof HemisphereLight) {
      const {color, groundColor, intensity} = node
      ambient = {sky: linear(color, intensity), ground: linear(groundColor, intensity)}
    } else if (named(node, eyeName)) {
      eyes.push(node)
    } else if (named(node, skinName)) {
      skin.push(node)
    }
  })
  const middle = new Vector3()
  for (const eye of eyes) {
    middle.addScaledVector(eyeFrame(eye).centre, 1 / eyes.length)
  }
  const undo = eyes.map(eye => dressEye(eye, {lamps, ambient}, skin, middle))
  return (): void => {
    for (const restore of undo) {
      restore?.()
    }
  }
}

export {dressEyes}
