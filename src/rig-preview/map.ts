import {Quaternion, Vector3} from 'three'
import {z} from 'zod'

const traversal = [
  'root',
  'pelvis',
  'chest',
  'head',
  'upperArm',
  'forearm',
  'helper',
  'hand',
  'leftThigh',
  'leftShin',
  'leftFoot',
  'rightThigh',
  'rightShin',
  'rightFoot'
] as const
const roles = z.enum(traversal.filter(role => role !== 'helper'))
type Role = z.infer<typeof roles>
const index = z.int().nonnegative()
const point = z.tuple([z.number(), z.number(), z.number()]).readonly()
const pair = z.strictObject({source: index, receiver: index}).readonly()
const mapping = z
  .strictObject({
    axis: z.literal('Y-up'),
    root: z.literal('translation'),
    scale: z.number().positive(),
    poles: z.strictObject({left: point, right: point}).readonly(),
    pairs: z.record(roles, pair).readonly(),
    helper: z
      .strictObject({receiver: index, split: z.number().min(0).max(1)})
      .readonly()
      .optional()
  })
  .readonly()

type RigMap = z.infer<typeof mapping>
interface RigTable {
  readonly nodes: readonly {
    readonly parent: number
    readonly position: readonly number[]
    readonly rotation: readonly number[]
  }[]
  readonly joints: readonly number[]
}

interface Refusal {
  readonly kind: 'invalid'
  readonly role: string
  readonly reason: string
}
type Validation = Refusal | {readonly kind: 'valid'; readonly map: RigMap}

function invalid(role: string, reason: string): Refusal {
  return {kind: 'invalid', role, reason}
}

type Side = 'source' | 'receiver'
const parents: Readonly<Record<Role, Role | null>> = {
  root: null,
  pelvis: 'root',
  chest: 'pelvis',
  head: 'chest',
  upperArm: 'chest',
  forearm: 'upperArm',
  hand: 'forearm',
  leftThigh: 'pelvis',
  leftShin: 'leftThigh',
  leftFoot: 'leftShin',
  rightThigh: 'pelvis',
  rightShin: 'rightThigh',
  rightFoot: 'rightShin'
}
// Local bind translations in metres and XYZW rotations. Names and extra GLB fields are irrelevant.
const bind = z
  .object({
    parent: z.int().min(-1),
    position: point,
    rotation: z.tuple([z.number(), z.number(), z.number(), z.number()]).readonly()
  })
  .readonly()
const tolerance = 1e-5
const minLength = 1e-7
interface Frame {
  readonly offset: Readonly<Vector3>
  readonly rotation: Readonly<Quaternion>
}
type Frames = Map<number, Frame>

function neutralAncestors(table: RigTable, start: number): boolean {
  const visited = new Set(table.joints)
  let id = start
  while (id !== -1) {
    if (visited.has(id)) {
      return false
    }
    visited.add(id)
    const node = bind.safeParse(table.nodes.at(id))
    if (!node.success) {
      return false
    }
    const {position, rotation, parent} = node.data
    if (
      position.some(value => value !== 0) ||
      rotation[0] !== 0 ||
      rotation[1] !== 0 ||
      rotation[2] !== 0 ||
      Math.abs(rotation[3]) !== 1
    ) {
      return false
    }
    id = parent
  }
  return true
}

function worldFrame(
  node: z.infer<typeof bind>,
  ancestor: Frame | undefined,
  role: Role | 'helper',
  side: Side,
  split: boolean
): Frame | Refusal {
  const local = new Quaternion(...node.rotation)
  const offset = new Vector3(...node.position)
  if (Math.abs(local.length() - 1) > tolerance) {
    return invalid(role, `${side} bind quaternion must be unit length`)
  }
  if (ancestor !== undefined) {
    offset.applyQuaternion(ancestor.rotation)
    local.premultiply(ancestor.rotation)
  }
  if (!Number.isFinite(offset.length())) {
    return invalid(role, `${side} bind overflow`)
  }
  if ((role === 'forearm' || role === 'helper' || role === 'hand') && offset.length() < minLength) {
    return invalid(role, `${side} zero-length arm segment`)
  }
  if (role === 'hand' && split && ancestor !== undefined) {
    const axis = ancestor.offset.clone().normalize()
    if (axis.dot(offset.clone().normalize()) < 1 - tolerance) {
      return invalid('helper', 'Twist helper must lie on the forearm axis')
    }
  }
  return {offset, rotation: local.normalize()}
}

function checkTable(
  map: RigMap,
  table: RigTable,
  side: Side
): Refusal | {readonly kind: 'checked'; readonly frames: Frames} {
  const frames: Frames = new Map()
  const helper = side === 'receiver' ? map.helper : undefined
  // Parent-first role order is independent of both the JSON key order and the GLB palette.
  for (const role of traversal) {
    const id = role === 'helper' ? helper?.receiver : map.pairs[role][side]
    if (id !== undefined) {
      if (!table.joints.includes(id) || id >= table.nodes.length) {
        return invalid(role, `${side} node is outside the selected skin`)
      }
      if (table.joints.indexOf(id) !== table.joints.lastIndexOf(id) || frames.has(id)) {
        return invalid(role, `${side} joint is assigned twice`)
      }
      const result = bind.safeParse(table.nodes.at(id))
      if (!result.success) {
        return invalid(role, `${side} invalid bind position, rotation or parent`)
      }
      const {parent} = result.data
      const parentRole = role === 'helper' ? 'forearm' : parents[role]
      if (parentRole === null) {
        if (!neutralAncestors(table, parent)) {
          return invalid(role, `${side} root requires neutral outer nodes`)
        }
      } else {
        const expected =
          role === 'hand' && helper !== undefined ? helper.receiver : map.pairs[parentRole][side]
        if (parent !== expected) {
          return invalid(role, `${side} unexpected parent joint`)
        }
      }
      const frame = worldFrame(result.data, frames.get(parent), role, side, helper !== undefined)
      if ('kind' in frame) {
        return frame
      }
      frames.set(id, frame)
    }
  }
  return {kind: 'checked', frames}
}

// Both vectors point along the bone in world space, even for rotated local bases.
function checkLeg(
  map: RigMap,
  side: 'left' | 'right',
  source: Readonly<ReadonlyMap<number, Frame>>,
  receiver: Readonly<ReadonlyMap<number, Frame>>
): Refusal | undefined {
  const shin = map.pairs[`${side}Shin`],
    foot = map.pairs[`${side}Foot`]
  const upper = receiver.get(shin.receiver)?.offset,
    lower = receiver.get(foot.receiver)?.offset
  const thighLength = source.get(shin.source)?.offset.length() ?? 0
  const shinLength = source.get(foot.source)?.offset.length() ?? 0
  if (
    upper === undefined ||
    lower === undefined ||
    Math.min(upper.length(), lower.length(), thighLength, shinLength) < minLength
  ) {
    return invalid(`${side}Shin`, 'Degenerate leg segment')
  }
  const ratio = (upper.length() + lower.length()) / (thighLength + shinLength)
  if (Math.abs(map.scale - ratio) > tolerance * ratio) {
    return invalid(`${side}Shin`, 'Scale must equal receiver/source rest leg length')
  }
  const axis = upper.clone().add(lower)
  const pole = new Vector3(...map.poles[side])
  if (
    axis.length() < minLength ||
    pole.length() < minLength ||
    !Number.isFinite(pole.length()) ||
    pole.normalize().cross(axis.normalize()).length() < tolerance
  ) {
    return invalid(`poles.${side}`, 'Knee pole must project across the receiver hip-to-ankle direction')
  }
  return undefined
}

/** Validate a decoded JSON map against immutable right-handed Y-up bind tables.
 * IDs are file-local GLB node indices. Poles are receiver world directions.
 * Both legs must agree on receiver/source length within 1e-5 relative error.
 * The optional twist helper sits between receiver forearm and hand.
 * The caller must check that root motion is translation-only. This check reads no clip.
 * The table owner validates the rest of the GLB, including unrelated nodes and palettes.
 */
function validateRigMap(input: unknown, source: RigTable, receiver: RigTable): Validation {
  const parsed = mapping.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues.at(0)
    const field = issue?.path.join('.') ?? ''
    const expected: Readonly<Partial<Record<string, string>>> = {
      axis: 'Expected right-handed Y-up metres',
      root: 'Expected translation-only root motion',
      scale: 'Expected a positive finite leg-length ratio',
      'helper.split': 'Twist split must be a fraction from 0 to 1'
    }
    const role = field === '' ? 'map' : field
    if (issue?.code === 'unrecognized_keys') {
      return invalid(role, 'Unexpected field in joint map')
    }
    if (field.startsWith('pairs.')) {
      return invalid(role, 'Each required role needs integer source and receiver node IDs starting at zero')
    }
    if (field.startsWith('poles.')) {
      return invalid(role, 'Expected three finite direction components')
    }
    return invalid(role, expected[field] ?? 'Missing or invalid map field')
  }
  const map = parsed.data
  const from = checkTable(map, source, 'source')
  if (from.kind === 'invalid') {
    return from
  }
  const to = checkTable(map, receiver, 'receiver')
  if (to.kind === 'invalid') {
    return to
  }
  for (const side of ['left', 'right'] as const) {
    const failure = checkLeg(map, side, from.frames, to.frames)
    if (failure !== undefined) {
      return failure
    }
  }
  return {kind: 'valid', map}
}

export {validateRigMap}
export type {RigMap, RigTable, Role}
