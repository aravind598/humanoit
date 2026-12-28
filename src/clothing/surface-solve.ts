import {Group, Matrix4, Mesh, Object3D, Quaternion, Vector3} from 'three'
import {isCallable, isFields} from './rigid-seat.ts'
import {meshComparison, sameComparison} from './mesh-snapshot.js'
import {readSurfaceAttachment, type SurfaceAttachment, verifySurfaceAttachment} from './surface-attachment.ts'

type Fields = Readonly<Record<string, unknown>>
type Items = readonly unknown[]
type Current = () => Items
type Records = Readonly<{get: (id: string) => unknown}>
type Pair = Readonly<{
  child: Fields
  parent: Fields
  owner: Fields
  layer: Fields
  parentMesh: object
  childMesh: object
}>
type Sample = () => Matrix4 | undefined
type Read = (pair: Pair) => Matrix4 | undefined
type Proof = Readonly<{record: string; pending: Items; sample: Read}>

const identity = new Quaternion(),
  unit = new Vector3(1, 1, 1),
  nativeSpace = (node: unknown): boolean =>
    node instanceof Object3D &&
    node.matrixAutoUpdate &&
    node.position.lengthSq() === 0 &&
    node.quaternion.equals(identity) &&
    node.scale.equals(unit),
  layerOf = (record: unknown, item: Fields): Fields | undefined =>
    isFields(record) && record.item === item && isFields(record.instance) ? record.instance : undefined,
  liveMesh = (group: unknown, root: unknown): Mesh | undefined => {
    if (!(group instanceof Group) || group.parent !== root || !nativeSpace(group)) {
      return undefined
    }
    const mesh = group.children.at(0)
    if (!(mesh instanceof Mesh) || group.children.length !== 1 || mesh.children.length > 0) {
      return undefined
    }
    return mesh.parent === group && mesh.visible && nativeSpace(mesh) ? mesh : undefined
  }

function pairOf(items: Items, child: Fields, records: Records, root: unknown): Pair | undefined {
  const link = child.surfaceAttachment
  if (
    !(root instanceof Object3D) ||
    !isFields(link) ||
    typeof link.owner !== 'string' ||
    typeof child.id !== 'string'
  ) {
    return undefined
  }
  const owners = items.filter(item => isFields(item) && item.id === link.owner),
    parent = owners.at(0)
  if (
    !isFields(parent) ||
    Object.hasOwn(parent, 'surfaceAttachment') ||
    parent.visible !== true ||
    child.visible !== true ||
    child.drape !== undefined ||
    owners.length !== 1 ||
    items.filter(item => isFields(item) && item.id === child.id).length !== 1
  ) {
    return undefined
  }
  const owner = layerOf(records.get(link.owner), parent),
    layer = layerOf(records.get(child.id), child),
    parentMesh = liveMesh(owner?.group, root),
    childMesh = liveMesh(layer?.group, root)
  return owner && layer && owner.group instanceof Group && owner.group.visible && parentMesh && childMesh
    ? {child, parent, owner, layer, parentMesh, childMesh}
    : undefined
}

// Keep the reviewed reader across frames, including a rejected turn. Recreating it on every
// sample would reset the last-good rotation and accept a discontinuity between two valid poses.
function faceReader(current: Current, owner: Fields, link: SurfaceAttachment): Sample {
  const {owner: id, region, part, triangle, sites} = link,
    version = globalThis.crypto.randomUUID()
  let sample: (() => unknown) | undefined
  return (): Matrix4 | undefined => {
    if (!sample && isCallable(owner.reviewFace)) {
      const face = owner.reviewFace({owner: id, region, part, triangle, sites, version}, () => ({
        version,
        items: current()
      }))
      if (isFields(face) && face.kind === 'reviewed' && isCallable(face.sample)) {
        sample = face.sample
      }
    }
    const result = sample?.()
    return isFields(result) && result.kind === 'ready' && result.transform instanceof Matrix4
      ? result.transform
      : undefined
  }
}

// The editor temporarily rebuilds the outfit to capture a still. Give each solver its own
// last-good orientation, and compare rebuilt cuts against the verified source before use.
const inputs = ({parent, child}: Pair): Items =>
    [parent, child].map(({id, type, geometry, regions, drape}) => ({
      id,
      type,
      geometry,
      drape,
      regions: isFields(regions)
        ? Object.fromEntries(
            Object.keys(regions).map(name => {
              const part = regions[name]
              return [name, {fit: isFields(part) ? part.fit : undefined}]
            })
          )
        : undefined
    })),
  stamp = (items: Items): unknown => meshComparison({wardrobe: {items}}),
  samples = (current: Current, input: unknown, verified: SurfaceAttachment): Read => {
    const readers = new WeakMap<object, {pair: Pair; sample: Sample}>()
    return (pair): Matrix4 | undefined => {
      const previous = readers.get(pair.owner)
      if (
        previous?.pair.parentMesh === pair.parentMesh &&
        previous.pair.child === pair.child &&
        previous.pair.childMesh === pair.childMesh &&
        previous.pair.layer === pair.layer
      ) {
        return previous.sample()
      }
      if (sameComparison(input, stamp(inputs(pair))) !== true) {
        return undefined
      }
      const sample =
        previous?.pair.parentMesh === pair.parentMesh
          ? previous.sample
          : faceReader(current, pair.owner, verified)
      readers.set(pair.owner, {pair, sample})
      return sample()
    }
  },
  recordOf = (value: unknown): string | undefined => {
    try {
      return JSON.stringify(readSurfaceAttachment(value))
    } catch {
      return undefined
    }
  }

interface Sources {
  readonly check: (id: string, pair: Pair) => Matrix4 | undefined
  readonly prune: () => void
  readonly clear: () => void
}

function sources(current: Current, redraw: () => void): Sources {
  const proofs = new Map<string, Proof>()
  return {
    check: (id, pair): Matrix4 | undefined => {
      const link = pair.child.surfaceAttachment,
        record = recordOf(link),
        prior = proofs.get(id)
      // Copies keep rotation history. A different binding requires an explicit unbind first.
      if (prior || record === undefined) {
        return prior && prior.record === record ? prior.sample(pair) : undefined
      }
      let read: Read | undefined
      // Verify an isolated placement snapshot. A live edit during WebCrypto must not poison a
      // restored source. Every publication still checks the current list and the owned cuts.
      const saved = globalThis.structuredClone(inputs(pair)),
        pending = [pair.child, pair.parent],
        proof = {record, pending, sample: (live: Pair): Matrix4 | undefined => read?.(live)}
      proofs.set(id, proof)
      verifySurfaceAttachment(saved.at(1), saved, link)
        .then(verified => {
          if (proofs.get(id) === proof && record === JSON.stringify(verified)) {
            read = samples(current, stamp(saved), verified)
            pending.length = 0
            redraw()
          }
          return verified
        })
        .catch((error: unknown) => {
          if (read && isCallable(globalThis.reportError)) {
            globalThis.reportError(error)
          }
        })
      return undefined
    },
    prune: (): void => {
      const items = current()
      for (const [id, {pending}] of proofs) {
        if (
          pending.some(item => !items.includes(item)) ||
          !items.some(item => isFields(item) && item.id === id && Object.hasOwn(item, 'surfaceAttachment'))
        ) {
          proofs.delete(id)
        }
      }
    },
    clear: (): void => {
      proofs.clear()
    }
  }
}

// The child checks the exact link, solved frame and writable buffers before publication. Open its
// visibility only for that synchronous review and retain it only for a successful application.
function publish({layer, child}: Pair, frame: unknown, delta: unknown): boolean {
  const {group} = layer
  if (!(group instanceof Group) || !isCallable(layer.reviewAttachmentChild)) {
    return false
  }
  let applied = false
  group.visible = true
  try {
    const pose = layer.reviewAttachmentChild(child, frame)
    if (isFields(pose) && pose.kind === 'reviewed' && isCallable(pose.apply)) {
      const result = pose.apply(delta, child.surfaceAttachment)
      applied = isFields(result) && result.kind === 'applied'
    }
  } finally {
    group.visible = applied
  }
  return applied
}

interface Solver {
  readonly connect: (refresh: () => void) => void
  readonly begin: (items: unknown) => void
  readonly finish: (records: Records, frame: unknown) => void
  readonly applied: (id: string) => boolean
  readonly clear: () => void
}

/**
 * Publish a linked child's model-space pose only after the entire live garment stack has solved.
 * @param {unknown} editor - Supplies the authoritative stage and the existing status repaint.
 * @returns {Solver} One workspace's source proofs, live face readers and pose publication hooks.
 */
function surfaceSolve(editor: unknown): Solver {
  let redraw: (() => void) | undefined,
    items: Items = []
  const shown = new Set<string>(),
    checks = sources(
      () => items,
      () => {
        redraw?.()
        if (isFields(editor) && isCallable(editor.repaint)) {
          editor.repaint()
        }
      }
    )
  return {
    connect: (refresh): void => {
      redraw = refresh
    },
    begin: (input): void => {
      shown.clear()
      items = Array.isArray(input) ? input : []
      checks.prune()
    },
    finish: (records, frame): void => {
      const stage = isFields(editor) ? editor.stage : undefined,
        root = isFields(stage) && isFields(stage.figure) ? stage.figure.group : undefined
      for (const child of items) {
        if (isFields(child) && typeof child.id === 'string' && Object.hasOwn(child, 'surfaceAttachment')) {
          const pair = pairOf(items, child, records, root),
            delta = pair && checks.check(child.id, pair)
          if (pair && delta && publish(pair, frame, delta)) {
            shown.add(child.id)
          }
        }
      }
    },
    applied: (id): boolean => shown.has(id),
    clear: (): void => {
      checks.clear()
      shown.clear()
      items = []
    }
  }
}

export {surfaceSolve}
