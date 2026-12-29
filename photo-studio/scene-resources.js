import {BufferGeometry, Material, Object3D, Skeleton, Texture} from 'three/webgpu'

/**
 * Release the resources of the viewer's exclusively owned parsed snapshot.
 * Collect before disposing, since sharing is by object identity and disposal may mutate resources.
 * @param {unknown} root - The isolated GLTFLoader scene, not editor-owned objects.
 * @returns {void}
 */
export function releaseScene(root) {
  if (!(root instanceof Object3D)) {
    throw new TypeError('Expected an isolated Photo Studio scene.')
  }
  /** @type {Set<BufferGeometry | Skeleton | Material | Texture>} */
  const resources = new Set()
  /** @param {unknown} material - A material reference in the parsed snapshot. */
  const collectMaterial = material => {
    if (!(material instanceof Material) || resources.has(material)) {
      return
    }
    /** @type {readonly unknown[]} */
    const fields = Object.values(material)
    for (const field of fields) {
      if (field instanceof Texture) {
        resources.add(field)
      }
    }
    resources.add(material)
  }
  root.traverse((/** @type {unknown} */ node) => {
    if (!(node instanceof Object3D)) {
      return
    }
    if ('geometry' in node && node.geometry instanceof BufferGeometry) {
      resources.add(node.geometry)
    }
    if ('skeleton' in node && node.skeleton instanceof Skeleton) {
      resources.add(node.skeleton)
    }
    if ('material' in node) {
      /** @type {readonly unknown[]} */
      const materials = Array.isArray(node.material) ? node.material : [node.material]
      for (const material of materials) {
        collectMaterial(material)
      }
    }
  })
  for (const resource of resources) {
    try {
      resource.dispose()
    } catch {
      globalThis.console.warn('Photo Studio scene cleanup failed.')
    }
  }
}
