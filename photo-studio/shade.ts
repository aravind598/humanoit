// The portrait look's soft key shadow and ambient occlusion.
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
import {isScene} from './lighting.ts'

// Shadow map side in texels.
const mapSize = 1024
// Penumbra radius in metres. A radius in texels, Three's own setting, turns hard as the framing tightens.
const softness = 0.004
// Filter taps. Three's five leave a grainy edge at this radius.
const taps = 16
const bias = -0.0002
// Metres, which keeps curved skin from shadowing itself.
const normalBias = 0.0015
// The shadowed area reaches past the framed half-height, for blockers just outside the picture.
const margin = 1.2
const farthest = 10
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

// A rotated Vogel disk of `spread` radius, in shadow map widths.
function softFilter(spread: unknown): unknown {
  return shader(({depthTexture, shadowCoord}: Readonly<{depthTexture: unknown; shadowCoord: unknown}>) => {
    if (!(depthTexture instanceof Texture) || !isSolid(shadowCoord) || !isScalar(spread)) {
      throw new TypeError("Expected the shadow lookup's texture and nodes")
    }
    const turn = interleavedGradientNoise(screenCoordinate.xy).mul(Math.PI * 2)
    let lit: Scalar = float(0)
    for (let index = 0; index < taps; index += 1) {
      const at = shadowCoord.xy.add(vogelDiskSample(int(index), int(taps), turn).mul(spread))
      lit = lit.add(texture(depthTexture, at).compare(shadowCoord.z).r)
    }
    return lit.div(taps)
  })
}

// Every opaque mesh casts and receives. Blended cards only receive: their shadow would be a solid slab.
function castShadows(scene: unknown): () => void {
  const undo: (() => void)[] = []
  if (isScene(scene)) {
    scene.traverse((node: unknown) => {
      if (!isMesh(node)) {
        return
      }
      const {castShadow, receiveShadow} = node
      node.castShadow = ![node.material]
        .flat()
        .some((material: Readonly<{transparent: boolean}>) => material.transparent)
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

interface Parts {
  readonly renderer: unknown
  readonly scene: unknown
  readonly camera: unknown
  // Gets the occlusion.
  readonly beauty: unknown
  // Casts the shadow. Disposing it frees the shadow map.
  readonly key: unknown
}

interface Shade {
  // Moves the key with its target, keeping its direction, and fits the shadow map to `reach`
  // metres around the target.
  readonly aim: (offset: Readonly<Vector3>, target: Readonly<Vector3>, reach: number) => void
  readonly release: () => void
}

function shade({renderer, scene, camera, beauty, key}: Parts): Shade {
  if (!(renderer instanceof WebGPURenderer) || !(key instanceof DirectionalLight)) {
    throw new TypeError('Expected the preview renderer and key lamp')
  }
  const {shadowMap} = renderer
  const {enabled} = shadowMap
  const release = occlude(beauty, scene, camera)
  const restore = castShadows(scene)
  shadowMap.enabled = true
  key.castShadow = true
  // In map widths. Three refreshes it from the shadow's radius, in texels, which `aim` sets.
  const spread = reference('radius', 'float', key.shadow).setGroup(renderGroup).div(mapSize)
  Object.assign(key.shadow, {filterNode: softFilter(spread), bias, normalBias})
  key.shadow.mapSize.set(mapSize, mapSize)
  return {
    aim: (offset, target, reach): void => {
      key.position.copy(target).add(offset)
      key.target.position.copy(target)
      key.target.updateMatrixWorld()
      const side = reach * margin
      key.shadow.radius = (softness * mapSize) / (side * 2)
      const view = key.shadow.camera
      Object.assign(view, {left: -side, right: side, bottom: -side, top: side, far: farthest})
      view.updateProjectionMatrix()
    },
    release: (): void => {
      shadowMap.enabled = enabled
      restore()
      release()
    }
  }
}

export {shade}
