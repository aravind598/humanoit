import {Box3, Vector3} from 'three'

function zone(name) {
  if (!name) {
    return null
  }
  const key = name.toLowerCase().replace(/^mixamorig/, '')
  const side = /^left|_l$/.test(key) ? 'left' : /^right|_r$/.test(key) ? 'right' : ''
  for (const [part, re] of [
    ['Fingers', /index|middle|thumb|ring|pinky|finger/],
    ['Hand', /hand|wrist/],
    ['Forearm', /lowerarm|forearm/],
    ['Shoulder', /clavicle|shoulder/],
    ['UpperArm', /upperarm|leftarm|rightarm/],
    ['Foot', /foot|toe|ball/],
    ['Thigh', /thigh|upleg/],
    ['Shin', /calf|lowerleg|leftleg|rightleg/]
  ]) {
    if (side && re.test(key)) {
      return side + part
    }
  }
  if (/head|face|jaw|eye|lip|brow/.test(key)) {
    return 'head'
  }
  if (/neck/.test(key)) {
    return 'neck'
  }
  if (/pelvis|hips|spine_0[12]/.test(key)) {
    return 'waist'
  }
  if (/spine|chest/.test(key)) {
    return 'chest'
  }
  return null
}

export function rigAudit({world, rig}, query) {
  if (!rig || rig.names.length > 4096) {
    return null
  }
  const {names, visit, origins} = rig,
    tags = names.map(zone)
  const signatures = new Map(),
    regions = new Map(),
    used = new Uint8Array(names.length),
    dominant = new Int32Array(world.length / 3).fill(-1)
  const p = new Vector3(),
    suspects = [],
    mixedSides = []
  let bilateral = 0,
    invalid = 0,
    unweighted = 0,
    maxInfluences = 0,
    weakDominance = 0
  for (let i = 0; i < dominant.length; i++) {
    let sum = 0,
      best = 0,
      count = 0,
      bad = false,
      left = 0,
      right = 0
    visit(i, (joint, w) => {
      if (!(w >= 0 && w <= 1 && Number.isInteger(joint) && joint >= 0 && joint < names.length)) {
        bad = true
        return
      }
      if (w > 0) {
        count++
        used[joint] = 1
      }
      if (tags[joint]?.startsWith('left')) {
        left += w
      }
      if (tags[joint]?.startsWith('right')) {
        right += w
      }
      if (w > best) {
        best = w
        dominant[i] = joint
      }
      sum += w
    })
    if (left >= 0.1 && right >= 0.1) {
      bilateral++
      if (mixedSides.length < 6) {
        mixedSides.push(i)
      }
    }
    if (!count) {
      unweighted++
    } else if (best < 0.4) {
      weakDominance++
    }
    if (bad || Math.abs(sum - 1) > 1e-4) {
      invalid++
      if (suspects.length < 6) {
        suspects.push(i)
      }
    }
    maxInfluences = Math.max(maxInfluences, count)
    const name = tags[dominant[i]]
    // Bounded change hints, including motion that leaves the region's AABB unchanged.
    const bucket = name ?? 'other'
    let hash = Math.imul((signatures.get(bucket) ?? 2166136261) ^ i, 16777619)
    for (let k = i * 3; k < i * 3 + 3; k++) {
      hash = Math.imul(hash ^ Math.round(world[k] * 10000), 16777619)
    }
    signatures.set(bucket, hash >>> 0)
    if (!name) {
      continue
    }
    if (!regions.has(name)) {
      regions.set(name, {box: new Box3(), vertices: 0, example: i})
    }
    const r = regions.get(name)
    r.box.expandByPoint(p.fromArray(world, 3 * i))
    r.vertices++
  }
  const selected = regions.get(query.zone)
  const joints = []
  for (let i = 0; i < names.length && joints.length < 32; i++) {
    if (!names[i] || (query.zone && tags[i] !== query.zone)) {
      continue
    }
    joints.push({name: names[i], region: tags[i], world: origins[i] ?? null})
  }
  return {
    dominant,
    tags,
    signatures: [...signatures],
    summary: {
      invalid,
      unweighted,
      maxInfluences,
      weakDominance,
      suspects,
      bilateral,
      mixedSides,
      unusedJoints: used.filter(x => !x).length,
      regions: [...regions.keys()],
      joints,
      ...(query.zone && {
        selected: selected
          ? {
              vertices: selected.vertices,
              example: selected.example,
              bounds: [selected.box.min.toArray(), selected.box.max.toArray()]
            }
          : null
      })
    }
  }
}

// Apply one incremental world rotation to the weighted descendants of the joint.
// This deliberately excludes simulation and engine-specific pose correctives.
export function stress(surface, pose, compare) {
  const {rig, world, index} = surface
  const joint = rig?.names.indexOf(pose.joint) ?? -1
  if (joint < 0 || !rig.origins[joint] || !rig.parents || rig.names.lastIndexOf(pose.joint) !== joint) {
    return {unavailable: 'Need a unique joint with a pivot and hierarchy.'}
  }
  if (rig.parents.length !== rig.names.length || !rig.origins[joint].every(Number.isFinite)) {
    return {unavailable: 'Invalid hierarchy or pivot.'}
  }
  const active = new Uint8Array(rig.names.length)
  for (let i = 0; i < active.length; i++) {
    let j = i
    for (let k = 0; k < 128 && j >= 0; k++) {
      if (j === joint) {
        active[i] = 1
        break
      }
      if (j === rig.parents[j]) {
        break
      }
      j = rig.parents[j]
    }
  }
  const pivot = new Vector3(...rig.origins[joint]),
    axis = new Vector3()
  axis[pose.axis] = 1
  const p = new Vector3(),
    q = new Vector3(),
    v = new Vector3(),
    moved = world.slice()
  let affected = 0
  for (let i = 0; i < world.length; i += 3) {
    let weight = 0
    rig.visit(i / 3, (j, w) => {
      if (active[j]) {
        weight += w
      }
    })
    if (!weight) {
      continue
    }
    affected++
    p.fromArray(world, i)
    q.copy(p)
      .sub(pivot)
      .applyAxisAngle(axis, (pose.degrees * Math.PI) / 180)
      .add(pivot)
    p.lerp(q, weight).toArray(moved, i)
  }
  if (!affected) {
    return {unavailable: 'No vertex influenced by this joint.'}
  }
  let worst = null,
    collapsed = 0
  for (let k = 0; k + 2 < (index?.length ?? world.length / 3); k += 3) {
    const ids = index ? [index[k], index[k + 1], index[k + 2]] : [k, k + 1, k + 2]
    for (let d = 0; d < 3; d++) {
      const i = ids[d] * 3,
        j = ids[(d + 1) % 3] * 3
      const base = p.fromArray(world, i).distanceTo(q.fromArray(world, j))
      if (base < 1e-7) {
        continue
      }
      const ratio = p.fromArray(moved, i).distanceTo(q.fromArray(moved, j)) / base
      if (!worst || Math.abs(ratio - 1) > Math.abs(worst.ratio - 1)) {
        worst = {ratio, triangle: k / 3}
      }
    }
    const area = data =>
      p
        .fromArray(data, ids[1] * 3)
        .sub(v.fromArray(data, ids[0] * 3))
        .cross(q.fromArray(data, ids[2] * 3).sub(v))
        .length()
    const original = area(world)
    if (original > 2e-14 && area(moved) < original * 0.05) {
      collapsed++
    }
  }
  return {
    joint: pose.joint,
    axis: pose.axis,
    degrees: pose.degrees,
    affected,
    worst,
    collapsed,
    ...(compare && {clearance: compare({...surface, world: moved})})
  }
}
