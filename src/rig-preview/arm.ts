import {Quaternion, Vector3} from 'three'

interface Frame {
  readonly parent: number
  readonly position: readonly number[]
  readonly rotation: readonly number[]
}
type Frames = readonly Frame[]
type Pair = Readonly<{source: number; receiver: number}>
interface Pose {
  readonly sourceBind: Frames
  readonly sourceWorld: Frames
  readonly receiverBind: Frames
  readonly receiverLocal: Frames
  readonly map: {
    readonly pairs: Readonly<{forearm: Pair; hand: Pair}>
    readonly helper?: Readonly<{receiver: number; split: number}> | undefined
  }
}
type Correction = Readonly<{node: number; rotation: readonly number[]}>

function at(frames: Frames, node: number): Frame {
  const frame = frames.at(node)
  if (!Number.isSafeInteger(node) || node < 0 || frame === undefined) {
    throw new RangeError('Missing arm frame')
  }
  return frame
}
function rotation(frame: Frame): Quaternion {
  const q = new Quaternion().fromArray(frame.rotation)
  if (frame.rotation.length !== 4 || !Number.isFinite(q.lengthSq()) || Math.abs(q.lengthSq() - 1) > 1e-4) {
    throw new RangeError('Expected unit arm rotation')
  }
  return q.normalize()
}
function offset(start: Frame, end: Frame): Vector3 {
  const v = new Vector3().fromArray(end.position).sub(new Vector3().fromArray(start.position))
  if (!Number.isFinite(v.length()) || v.length() < 1e-8) {
    throw new RangeError('Degenerate arm axis')
  }
  return v
}
function roll(pose: Pose): number {
  const {forearm, hand} = pose.map.pairs
  const elbow = at(pose.sourceBind, forearm.source),
    wrist = at(pose.sourceBind, hand.source)
  const current = at(pose.sourceWorld, hand.source)
  if (wrist.parent !== forearm.source || current.parent !== forearm.source) {
    throw new RangeError('Expected direct source forearm to hand relationship')
  }
  const axis = offset(elbow, wrist).normalize().applyQuaternion(rotation(elbow).invert())
  const delta = rotation(at(pose.sourceWorld, forearm.source))
    .invert()
    .multiply(rotation(current))
    .multiply(rotation(wrist).invert())
    .multiply(rotation(elbow))
  const vector = new Vector3(delta.x, delta.y, delta.z)
  const component = vector.dot(axis)
  if (vector.addScaledVector(axis, -component).length() > 1e-5) {
    throw new RangeError('Unsupported off-axis wrist rotation')
  }
  const sign = delta.w < 0 || (delta.w === 0 && component < 0) ? -1 : 1
  return 2 * Math.atan2(sign * component, sign * delta.w)
}

function child(pose: Pose, node: number, parent: number): Frame {
  const bind = at(pose.receiverBind, node)
  if (node === parent || bind.parent !== parent || at(pose.receiverLocal, node).parent !== parent) {
    throw new RangeError('Invalid receiver forearm, helper or hand relationship')
  }
  return bind
}

// Insert a partial rotation between the two bind bases. Adjacent inverse
// bases cancel, so the optional helper cannot change total hand roll.
function twist(node: number, parent: Frame, bind: Frame, axis: Readonly<Vector3>, angle: number): Correction {
  const turn = new Quaternion().setFromAxisAngle(axis, angle)
  const q = rotation(parent).invert().multiply(turn).multiply(rotation(bind))
  return {node, rotation: q.normalize().toArray()}
}

/** Transfer the shortest signed wrist roll to a mapped pose without changing
 * its forearm swing. Bind and source transforms are world-space. Output
 * rotations are local XYZW, ordered from forearm to hand. A single pose
 * cannot distinguish additional revolutions. At exactly half a turn use
 * positive roll. Crossing that boundary can flip a partially split helper. */
export function correctArm(pose: Pose): readonly Correction[] {
  const angle = roll(pose)
  const {pairs, helper} = pose.map
  const forearm = pairs.forearm.receiver,
    hand = pairs.hand.receiver
  const elbow = at(pose.receiverBind, forearm)
  const wrist = child(pose, hand, helper?.receiver ?? forearm)
  const axis = offset(elbow, wrist).normalize()
  const base = {node: forearm, rotation: rotation(at(pose.receiverLocal, forearm)).toArray()}
  if (helper === undefined) {
    return [base, twist(hand, elbow, wrist, axis, angle)]
  }
  const {receiver, split} = helper
  const mid = child(pose, receiver, forearm)
  if (!Number.isFinite(split) || split < 0 || split > 1) {
    throw new RangeError('Expected a helper split between zero and one')
  }
  for (const segment of [offset(elbow, mid), offset(mid, wrist)]) {
    if (segment.normalize().dot(axis) < 1 - 1e-5) {
      throw new RangeError('Expected helper on the segment between elbow and wrist')
    }
  }
  return [
    base,
    twist(receiver, elbow, mid, axis, angle * split),
    twist(hand, mid, wrist, axis, angle * (1 - split))
  ]
}
