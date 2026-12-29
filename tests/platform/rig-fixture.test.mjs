import {Matrix4, Quaternion, Vector3} from 'three'
import {z} from 'zod'
import {rigFixture, mappedPose} from '../rig-preview/fixture.ts'
import {world, local} from '../rig-preview/poses.ts'
import {expected, measure, times} from '../rig-preview/reference.ts'
import {glbScene} from '../../src/conform/geometry.js'
import {sampleAnimation} from '../../scripts/inspect-animation.mjs'
import {readback, roundTrip} from '../rig-preview/readback.ts'

// Run with node --test tests/platform/rig-fixture.test.mjs
const shuffled = times.map((_, i) => ((i * 79) % 241) / 240)
for (const key of z.enum(['wrist', 'prop', 'patch', 'stance', 'swing']).options) {
  const result = measure(time => {
    const sample = expected(time)
    if (time !== 0.5) {
      return sample
    }
    const wrist = [...sample.wrist],
      prop = [...sample.prop],
      patch = sample.patch.map(p => [...p]),
      leftSole = [...sample.leftSole],
      rightSole = [...sample.rightSole]
    const points = new Map([
      ['wrist', wrist],
      ['prop', prop],
      ['patch', patch[0]],
      ['stance', leftSole],
      ['swing', rightSole]
    ])
    const p = points.get(key)
    if (!p) {
      throw new Error('Unknown metric')
    }
    const axis = key === 'stance' ? 1 : 2
    p[axis] = Number(p[axis]) + 0.001
    return {wrist, prop, patch, leftSole, rightSole}
  })
  const peak = result.maxima[key]
  if (result.passed || peak.time !== 0.5 || Math.abs(peak.mm - 1) > 1e-9) {
    throw new Error(`Missed 1 mm error in ${key}`)
  }
}
const pair = rigFixture(),
  other = rigFixture()
if (
  pair.source.length !== other.source.length ||
  pair.receiver.length !== other.receiver.length ||
  !pair.source.every((b, i) => b === other.source[i]) ||
  !pair.receiver.every((b, i) => b === other.receiver[i])
) {
  throw new Error('Nondeterministic fixture')
}
const sourceBytes = roundTrip(pair.source),
  targetBytes = roundTrip(pair.receiver)
const neutral = z.object({animations: z.undefined().optional()})
const animated = z.object({
  animations: z.array(z.object({channels: z.array(z.unknown()).length(13)})).length(1)
})
animated.parse(glbScene(sourceBytes).raw)
neutral.parse(glbScene(targetBytes).raw)
// Independently skin the ideal joint poses. No clip is attached to the receiver.
for (const order of [times, times.toReversed(), shuffled]) {
  const good = measure(t => readback(targetBytes, local(world(true, t))), order)
  if (!good.passed) {
    throw new Error(JSON.stringify(good.maxima))
  }
}
const names = measure(t => readback(targetBytes, mappedPose(t, true).receiverLocal)),
  rest = measure(t => readback(targetBytes, mappedPose(t).receiverLocal)).maxima
if (
  names.passed ||
  names.maxima.wrist.mm < 1 ||
  rest.wrist.mm >= 1 ||
  rest.prop.mm < 1 ||
  rest.patch.mm < 1 ||
  rest.stance.mm < 1 ||
  rest.swing.mm < 1
) {
  throw new Error('Missing control failure')
}
for (const time of shuffled) {
  const source = glbScene(sourceBytes)
  sampleAnimation(source, {clip: 0, time})
  for (const [index, planned] of mappedPose(time).sourceWorld.entries()) {
    const matrix = z.instanceof(Matrix4).parse(source.matrix(index))
    const offset = new Vector3()
      .setFromMatrixPosition(matrix)
      .distanceTo(new Vector3().fromArray(planned.position))
    const turn = new Quaternion()
      .setFromRotationMatrix(matrix)
      .angleTo(new Quaternion().fromArray(planned.rotation))
    if (!(offset < 0.001 && turn < 0.002)) {
      throw new Error(`Source node ${String(index)} off path at ${String(time)} s`)
    }
  }
}
