// SOMA-X v1 carries T-relative rotations, never a mesh or a source rig.
// Keep the same body aliases as the general GLB/FBX reader.
import {Euler, Quaternion, Vector3} from 'three'

/** @type {Record<string, string>} */
const somaBody = {
  pelvis: 'Hips',
  spine_01: 'Spine1',
  spine_03: 'Spine2',
  spine_05: 'Chest',
  neck_01: 'Neck1',
  neck_02: 'Neck2',
  head: 'Head'
}
for (const [side, suffix] of [
  ['Left', 'l'],
  ['Right', 'r']
]) {
  for (const [target, source] of Object.entries({
    clavicle: 'Shoulder',
    upperarm: 'Arm',
    lowerarm: 'ForeArm',
    hand: 'Hand',
    thigh: 'Leg',
    calf: 'Shin',
    foot: 'Foot',
    ball: 'ToeBase'
  })) {
    somaBody[`${target}_${suffix}`] = side + source
  }
}
/** @type {Map<string, string>} */
const targets = new Map()
for (const [name, key] of Object.entries(somaBody)) {
  targets.set(key, name)
}
const limit = 4 * 1024 * 1024

/** @typedef {Readonly<{jointNames: readonly string[], parents: Readonly<readonly number[] | Int16Array>}>} Body */
/** @typedef {Readonly<{rotations: Readonly<ArrayLike<number>>}>} Rest */
/** @typedef {Readonly<{q: readonly Readonly<Quaternion>[], root: Readonly<Vector3>}>} Sample */
/** @typedef {Readonly<{offset: number, right: Readonly<Quaternion>, left: Readonly<Quaternion>, index: number}>} Track */
/** @typedef {Readonly<ArrayLike<number> & {fill(value: number, start?: number, end?: number): unknown}>} Channels */

/**
 * @param {boolean} ok
 * @param {string} message
 * @returns {asserts ok}
 */
function check(ok, message) {
  if (!ok) {
    throw new Error(`SOMA-X motion: ${message}`)
  }
}

/**
 * @param {unknown} value
 * @returns {value is Readonly<Record<string, unknown>>}
 */
function record(value) {
  return typeof value === 'object' && value !== null
}

/**
 * @param {unknown} value
 * @returns {value is readonly unknown[]}
 */
function list(value) {
  return Array.isArray(value)
}

/**
 * @param {unknown} value
 * @param {number} length
 * @returns {value is readonly number[]}
 */
function vector(value, length) {
  return list(value) && value.length === length && value.every(item => Number.isFinite(item))
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function supportedJoint(value) {
  return typeof value === 'string' && targets.has(value)
}

/**
 * Validate fields in their original order so an invalid clip always gives its original first refusal.
 * @param {unknown} frame
 * @param {number} index
 * @param {number} jointCount
 * @returns {Sample}
 */
function readSample(frame, index, jointCount) {
  check(
    Boolean(frame) &&
      frame !== null &&
      frame !== undefined &&
      Object.keys(frame).every(key => key === 'root' || key === 'q'),
    'unexpected sample field.'
  )
  check(
    record(frame) && vector(frame.root, 3) && frame.root.every(value => Math.abs(value) <= 20),
    `invalid root displacement at frame ${String(index)}`
  )
  check(list(frame.q) && frame.q.length === jointCount, `missing rotations at frame ${String(index)}`)
  const q = frame.q.map(value => {
    check(
      vector(value, 4) && Math.abs(Math.hypot(...value) - 1) < 0.001,
      `invalid unit quaternion at frame ${String(index)}`
    )
    return new Quaternion().fromArray(value).normalize()
  })
  return {q, root: new Vector3().fromArray(frame.root)}
}

/**
 * @param {readonly Sample[]} samples
 * @param {readonly Track[]} tracks
 * @param {number} fps
 * @param {number} length
 * @param {number} hip
 * @param {Readonly<Quaternion>} inverse
 */
function playback(samples, tracks, fps, length, hip, inverse) {
  const delta = new Quaternion()
  const angles = new Euler()
  const root = new Vector3()
  // The native frame owns its output. Reuse the root vector for both channel triples.
  return (/** @type {number} */ time, /** @type {Channels} */ output) => {
    const at = Math.max(0, Math.min(length, time)) * fps
    check(Number.isFinite(at), 'invalid playback sample.')
    const index = Math.min(Math.floor(at), samples.length - 2)
    const t = Math.min(1, at - index)
    const a = samples.at(index)
    const b = samples.at(index + 1)
    check(a !== undefined && b !== undefined, 'invalid playback sample.')
    for (const track of tracks) {
      if (track.index === -1) {
        delta.identity()
      } else {
        const before = a.q.at(track.index)
        const after = b.q.at(track.index)
        check(before !== undefined && after !== undefined, 'invalid playback rotation.')
        delta.slerpQuaternions(before, after, t)
      }
      delta.premultiply(track.left).multiply(track.right)
      angles.setFromQuaternion(delta, 'ZYX')
      const j = track.offset
      // Keep this frame omits entire near-zero triples in frame.js.
      // Drop bind roundoff here too so preview skins the same pose.
      if ((Math.max(Math.abs(angles.x), Math.abs(angles.y), Math.abs(angles.z)) * 180) / Math.PI > 1e-8) {
        root.set(angles.x, angles.y, angles.z).toArray(output, j)
      } else {
        output.fill(0, j, j + 3)
      }
    }
    root.lerpVectors(a.root, b.root, t).applyQuaternion(inverse)
    if (Math.max(Math.abs(root.x), Math.abs(root.y), Math.abs(root.z)) <= 1e-10) {
      root.set(0, 0, 0)
    }
    root.toArray(output, 9 * hip)
  }
}

/**
 * @template {Body} B
 * @template {Rest} R
 * @param {B} body - Fitted body, including the parent hierarchy.
 * @param {R} rest - Native fitted rest pose.
 * @param {(body: B, rest: R) => Readonly<ArrayLike<number>>} reference - World-space T-pose rotations.
 * @param {readonly string[]} joints - Validated source aliases.
 * @param {readonly Sample[]} samples - Validated frame quaternions and root positions.
 * @param {number} fps - Samples per second.
 * @param {number} length - Duration in seconds.
 */
function bindClip(body, rest, reference, joints, samples, fps, length) {
  const lookup = (/** @type {string} */ key) => {
    const name = targets.get(key)
    check(name !== undefined, `missing or ambiguous target ${String(name)}`)
    const id = body.jointNames.indexOf(name)
    check(id !== -1 && body.jointNames.lastIndexOf(name) === id, `missing or ambiguous target ${name}`)
    return id
  }
  const basis = (/** @type {number} */ id) => {
    const q = new Quaternion().fromArray(rest.rotations, 4 * id)
    check(Number.isFinite(q.lengthSq()) && q.lengthSq() > 0.99, 'invalid fitted rest rotation.')
    return q.normalize()
  }
  const ids = joints.map(key => lookup(key))
  const pose = reference(body, rest)
  // Let L be the native local bind and T the fitted world T-pose.
  // Native channels postmultiply L. The new local rotation is
  // inverse(Tparent) * D * T, where D is the canonical T-relative delta.
  const turn = (/** @type {number} */ id) => new Quaternion().fromArray(pose, 4 * id).normalize()
  /** @type {Track[]} */
  const tracks = []
  for (const name of Object.keys(somaBody)) {
    const id = body.jointNames.indexOf(name)
    if (id !== -1) {
      const parent = body.parents.at(id)
      const left = basis(id).invert()
      if (parent !== undefined && parent >= 0) {
        left.multiply(basis(parent)).multiply(turn(parent).invert())
      }
      tracks.push({offset: 9 * id + 3, right: turn(id), left, index: ids.indexOf(id)})
    }
  }
  const hip = lookup('Hips')
  const parent = body.parents.at(hip)
  check(parent !== undefined, 'invalid fitted rest rotation.')
  const inverse = parent < 0 ? new Quaternion() : basis(parent).invert()
  return playback(samples, tracks, fps, length, hip, inverse)
}

/**
 * @template {Body} B
 * @template {Rest} R
 * @param {unknown} data
 * @param {(body: B, rest: R) => Readonly<ArrayLike<number>>} reference
 */
function somaClip(data, reference) {
  check(record(data) && data.format === 'humanoit-soma-motion/1', 'expected version 1 of the converted clip.')
  check(
    Object.keys(data).every(key => ['format', 'fps', 'joints', 'frames'].includes(key)),
    'unexpected clip field.'
  )
  const {fps, joints, frames} = data
  check(typeof fps === 'number' && Number.isInteger(fps) && fps >= 1 && fps <= 60, 'expected 1–60 fps.')
  check(
    list(joints) &&
      joints.length <= targets.size &&
      new Set(joints).size === joints.length &&
      joints.every(name => supportedJoint(name)) &&
      joints.includes('Hips'),
    'include Hips and only unique supported body joints.'
  )
  check(
    list(frames) && frames.length >= 2 && frames.length <= 60 * fps + 1,
    'expected at least two samples and at most one minute.'
  )
  const jointNames = joints
  const frameRate = fps
  const samples = frames.map((frame, index) => readSample(frame, index, jointNames.length))
  const length = (samples.length - 1) / frameRate
  return {
    soma: true,
    body: true,
    external: true,
    /** @param {B} body @param {R} rest */
    bind: (body, rest) => bindClip(body, rest, reference, jointNames, samples, frameRate, length),
    length,
    fps: frameRate,
    frames: samples.length,
    sampler: () => () => ({raw: []})
  }
}

/**
 * @template {Body} B
 * @template {Rest} R
 * @param {Readonly<Pick<Blob, 'size' | 'text'>>} file
 * @param {() => boolean} current
 * @param {(body: B, rest: R) => Readonly<ArrayLike<number>>} reference
 */
async function readSoma(file, current, reference) {
  check(file.size <= limit, 'maximum file size is 4 MiB.')
  const text = await file.text()
  if (!current()) {
    return null
  }
  /** @type {unknown} */
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('Choose a converted .soma.json animation.')
  }
  return somaClip(data, reference)
}

export {readSoma, somaBody, somaClip}
