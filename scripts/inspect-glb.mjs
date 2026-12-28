// Local operator selects the stream. No filesystem, network or MCP file API.
import {animationQuery, sampleAnimation} from './inspect-animation.mjs'
import {inspectSurface, label} from '../src/conform/inspection.js'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import {Vector3} from 'three'
import {geometryQuery} from '../src/automation/controls-protocol.js'
import {glbScene} from '../src/conform/geometry.js'
import {materialAudit} from '../src/conform/diagnostic-schema.js'
import {wallReport as report} from '../src/conform/spatial-quality.js'
/**
 * @typedef {Readonly<{attributes:unknown,count:unknown,uv:unknown,values:unknown}>} Coordinates
 * @typedef {Readonly<{index:unknown,rig:unknown,world:unknown}>} Geometry
 * @typedef {Readonly<Record<string,unknown>>} Fields
 * @typedef {Readonly<{attributes:Fields,count:number,uv:unknown,values:(id:number,lanes:number)=>unknown}>} Reader
 */
// A decodable image still needs valid texture coordinates.
const absentSlot = Symbol('no base color texture'),
  baseColor = {
    /** @param {unknown} receive - Local inspection callback.
     * @param {Geometry} geometry - Decoded geometry and skin.
     * @param {readonly [readonly unknown[],object,Coordinates]} material - Row source, dimensions, UVs. */
    collect(receive, geometry, [source, maps, coordinates]) {
      if (!baseColor.isCollector(receive)) {
        throw new Error('Invalid surface collector.')
      }
      const {slot = absentSlot} = materialAudit.attach(geometry, source, [baseColor, coordinates]),
        {texture, unresolved: unresolvedBaseColor} = baseColor.resolve(slot, maps, coordinates),
        {uv} = coordinates
      receive(Object.assign(geometry, {maps: Object.values(maps), texture, unresolvedBaseColor, uv}))
    },
    /** @param {unknown} value - Local collector from the inspection pipeline.
     * @returns {value is (surface:Fields)=>void} Whether reports can be collected.
     */
    isCollector(value) {
      return typeof value === 'function'
    },
    /** @param {unknown} value - Set number, vertex count or accessor index.
     * @returns {value is number} Whether the value is a nonnegative integer.
     */
    isIndex(value) {
      const minimum = 0
      return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
    },
    /** @param {unknown} value - Candidate attribute or texture object.
     * @returns {value is Fields} Whether named fields can be inspected.
     */
    isObject(value) {
      return typeof value === 'object' && value !== null && !Array.isArray(value)
    },
    /** @param {Coordinates} data - UV data supplied by the geometry reader.
     * @returns {data is Reader} Whether the reader can look up primitive attributes.
     */
    isReader(data) {
      return (
        baseColor.isObject(data.attributes) &&
        baseColor.isIndex(data.count) &&
        typeof data.values === 'function'
      )
    },
    /** @param {unknown} slot - Base color texture info.
     * @param {Readonly<{baseColorTexture?:unknown}>} maps - Image dimensions.
     * @param {Coordinates} coordinates - UV data and reader.
     * @returns {{missing?:boolean,unresolved:boolean,texture?:unknown}} Raw UV0 density requires an untransformed binding.
     */
    resolve(slot, {baseColorTexture: image}, coordinates) {
      if (!baseColor.isObject(slot)) {
        return {unresolved: slot !== absentSlot}
      }
      const firstSet = 0,
        {extensions, texCoord = firstSet} = slot,
        {texCoord: selected = texCoord, transformed} = baseColor.transform(extensions),
        missing =
          !baseColor.isReader(coordinates) ||
          !baseColor.isIndex(selected) ||
          !baseColor.validUV(selected, coordinates),
        unresolved = !baseColor.isIndex(slot.index) || !Array.isArray(image) || missing
      if (transformed || unresolved || selected !== firstSet) {
        return {missing, unresolved}
      }
      return {missing, texture: image, unresolved}
    },
    /** @param {unknown} extensions - Optional texture extensions.
     * @returns {{transformed:boolean,texCoord?:unknown}} Coordinate override if present.
     */
    transform(extensions) {
      if (baseColor.isObject(extensions) && baseColor.isObject(extensions.KHR_texture_transform)) {
        return {texCoord: extensions.KHR_texture_transform.texCoord, transformed: true}
      }
      return {transformed: false}
    },
    /** @param {number} selected - Effective texture coordinate set.
     * @param {Reader} coordinates - UV0 is already decoded by the geometry reader.
     * @returns {boolean} Whether the accessor contains a finite UV pair per vertex.
     */
    validUV(selected, {attributes, count, uv, values}) {
      const accessor = attributes[`TEXCOORD_${String(selected)}`],
        firstSet = 0,
        lanes = 2
      if (!baseColor.isIndex(accessor)) {
        return false
      }
      try {
        let pairs = uv
        if (selected !== firstSet) {
          pairs = values(accessor, lanes)
        }
        return (
          pairs instanceof Float32Array &&
          pairs.length === count * lanes &&
          pairs.every(value => Number.isFinite(value))
        )
      } catch {
        return false
      }
    }
  },
  limit = 134_217_728
function check(ok) {
  if (!ok) {
    throw Error('Invalid or oversized GLB.')
  }
}
function dimensions(scene, bytes, image) {
  const view = scene.raw.bufferViews?.[image?.bufferView]
  if (!view || view.buffer !== 0) {
    return null
  }
  const start = view.byteOffset ?? 0,
    n = view.byteLength
  if (![start, n].every(x => Number.isSafeInteger(x) && x >= 0) || start + n > scene.length) {
    return null
  }
  const v = new DataView(bytes.buffer, bytes.byteOffset + scene.offset + start, n)
  if (n >= 24 && v.getUint32(0) === 0x89504e47 && v.getUint32(12) === 0x49484452) {
    return [v.getUint32(16), v.getUint32(20)]
  }
  if (n >= 4 && v.getUint16(0) === 0xffd8) {
    for (let i = 2; i + 9 < n && i < 65536 && v.getUint8(i) === 255;) {
      const marker = v.getUint8(i + 1)
      if (marker >= 192 && marker <= 195) {
        return [v.getUint16(i + 7), v.getUint16(i + 5)]
      }
      i += 2 + v.getUint16(i + 2)
    }
  }
  return null
}

function primitive(scene, bytes, i, prim, query, detail, collect) {
  const {raw, nodes, values, pose} = scene,
    node = nodes[i],
    mesh = raw.meshes[node.mesh]
  const attr = prim.attributes,
    targets = prim.targets ?? [],
    weights = node.weights ?? mesh.weights
  check(Array.isArray(targets))
  const m = raw.materials?.[prim.material],
    maps = {}
  for (const channel of [
    'baseColorTexture',
    'metallicRoughnessTexture',
    'normalTexture',
    'occlusionTexture',
    'emissiveTexture'
  ]) {
    const slot = m?.[channel] ?? m?.pbrMetallicRoughness?.[channel]
    if (slot) {
      maps[channel] = dimensions(scene, bytes, raw.images?.[raw.textures?.[slot.index]?.source])
    }
  }
  const info = {
    normal: attr.NORMAL != null,
    tangent: attr.TANGENT != null,
    uv: Object.keys(attr)
      .filter(k => /^TEXCOORD_\d{1,4}$/.test(k))
      .slice(0, 8),
    material: {id: prim.material ?? null, name: label(m?.name), maps},
    morphCount: targets.length
  }
  if (
    (prim.mode ?? 4) !== 4 ||
    prim.extensions?.KHR_draco_mesh_compression ||
    node.extensions?.EXT_mesh_gpu_instancing
  ) {
    return {...info, unavailable: 'Requires ordinary triangle primitives.'}
  }
  const count = raw.accessors[attr.POSITION].count
  const skin = raw.skins?.[node.skin],
    sets = Object.keys(attr).filter(k => /^JOINTS_\d+$/.test(k))
  check(
    node.skin === undefined ||
      (Number.isInteger(node.skin) && node.skin >= 0 && Array.isArray(skin?.joints) && skin.joints.length)
  )
  if (
    sets.length > 4 ||
    targets.length > 256 ||
    count * (1 + sets.length + targets.length) > 12000000 ||
    (skin?.joints.length ?? 0) > 4096
  ) {
    return {...info, unavailable: 'Deformation budget exceeded.'}
  }
  function vec3(id) {
    const a = raw.accessors[id]
    check(a.count === count && count <= scene.pointLimit)
    if (!a.sparse) {
      return values(id, 3)
    }
    // Humanoit exports sparse expression offsets. Decode only one target at a time.
    const {sparse, ...base} = a
    const n = sparse.count
    check(a.type === 'VEC3' && a.componentType === 5126 && Number.isInteger(n) && n > 0 && n <= count)
    const out = a.bufferView == null ? new Float32Array(count * 3) : scene.decode(base, 3)
    const ids = scene.decode({...sparse.indices, type: 'SCALAR', count: n}, 1, 'index')
    const offsets = scene.decode({...sparse.values, type: 'VEC3', componentType: 5126, count: n}, 3)
    for (let k = 0; k < n; k++) {
      check(ids[k] < count && (!k || ids[k] > ids[k - 1]))
      out.set(offsets.subarray(3 * k, 3 * k + 3), 3 * ids[k])
    }
    return out
  }
  const local = vec3(attr.POSITION),
    world = local.slice()
  const morphs = targets.map((target, k) => {
    const weight = weights?.[k] ?? 0
    check(Number.isFinite(weight))
    let min = Infinity,
      max = -Infinity
    if (target.POSITION != null) {
      const delta = vec3(target.POSITION)
      for (let j = 0; j < delta.length; j++) {
        min = Math.min(min, delta[j])
        max = Math.max(max, delta[j])
        world[j] += weight * delta[j]
      }
    }
    return {
      name: label(mesh.extras?.targetNames?.[k]),
      weight,
      deltaRange: Number.isFinite(min) ? [min, max] : null
    }
  })
  if (skin) {
    check(sets.length > 0 && sets.length === Object.keys(attr).filter(k => /^WEIGHTS_\d+$/.test(k)).length)
    for (let k = 0; k < sets.length; k++) {
      const j = raw.accessors[attr['JOINTS_' + k]],
        w = raw.accessors[attr['WEIGHTS_' + k]]
      check(j.count === count && w.count === count && [5121, 5123].includes(j.componentType) && !j.normalized)
      check(
        w.componentType === 5126
          ? !w.normalized
          : [5121, 5123].includes(w.componentType) && w.normalized === true
      )
    }
  }
  if (skin?.inverseBindMatrices != null) {
    check(raw.accessors[skin.inverseBindMatrices].count === skin.joints.length)
  }
  if (skin) {
    check(skin.joints.every(j => Number.isInteger(j) && nodes[j]))
  }
  const posed = pose(i, prim, world)
  check(!skin || (posed.sets.length === sets.length && sets.length > 0))
  let invalidWeights = 0,
    maxInfluences = 0
  if (skin) {
    for (let j = 0; j < count * 4; j += 4) {
      let sum = 0,
        used = 0,
        bad = false
      for (const set of posed.sets) {
        for (let t = j; t < j + 4; t++) {
          const w = set.weights[t]
          if (
            !Number.isFinite(w) ||
            w < 0 ||
            !Number.isInteger(set.joints[t]) ||
            set.joints[t] < 0 ||
            set.joints[t] >= skin.joints.length
          ) {
            bad = true
          }
          if (w > 0) {
            used++
          }
          sum += w
        }
      }
      if (bad || Math.abs(sum - 1) > 1e-4) {
        invalidWeights++
      }
      maxInfluences = Math.max(maxInfluences, used)
    }
  }
  if (invalidWeights) {
    return {
      ...info,
      skin: {joints: skin.joints.length, invalidWeights, maxInfluences},
      unavailable: 'Invalid joint indices or weights. Posed measurements omitted.'
    }
  }
  // glTF skin matrices already produce world coordinates. Ignore the mesh node transform.
  const bind = local.slice()
  if (!skin) {
    const p = new Vector3(),
      matrix = scene.matrix(i)
    for (let j = 0; j < bind.length; j += 3) {
      p.fromArray(local, j).applyMatrix4(matrix).toArray(bind, j)
    }
  }
  const index = prim.indices == null ? null : values(prim.indices, 1, 'index')
  if (collect) {
    let rig, uv
    if (skin) {
      const ids = new Map(skin.joints.map((j, k) => [j, k]))
      rig = {
        names: skin.joints.map(j => label(nodes[j].name)),
        origins: skin.joints.map(j => scene.matrix(j).elements.slice(12, 15)),
        parents: skin.joints.map(j => {
          let p = scene.parent[j]
          while (p >= 0 && !ids.has(p)) {
            p = scene.parent[p]
          }
          return ids.get(p) ?? -1
        }),
        visit(i, fn) {
          for (const set of posed.sets) {
            for (let k = i * 4; k < i * 4 + 4; k++) {
              fn(set.joints[k], set.weights[k])
            }
          }
        }
      }
    }
    if (attr.TEXCOORD_0 != null && raw.accessors[attr.TEXCOORD_0]?.count === count) {
      try {
        uv = values(attr.TEXCOORD_0, 2)
      } catch {
        /* UV analysis unavailable. Retain geometry. */
      }
    }
    const source = [info, raw, prim]
    baseColor.collect(collect, {index, rig, world}, [source, maps, {attributes: attr, count, uv, values}])
  }
  return {
    ...info,
    ...inspectSurface(
      {
        local,
        world,
        bind,
        index,
        reference: skin ? 'bind-local to posed-world' : 'base-world to posed-world'
      },
      query,
      detail
    ),
    skin: skin
      ? {
          joints: skin.joints.length,
          invalidWeights,
          maxInfluences,
          jointIds: skin.joints.slice(0, detail ? 32 : 4).map(j => 'node:' + j)
        }
      : null,
    morphs: morphs.slice(0, detail ? 32 : 4)
  }
}

export function inspectGLB(bytes, input = {}) {
  check(bytes.length <= limit)
  /** @type {object[]} */
  const items = [],
    query = geometryQuery.extend({animation: animationQuery}).parse(input),
    seen = new Set()
  const scene = glbScene(bytes),
    {raw, nodes, matrix, parent} = scene
  sampleAnimation(scene, query.animation)
  check(raw.asset?.version === '2.0' && raw.buffers[0].uri == null)
  check(!raw.images?.some(image => image.uri != null) && nodes.length <= 10000)
  const source = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
  const compatible =
    raw.scene != null &&
    !raw.animations?.length &&
    !raw.images?.length &&
    !raw.extensionsUsed?.length &&
    raw.meshes?.every(m => m.primitives.every(p => (p.mode ?? 4) === 4))
  let order = 0
  function visit(i, path, depth) {
    check(depth <= 64 && !seen.has(i))
    seen.add(i)
    const n = nodes[i],
      id = 'node:' + i,
      mesh = raw.meshes?.[n.mesh]
    const local = scene.localMatrix(i)
    check(local.elements.every(Number.isFinite))
    items.push({
      id,
      path,
      name: label(n.name ?? mesh?.name),
      parent: parent[i] < 0 ? null : 'node:' + parent[i],
      localMatrix: local.toArray(),
      worldMatrix: matrix(i).toArray(),
      primitives: mesh?.primitives.length ?? 0
    })
    for (const [k, p] of (mesh?.primitives ?? []).entries()) {
      check(items.length < 20000)
      check(p.material === undefined || Number.isSafeInteger(p.material))
      const vertices = raw.accessors?.[p.attributes?.POSITION]?.count
      check(Number.isSafeInteger(vertices) && vertices > 0)
      items.push({
        id: id + '/primitive:' + k,
        parent: id,
        path: path + '/primitive:' + k,
        partId: compatible ? 'p' + source + '-' + order++ : null,
        vertices,
        read: (detail, collect) => primitive(scene, bytes, i, p, detail ? query : {}, detail, collect)
      })
    }
    for (const child of n.children ?? []) {
      visit(child, path + '/' + child, depth + 1)
    }
  }
  const roots =
    raw.scene == null ? nodes.map((_, i) => i).filter(i => parent[i] < 0) : raw.scenes[raw.scene].nodes
  for (const i of roots) {
    visit(i, '/' + i, 0)
  }
  check(seen.size === (raw.scene == null ? nodes.length : scene.active.size))
  return {...report('glb', items, query), fingerprint: source}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const chunks = []
    let size = 0
    for await (const chunk of process.stdin) {
      size += chunk.length
      check(size <= limit)
      chunks.push(chunk)
    }
    console.log(JSON.stringify(inspectGLB(Buffer.concat(chunks), JSON.parse(process.argv[2] ?? '{}'))))
  } catch {
    console.error('Invalid query or unsupported GLB. Use embedded binary data up to 128 MiB.')
    process.exitCode = 1
  }
}
