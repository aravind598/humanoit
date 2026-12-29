import {Quaternion, Vector3} from 'three'
import {correctLegs} from '../../src/rig-preview/legs.ts'

const identity = [0, 0, 0, 1]
const parent = {parent: -1, position: [0, 0.85, 0], rotation: identity}
/** @param {number} first @param {number} depth */
function chain(first, depth) {
  return [
    {parent: 0, position: [0, 0.85, depth], rotation: identity},
    {parent: first, position: [0.3, 0.45, depth], rotation: identity},
    {parent: first + 1, position: [0, 0.05, depth], rotation: identity}
  ]
}
/** @type {Parameters<typeof correctLegs>[0]['receiverBind']} */
const bind = [parent, ...chain(1, 0.12), ...chain(4, -0.12)]
const map = {
  pairs: {
    leftThigh: {receiver: 1},
    leftShin: {receiver: 2},
    leftFoot: {receiver: 3},
    rightThigh: {receiver: 4},
    rightShin: {receiver: 5},
    rightFoot: {receiver: 6}
  },
  poles: {left: [1, 0, 0], right: [1, 0, 0]}
}
/** @param {number} time
 * @returns {Parameters<typeof correctLegs>[0]}
 */
function moving(time) {
  const travel = 0.19 * time
  const rise = 0.08 * Math.sin(Math.PI * time) ** 2
  const goals = {left: [0, 0.05, 0.12], right: [0.2 * time, 0.05 + rise, -0.12]}
  const receiverWorld = bind.map(joint => ({
    ...joint,
    position: new Vector3()
      .fromArray(joint.position)
      .add(new Vector3(travel, 0, 0))
      .toArray()
  }))
  return {map, receiverBind: bind, receiverWorld, goals}
}
const pose = moving(0.5)
const before = JSON.stringify(pose)
const order = Array.from({length: 241}, (_, i) => i / 240)
const reference = order.map(time => correctLegs(moving(time)))
for (const index of order.keys()) {
  const shuffled = (index * 79) % 241
  const frame = moving(shuffled / 240)
  const changes = correctLegs(frame)
  if (changes.length !== 6 || JSON.stringify(changes) !== JSON.stringify(reference[shuffled])) {
    throw new Error('Leg solve depends on prior seeks')
  }
  for (const first of [1, 4]) {
    const hip = frame.receiverWorld.at(first)
    if (hip === undefined) {
      throw new Error('Missing hip')
    }
    const center = new Vector3().fromArray(hip.position)
    const turn = new Quaternion()
    // Independent forward kinematics with two 0.5 m links and a 0.05 m sole.
    const offsets = [
      [0.3, -0.4, 0],
      [-0.3, -0.4, 0],
      [0, -0.05, 0]
    ]
    for (const [id, step] of offsets.entries()) {
      const change = changes.find(entry => entry.node === first + id)
      if (change === undefined) {
        throw new Error('Missing leg rotation')
      }
      turn.multiply(new Quaternion().fromArray(change.rotation))
      center.add(new Vector3().fromArray(step).applyQuaternion(turn))
      if (id === 0 && !(center.x > (hip.position.at(0) ?? Number.NaN))) {
        throw new Error('Knee inverted')
      }
    }
    const target = first === 1 ? frame.goals.left : frame.goals.right
    const distance = center.distanceTo(new Vector3().fromArray(target).sub(new Vector3(0, 0.05, 0)))
    if (!(distance < 0.000051 && center.y >= -1e-8 && Math.abs(turn.w) > 1 - 1e-8)) {
      throw new Error(`Lift, landing or ground contact missed at sample ${String(shuffled)}`)
    }
  }
}

/** @param {Parameters<typeof correctLegs>[0]} input @param {string} expected */
function reject(input, expected) {
  try {
    correctLegs(input)
  } catch (error) {
    if (error instanceof RangeError && error.message.includes(expected)) {
      return
    }
    throw error
  }
  throw new Error(`Expected refusal for ${expected}`)
}
reject({...pose, goals: {...pose.goals, right: [2, 0.05, -0.12]}}, 'right foot goal')
reject({...pose, map: {...map, poles: {...map.poles, left: [0, 0, 0]}}}, 'left knee pole')
reject({...pose, goals: {...pose.goals, left: [0, 0.03, 0.12]}}, 'left sole')
reject(
  {
    ...pose,
    goals: {...pose.goals, left: [0.095, 0.05, 0.12]},
    map: {...map, poles: {...map.poles, left: [0, -1, 0]}}
  },
  'left knee pole'
)
const tilted = pose.receiverWorld.map((node, i) => (i === 3 ? {...node, rotation: [0.6, 0, 0, 0.8]} : node))
reject({...pose, receiverWorld: tilted}, 'left foot must stay flat')
const broken = pose.receiverBind.map((node, i) => (i === 5 ? {...node, parent: 2} : node))
reject({...pose, receiverBind: broken}, 'right leg requires')
if (JSON.stringify(pose) !== before) {
  throw new Error('Mutated borrowed transforms')
}

const small = {...map, poles: {...map.poles, left: [1e-7, 0, 0]}}
if (JSON.stringify(correctLegs({...pose, map: small})) !== JSON.stringify(correctLegs(pose))) {
  throw new Error('Pole magnitude must not change the joint angles')
}
// A large parallel vector can leave a nonzero projection after floating point cancellation.
const huge = {...map, poles: {...map.poles, left: [-11925000000000, -55499999999999.99, 0]}}
reject({...pose, map: huge, goals: {...pose.goals, left: [-0.02425, 0.295, 0.12]}}, 'left knee pole')
