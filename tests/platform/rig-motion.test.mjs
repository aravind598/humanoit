import assert from 'node:assert/strict'
import test from 'node:test'
import {InterpolateDiscrete, InterpolateSmooth, QuaternionKeyframeTrack, VectorKeyframeTrack} from 'three'
import {mapMotion} from '../../src/rig-preview/motion.ts'

// Two independently rotated rest bases. One chain is reordered and its joint's local +X points up.
const half = Math.SQRT1_2
const sourceNodes = [
  {parent: -1, position: [2, 0, 0], rotation: [0, 0, 0, 1]},
  {parent: 0, position: [0, 1, 0], rotation: [0, 0, 0, 1]},
  {parent: 1, position: [2, 0, 0], rotation: [0, 0, 0, 1]},
  {parent: 0, position: [0, -1, 0], rotation: [0, 0, 0, 1]}
]
const receiver = {
  nodes: [
    {parent: 2, position: [0, -1, 0], rotation: [0, 0, 0, 1]},
    {parent: 3, position: [0, -0.5, 0], rotation: [0, 0, 0, 1]},
    {parent: 3, position: [0, 0.5, 0], rotation: [0, 0, half, half]},
    {parent: -1, position: [-2, 0, 0], rotation: [0, 0, 0, 1]},
    {parent: 0, position: [0, 0, 0.2], rotation: [0, 0, 0, 1]}
  ]
}
const map = {
  scale: 0.5,
  pairs: {
    leftFoot: {source: 2, receiver: 0},
    root: {source: 0, receiver: 3},
    rightFoot: {source: 3, receiver: 1},
    joint: {source: 1, receiver: 2}
  }
}
const travel = new VectorKeyframeTrack('same.position', [0, 1], [3, 0, 0, 5, 0, 0])
const bend = new QuaternionKeyframeTrack('same.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, half, half])
/** @type {Parameters<typeof mapMotion>[0]} */
const source = {
  nodes: sourceNodes,
  channels: [
    {node: 0, path: 'translation'},
    {node: 1, path: 'rotation'}
  ],
  clip: {duration: 1, tracks: [travel, bend]}
}

await test('restore receiver bind at zero and map a saved quarter turn across unequal limb lengths', () => {
  const before = JSON.stringify({source, receiver, map})
  const sample = mapMotion(source, receiver, map)
  const last = sample(1)
  for (let i = 0; i <= 240; i += 1) {
    const t = i / 240
    const {receiverWorld, rootTravel, goals} = sample(t)
    const foot = receiverWorld.at(0)?.position
    const angle = (Math.PI * t) / 2
    assert.ok(foot)
    assert.ok(
      Math.hypot(
        Number(foot[0]) + 2 - t - Math.cos(angle),
        Number(foot[1]) - 0.5 - Math.sin(angle),
        Number(foot[2])
      ) < 1e-6
    )
    assert.ok(Math.abs((rootTravel.at(0) ?? Number.NaN) - t) < 1e-6)
    assert.ok(Math.abs((goals.right.at(0) ?? Number.NaN) + 2 - t) < 1e-6)
    assert.deepEqual(receiverWorld.at(4)?.position.at(2), 0.2)
  }
  assert.deepEqual(sample(1), last)
  assert.deepEqual(sample(0).receiverLocal.at(4), receiver.nodes.at(4))
  assert.equal(JSON.stringify({source, receiver, map}), before)
})

await test('sample discrete root motion with unit scale relative to the first key', () => {
  const step = travel.clone().setInterpolation(InterpolateDiscrete)
  const sample = mapMotion({...source, clip: {duration: 1, tracks: [step, bend]}}, receiver, {
    ...map,
    scale: 1
  })
  assert.deepEqual(sample(0.5).rootTravel, [0, 0, 0])
  assert.deepEqual(sample(1).rootTravel, [2, 0, 0])
  assert.deepEqual(sample(0).rootTravel, [0, 0, 0])
})

await test('reject invalid time, unmapped motion and unsupported track kinds before changing the receiver', () => {
  const before = JSON.stringify(receiver)
  const sample = mapMotion(source, receiver, map)
  for (const time of [-1, Number.NaN, 1.01, Number.POSITIVE_INFINITY]) {
    assert.throws(() => sample(time), /Time outside/u)
  }
  assert.throws(
    () => mapMotion({...source, channels: [{node: 8, path: 'rotation'}]}, receiver, map),
    /unmapped/u
  )
  assert.throws(
    () => mapMotion({...source, clip: {duration: 1, tracks: [travel, travel]}}, receiver, map),
    /joint rotation/u
  )
  assert.throws(
    () =>
      mapMotion(
        {...source, clip: {duration: 1, tracks: [travel.clone().setInterpolation(InterpolateSmooth), bend]}},
        receiver,
        map
      ),
    /interpolation/u
  )
  assert.equal(JSON.stringify(receiver), before)
})
await test('fail closed if a mutable track becomes corrupt between seeks', () => {
  const joint = bend.clone()
  const sample = mapMotion({...source, clip: {duration: 1, tracks: [travel, joint]}}, receiver, map)
  const start = sample(0)
  joint.values.fill(0, 4)
  assert.throws(() => sample(1), /interpolated joint/u)
  assert.deepEqual(sample(0), start)
  joint.values.fill(Number.NaN, 4)
  assert.throws(() => sample(1), /interpolated joint/u)
})
