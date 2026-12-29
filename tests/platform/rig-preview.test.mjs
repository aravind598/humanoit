import assert from 'node:assert/strict'
import test from 'node:test'
import {at} from '../rig-preview/poses.ts'
import {chunks, writeGlb} from '../../src/rig/sparse.js'
import {z} from 'zod'
import {SkinnedMesh} from 'three'
import {preparePreview} from '../../src/rig-preview/session.ts'
import {rigFixture, mappedPose} from '../rig-preview/fixture.ts'
import {measure, times} from '../rig-preview/reference.ts'
import {readback, roundTrip} from '../rig-preview/readback.ts'

await test('one saved clip drives both corrected chains without changing the inputs', async () => {
  const data = rigFixture()
  const {source, receiver, map} = data
  const before = globalThis.structuredClone(data)
  const view = await preparePreview(source, receiver, 0, map)
  try {
    const body = view.receiver.children.at(0)
    assert.ok(body instanceof SkinnedMesh)
    const binds = JSON.stringify(body.skeleton.boneInverses)
    const start = view.seek(0)
    const result = measure(t => readback(receiver, view.seek(t)))
    assert.ok(result.passed, JSON.stringify(result.maxima))
    assert.deepEqual(view.seek(0), start)
    assert.equal(JSON.stringify(body.skeleton.boneInverses), binds)
    assert.deepEqual(data, before)
    assert.deepEqual(roundTrip(receiver), receiver)
    // Append a test-only clip to an untouched receiver, then resample it through the independent reader.
    const {json, bin} = z
      .object({
        json: z.looseObject({accessors: z.array(z.unknown()), bufferViews: z.array(z.unknown())}),
        bin: z.instanceof(Uint8Array)
      })
      .parse(chunks(receiver))
    const seconds = Array.from({length: 61}, (_, i) => i / 60)
    const rows = seconds.map(t => view.seek(t))
    const bytes = Array.from(bin)
    /** @param {string} type @param {readonly number[]} values */
    const append = (type, values) => {
      const packed = new Uint8Array(new Float32Array(values).buffer)
      const bufferView = json.bufferViews.length
      json.bufferViews.push({buffer: 0, byteLength: packed.length, byteOffset: bytes.length})
      bytes.push(...packed)
      const limits = type === 'SCALAR' ? {min: [0], max: [1]} : {}
      return json.accessors.push({bufferView, type, count: rows.length, componentType: 5126, ...limits}) - 1
    }
    const input = append('SCALAR', seconds)
    const joints = Array.from({length: 14}, (_, i) => i + 1)
    const channels = joints.map((node, sampler) => ({
      sampler,
      target: {node, path: node === 1 ? 'translation' : 'rotation'}
    }))
    const samplers = joints.map(i => {
      const data = rows.flatMap(row => (i === 1 ? at(row, i).position : at(row, i).rotation))
      return {input, output: append(i === 1 ? 'VEC3' : 'VEC4', data)}
    })
    const clip = {...json, buffers: [{byteLength: bytes.length}], animations: [{channels, samplers}]}
    const saved = roundTrip(writeGlb(clip, new Uint8Array(bytes)))
    const replay = measure(t => readback(saved, t))
    assert.ok(replay.passed, JSON.stringify(replay.maxima))
    for (const names of [false, true]) {
      assert.equal(measure(t => readback(receiver, mappedPose(t, names).receiverLocal)).passed, false)
    }
    for (const i of times.keys()) {
      const t = ((i * 79) % 241) / 240
      const frame = view.seek(t)
      view.seek(1)
      assert.deepEqual(view.seek(t), frame)
    }
  } finally {
    view.dispose()
  }
  assert.throws(() => view.seek(0), /closed/u)
})
await test('invalid map, aborted loading and exit cannot leave a running sampler', async () => {
  const {source, receiver, map} = rigFixture()
  await assert.rejects(preparePreview(source, receiver, 0, {}), /map|missing|expected/iu)
  const cancelled = new globalThis.AbortController()
  const loading = preparePreview(source, receiver, 0, map, cancelled.signal)
  cancelled.abort()
  await assert.rejects(loading, {name: 'AbortError'})
  const active = new globalThis.AbortController()
  const preview = await preparePreview(source, receiver, 0, map, active.signal)
  active.abort()
  assert.throws(() => preview.seek(0), /closed/u)
  preview.dispose()
})
