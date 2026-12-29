import {loadRigPair} from './intake.ts'
import {validateRigMap} from './map.ts'
import {mapMotion} from './motion.ts'
import {correctArm} from './arm.ts'
import {correctLegs} from './legs.ts'
import type {RigMap, RigTable} from './map.ts'
import type {MotionPose} from './motion.ts'
import type {Group} from 'three'

type Bytes = Readonly<ArrayLike<number>>
type Frames = MotionPose['receiverLocal']
interface Preview {
  readonly source: Group
  readonly receiver: Group
  readonly duration: number
  readonly seek: (time: number) => Frames
  readonly dispose: () => void
}

function corrected(pose: MotionPose, map: RigMap): Frames {
  const input = {...pose, map}
  const frames = [...pose.receiverLocal]
  // Both chains must succeed before anything touches the two working scenes.
  for (const {node, rotation} of [...correctArm(input), ...correctLegs(input)]) {
    const base = frames.at(node)
    if (base === undefined) {
      throw new RangeError('Missing correction joint')
    }
    frames[node] = {...base, rotation}
  }
  return frames
}

// Check every authored key and a uniform sweep before playback. Seek still validates the exact requested time.
function preflight(
  clip: Readonly<{duration: number; tracks: readonly {readonly times: Readonly<Iterable<number>>}[]}>,
  sample: (time: number) => MotionPose,
  map: RigMap
): void {
  const times = new Set<number>()
  for (const track of clip.tracks) {
    for (const time of track.times) {
      times.add(time)
      if (times.size > 600) {
        throw new RangeError('Preview supports up to 600 distinct key times.')
      }
    }
  }
  for (let i = 0; i <= 240; i += 1) {
    times.add((i / 240) * clip.duration)
  }
  for (const time of times) {
    corrected(sample(time), map)
  }
}

function resolve(input: unknown, source: RigTable, receiver: RigTable): RigMap {
  const result = validateRigMap(input, source, receiver)
  if (result.kind === 'invalid') {
    throw new RangeError(`${result.role}: ${result.reason}`)
  }
  return result.map
}

/** Own disposable scenes only. Seek uses seconds and returns receiver-local frames in GLB order. */
async function preparePreview(
  sourceBytes: Bytes,
  targetBytes: Bytes,
  clip: number,
  input: unknown,
  signal?: Readonly<AbortSignal>
): Promise<Preview> {
  const pair = await loadRigPair(sourceBytes, targetBytes, clip, signal)
  const {source, receiver} = pair
  let closed = false
  const dispose = (): void => {
    if (!closed) {
      closed = true
      signal?.removeEventListener('abort', dispose)
      pair.dispose()
    }
  }
  try {
    signal?.throwIfAborted()
    const map = resolve(input, source, receiver)
    const sample = mapMotion(source, receiver, map)
    preflight(source.clip, sample, map)
    const seek = (time: number): Frames => {
      if (closed) {
        throw new Error('Preview closed')
      }
      const pose = sample(time)
      const frames = corrected(pose, map)
      for (const rig of [source, receiver]) {
        const transforms = rig === source ? pose.sourceLocal : frames
        for (const [i, object] of rig.objects.entries()) {
          const frame = transforms.at(i)
          if (frame !== undefined) {
            object.position.fromArray(frame.position)
            object.quaternion.fromArray(frame.rotation)
          }
        }
        rig.scene.updateMatrixWorld(true)
      }
      return frames
    }
    signal?.addEventListener('abort', dispose, {once: true})
    return {source: source.scene, receiver: receiver.scene, duration: source.clip.duration, seek, dispose}
  } catch (error) {
    dispose()
    throw error
  }
}
export {preparePreview}
export type {Preview}
