import {Quaternion, Vector3} from 'three'

type Side = 'left' | 'right'
type Point = readonly number[]

/** Find the unique bent knee facing a world-space pole. Coordinates and lengths are in metres. */
function knee(side: Side, hip: Point, goal: Point, pole: Point, upper: number, lower: number): Point {
  const start = new Vector3().fromArray(hip)
  const axis = new Vector3().fromArray(goal).sub(start)
  const reach = axis.length()
  if (!(reach > Math.abs(upper - lower) && reach < upper + lower)) {
    throw new RangeError(`${side} foot goal is unreachable or fully extended`)
  }
  axis.normalize()
  // Test the angle, independent of how the author scaled the pole direction.
  const bend = new Vector3().fromArray(pole).normalize().projectOnPlane(axis)
  if (!Number.isFinite(bend.lengthSq()) || bend.lengthSq() < 1e-12) {
    throw new RangeError(`${side} knee pole is degenerate`)
  }
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach)
  const height = Math.sqrt(upper * upper - along * along)
  if (!(height > 0)) {
    throw new RangeError(`${side} knee bend is indeterminate`)
  }
  return start.addScaledVector(axis, along).addScaledVector(bend.normalize(), height).toArray()
}

interface Frame {
  readonly position: Point
  readonly rotation: Point
  readonly parent: number
}
type Joint = Readonly<{receiver: number}>
type Chain = 'Thigh' | 'Shin' | 'Foot'
interface LegPose {
  readonly receiverBind: readonly Frame[]
  readonly receiverWorld: readonly Frame[]
  readonly map: {
    readonly pairs: Readonly<Record<`${Side}${Chain}`, Joint>>
    readonly poles: Readonly<Record<Side, Point>>
  }
  readonly goals: Readonly<Record<Side, Point>>
}
type Correction = Readonly<{node: number; rotation: Point}>
function at(frames: readonly Frame[], id: number, side: Side): Frame {
  const f = frames.at(id)
  if (id < 0 || f === undefined) {
    throw new RangeError(`${side} leg is missing a joint`)
  }
  return f
}
const vector = (point: Point): Vector3 => new Vector3().fromArray(point)
const rotation = (f: Frame): Quaternion => new Quaternion().fromArray(f.rotation)

// This profile starts with the sole on Y=0 directly below the ankle and keeps the foot flat.
// Only filter numerical contact noise under 0.05 mm. A raised sole follows its authored goal.
const floorTolerance = 0.00005
function ankleGoal(side: Side, point: Point, bind: Frame, posed: Frame): Point {
  const ankle = vector(point)
  const offset = vector(bind.position).y
  const height = ankle.y - offset
  if (!(offset >= 0) || !(height >= -floorTolerance)) {
    throw new RangeError(`${side} sole would penetrate the ground`)
  }
  if (Math.abs(rotation(bind).dot(rotation(posed))) < 1 - 1e-6) {
    throw new RangeError(`${side} foot must stay flat`)
  }
  if (height <= floorTolerance) {
    ankle.y = offset
  }
  return ankle.toArray()
}

// Rotate each original segment in world space, preserving the receiver's own bind axes.
function align(start: Frame, end: Frame, from: Point, to: Point): Quaternion {
  const rest = vector(end.position).sub(vector(start.position)).normalize()
  const target = vector(to).sub(vector(from)).normalize()
  return new Quaternion().setFromUnitVectors(rest, target).multiply(rotation(start)).normalize()
}
function local(node: number, parent: Readonly<Quaternion>, world: Readonly<Quaternion>): Correction {
  return {node, rotation: parent.clone().invert().multiply(world).normalize().toArray()}
}

function solve(pose: LegPose, side: Side): readonly Correction[] {
  const {receiverBind: bind, receiverWorld: world, map} = pose
  const thigh = map.pairs[`${side}Thigh`].receiver
  const shin = map.pairs[`${side}Shin`].receiver
  const foot = map.pairs[`${side}Foot`].receiver
  const hipFrame = at(bind, thigh, side)
  const kneeFrame = at(bind, shin, side)
  const footFrame = at(bind, foot, side)
  if (kneeFrame.parent !== thigh || footFrame.parent !== shin) {
    throw new RangeError(`${side} leg requires a direct thigh, shin and foot chain`)
  }
  const hip = at(world, thigh, side).position
  const ankle = ankleGoal(side, pose.goals[side], footFrame, at(world, foot, side))
  const center = vector(kneeFrame.position)
  const upper = center.distanceTo(vector(hipFrame.position))
  const lower = center.distanceTo(vector(footFrame.position))
  const bend = knee(side, hip, ankle, map.poles[side], upper, lower)
  const a = align(hipFrame, kneeFrame, hip, bend)
  const b = align(kneeFrame, footFrame, bend, ankle)
  const parent = rotation(at(world, hipFrame.parent, side))
  return [local(thigh, parent, a), local(shin, a, b), local(foot, b, rotation(footFrame))]
}

/**
 * Solve two mapped legs at one instant on flat ground. Bind, posed joints, ankle goals and knee
 * directions use right-handed Y-up world coordinates in metres. Return six receiver-local XYZW
 * rotations or throw a side-specific RangeError before applying any update. No stretch or history.
 */
function correctLegs(pose: LegPose): readonly Correction[] {
  return [...solve(pose, 'left'), ...solve(pose, 'right')]
}
export {correctLegs}
