// The portrait look's soft lamp shadows and ambient occlusion.
import {
  DirectionalLight,
  Mesh,
  Node,
  PassNode,
  PerspectiveCamera,
  Texture,
  type Vector3,
  WebGPURenderer
} from 'three/webgpu'
import {
  builtinAOContext,
  float,
  Fn as shader,
  int,
  interleavedGradientNoise,
  mrt,
  normalView,
  pass,
  reference,
  renderGroup,
  screenCoordinate,
  screenUV,
  texture,
  vogelDiskSample
} from 'three/tsl'
import {ao} from 'three/addons/tsl/display/GTAONode.js'
import {HairMaterial, shortCards} from './hair.ts'
import {isScene} from './lighting.ts'

// Shadow map side in texels.
const mapSize = 1024
// Penumbra radius in metres. A radius in texels, Three's own setting, turns hard as the framing tightens.
const softness = 0.004
// Filter taps. Three's five leave a grainy edge at this radius. A hair material may ask for fewer.
const taps = 16
const bias = -0.0002
// Metres, which keeps curved skin from shadowing itself.
const normalBias = 0.0015
// The shadowed area reaches past the framed half-height, for blockers just outside the picture.
const margin = 1.2
const farthest = 10
// The least shadowed half-width of a lamp, in metres. In a close view the head and long hair reach
// outside a tighter map, which leaves a straight edge across the nose or brow.
const narrowest = 0.2
// Framing changes under this many metres are rounding noise from orbiting and keep the maps.
const unmoved = 1e-6
// Occlusion radius and thickness in metres: nostrils, lips, eyelids and contacts.
const radius = 0.05
const thickness = 0.02
const strength = 1.3
// The least ambient light that occlusion leaves.
const floor = 0.35

function isMesh(node: unknown): node is Mesh {
  return node instanceof Mesh
}

type Scalar = Node<'float'>
type Solid = Node<'vec3'>

function isScalar(node: unknown): node is Scalar {
  return node instanceof Node && 'addAssign' in node
}

function isSolid(node: unknown): node is Solid {
  return node instanceof Node && 'addAssign' in node
}

// The reads for the material that `builder` is building.
function reads(builder: unknown): number {
  const material =
    typeof builder === 'object' && builder !== null && 'material' in builder && builder.material
  return (material instanceof HairMaterial ? material.shadowReads : undefined) ?? taps
}

// A rotated Vogel disk of `spread` radius, in shadow map widths.
function softFilter(spread: unknown): unknown {
  type Lookup = Readonly<{depthTexture: unknown; shadowCoord: unknown}>
  return shader(({depthTexture, shadowCoord}: Lookup, builder: unknown) => {
    if (!(depthTexture instanceof Texture) || !isSolid(shadowCoord) || !isScalar(spread)) {
      throw new TypeError("Expected the shadow lookup's texture and nodes")
    }
    const turn = interleavedGradientNoise(screenCoordinate.xy).mul(Math.PI * 2)
    let lit: Scalar = float(0)
    const count = reads(builder)
    for (let index = 0; index < count; index += 1) {
      const at = shadowCoord.xy.add(vogelDiskSample(int(index), int(count), turn).mul(spread))
      lit = lit.add(texture(depthTexture, at).compare(shadowCoord.z).r)
    }
    return lit.div(count)
  })
}

// Every opaque mesh casts and receives, as do a short cut's hair cards. Other blended cards only receive:
// their shadow would be a solid slab.
function castShadows(scene: unknown): () => void {
  const undo: (() => void)[] = []
  if (isScene(scene)) {
    scene.traverse((node: unknown) => {
      if (!isMesh(node)) {
        return
      }
      const {castShadow, receiveShadow} = node
      node.castShadow =
        shortCards(node) !== undefined ||
        ![node.material].flat().some((material: Readonly<{transparent: boolean}>) => material.transparent)
      node.receiveShadow = true
      undo.push(() => {
        Object.assign(node, {castShadow, receiveShadow})
        // Three keeps what it built for the look's passes until the material is disposed, which would
        // add GPU buffers on every tick. The classic material is built again on its next draw.
        for (const material of [node.material].flat()) {
          material.dispose()
        }
      })
    })
  }
  return (): void => {
    for (const restore of undo) {
      restore()
    }
  }
}

// Darkens only the ambient light of `beauty`, from a separate unsmoothed depth and normal pass.
function occlude(beauty: unknown, scene: unknown, camera: unknown): () => void {
  if (!(beauty instanceof PassNode) || !isScene(scene) || !(camera instanceof PerspectiveCamera)) {
    throw new TypeError('Expected the portrait pass, scene and camera')
  }
  const prepass = pass(scene, camera)
  prepass.transparent = false
  prepass.setMRT(mrt({output: normalView}))
  const depth = prepass.getTextureNode('depth')
  const normal = prepass.getTextureNode()
  const occlusion = ao(depth, normal, camera)
  // Half size saves up to 2 ms a frame. The occlusion is soft, so the picture holds.
  occlusion.resolutionScale = 0.5
  occlusion.radius.value = radius
  occlusion.thickness.value = thickness
  occlusion.scale.value = strength
  const open = occlusion.getTextureNode().sample(screenUV).r.max(floor)
  Object.assign(beauty, {contextNode: builtinAOContext(open)})
  return (): void => {
    for (const node of [occlusion, prepass]) {
      node.dispose()
    }
  }
}

interface Placing {
  readonly offset: Readonly<Vector3>
  readonly target: Readonly<Vector3>
  // Half the width of the shadowed square, in metres.
  readonly side: number
}

// Gives a lamp the soft shadow. Returns its first position and what moves it with its target,
// keeping its direction, and redraws its map. Nothing else redraws it: the snapshot stands still
// while the look is on, and a change to what casts goes through the box, which builds the shading again.
function softShadow(lamp: unknown): {readonly from: Vector3; readonly place: (placing: Placing) => void} {
  if (!(lamp instanceof DirectionalLight)) {
    throw new TypeError('Expected a portrait lamp')
  }
  lamp.castShadow = true
  // In map widths. Three refreshes it from the shadow's radius, in texels, which `place` sets.
  const spread = reference('radius', 'float', lamp.shadow).setGroup(renderGroup).div(mapSize)
  Object.assign(lamp.shadow, {filterNode: softFilter(spread), bias, normalBias, autoUpdate: false})
  lamp.shadow.mapSize.set(mapSize, mapSize)
  return {
    from: lamp.position.clone(),
    place: ({offset, target, side}): void => {
      lamp.position.copy(target).add(offset)
      lamp.target.position.copy(target)
      lamp.target.updateMatrixWorld()
      lamp.shadow.radius = (softness * mapSize) / (side * 2)
      const view = lamp.shadow.camera
      Object.assign(view, {left: -side, right: side, bottom: -side, top: side, far: farthest})
      view.updateProjectionMatrix()
      lamp.shadow.needsUpdate = true
    }
  }
}

interface Parts {
  readonly renderer: unknown
  readonly scene: unknown
  readonly camera: unknown
  // Gets the occlusion.
  readonly beauty: unknown
  // These cast the shadows. Disposing a lamp frees its shadow map.
  readonly key: unknown
  // Lamps behind the subject, which would otherwise shine through the head. Their positions are
  // their offsets from the lit target.
  readonly rear: readonly unknown[]
}

interface Shade {
  // Moves the lamps with their target, keeping their directions, and fits the shadow maps to `reach`
  // metres around the target. The maps are redrawn only when the arguments change.
  readonly aim: (offset: Readonly<Vector3>, target: Readonly<Vector3>, reach: number) => void
  readonly release: () => void
}

function shade({renderer, scene, camera, beauty, key, rear}: Parts): Shade {
  if (!(renderer instanceof WebGPURenderer)) {
    throw new TypeError('Expected the preview renderer')
  }
  // Before the occlusion, so that a wrong lamp leaves nothing to release.
  const front = softShadow(key)
  const behind = rear.map((lamp: unknown) => softShadow(lamp))
  const {shadowMap} = renderer
  const {enabled} = shadowMap
  const release = occlude(beauty, scene, camera)
  const restore = castShadows(scene)
  shadowMap.enabled = true
  let drawn: readonly number[] = []
  return {
    aim: (offset, target, reach): void => {
      const next = [...offset, ...target, reach]
      if (next.every((value, at) => Math.abs(value - (drawn[at] ?? Infinity)) < unmoved)) {
        return
      }
      drawn = next
      const side = reach * margin
      front.place({offset, target, side: Math.max(side, narrowest)})
      for (const {from, place} of behind) {
        place({offset: from, target, side: Math.max(side, narrowest)})
      }
    },
    release: (): void => {
      shadowMap.enabled = enabled
      restore()
      release()
    }
  }
}

export {shade}
