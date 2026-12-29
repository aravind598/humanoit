import {Quaternion, Vector3} from 'three'

type Point = readonly number[]
type Frame = Readonly<{parent: number; position: Point; rotation: Point}>
const pair = (id: number): Readonly<{source: number; receiver: number}> => ({source: id, receiver: id})
const map = {
  axis: 'Y-up',
  root: 'translation',
  scale: 0.75,
  poles: {left: [1, 0, 0], right: [1, 0, 0]},
  helper: {receiver: 14, split: 0.5},
  pairs: {
    root: pair(1),
    pelvis: pair(2),
    chest: pair(3),
    head: pair(4),
    upperArm: pair(5),
    forearm: pair(6),
    hand: pair(7),
    leftThigh: pair(8),
    leftShin: pair(9),
    leftFoot: pair(10),
    rightThigh: pair(11),
    rightShin: pair(12),
    rightFoot: pair(13)
  }
} as const
const x = new Vector3(1, 0, 0),
  y = new Vector3(0, 1, 0),
  z = new Vector3(0, 0, 1)
const rx = (a: number): Quaternion => new Quaternion().setFromAxisAngle(x, a)
const rz = (a: number): Quaternion => new Quaternion().setFromAxisAngle(z, a)
const ry = (a: number): Quaternion => new Quaternion().setFromAxisAngle(y, a)
const v = (p: Point): Vector3 => new Vector3().fromArray(p)
const q = (f: Frame): Quaternion => new Quaternion().fromArray(f.rotation)
function frame(parent: number, p: Point, r: Readonly<Quaternion> = new Quaternion()): Frame {
  return {parent, position: p, rotation: r.toArray()}
}
function at(f: readonly Frame[], i: number): Frame {
  const found = f.at(i)
  if (found === undefined) {
    throw new Error('Absent transform')
  }
  return found
}

// Author the step as world joint centres. Equal upper and lower legs admit a simple planar construction.
function world(receiver: boolean, t: number): readonly Frame[] {
  const leg = receiver ? 0.3375 : 0.45,
    height = receiver ? 0.66 : 0.86,
    width = receiver ? 0.095 : 0.11
  const u = Math.min(1, Math.max(0, (t - 0.2) / 0.6)),
    bend = Math.sin(Math.PI * 0.85 * t) ** 2
  const scale = receiver ? map.scale : 1,
    dx = 0.19 * t * t * (3 - 2 * t) * scale,
    dy = -0.06 * Math.sin(Math.PI * t) ** 2 * scale
  const chest = receiver ? 1.1 : 1.41,
    d = receiver ? 0.17 : 0.194
  const arm = (receiver ? -0.57 : -0.74) + 0.34 * bend,
    lower = arm + (receiver ? 0.3 : 0.1) + (Math.PI * bend) / 3
  const direction = x.clone().applyQuaternion(rz(arm)),
    shoulder = new Vector3(dx, chest + dy, d)
  const elbow = shoulder.addScaledVector(direction, receiver ? 0.24 : 0.36)
  const reach = receiver ? 0.22 : 0.32,
    extension = x.clone().applyQuaternion(rz(lower)).multiplyScalar(reach)
  const hand = elbow.clone().add(extension),
    wrist = rz(lower).multiply(rx(0.45 * Math.PI * bend))
  function legFrames(parent: number, left: boolean): readonly Frame[] {
    const travel = left ? 0 : 0.24 * u * u * (3 - 2 * u) * scale,
      lift = left ? 0 : 0.105 * Math.sin(Math.PI * u) ** 2 * scale
    const footX = travel + (left ? -0.048 : 0.055),
      footY = 0.06 + lift,
      depth = left ? width : -width
    const a = footX - dx,
      b = height + dy - footY,
      mid = Math.atan2(a, b),
      turn = Math.acos(Math.hypot(a, b) / (2 * leg))
    return [
      frame(2, [dx, height + dy, depth], rz(mid + turn)),
      frame(
        parent,
        [dx + leg * Math.sin(mid + turn), height + dy - leg * Math.cos(mid + turn), depth],
        rz(mid - turn)
      ),
      frame(parent + 1, [footX, footY, depth])
    ]
  }
  const frames = [
    frame(-1, [0, 0, 0]),
    frame(-1, [dx, dy, 0]),
    frame(1, [dx, height + dy, 0]),
    frame(2, [dx, chest + dy, 0]),
    frame(3, [dx, chest + dy + 0.15, 0]),
    frame(3, [dx, chest + dy, d], rz(arm)),
    frame(5, elbow.toArray(), rz(lower)),
    frame(receiver ? 14 : 6, hand.toArray(), wrist),
    ...legFrames(8, true),
    ...legFrames(11, false)
  ]
  if (receiver) {
    frames.push(
      frame(
        6,
        elbow.addScaledVector(extension, 0.5).toArray(),
        rz(lower).multiply(rx(0.225 * Math.PI * bend))
      )
    )
  }
  frames.push(frame(7, hand.add(new Vector3(0.085, 0.06, 0.038).applyQuaternion(wrist)).toArray(), wrist))
  const axes = [rx(0), ry(1.57), rz(0.4), rx(-1.57), ry(0.23), rx(1.57), ry(-1.57), rz(1.57)]
  const legAxes = [rx(0.83), ry(0.95), rz(-1.57), rx(-0.74), ry(-0.82), rz(1.57)]
  axes.push(...legAxes, rx(-0.45))
  return receiver
    ? frames.map((f, i) => frame(f.parent, f.position, q(f).multiply(axes[i] ?? new Quaternion())))
    : frames
}
function local(frames: readonly Frame[]): readonly Frame[] {
  return frames.map(f => {
    if (f.parent < 0) {
      return f
    }
    const p = at(frames, f.parent),
      inv = q(p).invert()
    const offset = v(f.position).sub(v(p.position)).applyQuaternion(inv).toArray()
    return frame(f.parent, offset, inv.multiply(q(f)))
  })
}
const sourceBind = world(false, 0),
  receiverBind = world(true, 0)
const rest = local(receiverBind)
type Frames = readonly Frame[]
interface Pose {
  readonly sourceBind: Frames
  readonly receiverBind: Frames
  readonly sourceWorld: Frames
  readonly receiverWorld: Frames
  readonly receiverLocal: Frames
  readonly map: typeof map
  readonly rootTravel: Point
  readonly time: number
  readonly rollAxis: Point
  readonly stance: Readonly<{left: boolean; right: boolean}>
  readonly soleOffset: Point
  readonly goals: Readonly<{left: Point; right: Point}>
}
/** Analytic pre-correction samples, independent of the clip decoder. World-space roll axis at bind,
 * sole offset in the neutral world frame, local translation and XYZW rotation per GLB node. */
function mappedPose(time: number, namesOnly = false): Pose {
  const sourceWorld = world(false, time)
  const moved = (i: number): Vector3 => v(at(sourceWorld, i).position).sub(v(at(sourceBind, i).position))
  const rootTravel = moved(1).multiplyScalar(map.scale).toArray()
  function solve(i: number): Frame {
    const f = at(rest, i)
    if (f.parent < 0) {
      return frame(f.parent, i === 1 ? rootTravel : f.position, q(f))
    }
    const parent = solve(f.parent)
    const pos = v(f.position).applyQuaternion(q(parent)).add(v(parent.position)).toArray()
    if (i > 13) {
      return frame(f.parent, pos, q(parent).multiply(q(f)))
    }
    const rot = q(at(sourceWorld, i))
    if (!namesOnly) {
      rot.multiply(q(at(sourceBind, i)).invert()).multiply(q(at(receiverBind, i)))
    }
    return frame(f.parent, pos, rot)
  }
  const receiverWorld = rest.map((_, i) => solve(i)),
    receiverLocal = local(receiverWorld)
  const goal = (i: number): Point => {
    const ankle = v(at(receiverBind, i).position)
    return ankle.addScaledVector(moved(i), map.scale).toArray()
  }
  const goals = {left: goal(10), right: goal(13)},
    stance = {left: true, right: time <= 0.2 || time >= 0.8}
  const rollAxis = v(at(receiverBind, 7).position)
    .sub(v(at(receiverBind, 6).position))
    .normalize()
    .toArray()
  return globalThis.structuredClone({
    sourceBind,
    receiverBind,
    sourceWorld,
    receiverWorld,
    receiverLocal,
    map,
    rootTravel,
    time,
    goals,
    rollAxis,
    stance,
    soleOffset: [0, -0.06, 0]
  })
}
export {map, at, v, q, local, world, mappedPose}
export type {Frame, Pose}
