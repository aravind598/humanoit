import HandSamples from '../../src/extremities/hand-samples.ts'
import assert from 'node:assert/strict'
import {test} from 'node:test'

// The two centres are (0.5, 0, 0) and (0, -0.25, 1). Left X visits 32767, -32768,
// -32767 steps. Left Z advances one step per slot. Right Y visits -2, 3, -4.
const first = 0,
  fixture = () => {
    const centres = '0000003f000000000000000000000000000080be0000803f',
      high = '7f000000ff0080000000000000000000ff00',
      low = 'ff000000fe0002000100070000000000f400',
      octets = (centres + low + high).match(/../gu) ?? [],
      padding = 1,
      radix = 16,
      source = Uint8Array.from(octets, pair => Number.parseInt(pair, radix)),
      view = new Uint8Array(padding + source.length + padding)
    view.set(source, padding)
    return view.subarray(padding, view.length - padding)
  },
  last = 2,
  left = 1,
  leftFirst = 0.565534,
  leftLast = 0.434466,
  leftMiddle = 0.434464,
  middle = 1,
  one = 1,
  origin = 0,
  right = 0,
  rightFirst = -0.250004,
  rightLast = -0.250008,
  rightMiddle = -0.249994,
  sides = Uint8Array.of(left, right),
  slots = 3,
  step = 0.000002,
  two = 2,
  values = {
    first: Float32Array.of(leftFirst, origin, origin, origin, rightFirst, one),
    last: Float32Array.of(leftLast, origin, two * step, origin, rightLast, one),
    middle: Float32Array.of(leftMiddle, origin, step, origin, rightMiddle, one),
    mixed: Float32Array.of(leftMiddle, origin, step, origin, rightLast, one)
  },
  zero = 0

await test('read signed wrap and mixed sides from an unaligned subview', () => {
  const samples = new HandSamples(fixture(), sides, slots)
  assert.deepEqual(samples.sample(first, first), values.first)
  assert.deepEqual(samples.sample(middle, middle), values.middle)
  assert.deepEqual(samples.sample(last, last), values.last)
  assert.deepEqual(samples.sample(middle, last), values.mixed)
  assert.deepEqual(
    new HandSamples(fixture(), Uint8Array.of(right, left), slots).sample(last, middle),
    values.mixed
  )
})

await test('do not write to the inputs or surrounding bytes', () => {
  const bytes = fixture(),
    original = new Uint8Array(bytes.buffer),
    saved = new Uint8Array(original),
    tags = new Uint8Array(sides)
  assert.deepEqual(new HandSamples(bytes, tags, slots).sample(first, first), values.first)
  assert.deepEqual(original, saved)
  assert.deepEqual(tags, sides)
})

await test('snapshot inputs and reuse the output without changing retained copies', () => {
  const bytes = fixture(),
    labels = new Uint8Array(sides),
    samples = new HandSamples(bytes, labels, slots),
    shared = samples.sample(first, first),
    snapshot = new Float32Array(shared)
  bytes.fill(zero)
  labels.reverse()
  assert.equal(samples.sample(middle, last), shared)
  assert.deepEqual(shared, values.mixed)
  assert.deepEqual(snapshot, values.first)
  shared.fill(zero)
  assert.deepEqual(samples.sample(first, first), snapshot)
})

await test('validate both slots before touching the borrowed result', () => {
  const fraction = 0.5,
    negative = -1,
    samples = new HandSamples(fixture(), sides, slots),
    view = samples.sample(first, first)
  for (const invalid of [negative, fraction, slots, Number.NaN, Infinity]) {
    assert.throws(() => samples.sample(invalid, last), RangeError)
    assert.throws(() => samples.sample(last, invalid), RangeError)
    assert.deepEqual(view, values.first)
  }
  assert.deepEqual(samples.sample(last, last), values.last)
})

await test('reject invalid dimensions, missing hands, unknown tags and extra or short inputs', () => {
  const bytes = fixture(),
    fraction = 0.5,
    invalidTags = [left, right, two],
    negative = -1,
    overCount = 257,
    overLimit = 16_385,
    threeVertices = 90
  for (const count of [negative, zero, fraction, overCount, Number.NaN, Infinity]) {
    assert.throws(() => new HandSamples(bytes, sides, count), /dimensions/u)
  }
  for (const tags of [new Uint8Array(), Uint8Array.of(left), new Uint8Array(overLimit)]) {
    assert.throws(() => new HandSamples(bytes, tags, slots), /dimensions/u)
  }
  for (const tag of sides) {
    assert.throws(() => new HandSamples(bytes, Uint8Array.of(tag, tag), slots), /layout/u)
  }
  assert.throws(
    () => new HandSamples(new Uint8Array(threeVertices), new Uint8Array(invalidTags), slots),
    /layout/u
  )
  assert.throws(() => new HandSamples(bytes.subarray(one), sides, slots), /layout/u)
  assert.throws(() => new HandSamples(new Uint8Array(bytes.length + one), sides, slots), /layout/u)
})

await test('reject shared storage and invalid centres before decoding deltas', () => {
  const bytes = fixture(),
    outside = 3,
    shared = new Uint8Array(new SharedArrayBuffer(bytes.length))
  assert.throws(() => new HandSamples(shared, sides, slots), TypeError)
  assert.throws(() => new HandSamples(bytes, shared, slots), TypeError)
  for (const value of [Number.NaN, Infinity, -Infinity, outside, -outside]) {
    new DataView(bytes.buffer, bytes.byteOffset).setFloat32(zero, value, true)
    assert.throws(() => new HandSamples(bytes, sides, slots), /centre/u)
  }
})

await test('sample both size limits including the last coordinate of the final slot', () => {
  const axes = 3,
    maxSlots = 256,
    maxVertices = 16_384
  for (const {count, vertices} of [
    {count: one, vertices: two},
    {count: maxSlots, vertices: maxVertices}
  ]) {
    const coordinates = vertices * axes,
      end = count - one,
      header = coordinates * Float32Array.BYTES_PER_ELEMENT,
      input = new Uint8Array(header + coordinates * count * Int16Array.BYTES_PER_ELEMENT),
      labels = new Uint8Array(vertices)
    labels[first] = left
    input[header + coordinates * count - one] = one
    assert.equal(new HandSamples(input, labels, count).sample(first, end).at(-one), Math.fround(step))
  }
})
