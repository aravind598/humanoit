import assert from 'node:assert/strict'
import test from 'node:test'
import {Quaternion, Vector3} from 'three'
import {correctArm} from '../../src/rig-preview/arm.ts'

const elbow = {parent: -1, position: [0, 0, 0], rotation: [0, 0, 0, 1]}
const wrist = {parent: 0, position: [1, 0, 0], rotation: [0, 0, 0, 1]}
const target = {...wrist, position: [0, 1, 0]}
const pair = {source: 0, receiver: 0}
const pose = {
  map: {pairs: {forearm: pair, hand: {source: 1, receiver: 1}}},
  sourceBind: [elbow, wrist],
  sourceWorld: [elbow, {...wrist, rotation: [0.6, 0, 0, 0.8]}],
  receiverBind: [elbow, target],
  receiverLocal: [elbow, target]
}

/** @param {readonly number[]} values */
function q(values) {
  return new Quaternion().fromArray(values)
}
await test('transfer wrist roll between different anatomical axes without a helper', () => {
  const [base, hand] = correctArm(pose)
  assert.deepEqual(base, {node: 0, rotation: elbow.rotation})
  assert.ok(hand?.node === 1)
  assert.ok(
    new Vector3(0, 0, 1).applyQuaternion(q(hand.rotation)).distanceTo(new Vector3(0.96, 0, 0.28)) < 1e-12
  )
})

/** @param {number} split */
function sample(split) {
  const helper = {parent: 0, position: [0, 0.5, 0], rotation: [0, 0, 1, 0]}
  const hand = {...target, parent: 2}
  const prop = {parent: 1, position: [0, 0, 0.1], rotation: [0, 0, 0, 1]}
  return {
    ...pose,
    map: {...pose.map, helper: {receiver: 2, split}},
    receiverBind: [elbow, hand, helper, {...prop, position: [0, 1, 0.1]}],
    receiverLocal: [elbow, {...hand, position: [0, -0.5, 0], rotation: [0, 0, -1, 0]}, helper, prop]
  }
}
await test('split across a rotated helper while preserving total roll, prop and inputs', () => {
  for (const split of [0, 0.35, 1]) {
    const input = sample(split)
    const before = globalThis.structuredClone(input)
    const output = correctArm(input)
    const [base, helper, hand] = output
    assert.deepEqual(base, {node: 0, rotation: elbow.rotation})
    assert.ok(helper?.node === 2 && hand?.node === 1 && output.length === 3)
    const world = q(helper.rotation)
    const angle = 2 * Math.asin(0.6) * split
    const point = new Vector3(0, 0, 1).applyQuaternion(world)
    assert.ok(point.distanceTo(new Vector3(Math.sin(angle), 0, Math.cos(angle))) < 1e-12)
    const prop = new Vector3(0, 0, 0.1).applyQuaternion(world.multiply(q(hand.rotation)))
    assert.ok(prop.distanceTo(new Vector3(0.096, 0, 0.028)) < 1e-12)
    correctArm(sample(0.7))
    assert.deepEqual(correctArm(input), output)
    assert.deepEqual(input, before)
  }
})
await test('reject nonaxial rotation or an invalid helper without partial writes', () => {
  const input = sample(0.5)
  const swing = {...input, sourceWorld: [elbow, {...wrist, rotation: [0, 0.6, 0, 0.8]}]}
  const before = globalThis.structuredClone(swing)
  assert.throws(() => correctArm(swing), {name: 'RangeError', message: /off-axis/u})
  assert.deepEqual(swing, before)
  assert.throws(() => correctArm(sample(-0.1)), /helper split/u)
  assert.throws(() => correctArm({...input, receiverBind: [elbow, target, elbow]}), /relationship/u)
  const displaced = {...input, receiverBind: [elbow, {...target, parent: 2}, {...wrist, parent: 0}]}
  assert.throws(() => correctArm(displaced), /segment/u)
})
await test('antipodal inputs agree, with shortest signed roll on either side of a half turn', () => {
  const input = sample(0.5)
  /** @param {number} x @param {number} w */
  function splitRoll(x, w) {
    const [, helper, hand] = correctArm({...input, sourceWorld: [elbow, {...wrist, rotation: [x, 0, 0, w]}]})
    assert.ok(helper !== undefined && hand !== undefined)
    const basis = q(helper.rotation)
    const partial = new Vector3(0, 0, 1).applyQuaternion(basis)
    const total = new Vector3(0, 0, 1).applyQuaternion(basis.multiply(q(hand.rotation)))
    assert.ok(total.distanceTo(new Vector3(2 * x * w, 0, 1 - 2 * x * x)) < 1e-12)
    return partial.x
  }
  const small = 1e-6,
    near = Math.sqrt(1 - small * small)
  assert.ok(splitRoll(near, small) > 0.999)
  assert.ok(splitRoll(near, -small) < -0.999)
  assert.equal(splitRoll(-near, -small), splitRoll(near, small))
  assert.ok(splitRoll(-1, 0) > 0.999)
  assert.equal(splitRoll(-1, 0), splitRoll(1, 0))
})
await test('remove forearm swing and nonidentity hand bind before measuring axial roll', () => {
  const forearm = {...elbow, rotation: [0, 0, 1, 0]}
  const hand = {...wrist, position: [-1, 0, 0], rotation: [0, 0, 0, 1]}
  // Local bind hand is -Z half turn, then X roll. Current forearm is identity.
  const sourceWorld = [elbow, {...wrist, rotation: [0, 0.6, -0.8, 0]}]
  const input = sample(0.5)
  const [, helper, tip] = correctArm({...input, sourceBind: [forearm, hand], sourceWorld})
  assert.ok(helper !== undefined && tip !== undefined)
  const surface = new Vector3(0, 0, 0.03)
  const mid = surface.clone().applyQuaternion(q(helper.rotation))
  const end = surface.clone().applyQuaternion(q(helper.rotation).multiply(q(tip.rotation)))
  const weighted = mid.lerp(end, 0.5)
  assert.ok(weighted.distanceTo(new Vector3(0.0234, 0, 0.0162)) < 1e-12)
})
