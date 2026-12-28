// SOMA-X v1 carries T-relative rotations, never a mesh or a source rig.
// Keep the same body aliases as the general GLB/FBX reader.
import {Euler, Quaternion, Vector3} from 'three'

export const somaBody = {
  pelvis: 'Hips',
  spine_01: 'Spine1',
  spine_03: 'Spine2',
  spine_05: 'Chest',
  neck_01: 'Neck1',
  neck_02: 'Neck2',
  head: 'Head'
}
for (const [side, s] of [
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
    somaBody[target + '_' + s] = side + source
  }
}
const targets = new Map(Object.entries(somaBody).map(([name, key]) => [key, name]))
const limit = 4 * 1024 * 1024
function check(ok, message) {
  if (!ok) {
    throw Error('SOMA-X motion: ' + message)
  }
}
function vector(a, n) {
  return Array.isArray(a) && a.length === n && a.every(Number.isFinite)
}

export function somaClip(data, reference) {
  check(data?.format === 'humanoit-soma-motion/1', 'expected version 1 of the converted clip.')
  check(
    Object.keys(data).every(k => ['format', 'fps', 'joints', 'frames'].includes(k)),
    'unexpected clip field.'
  )
  const {fps, joints, frames} = data
  check(Number.isInteger(fps) && fps >= 1 && fps <= 60, 'expected 1–60 fps.')
  check(
    Array.isArray(joints) &&
      joints.length <= targets.size &&
      new Set(joints).size === joints.length &&
      joints.every(name => targets.has(name)) &&
      joints.includes('Hips'),
    'include Hips and only unique supported body joints.'
  )
  check(
    Array.isArray(frames) && frames.length >= 2 && frames.length <= 60 * fps + 1,
    'expected at least two samples and at most one minute.'
  )
  const samples = frames.map((frame, i) => {
    check(frame && Object.keys(frame).every(k => k === 'root' || k === 'q'), 'unexpected sample field.')
    check(
      vector(frame?.root, 3) && frame.root.every(x => Math.abs(x) <= 20),
      'invalid root displacement at frame ' + i
    )
    check(Array.isArray(frame.q) && frame.q.length === joints.length, 'missing rotations at frame ' + i)
    const q = frame.q.map(a => {
      check(vector(a, 4) && Math.abs(Math.hypot(...a) - 1) < 0.001, 'invalid unit quaternion at frame ' + i)
      return new Quaternion().fromArray(a).normalize()
    })
    return {q, root: new Vector3().fromArray(frame.root)}
  })
  const length = (samples.length - 1) / fps
  function bind(body, rest) {
    const lookup = key => {
      const name = targets.get(key),
        id = body.jointNames.indexOf(name)
      check(id >= 0 && body.jointNames.lastIndexOf(name) === id, 'missing or ambiguous target ' + name)
      return id
    }
    const basis = id => {
      const q = new Quaternion().fromArray(rest.rotations, 4 * id)
      check(Number.isFinite(q.lengthSq()) && q.lengthSq() > 0.99, 'invalid fitted rest rotation.')
      return q.normalize()
    }
    const ids = joints.map(lookup)
    const pose = reference(body, rest)
    // Let L be the native local bind and T the fitted world T-pose.
    // Native channels postmultiply L. The new local rotation is
    // inverse(Tparent) * D * T, where D is the canonical T-relative delta.
    const t = id => new Quaternion().fromArray(pose, 4 * id).normalize()
    const tracks = Object.keys(somaBody)
      .map(name => {
        const id = body.jointNames.indexOf(name)
        if (id < 0) {
          return null
        }
        const parent = body.parents[id],
          left = basis(id).invert()
        if (parent >= 0) {
          left.multiply(basis(parent)).multiply(t(parent).invert())
        }
        return {offset: 9 * id + 3, right: t(id), left, index: ids.indexOf(id)}
      })
      .filter(Boolean)
    const hip = lookup('Hips'),
      parent = body.parents[hip]
    const inverse = parent < 0 ? new Quaternion() : basis(parent).invert()
    const delta = new Quaternion(),
      angles = new Euler(),
      root = new Vector3()
    return (time, d) => {
      const at = Math.max(0, Math.min(length, time)) * fps
      const i = Math.min(Math.floor(at), samples.length - 2),
        t = Math.min(1, at - i)
      const a = samples[i],
        b = samples[i + 1]
      for (const track of tracks) {
        const k = track.index
        if (k < 0) {
          delta.identity()
        } else {
          delta.slerpQuaternions(a.q[k], b.q[k], t)
        }
        delta.premultiply(track.left).multiply(track.right)
        angles.setFromQuaternion(delta, 'ZYX')
        const j = track.offset
        // Keep this frame omits entire near-zero triples in frame.js.
        // Drop bind roundoff here too so preview skins the same pose.
        if ((Math.max(Math.abs(angles.x), Math.abs(angles.y), Math.abs(angles.z)) * 180) / Math.PI > 1e-8) {
          d[j] = angles.x
          d[j + 1] = angles.y
          d[j + 2] = angles.z
        } else {
          d.fill(0, j, j + 3)
        }
      }
      root.lerpVectors(a.root, b.root, t).applyQuaternion(inverse)
      if (Math.max(Math.abs(root.x), Math.abs(root.y), Math.abs(root.z)) <= 1e-10) {
        root.set(0, 0, 0)
      }
      root.toArray(d, 9 * hip)
    }
  }
  return {
    soma: true,
    body: true,
    external: true,
    bind,
    length,
    fps,
    frames: samples.length,
    sampler: () => () => ({raw: []})
  }
}

export async function readSoma(file, current, reference) {
  check(file.size <= limit, 'maximum file size is 4 MiB.')
  const text = await file.text()
  if (!current()) {
    return null
  }
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw Error('Choose a converted .soma.json animation.')
  }
  return somaClip(data, reference)
}
