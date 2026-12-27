import {Quaternion} from 'three'

// Evaluate embedded glTF channels in a fresh, private scene before any world
// matrices are cached. No editor animation state or imported scene is touched.
/**
 * @param {ReturnType<typeof import('../src/conform/geometry.js').glbScene>} scene
 * @param {number} clip Zero-based animation index.
 * @param {number} time Seconds since clip start.
 */
export function sampleAnimation(scene, clip, time) {
  const {raw, values, nodes} = scene,
    animation = raw.animations?.[clip]
  if (!animation?.channels?.length || animation.channels.length > 2048) throw Error('Unsupported clip')
  let budget = 4000000
  const seen = new Set()
  for (const {sampler, target} of animation.channels) {
    const {node, path} = target,
      targetNode = nodes[node],
      key = node + '/' + path
    const {input, output, interpolation = 'LINEAR'} = animation.samplers[sampler]
    const timeAccessor = raw.accessors[input],
      valueAccessor = raw.accessors[output]
    let width = 3
    if (path === 'weights') width = raw.meshes[targetNode.mesh].primitives[0].targets?.length
    if (path === 'rotation') width = 4
    if (
      !Number.isInteger(node) ||
      !targetNode ||
      targetNode.matrix ||
      !['weights', 'rotation', 'scale', 'translation'].includes(path) ||
      !['LINEAR', 'STEP'].includes(interpolation) ||
      seen.has(key) ||
      !width ||
      width > 256 ||
      timeAccessor.componentType !== 5126 ||
      valueAccessor.componentType !== 5126 ||
      valueAccessor.count !== timeAccessor.count * (path === 'weights' ? width : 1) ||
      (budget -= timeAccessor.count * (width + 1)) < 0
    )
      throw Error('Unsupported channel')
    seen.add(key)
    const times = values(input, 1),
      data = values(output, path === 'weights' ? 1 : width)
    if (
      !times.every((x, i) => Number.isFinite(x) && x >= 0 && (!i || x > times[i - 1])) ||
      !data.every(Number.isFinite)
    )
      throw Error('Invalid keys')
    let i = 0
    while (i + 1 < times.length && time >= times[i + 1]) i++
    const j = Math.min(i + 1, times.length - 1)
    const t = i === j || interpolation === 'STEP' ? 0 : Math.max(0, (time - times[i]) / (times[j] - times[i]))
    if (path === 'rotation') {
      const from = new Quaternion().fromArray(data, i * 4),
        to = new Quaternion().fromArray(data, j * 4)
      if ([from, to].some(q => Math.abs(q.length() - 1) > 0.001)) throw Error('Invalid rotation')
      targetNode.rotation = from.normalize().slerp(to.normalize(), t).toArray()
    } else
      targetNode[path] = Array.from(
        {length: width},
        (_, k) => data[i * width + k] * (1 - t) + data[j * width + k] * t
      )
  }
}
