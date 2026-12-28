import test from 'node:test'
import assert from 'node:assert/strict'
import {Quaternion, Vector3, Euler} from 'three'
import {readSoma, somaClip} from '../../src/motion/soma.js'

const I = [0, 0, 0, 1],
  y = new Vector3(0, 1, 0),
  x = new Vector3(1, 0, 0)
const turn = (axis, angle) => new Quaternion().setFromAxisAngle(axis, angle)
const frame = (q = I, dx = 0) => ({root: [dx, 0, 0], q: [I, q]})
const sample = () => ({
  format: 'humanoit-soma-motion/1',
  fps: 2,
  joints: ['Hips', 'LeftForeArm'],
  frames: [frame(), frame(turn(y, -0.6).toArray(), 0.1), frame()]
})
const body = {jointNames: ['root', 'pelvis', 'lowerarm_l'], parents: [-1, 0, 1]}
const basis = turn(x, 0.7),
  rest = {rotations: [...turn(y, 0.5).toArray(), ...I, ...basis.toArray()]}

test('SOMA bind correction, metric root, interpolation, seek and reset', () => {
  const clip = somaClip(sample(), (_, r) => r.rotations),
    pose = clip.bind(body, rest)
  const at = t => {
    const d = new Float64Array(27)
    pose(t, d)
    return d
  }
  assert.equal(clip.length, 1)
  const mid = at(0.5)
  for (const t of [0.25, 0.5]) {
    const d = at(t)
    const delta = new Quaternion().setFromEuler(new Euler(...d.slice(21, 24), 'ZYX'))
    const actual = basis.clone().multiply(delta).multiply(basis.clone().invert())
    assert.ok(actual.angleTo(turn(y, -1.2 * t)) < 1e-6)
    const root = new Vector3().fromArray(d, 9).applyQuaternion(turn(y, 0.5))
    assert.ok(root.distanceTo(new Vector3(0.2 * t, 0, 0)) < 1e-8)
  }
  assert.ok(at(1).every(v => Math.abs(v) < 1e-10))
  assert.deepEqual(at(0.5), mid)
  assert.throws(() => clip.bind({...body, jointNames: ['root', 'pelvis']}, rest), /lowerarm_l/)
})

test('SOMA rejects malformed or unsupported data before playback', async () => {
  for (const changes of [
    {format: 'old'},
    {fps: 0},
    {fps: 100},
    {frames: []},
    {frames: Array(122).fill(frame())},
    {joints: ['Hips', 'Hips']},
    {joints: ['Hips', '__proto__']},
    {joints: ['LeftArm']},
    {frames: [frame(), frame([0, 0, 0, 0])]},
    {frames: [frame(), frame([NaN, 0, 0, 1])]},
    {frames: [frame(), frame(I, Infinity)]},
    {frames: [frame(), frame(I, 21)]},
    {frames: [frame(), null]}
  ]) {
    assert.throws(() => somaClip({...sample(), ...changes}), /SOMA-X/)
  }
  await assert.rejects(
    readSoma(new Blob(['{']), () => true),
    /converted/
  )
  await assert.rejects(
    readSoma({size: 4194305}, () => true),
    /4 MiB/
  )
})

test('SOMA ignores a read completed after the character changed', async () => {
  let finish,
    current = true
  const pending = readSoma(
    {
      size: 128,
      text: () =>
        new Promise(resolve => {
          finish = resolve
        })
    },
    () => current
  )
  current = false
  finish(JSON.stringify(sample()))
  assert.equal(await pending, null)
})

test('SOMA reference lifts a lowered bind arm before the bend', () => {
  const lifted = turn(x, 1.2)
  const pose = somaClip(sample(), () => [...turn(y, 0.5).toArray(), ...I, ...lifted.toArray()]).bind(
    body,
    rest
  )
  for (const t of [0, 0.5]) {
    const d = new Float64Array(27)
    pose(t, d)
    const out = basis.clone().multiply(new Quaternion().setFromEuler(new Euler(...d.slice(21, 24), 'ZYX')))
    assert.ok(out.angleTo(turn(y, -1.2 * t).multiply(lifted)) < 1e-6)
  }
})

test('SOMA preview drops only whole triples omitted by Keep this frame', () => {
  const small = frame(turn(y, 1e-12).toArray(), 1e-12)
  const big = frame(turn(y, 0.25).toArray(), 0.02)
  const pose = somaClip({...sample(), frames: [small, big]}, (_, r) => r.rotations).bind(body, rest)
  const d = new Float64Array(27)
  pose(0.5, d)
  assert.ok(Math.abs(d[9]) > 0.01 && Math.abs(d[22]) > 0.1)
  pose(0, d)
  assert.ok(d.every(v => v === 0))
})
