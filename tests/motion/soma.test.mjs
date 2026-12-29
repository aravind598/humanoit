import test from 'node:test'
import assert from 'node:assert/strict'
import {Quaternion, Vector3, Euler} from 'three'
import {readSoma, somaClip} from '../../src/motion/soma.js'

const identity = [0, 0, 0, 1],
  y = new Vector3(0, 1, 0),
  x = new Vector3(1, 0, 0),
  /** @type {(axis: Readonly<Vector3>, angle: number) => Quaternion} */
  turn = (axis, angle) => new Quaternion().setFromAxisAngle(axis, angle),
  frame = (/** @type {readonly number[]} */ q = identity, dx = 0) => ({root: [dx, 0, 0], q: [identity, q]}),
  sample = () => ({
    format: 'humanoit-soma-motion/1',
    fps: 2,
    joints: ['Hips', 'LeftForeArm'],
    frames: [frame(), frame(turn(y, -0.6).toArray(), 0.1), frame()]
  }),
  body = {jointNames: ['root', 'pelvis', 'lowerarm_l'], parents: [-1, 0, 1]},
  basis = turn(x, 0.7),
  /** @type {(arm: Readonly<Quaternion>) => number[]} */
  rotations = arm => [...turn(y, 0.5), ...identity, ...arm],
  rest = {rotations: rotations(basis)},
  /** @type {(body: unknown, pose: Readonly<{rotations: readonly number[]}>) => readonly number[]} */
  reference = (_, pose) => pose.rotations,
  /** @type {(values: ArrayLike<number>, index: number) => number} */
  channel = (values, index) => {
    const value = values[index]
    assert.ok(value !== undefined && Number.isFinite(value))
    return value
  },
  // Each joint has nine channels. The forearm's ZYX rotation starts at offset 21.
  /** @type {(values: ArrayLike<number>) => Quaternion} */
  forearm = values =>
    new Quaternion().setFromEuler(
      new Euler(channel(values, 21), channel(values, 22), channel(values, 23), 'ZYX')
    )

test('SOMA bind correction, metric root, interpolation, seek and reset',()=>{
  const clip = somaClip(sample(), reference),
    pose = clip.bind(body, rest),
    /** @type {(time: number) => Float64Array} */
    at = time => {
      const values = new Float64Array(27)
      pose(time, values)
      return values
    }
  assert.equal(clip.length, 1)
  const mid = at(0.5)
  for (const time of [0.25, 0.5]) {
    const values = at(time),
      actual = basis.clone().multiply(forearm(values)).multiply(basis.clone().invert())
    assert.ok(actual.angleTo(turn(y, -1.2 * time)) < 1e-6)
    const root = new Vector3().fromArray(values, 9).applyQuaternion(turn(y, 0.5))
    assert.ok(root.distanceTo(new Vector3(0.2 * time, 0, 0)) < 1e-8)
  }
  assert.ok(at(1).every(value => Math.abs(value) < 1e-10))
  assert.deepEqual(at(0.5), mid)
  // take.js writes a captured frame into a view of the shared Float32 motion buffer.
  const captured = new Float32Array(mid.length + 2).fill(7),
    slot = captured.subarray(1, -1)
  slot.fill(0)
  pose(0.5, slot)
  assert.deepEqual(slot, Float32Array.from(mid))
  assert.equal(captured.at(0), 7)
  assert.equal(captured.at(-1), 7)
  assert.deepEqual(at(-1), at(0))
  assert.deepEqual(at(2), at(1))
  assert.throws(() => clip.bind({...body, jointNames: ['root', 'pelvis']}, rest), /lowerarm_l/u)
})

test('SOMA rejects malformed or unsupported data before playback',async()=>{
  const version = 'expected version 1 of the converted clip.',
    invalidRate = 'expected 1–60 fps.',
    invalidJoints = 'include Hips and only unique supported body joints.',
    invalidDuration = 'expected at least two samples and at most one minute.',
    invalidRotation = 'invalid unit quaternion at frame 1',
    invalidRoot = 'invalid root displacement at frame 1'
  for (const {changes, message} of [
    {changes: {format: 'old', extra: true}, message: version},
    {changes: {extra: true, fps: 0}, message: 'unexpected clip field.'},
    {changes: {fps: 0, joints: []}, message: invalidRate},
    {changes: {fps: 100}, message: invalidRate},
    {changes: {fps: '2'}, message: invalidRate},
    {changes: {frames: []}, message: invalidDuration},
    {changes: {frames: Array.from({length: 122}, () => frame())}, message: invalidDuration},
    {changes: {joints: ['Hips', 'Hips']}, message: invalidJoints},
    {changes: {joints: ['Hips', '__proto__']}, message: invalidJoints},
    {changes: {joints: ['LeftArm'], frames: []}, message: invalidJoints},
    {changes: {joints: ['Hips', 1]}, message: invalidJoints},
    {changes: {frames: [frame(), frame([0, 0, 0, 0])]}, message: invalidRotation},
    {changes: {frames: [frame(), frame([Number.NaN, 0, 0, 1])]}, message: invalidRotation},
    {changes: {frames: [frame(), frame(identity, Number.POSITIVE_INFINITY)]}, message: invalidRoot},
    {changes: {frames: [frame(), frame(identity, 21)]}, message: invalidRoot},
    {changes: {frames: [frame(), {root: [21, 0, 0], q: []}]}, message: invalidRoot},
    {changes: {frames: [frame(), {root: [0, 0, 0], q: []}]}, message: 'missing rotations at frame 1'},
    {changes: {frames: [frame(), {extra: true, root: [], q: []}]}, message: 'unexpected sample field.'},
    {changes: {frames: [frame(), 1]}, message: invalidRoot},
    {changes: {frames: [frame(), null]}, message: 'unexpected sample field.'}
  ]) {
    assert.throws(() => somaClip({...sample(), ...changes}, reference), {
      message: `SOMA-X motion: ${message}`
    })
  }
  assert.equal(
    somaClip({...sample(), frames: Array.from({length: 121}, () => frame())}, reference).length,
    60
  )
  await assert.rejects(
    readSoma(new globalThis.Blob(['{']), () => true, reference),
    /converted/u
  )
  await assert.rejects(
    readSoma(
      {
        size: 4_194_305,
        text: () => {
          throw new Error('Oversized file was read')
        }
      },
      () => true,
      reference
    ),
    /4 MiB/u
  )
})

test('SOMA ignores a read completed after the character changed',async()=>{
  let current = true,
    started = false
  const file = {
      size: 128,
      text: async () => {
        started = true
        await Promise.resolve()
        assert.equal(current, false)
        return '{'
      }
    },
    pending = readSoma(file, () => current, reference)
  assert.equal(started, true)
  current = false
  assert.equal(await pending, null)
})

test('SOMA reference lifts a lowered bind arm before the bend',()=>{
  const lifted = turn(x, 1.2),
    pose = somaClip(sample(), () => rotations(lifted)).bind(body, rest)
  for (const time of [0, 0.5]) {
    const values = new Float64Array(27)
    pose(time, values)
    const out = basis.clone().multiply(forearm(values))
    assert.ok(out.angleTo(turn(y, -1.2 * time).multiply(lifted)) < 1e-6)
  }
})

test('SOMA preview drops only whole triples omitted by Keep this frame',()=>{
  const small = frame(turn(y, 1e-12).toArray(), 1e-12),
    big = frame(turn(y, 0.25).toArray(), 0.02),
    pose = somaClip({...sample(), frames: [small, big]}, reference).bind(body, rest),
    values = new Float64Array(27)
  pose(0.5, values)
  assert.ok(Math.abs(channel(values, 9)) > 0.01 && Math.abs(channel(values, 22)) > 0.1)
  pose(0, values)
  assert.ok(values.every(value => value === 0))
})
