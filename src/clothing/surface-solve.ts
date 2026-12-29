import {BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, Object3D, Quaternion, Vector3} from 'three'
import {isCallable, isFields} from './rigid-seat.ts'
import {meshComparison, sameComparison} from './mesh-snapshot.js'
import {readSurfaceAttachment, type SurfaceAttachment, verifySurfaceAttachment} from './surface-attachment.ts'

type Fields = Readonly<Record<string, unknown>>
type Items = readonly unknown[]
type Current = () => Items
type Points = Readonly<ArrayLike<number>>
type Records = Readonly<{get: (id: string) => unknown}>
type Pair = Readonly<{
  child: Fields
  parent: Fields
  owner: Fields
  layer: Fields
  parentMesh: object
  childMesh: object
  /** Vertices of the drawn cached parent, when the live parent is hidden behind it. */
  displayed: Points | undefined
}>
type Read = (pair: Pair) => Matrix4 | undefined
type Sample = (displayed?: Points) => unknown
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

// Cached playback draws its own copy of the parent. It may only drive the decoration while it keeps
// the live cut's triangles and vertex count, which the reviewed corners index.
const sameCuts = new WeakMap<object, unknown>(),
  // Both index buffers are fixed for a layout, so compare each pair once.
  sameCut = (drawn: unknown, cut: unknown): boolean => {
    if (!(drawn instanceof Uint32Array) || !(cut instanceof Uint32Array)) {
      return false
    }
    if (sameCuts.get(drawn) === cut) {
      return true
    }
    const same = drawn.length === cut.length && drawn.every((value, i) => value === cut.at(i))
    if (same) {
      sameCuts.set(drawn, cut)
    }
    return same
  },
  drawnPoints = (mesh: unknown, source: unknown): Points | undefined => {
    if (!(mesh instanceof Mesh) || !mesh.visible || !nativeSpace(mesh) || !(source instanceof Mesh)) {
      return undefined
    }
    const geometry: unknown = mesh.geometry,
      live: unknown = source.geometry
    if (!(geometry instanceof BufferGeometry) || !(live instanceof BufferGeometry)) {
      return undefined
    }
    const drawn: unknown = geometry.getAttribute('position'),
      solved: unknown = live.getAttribute('position')
    if (
      !(drawn instanceof BufferAttribute) ||
      !(solved instanceof BufferAttribute) ||
      !(drawn.array instanceof Float32Array) ||
      drawn.array.length !== solved.array.length ||
      !sameCut(geometry.getIndex()?.array, live.getIndex()?.array)
    ) {
      return undefined
    }
    return drawn.array
  },
  cachedPoints = (preview: unknown, root: unknown, id: unknown, live: unknown): Points | undefined => {
    if (!(preview instanceof Group) || preview.parent !== root || !preview.visible || !nativeSpace(preview)) {
      return undefined
    }
    const copies = preview.children.filter(
      (mesh: Readonly<{userData: Fields}>) => mesh.userData.previewGarmentId === id
    )
    return copies.length === 1 ? drawnPoints(copies.at(0), live) : undefined
  }

const cachedPair = (pair: Pair, displayed: Points | undefined): Pair | undefined =>
  displayed && {...pair, displayed}

function pairOf(
  items: Items,
  child: Fields,
  records: Records,
  root: unknown,
  preview: unknown
): Pair | undefined {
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
  if (!(owner && layer && owner.group instanceof Group && parentMesh && childMesh)) {
    return undefined
  }
  const pair = {child, parent, owner, layer, parentMesh, childMesh, displayed: undefined}
  // A visible live parent is what is on screen. A hidden one is stood in for by its cached copy.
  return owner.group.visible ? pair : cachedPair(pair, cachedPoints(preview, root, link.owner, parentMesh))
}

// Temporary stills rebuild the outfit: one reader per owner, checked against the verified source.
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
  samples = (current: Current, input: unknown, link: SurfaceAttachment): Read => {
    const readers = new WeakMap<object, {pair: Pair; sample: Sample}>(),
      {owner: id, region, part, triangle, sites} = link,
      version = globalThis.crypto.randomUUID(),
      // A refused review is retried on the next solve.
      review = (owner: Fields): Sample | undefined => {
        const face = isCallable(owner.reviewFace)
          ? owner.reviewFace({owner: id, region, part, triangle, sites, version}, () => ({
              version,
              items: current()
            }))
          : undefined
        return isFields(face) && face.kind === 'reviewed' && isCallable(face.sample) ? face.sample : undefined
      }
    return (pair): Matrix4 | undefined => {
      let reader = readers.get(pair.owner)
      if (
        reader?.pair.parentMesh !== pair.parentMesh ||
        reader.pair.child !== pair.child ||
        reader.pair.childMesh !== pair.childMesh ||
        reader.pair.layer !== pair.layer
      ) {
        const sample = sameComparison(input, stamp(inputs(pair))) === true ? review(pair.owner) : undefined
        if (!sample) {
          return undefined
        }
        reader = {pair, sample}
        readers.set(pair.owner, reader)
      }
      const result = reader.sample(pair.displayed)
      return isFields(result) && result.kind === 'ready' && result.transform instanceof Matrix4
        ? result.transform
        : undefined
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
      // A different binding requires an explicit unbind first.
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
  /** Layers of the last solve, for an assistant review. A cached draw hides them, which a review refuses. */
  readonly live: (ids: readonly string[]) => Readonly<{frame: unknown; layers: Items}> | undefined
  readonly clear: () => void
}

/**
 * Publish a linked child's model-space pose only after the entire live garment stack has solved.
 * @param {unknown} editor - Supplies the authoritative stage and the existing status repaint.
 * @returns {Solver} One workspace's source proofs, live face readers and pose publication hooks.
 */
function surfaceSolve(editor: unknown): Solver {
  let redraw: (() => void) | undefined,
    items: Items = [],
    solved: Solver['live'] | undefined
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
        root = isFields(stage) && isFields(stage.figure) ? stage.figure.group : undefined,
        preview = isFields(frame) && isFields(frame.preview) ? frame.preview.group : undefined
      solved = (ids): ReturnType<Solver['live']> => ({frame, layers: ids.map(id => records.get(id))})
      for (const child of items) {
        if (isFields(child) && typeof child.id === 'string' && Object.hasOwn(child, 'surfaceAttachment')) {
          const pair = pairOf(items, child, records, root, preview),
            delta = pair && checks.check(child.id, pair)
          if (pair && delta && publish(pair, frame, delta)) {
            shown.add(child.id)
          }
        }
      }
    },
    applied: (id): boolean => shown.has(id),
    live: ids => solved?.(ids),
    clear: (): void => {
      checks.clear()
      shown.clear()
      items = []
      solved = undefined
    }
  }
}

export {surfaceSolve}
