import {
  Quaternion,
  Vector3,
  DiscreteInterpolant,
  InterpolateDiscrete,
  InterpolateLinear,
  LinearInterpolant,
  QuaternionKeyframeTrack,
  QuaternionLinearInterpolant,
  VectorKeyframeTrack
} from 'three'

interface Frame {
  readonly parent: number
  readonly position: readonly number[]
  readonly rotation: readonly number[]
}
interface Source {
  readonly nodes: readonly Frame[]
  readonly channels: readonly {readonly node: number; readonly path: 'translation' | 'rotation'}[]
  readonly clip: {
    readonly duration: number
    readonly tracks: readonly {
      readonly times: Readonly<ArrayLike<number>>
      readonly values: Readonly<ArrayLike<number>>
      readonly getInterpolation: () => number
    }[]
  }
}

function sampleChannel(
  track: Source['clip']['tracks'][number] | undefined,
  node: number,
  path: 'rotation' | 'translation',
  root: number,
  count: number
): {
  node: number
  translation: boolean
  sampler: DiscreteInterpolant | LinearInterpolant | QuaternionLinearInterpolant
  output: Float32Array
} {
  const translation = path === 'translation'
  if (
    track === undefined ||
    node < 0 ||
    node >= count ||
    (translation
      ? node !== root || !(track instanceof VectorKeyframeTrack)
      : node === root || !(track instanceof QuaternionKeyframeTrack))
  ) {
    throw new RangeError('Expected root translation or joint rotation')
  }
  const size = translation ? 3 : 4
  if (track.times.length === 0 || track.values.length !== size * track.times.length) {
    throw new RangeError('Invalid keyframe dimensions')
  }
  const interpolation = track.getInterpolation()
  if (interpolation !== InterpolateDiscrete && interpolation !== InterpolateLinear) {
    throw new RangeError('Unsupported interpolation')
  }
  const output = new Float32Array(size)
  const Interpolator =
    interpolation === InterpolateDiscrete
      ? DiscreteInterpolant
      : translation
        ? LinearInterpolant
        : QuaternionLinearInterpolant
  const sampler = new Interpolator(track.times, track.values, output.length, output)
  return {node, translation, sampler, output}
}

/** Sample decoded tracks by their GLB node indices, independently of display names. */
function sourceSampler({nodes, channels, clip}: Source, root: number): (time: number) => Frames {
  if (channels.length !== clip.tracks.length || !Number.isFinite(clip.duration) || clip.duration <= 0) {
    throw new RangeError('Invalid clip duration or channel count')
  }
  const tracks = channels.map(({node, path}, index) =>
    sampleChannel(clip.tracks.at(index), node, path, root, nodes.length)
  )
  return (time: number): readonly Frame[] => {
    if (!Number.isFinite(time) || time < 0 || time > clip.duration) {
      throw new RangeError('Time outside animation')
    }
    const pose = [...nodes]
    for (const {node, translation, sampler, output} of tracks) {
      const bind = nodes.at(node)
      if (bind === undefined) {
        throw new RangeError('Invalid source joint')
      }
      // The interpolants reuse their output between seeks. Return independent, normalized samples.
      sampler.evaluate(time)
      if (
        !output.every(value => Number.isFinite(value)) ||
        (!translation && Math.abs(Math.hypot(...output) - 1) > 1e-4)
      ) {
        throw new RangeError('Invalid interpolated joint transform')
      }
      pose[node] = translation
        ? {...bind, position: [...output]}
        : {...bind, rotation: new Quaternion().fromArray(output).normalize().toArray()}
    }
    return pose
  }
}

type Frames = readonly Frame[]
type Pair = Readonly<{source: number; receiver: number}>
interface Mapping {
  readonly scale: number
  readonly pairs: Readonly<Record<string, Pair> & {root: Pair; leftFoot: Pair; rightFoot: Pair}>
}

const origin: Frame = {parent: -1, position: [0, 0, 0], rotation: [0, 0, 0, 1]}
const position = (frame: Frame): Vector3 => new Vector3().fromArray(frame.position)
const rotation = (frame: Frame): Quaternion => new Quaternion().fromArray(frame.rotation)
function at(frames: Frames, node: number): Frame {
  const value = frames.at(node)
  if (node < 0 || value === undefined) {
    throw new RangeError('Missing mapped node')
  }
  return value
}

// Each validated hierarchy is acyclic and bounded. A child may precede its parent in the file.
function compose(
  frames: Frames,
  localFor?: (index: number, local: Frame, parent: Frame) => Frame
): {local: Frames; world: Frames} {
  const local: Frame[] = [],
    world: Frame[] = []
  function solve(index: number): Frame {
    const cached = world.at(index)
    if (cached !== undefined) {
      return cached
    }
    const frame = at(frames, index)
    const parent = frame.parent === -1 ? origin : solve(frame.parent)
    const transform = localFor?.(index, frame, parent) ?? frame
    const basis = rotation(parent)
    const point = position(transform).applyQuaternion(basis).add(position(parent))
    const absolute = {
      parent: frame.parent,
      position: point.toArray(),
      rotation: basis.multiply(rotation(transform)).normalize().toArray()
    }
    local[index] = transform
    world[index] = absolute
    return absolute
  }
  for (const index of frames.keys()) {
    solve(index)
  }
  return {local, world}
}

function receiverSampler(
  nodes: Frames,
  links: readonly Pair[],
  root: number,
  sourceBind: Frames,
  receiverBind: Frames
): (sourceWorld: Frames, rootTravel: readonly number[]) => {local: Frames; world: Frames} {
  const offsets = new Map(
    links.map(({source: from, receiver: to}) => {
      // Right-multiply each animated world orientation by the source-to-receiver bind offset.
      const offset = rotation(at(sourceBind, from))
        .invert()
        .multiply(rotation(at(receiverBind, to)))
      return [to, {from, offset}] as const
    })
  )
  return (sourceWorld: Frames, rootTravel: readonly number[]) =>
    compose(nodes, (id, local, parent) => {
      const link = offsets.get(id)
      if (link === undefined) {
        return local
      }
      const inverse = rotation(parent).invert()
      const originHere =
        id === root
          ? position(local).add(new Vector3().fromArray(rootTravel).applyQuaternion(inverse)).toArray()
          : local.position
      const world = rotation(at(sourceWorld, link.from)).multiply(link.offset)
      return {
        parent: local.parent,
        position: originHere,
        rotation: inverse.multiply(world).normalize().toArray()
      }
    })
}

interface MotionPose {
  readonly time: number
  readonly sourceLocal: Frames
  readonly sourceWorld: Frames
  readonly sourceBind: Frames
  readonly receiverBind: Frames
  readonly receiverLocal: Frames
  readonly receiverWorld: Frames
  readonly rootTravel: readonly number[]
  readonly goals: Readonly<{left: readonly number[]; right: readonly number[]}>
}

/**
 * Prepare a disposable, name-independent sampler from a decoded clip and validated joint map.
 * Frames use GLB node order, right-handed Y-up metres and XYZW rotations. Call with seconds
 * in [0, duration]. Reject unsupported channels before returning a sample. No scene writes.
 */
function mapMotion(
  source: Source,
  receiver: Readonly<{nodes: Frames}>,
  map: Mapping
): (time: number) => MotionPose {
  const {scale, pairs} = map
  const {root} = pairs
  const links = Object.values(pairs)
  const animated = new Set(links.map(pair => pair.source))
  if (source.channels.some(channel => !animated.has(channel.node))) {
    throw new RangeError('Animation on an unmapped joint')
  }
  const sample = sourceSampler(source, root.source)
  const sourceBind = compose(source.nodes).world
  const receiverBind = compose(receiver.nodes).world
  const firstRoot = position(at(compose(sample(0)).world, root.source))
  const initialOffset = firstRoot.sub(position(at(sourceBind, root.source)))
  const retarget = receiverSampler(receiver.nodes, links, root.receiver, sourceBind, receiverBind)
  return (time: number): MotionPose => {
    const sourceLocal = sample(time)
    const sourceWorld = compose(sourceLocal).world
    // Feet and root must share the same travel origin, even when the first key is offset from rest.
    const moved = (from: number): Vector3 =>
      position(at(sourceWorld, from))
        .sub(position(at(sourceBind, from)))
        .sub(initialOffset)
        .multiplyScalar(scale)
    const rootTravel = moved(root.source).toArray()
    const pose = retarget(sourceWorld, rootTravel)
    const goal = (pair: Pair): readonly number[] =>
      position(at(receiverBind, pair.receiver)).add(moved(pair.source)).toArray()
    return {
      time,
      sourceLocal,
      sourceWorld,
      sourceBind,
      receiverBind,
      receiverLocal: pose.local,
      receiverWorld: pose.world,
      rootTravel,
      goals: {left: goal(pairs.leftFoot), right: goal(pairs.rightFoot)}
    }
  }
}

export {mapMotion}
export type {MotionPose}
