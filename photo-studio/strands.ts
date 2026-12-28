// Brow and lash hairs are thinner than a pixel at portrait distance, so 4x smoothing hits or misses
// them and they speckle. As src/portrait/brows.js does in the editor, each ribbon is widened to about a
// pixel and its opacity thinned by the same factor. The editor's shader does not survive the export.
import {
  BufferAttribute,
  type BufferGeometry,
  Mesh,
  MeshPhysicalMaterial,
  MeshPhysicalNodeMaterial,
  MeshStandardMaterial,
  MeshStandardNodeMaterial,
  type Scene
} from 'three/webgpu'
import {
  attribute,
  cameraProjectionMatrix,
  float,
  materialOpacity,
  modelViewMatrix,
  positionLocal,
  screenSize,
  varying,
  vec4
} from 'three/tsl'

const names = new Set(['Eyebrows', 'Lashes'])
// Drawn width in pixels, and the most a ribbon is widened by, as in the editor.
const pixels = 1.16
const widest = 12
// Metres. The editor's ribbons are about 0.2 mm wide; a wider pair is not one ribbon's two edges.
const broadest = 0.002
const half = 2
// Keeps the divisions finite for a pointed tip and at the camera plane.
const least = 0.001
const nearest = 0.00001
const attributeName = 'strandHalf'

// The offset of each vertex from its ribbon's centre line, in the geometry's own frame. Nothing
// unless the vertices are pairs across a thin ribbon: texture u of 0 then 1, at one v.
function halfWidths(
  geometry: Readonly<Pick<BufferGeometry, 'getAttribute' | 'hasAttribute'>>
): Float32Array | undefined {
  if (!geometry.hasAttribute('uv')) {
    return undefined
  }
  const position = geometry.getAttribute('position')
  const uv = geometry.getAttribute('uv')
  if (position.count % half !== 0) {
    return undefined
  }
  const offsets = new Float32Array(position.count * 3)
  for (let left = 0; left < position.count; left += half) {
    const right = left + 1
    const across = [
      (position.getX(right) - position.getX(left)) / half,
      (position.getY(right) - position.getY(left)) / half,
      (position.getZ(right) - position.getZ(left)) / half
    ] as const
    const paired = uv.getX(left) === 0 && uv.getX(right) === 1 && uv.getY(left) === uv.getY(right)
    if (!paired || Math.hypot(...across) * half > broadest) {
      return undefined
    }
    offsets.set(
      across.map(value => -value),
      left * 3
    )
    offsets.set(across, right * 3)
  }
  return offsets
}

// A node copy of the material that widens in the vertex shader, so zoom, window size and the size of a
// save are followed on every draw with nothing rebuilt.
function widened(source: unknown): MeshStandardNodeMaterial {
  const physical = source instanceof MeshPhysicalMaterial
  let material: MeshStandardNodeMaterial = new MeshStandardNodeMaterial()
  let fields = MeshStandardMaterial.prototype
  if (physical) {
    material = new MeshPhysicalNodeMaterial()
    fields = MeshPhysicalMaterial.prototype
  }
  // The classic fields only: the node material's own copy reads node fields that the source lacks.
  Reflect.apply(Reflect.get(fields, 'copy'), material, [source])
  const clip = cameraProjectionMatrix.mul(modelViewMatrix.mul(vec4(positionLocal, 1)))
  const offset = modelViewMatrix.mul(vec4(attribute<'vec3'>(attributeName, 'vec3'), 0))
  // The half width in clip space: across the whole window, it spans the ribbon's width.
  const across = cameraProjectionMatrix.mul(vec4(offset.xyz, 0)).xy
  const width = across.mul(screenSize).length().div(clip.w.max(nearest))
  const spread = float(pixels).div(width.max(least)).clamp(1, widest)
  // Only sideways on screen, so a widened hair keeps its depth and does not sink into the skin.
  material.vertexNode = clip.add(vec4(across.mul(spread.sub(1)), 0, 0))
  // With 4x smoothing a pixel only partly covered can be shaded outside its triangle, where an
  // interpolated value runs past its ends. So divide at the vertices and clamp what arrives.
  material.opacityNode = materialOpacity.mul(varying(spread.reciprocal()).clamp(0, 1))
  return material
}

function isMesh(node: unknown): node is Mesh {
  return node instanceof Mesh
}

// Gives the blended brow and lash ribbons their widened copies. Returns what undoes it.
function widenStrands(scene: Readonly<Pick<Scene, 'traverse'>>): () => void {
  const undo: (() => void)[] = []
  scene.traverse((node: unknown) => {
    if (!isMesh(node)) {
      return
    }
    const {geometry, material: original} = node
    if (!(original instanceof MeshStandardMaterial) || !names.has(original.name) || !original.transparent) {
      return
    }
    const offsets = halfWidths(geometry)
    if (!offsets) {
      return
    }
    const material = widened(original)
    geometry.setAttribute(attributeName, new BufferAttribute(offsets, 3))
    node.material = material
    undo.push(() => {
      node.material = original
      material.dispose()
      // Three frees only the buffers a geometry still has when disposed, and uploads the rest again.
      geometry.dispose()
      geometry.deleteAttribute(attributeName)
    })
  })
  return (): void => {
    for (const restore of undo) {
      restore()
    }
  }
}

export {widenStrands}
