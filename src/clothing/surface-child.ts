import {BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, Object3D, Quaternion, Vector3} from 'three'
import {isFields} from './rigid-seat.ts'
import {meshComparison, sameComparison} from './mesh-snapshot.js'
import {poseAttachment} from './surface-pose.ts'
import {readSurfaceAttachment, type SurfaceAttachment} from './surface-attachment.ts'

type Points = Readonly<ArrayLike<number>>
interface Refusal {
  readonly kind: 'unavailable'
  readonly reason: string
}
type Applied = Refusal | {readonly kind: 'applied'}
type Review =
  | Refusal
  | {
      readonly kind: 'reviewed'
      readonly childFromRest: Matrix4
      readonly apply: (
        parentDelta: Parameters<typeof poseAttachment>[0],
        attachment: SurfaceAttachment
      ) => Applied
    }
interface Cut {
  readonly positions: Float32Array
  readonly indices: Uint32Array
}
interface Connected {
  readonly stamp: unknown
  readonly ref: unknown
  readonly group: unknown
  readonly mesh: unknown
  readonly geometry: unknown
  readonly cut: unknown
  readonly neutral: Points
  readonly indices: Points
  readonly positions: Points
}
interface Live extends Connected {
  readonly item: Readonly<Record<string, unknown>>
  readonly source: unknown
  readonly attachment: unknown
  readonly frame: unknown
  readonly motion: unknown
  readonly publish: (frame: unknown) => void
}
interface Child {
  readonly begin: () => {readonly restore: boolean; readonly retry: boolean}
  readonly disconnect: () => void
  readonly connect: (group: unknown, mesh: unknown, cut: unknown, positions: unknown, ref: unknown) => void
  readonly captureMotion: (frame: unknown, item: unknown, same: boolean) => void
  readonly setPublisher: (publish: (frame: unknown) => void) => void
  readonly finish: (frame: unknown) => void
  readonly review: (item: unknown, frame: unknown) => Review
}
const unavailable = (reason: string): Refusal => ({kind: 'unavailable', reason}),
  cutBuffers = (cut: unknown): cut is Cut =>
    isFields(cut) && cut.positions instanceof Float32Array && cut.indices instanceof Uint32Array,
  prop = (item: unknown): item is Readonly<Record<string, unknown>> =>
    isFields(item) && item.type === 'projectProp' && isFields(item.geometry),
  neutralRotation = new Quaternion(),
  unitScale = new Vector3(1, 1, 1),
  // A shifted display is no longer the native model-space cut.
  nativeTransform = (object: unknown): boolean =>
    object instanceof Object3D &&
    object.matrixAutoUpdate &&
    object.position.lengthSq() === 0 &&
    object.quaternion.equals(neutralRotation) &&
    object.scale.equals(unitScale),
  owns = (live: Live): boolean => {
    const {group, mesh, geometry, cut, neutral, indices, positions} = live
    if (
      !(group instanceof Group) ||
      !(mesh instanceof Mesh) ||
      !(geometry instanceof BufferGeometry) ||
      !cutBuffers(cut) ||
      !(positions instanceof Float32Array)
    ) {
      return false
    }
    const attribute: unknown = geometry.getAttribute('position')
    return (
      mesh.parent === group &&
      mesh.geometry === geometry &&
      group.visible &&
      mesh.visible &&
      nativeTransform(group) &&
      nativeTransform(mesh) &&
      cut.positions === neutral &&
      cut.indices === indices &&
      cut.positions.buffer !== positions.buffer &&
      neutral.length === positions.length &&
      attribute instanceof BufferAttribute &&
      attribute.itemSize === 3 &&
      attribute.array === positions &&
      geometry.getIndex()?.array === indices
    )
  },
  frameBuffers = (
    frame: unknown
  ): frame is {readonly joints: Float32Array; readonly rotations: Float32Array} =>
    isFields(frame) && frame.joints instanceof Float32Array && frame.rotations instanceof Float32Array

// Capture only when the native base is actually recomputed, including its exact rest-copy shortcut.
function jointMotion(
  body: unknown,
  ref: unknown,
  frame: unknown,
  item: unknown,
  same: boolean
): Matrix4 | undefined {
  if (
    !prop(item) ||
    !isFields(item.geometry) ||
    !isFields(body) ||
    !Array.isArray(body.jointNames) ||
    typeof item.geometry.anchor !== 'string' ||
    !frameBuffers(ref) ||
    !frameBuffers(frame)
  ) {
    return undefined
  }
  if (same) {
    return new Matrix4()
  }
  const joint = body.jointNames.indexOf(item.geometry.anchor)
  if (
    joint === -1 ||
    (joint + 1) * 3 > Math.min(ref.joints.length, frame.joints.length) ||
    (joint + 1) * 4 > Math.min(ref.rotations.length, frame.rotations.length)
  ) {
    return undefined
  }
  // Same joint rotation and start/end centres as poseProjectGeometry; never apply fit twice.
  const rotation = new Quaternion()
      .fromArray(frame.rotations, joint * 4)
      .multiply(new Quaternion().fromArray(ref.rotations, joint * 4).invert()),
    start = new Vector3().fromArray(ref.joints, joint * 3),
    end = new Vector3().fromArray(frame.joints, joint * 3)
  if (
    Math.abs(rotation.length() - 1) > 1e-6 ||
    ![...start, ...end, ...rotation].every(value => Number.isFinite(value))
  ) {
    return undefined
  }
  rotation.normalize()
  return new Matrix4()
    .makeRotationFromQuaternion(rotation)
    .setPosition(end.sub(start.applyQuaternion(rotation)))
}

// Use the same immutable numeric-buffer comparison as garmentFrames. Never trust authored mesh identity alone.
function revision(item: Readonly<Record<string, unknown>>): unknown {
  const {id, geometry, regions} = item
  if (!isFields(geometry) || !Array.isArray(geometry.parts) || !isFields(regions)) {
    return undefined
  }
  try {
    const fit = Object.entries(regions).map(([region, value]: readonly [string, unknown]) => [
      region,
      isFields(value) ? value.fit : undefined
    ])
    return meshComparison({wardrobe: {items: [{id, geometry, fit}]}})
  } catch {
    return undefined
  }
}

function connection(
  group: unknown,
  mesh: unknown,
  cut: unknown,
  positions: unknown,
  ref: unknown,
  item: unknown
): Connected | undefined {
  if (mesh instanceof Mesh && cutBuffers(cut) && positions instanceof Float32Array && prop(item)) {
    const geometry: unknown = mesh.geometry
    const stamp = revision(item)
    return stamp === undefined
      ? undefined
      : {stamp, group, mesh, geometry, cut, neutral: cut.positions, indices: cut.indices, positions, ref}
  }
  return undefined
}

function solved(
  item: unknown,
  motion: unknown,
  source: Connected | undefined,
  frame: unknown,
  publish: ((frame: unknown) => void) | undefined
): Live | undefined {
  if (motion instanceof Matrix4 && prop(item) && source && publish) {
    return {
      ...source,
      item,
      source: item.geometry,
      attachment: item.surfaceAttachment,
      frame,
      motion,
      publish
    }
  }
  return undefined
}
const samePlacement = (live: Live): boolean => {
  const value = revision(live.item)
  return value !== undefined && sameComparison(live.stamp, value) === true
}

const current = (live: Live, item: unknown): boolean =>
  item === live.item &&
  live.item.visible === true &&
  live.item.geometry === live.source &&
  live.item.surfaceAttachment === live.attachment &&
  owns(live)

// The codec returns a frozen, bounded canonical value even when native history owns a mutable copy.
function checkedLink(value: unknown): SurfaceAttachment | undefined {
  try {
    return readSurfaceAttachment(value)
  } catch {
    return undefined
  }
}

function reviewChild(
  read: (checkSource?: boolean) => Live | undefined,
  item: unknown,
  frame: unknown,
  didApply: () => void
): Review {
  const live = read(true)
  if (!live || item !== live.item || frame !== live.frame || !(live.motion instanceof Matrix4)) {
    return unavailable('The decoration has no current owned live cut.')
  }
  const checked = live.attachment === undefined ? undefined : checkedLink(live.attachment)
  if (live.attachment !== undefined && !checked) {
    return unavailable('The decoration has an invalid attachment record.')
  }
  const expected = JSON.stringify(checked),
    matches = (value: unknown): boolean =>
      checked !== undefined && JSON.stringify(checkedLink(value)) === expected
  const apply: Extract<Review, {kind: 'reviewed'}>['apply'] = (parentDelta, attachment) => {
    if (
      read() !== live ||
      attachment !== live.attachment ||
      !checked ||
      !matches(attachment) ||
      !(live.positions instanceof Float32Array)
    ) {
      return unavailable('The decoration attachment or native cut changed.')
    }
    const staged = poseAttachment(parentDelta, checked.restOffset, live.neutral)
    if (staged.kind === 'unavailable') {
      return staged
    }
    if (read(true) !== live || !matches(attachment) || staged.positions.length !== live.positions.length) {
      return unavailable('The decoration position count changed.')
    }
    live.positions.set(staged.positions)
    didApply()
    live.publish(live.frame)
    return {kind: 'applied'}
  }
  return {kind: 'reviewed', childFromRest: live.motion.clone(), apply}
}

/**
 * Review the native rigid child without exposing neutral buffers or accepting caller-supplied points.
 * The layer invalidates every update and disposal. After apply, the next native update restores its
 * joint base even in the same frame, so removing the link leaves no stale attachment pose.
 * @param {() => unknown} itemOf - The layer's current native item, not a caller snapshot.
 * @param {unknown} body - The native body; dynamic preview is intentionally unavailable.
 * @returns {Child} The tailored layer's lifecycle and review operations.
 */
export function surfaceChild(itemOf: () => unknown, body: unknown): Child {
  let active: Live | undefined,
    motion: Matrix4 | undefined,
    connected: Connected | undefined,
    publish: ((frame: unknown) => void) | undefined,
    attached = false,
    pending = false
  const enabled = (): boolean => prop(itemOf()) && isFields(body) && body.dynamicPreview !== true,
    read = (checkSource = false): Live | undefined => {
      if (active && (!enabled() || !current(active, itemOf()) || (checkSource && !samePlacement(active)))) {
        active = undefined
      }
      return active
    },
    begin: Child['begin'] = () => {
      active = undefined
      const restore = attached,
        retry = pending && enabled()
      attached = false
      pending = enabled()
      if (retry) {
        motion = undefined
      }
      return {restore, retry}
    },
    disconnect = (): void => {
      begin()
      motion = undefined
      connected = undefined
    },
    connect: Child['connect'] = (group, mesh, cut, positions, ref) => {
      connected = enabled() ? connection(group, mesh, cut, positions, ref, itemOf()) : undefined
    },
    captureMotion: Child['captureMotion'] = (frame, item, same) => {
      motion = connected ? jointMotion(body, connected.ref, frame, item, same) : undefined
    },
    setPublisher: Child['setPublisher'] = callback => {
      publish = callback
    },
    finish: Child['finish'] = frame => {
      active = enabled() ? solved(itemOf(), motion, connected, frame, publish) : undefined
      pending = false
    },
    review: Child['review'] = (item, frame) =>
      reviewChild(read, item, frame, () => {
        attached = true
      })
  return {begin, disconnect, connect, captureMotion, setPublisher, finish, review}
}
