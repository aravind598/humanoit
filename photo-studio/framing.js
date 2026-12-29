import {Box3, Vector3} from 'three/webgpu'

/** @typedef {import('three/webgpu').Object3D} SceneNode */
/** @typedef {Readonly<{name: string}> | null | undefined} MaterialLabel */

/**
 * The loader and viewer can use different instances of Three.
 * @param {object} node - A node from the loader's scene traversal.
 * @returns {node is import('three/webgpu').Mesh} Whether Three marked the node as a mesh.
 */
function isMesh(node) {
  return 'isMesh' in node && node.isMesh === true
}

/**
 * Measure the visible subject in world space, excluding set dressing.
 * @param {Readonly<Pick<SceneNode, 'traverseVisible' | 'updateMatrixWorld'>>} root - Loaded snapshot scene.
 * @returns {Readonly<{size: Vector3, center: Vector3, head: Vector3}>} World-space dimensions and landmarks.
 */
export function framing(root) {
  root.updateMatrixWorld(true)
  const bounds = new Box3(),
    eyes = new Box3()
  root.traverseVisible((/** @type {object} */ node) => {
    if (!isMesh(node)) {
      return
    }
    const labels = [node.material].flat().map((/** @type {MaterialLabel} */ material) => material?.name),
      names = [node.name, ...labels].join(' ')
    const background=/(?:^|[\W_])(floor|set|backdrop|ground|wall|background)(?:$|[\W_])/i
    if (background.test(names)) {
      return
    }
    for (let parent = node.parent; parent !== null && parent !== root; parent = parent.parent) {
      if (background.test(parent.name)) {
        return
      }
    }
    // Box3.setFromObject includes descendants, including child set dressing.
    const box = new Box3(),
      point = new Vector3(),
      positions = node.geometry.getAttribute('position')
    for (let index = 0; index < positions.count; index += 1) {
      box.expandByPoint(node.getVertexPosition(index, point).applyMatrix4(node.matrixWorld))
    }
    bounds.union(box)
    if(/sclera|cornea|iris|pupil|\beye[s_\d ]/i.test(names))eyes.union(box)
  })
  const size = bounds.getSize(new Vector3()),
    center = bounds.getCenter(new Vector3())
  if (!Number.isFinite(size.y) || size.y < 0.05 || Math.max(size.x, size.y, size.z) > 5) {
    throw new Error('Invalid subject')
  }
  const head = eyes.isEmpty()
    ? new Vector3(center.x, bounds.max.y - 0.086 * size.y, center.z)
    : eyes.getCenter(new Vector3())
  return {size, center, head}
}
