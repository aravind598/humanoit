import {Box3, Vector3} from 'three/webgpu'

export function framing(root) {
  root.updateMatrixWorld(true)
  const bounds = new Box3(),
    eyes = new Box3()
  root.traverseVisible(o => {
    if (!o.isMesh) {
      return
    }
    const names = [o.name, ...[o.material].flat().map(m => m?.name)].join(' ')
    const background = /(?:^|[\W_])(floor|set|backdrop|ground|wall|background)(?:$|[\W_])/i
    if (background.test(names)) {
      return
    }
    for (let p = o.parent; p && p !== root; p = p.parent) {
      if (background.test(p.name)) {
        return
      }
    }
    // Box3.setFromObject includes descendants, including child set dressing.
    const box = new Box3(),
      point = new Vector3()
    for (let i = 0; i < o.geometry.attributes.position.count; i++) {
      box.expandByPoint(o.getVertexPosition(i, point).applyMatrix4(o.matrixWorld))
    }
    bounds.union(box)
    if (/sclera|cornea|iris|pupil|\beye[s_\d ]/i.test(names)) {
      eyes.union(box)
    }
  })
  const size = bounds.getSize(new Vector3()),
    center = bounds.getCenter(new Vector3())
  if (!Number.isFinite(size.y) || size.y < 0.05 || Math.max(...size.toArray()) > 5) {
    throw Error('Invalid subject')
  }
  const head = eyes.isEmpty()
    ? new Vector3(center.x, bounds.max.y - 0.086 * size.y, center.z)
    : eyes.getCenter(new Vector3())
  return {size, center, head}
}
