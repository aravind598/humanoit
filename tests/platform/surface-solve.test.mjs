import {BufferAttribute, BufferGeometry, Group, Matrix4, Mesh} from 'three'
import {attachmentSource} from '../../src/clothing/surface-attachment.ts'
import {garmentFrames} from '../../src/clothing/garment-frame.ts'
import {surfaceHold} from '../../src/clothing/surface-hold.ts'

/** @type {(label: string, passed: boolean) => void} */
const verify = (label, passed) => {
  if (!passed) {
    throw new Error(label)
  }
}

const piece = () => ({region: 'panel', positions: [0, 0, 0, 100, 0, 0, 0, 100, 0], indices: [0, 1, 2]})

const outfit = async () => {
  const region = piece(),
    parent = {
      type: 'projectGarment',
      id: 'strip',
      visible: true,
      geometry: {version: 1, parts: [region]},
      regions: {whole: {fit: {}}, panel: {fit: {}}}
    },
    badge = {
      type: 'projectProp',
      id: 'badge',
      visible: true,
      geometry: {version: 1, anchor: 'head', parts: [piece()]},
      regions: {whole: {fit: {scale: 130, turn: 11}}, panel: {fit: {}}}
    },
    link = {
      version: 1,
      owner: parent.id,
      region: 'panel',
      part: 0,
      triangle: 0,
      sites: [0, 1, 2],
      source: {parent: await attachmentSource(parent), child: await attachmentSource(badge)},
      restOffset: {translation: [0, 0, 0], rotation: [0, 0, 0, 1]}
    }
  return {parent, region, child: {...badge, surfaceAttachment: link}}
}

const scene = async () => {
  const {parent, region, child} = await outfit(),
    root = new Group(),
    stage = {figure: {group: root}},
    solver = surfaceHold({stage}),
    live = garmentFrames(() => parent),
    positions = Float32Array.from(piece().positions, mm => mm / 1000),
    indices = new Uint32Array(piece().indices),
    geometry = new BufferGeometry()
      .setAttribute('position', new BufferAttribute(positions, 3))
      .setIndex(new BufferAttribute(indices, 1)),
    mesh = new Mesh(geometry),
    owner = {group: new Group().add(mesh), mesh, reviewFace: live.review},
    frame = {},
    state = {accept: true, applied: 0, movement: 0, child},
    // Only the native child boundary is substituted here. The owner uses the actual face reader.
    layer = {
      group: new Group().add(new Mesh()),
      /** @param {unknown} item @param {unknown} pose */
      reviewAttachmentChild(item, pose) {
        verify('current visible child', layer.group.visible && item === state.child && pose === frame)
        return {
          kind: 'reviewed',
          /** @param {unknown} delta @param {unknown} link */
          apply(delta, link) {
            if (!(delta instanceof Matrix4) || link !== state.child.surfaceAttachment || !state.accept) {
              return {kind: 'unavailable'}
            }
            state.applied += 1
            state.movement = delta.elements[12]
            return {kind: 'applied'}
          }
        }
      }
    }
  /** @type {[string, unknown][]} */
  const rows = [
    [parent.id, {item: parent, instance: owner}],
    [child.id, {item: child, instance: layer}]
  ]
  const records = new Map(rows)
  root.add(owner.group, layer.group)
  live.connect(
    owner.group,
    mesh,
    {positions: positions.slice(), indices, regions: ['panel', 'panel', 'panel']},
    positions
  )
  live.finish()
  return {solver, records, parent, child, owner, layer, state, frame, live, positions, region, root}
}

/** @param {boolean} reverse */
const verifyOrder = async reverse => {
  const {solver, records, parent, child, layer, state, frame, positions, owner, live, region} = await scene(),
    items = reverse ? [child, parent] : [parent, child],
    solve = () => {
      // Unrelated accessory edits can replace the list while all live layers stay the same.
      solver.begin([...items], records)
      for (const item of items.toReversed()) {
        const attached = item === state.child,
          instance = attached ? layer : owner
        instance.group.visible = true
        verify('exclude only the child from collisions', solver.withhold(item, instance) === attached)
      }
      solver.finish(records, frame)
    },
    pending = () => solver.unavailable(child.id) && !layer.group.visible,
    redraw = new Promise((resolve, reject) => {
      const limit = globalThis.setTimeout(reject, 3000, new Error('Expected a fresh solve'))
      solver.connect(() => {
        globalThis.clearTimeout(limit)
        resolve(true)
      })
    })
  solve()
  verify('initial verification hides the badge', pending() && state.applied === 0)
  // A source can change temporarily while a detached verification is in flight.
  region.positions[0] = 10
  await redraw
  region.positions[0] = 0
  positions.set([0.2, 0, 0, 0.3, 0, 0, 0.2, 0.1, 0])
  solve()
  verify('final X translation', !pending() && state.applied === 1 && Math.abs(state.movement - 0.2) < 1e-6)
  state.accept = false
  solve()
  verify('refused child is hidden', pending())
  state.accept = true
  const extra = new Mesh()
  for (const draw of [owner.group, owner.mesh, layer.group]) {
    draw.add(extra)
    solve()
    verify('ambiguous draw', pending())
    draw.remove(extra)
  }
  Reflect.set(child, 'drape', {})
  solve()
  verify('drape added to verified child', pending())
  Reflect.deleteProperty(child, 'drape')
  parent.visible = false
  solve()
  verify('hidden owner', pending())
  parent.visible = true
  live.begin()
  solve()
  verify('failed solve', pending())
  live.finish()
  child.surfaceAttachment.restOffset.translation[0] = 0.3
  solve()
  verify('mutated offset', pending())
  child.surfaceAttachment.restOffset.translation[0] = 0
  solve()
  verify('original record recovers', state.applied === 2 && layer.group.visible)
  return {solver, items, child, parent, records, solve, pending, positions, state, layer}
}

// Cached playback hides the live parent. Only its own drawn copy may drive the decoration.
const cached = async () => {
  const {solver, records, parent, child, owner, layer, state, frame, positions, root} = await scene(),
    items = [parent, child],
    group = new Group(),
    drawn = new BufferGeometry()
      .setAttribute('position', new BufferAttribute(positions.slice(), 3))
      .setIndex(new BufferAttribute(new Uint32Array(piece().indices), 1)),
    copy = new Mesh(drawn),
    shown = new BufferAttribute(
      Float32Array.from(positions, (v, i) => (i % 3 === 0 ? v + 0.5 : v)),
      3
    ),
    preview = {preview: {group}},
    redraw = new Promise(resolve => {
      solver.connect(() => {
        resolve(true)
      })
    }),
    solve = /** @param {unknown} pose */ pose => {
      solver.begin(items, records)
      owner.group.visible = false
      layer.group.visible = true
      solver.withhold(state.child, layer)
      solver.finish(records, pose)
    },
    pending = () => solver.unavailable(child.id) && !layer.group.visible
  copy.userData.previewGarmentId = parent.id
  drawn.setAttribute('position', shown)
  group.add(copy)
  root.add(group)
  // The substituted child boundary expects one frame object.
  Object.assign(frame, preview)
  solve(frame)
  await redraw
  solve(frame)
  verify('follows the drawn parent', !pending() && Math.abs(state.movement - 0.5) < 1e-6)
  const index = drawn.getIndex()
  drawn.setIndex(new BufferAttribute(Uint32Array.from([0, 2, 1]), 1))
  solve(frame)
  verify('reordered cached triangles', pending())
  drawn.setIndex(index)
  drawn.setAttribute('position', new BufferAttribute(new Float32Array(12), 3))
  solve(frame)
  verify('another cached vertex count', pending())
  drawn.setAttribute('position', new BufferAttribute(new Float32Array(9), 3))
  solve(frame)
  verify('collapsed cached face', pending())
  drawn.setAttribute('position', shown)
  copy.visible = false
  solve(frame)
  verify('withheld cached parent', pending())
  copy.visible = true
  group.add(copy.clone())
  solve(frame)
  verify('ambiguous cached parent', pending())
  group.remove(...group.children.slice(1))
  solve(frame)
  verify('cached playback recovers', !pending())
  solve({})
  verify('a hidden parent outside playback stays unavailable', pending())
  solver.clear()
}

// A tilted face's inverse is not exactly affine. The strict pose reader needs the exact row.
const tilted = async () => {
  const {parent} = await outfit(),
    positions = Float32Array.from([125, 70, 0, -125, 70, 0, 125, 180, 15], mm => mm / 1000),
    indices = new Uint32Array([2, 1, 0]),
    item = {
      ...parent,
      geometry: {
        version: 1,
        parts: [{region: 'panel', positions: [125, 70, 0, -125, 70, 0, 125, 180, 15], indices: [2, 1, 0]}]
      }
    },
    live = garmentFrames(() => item),
    mesh = new Mesh(
      new BufferGeometry()
        .setAttribute('position', new BufferAttribute(positions, 3))
        .setIndex(new BufferAttribute(indices, 1))
    ),
    group = new Group().add(mesh)
  live.connect(
    group,
    mesh,
    {positions: positions.slice(), indices, regions: ['panel', 'panel', 'panel']},
    positions
  )
  live.finish()
  const face = live.review(
    {owner: item.id, version: 'v', region: 'panel', part: 0, triangle: 0, sites: [2, 1, 0]},
    () => ({version: 'v', items: [item]})
  )
  const motion = face.kind === 'reviewed' ? face.sample() : undefined
  verify('exact affine row', motion?.kind === 'ready' && motion.transform.elements[15] === 1)
}

const checks = async () => {
  const first = await verifyOrder(false)
  first.solver.clear()
  const {items, child, parent, solver, positions, solve, pending, records, state, layer} =
    await verifyOrder(true)
  // Any turn applies, including a half turn on a copied link and child.
  state.child = {...child, surfaceAttachment: globalThis.structuredClone(child.surfaceAttachment)}
  items[0] = state.child
  records.set(child.id, {item: state.child, instance: layer})
  positions.set([0, 0, 0, -0.1, 0, 0, 0, -0.1, 0])
  solve()
  verify('a half turn applies', !pending() && state.applied === 3)
  items.push({...parent})
  solve()
  verify('duplicate parent', pending())
  items.pop()
  records.delete(parent.id)
  solve()
  verify('missing parent', pending())
  Reflect.deleteProperty(state.child, 'surfaceAttachment')
  solver.begin(items, records)
  verify(
    'unbind waits for a successful ordinary solve',
    solver.withhold(state.child, layer) && solver.restored(state.child, layer)
  )
  solver.clear()
  await cached()
  await tilted()
}

export default checks()
