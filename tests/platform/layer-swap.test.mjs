import {BufferGeometry, Group, Mesh, Vector3} from 'three'
import OutfitMesh from '../../src/automation/outfit-mesh.ts'
import {importAction} from '../../src/clothing/project-parts.ts'
import {wearOutfit} from '../../src/clothing/outfits.js'
import assert from 'node:assert/strict'
import {commands as imports} from '../../src/automation/garment-import-protocol.js'
import {normalizeWardrobe} from '../../src/clothing/wardrobe.js'
import {commands as outfits} from '../../src/automation/outfit-protocol.js'
import {permission} from '../../src/automation/protocol.js'
import {templateOptions} from '../clothing/project-geometry-fixture.mjs'
import {test} from 'node:test'

/**
 * @typedef {Readonly<{
 *   editor: ConstructorParameters<typeof OutfitMesh>[0],
 *   mode: Readonly<{refuse: boolean}>,
 *   state: Readonly<{wardrobe: object}>
 * }>} Scene
 */

const {geometry: cloth} = templateOptions('projectGarment')
const {geometry} = templateOptions('projectProp')
const dye = {material: {color: '#345678'}}
const incoming = {geometry, id: 'from_file', regions: {piece: dye}, type: 'projectProp'}
const sleeve = {baseCoverage: 'top', geometry: cloth, id: 'sleeve', type: 'projectGarment'}
const tee = {id: 'tee', type: 'shirt'}
const worn = {geometry, id: 'kept', regions: {whole: {fit: {turn: 18}}}, type: 'projectProp', visible: false}

const upload = {
  chunk: {data: 'AAAA', final: true, offset: 0},
  format: 'garment.json',
  version: globalThis.crypto.randomUUID()
}

/**
 * @param {object} extra - Fields of one request.
 * @returns {object} A complete upload request.
 */
const request = extra => Object.assign(globalThis.structuredClone(upload), extra)

/**
 * @param {readonly unknown[]} items - Saved layers, outermost first.
 * @returns {object} Normalized outfit.
 */
const outfit = items => {
  const result = normalizeWardrobe({items, selected: tee.id, version: 1})
  assert.ok(result)
  return result
}

/**
 * @param {readonly unknown[]} [items] - Worn layers.
 * @returns {Scene} A fake editor around a live outfit.
 */
const session = (items = [tee, worn, sleeve]) => {
  const mode = {refuse: false}
  const state = {engine: 'epic', look: {}, wardrobe: outfit(items)}
  const editor = {
    /** @param {() => void} write - Native edit callback. */
    edit: write => {
      if (!mode.refuse) {
        write()
      }
    }
  }
  return {editor: Object.defineProperty(editor, 's', {value: state}), mode, state}
}

/**
 * @param {string} id - Worn layer ID.
 * @returns {ReturnType<OutfitMesh['worn']>} A new layer of the same kind, as an upload reads it.
 */
const packet = id => {
  /** @type {Readonly<{id: string}>} */
  let layer = incoming
  if (id === sleeve.id) {
    layer = Object.assign(globalThis.structuredClone(sleeve), {id: 'new', regions: {piece: dye}})
  }
  return new OutfitMesh(session([layer]).editor).worn(layer.id)
}

/**
 * Stage, commit and record one replacement in the order garment-import uses.
 * @param {Scene} scene - Editor and live state.
 * @param {string} id - Worn layer ID.
 * @param {unknown} grant - Control grant.
 */
const swap = (scene, id, grant = 'none') => {
  const args = request({replace: id})
  assert.equal(OutfitMesh.target(scene.editor, args).id, id)
  const staged = {added: packet(id), receipt: {}, wardrobe: {}}
  const {receipt, wardrobe} = OutfitMesh.place(scene.editor, args, staged)
  Object.assign(scene.state, {wardrobe})
  // The replaced layer travels in the receipt, but only its ID reaches the client.
  assert.deepEqual(OutfitMesh.record({editor: scene.editor, grant}, 'after', receipt), {id, version: 'after'})
}

/**
 * @param {Scene} scene - Editor and live state.
 * @param {string} id - Layer to restore.
 * @param {string} version - Version the caller read.
 * @returns {() => void} One restore request.
 */
const restoring =
  (scene, id, version = 'after') =>
  () => {
    new OutfitMesh(scene.editor).restore({id, version}, version)
  }

await test('a swap keeps the slot and neighbors, and restore is exact and single use', () => {
  const crown = Object.assign(globalThis.structuredClone(worn), {
    regions: {piece: dye, whole: worn.regions.whole}
  })
  const jacket = Object.assign(globalThis.structuredClone(sleeve), {regions: {piece: dye}})
  const swaps = [
    {id: worn.id, items: [tee, crown, sleeve]},
    {id: sleeve.id, items: [tee, worn, jacket]}
  ]
  for (const {id, items} of swaps) {
    const scene = session()
    swap(scene, id)
    assert.deepEqual(scene.state.wardrobe, outfit(items))
    restoring(scene, id)()
    assert.deepEqual(scene.state.wardrobe, session().state.wardrobe)
    assert.throws(restoring(scene, id), /No replaced layer/u)
  }
})

/**
 * @param {Scene} scene - Editor and live state.
 * @returns {Promise<string[]>} One digest for each layer, outermost first.
 */
const digests = async scene => {
  const reply = await new OutfitMesh(scene.editor).digest(upload.version)
  const {layers, version} = outfits.humanoit_digest_outfit.outputSchema.parse(reply)
  assert.equal(version, upload.version)
  return layers.map(({digest}) => digest)
}

await test('one digest for each layer shows what changed, and restore brings every digest back', async () => {
  const scene = session()
  const first = await digests(scene)
  const [top, middle, last] = first
  assert.equal(new Set(first).size, first.length)
  swap(scene, worn.id)
  const swapped = await digests(scene)
  assert.notEqual(swapped[1], middle)
  assert.deepEqual([swapped[0], swapped[2]], [top, last])
  restoring(scene, worn.id)()
  assert.deepEqual(await digests(scene), first)
  assert.deepEqual(await digests(session([worn, tee, sleeve])), [middle, top, last])
})

await test('a digest covers each stored setting but not the name or the open region', async () => {
  const [plain] = await digests(session([worn]))
  const wider = {indices: [0, 1, 2], positions: [0, 0, 0, 2, 0, 0, 0, 1, 0], region: 'piece'}
  /** @type {ReadonlyArray<Readonly<Record<string, unknown>>>} */
  const edits = [
    {visible: true},
    {geometry: {anchor: 'head', parts: [wider], version: 1}},
    {regions: {whole: {fit: {turn: 19}}}},
    {regions: {piece: dye, whole: worn.regions.whole}},
    {regions: {whole: {fit: {turn: 18}, material: {colorMap: 'data:image/png;base64,AAAA'}}}}
  ]
  /** @type {string[]} */
  const layers = edits.map(edit => JSON.stringify(Object.assign(globalThis.structuredClone(worn), edit)))
  const changed = await Promise.all(
    layers.map(async layer => {
      const [digest] = await digests(session([JSON.parse(layer)]))
      return digest
    })
  )
  assert.equal(new Set([plain, ...changed]).size, edits.length + 1)
  const quiet = Object.assign(globalThis.structuredClone(worn), {name: 'Private', region: 'piece'})
  assert.deepEqual(await digests(session([quiet])), [plain])
  assert.equal(permission('humanoit_digest_outfit', {}), 'control')
})

/**
 * @param {object} target - Live object.
 * @param {string} key - Field to write again, so it comes last.
 */
const moveLast = (target, key) => {
  /** @type {unknown} */
  const value = Reflect.get(target, key)
  Reflect.deleteProperty(target, key)
  Reflect.set(target, key, value)
}

await test('field order is not a change, so saving and reopening keeps a digest', async () => {
  const scene = session([worn])
  const first = await digests(scene)
  const layer = new OutfitMesh(scene.editor).worn(worn.id)
  assert.ok(layer.geometry)
  moveLast(layer.geometry, 'anchor')
  moveLast(layer, 'geometry')
  assert.deepEqual(await digests(scene), first)
})

await test('a stale version, another slot and lost control cannot restore', () => {
  const grant = new globalThis.AbortController()
  const scene = session()
  swap(scene, worn.id, grant.signal)
  const before = scene.state.wardrobe
  assert.throws(restoring(scene, worn.id, 'later'), /No replaced layer/u)
  assert.throws(restoring(scene, sleeve.id), /No replaced layer/u)
  grant.abort()
  assert.throws(restoring(scene, worn.id), /No replaced layer/u)
  assert.equal(scene.state.wardrobe, before)
})

/** @typedef {Readonly<{mock: Readonly<Pick<import('node:test').MockTracker, 'method'>>}>} MockContext */

await test(
  'control grant abort releases the restore listener without another command',
  /** @param {MockContext} context - Owns test-only listener spies. */
  context => {
    const grant = new globalThis.AbortController(),
      scene = session(),
      added = context.mock.method(grant.signal, 'addEventListener'),
      removed = context.mock.method(grant.signal, 'removeEventListener')
    swap(scene, worn.id, grant.signal)
    const before = scene.state.wardrobe
    assert.equal(added.mock.callCount(), 1)
    assert.equal(removed.mock.callCount(), 0)
    grant.abort()
    assert.equal(removed.mock.callCount(), 1)
    assert.deepEqual(removed.mock.calls.at(0)?.arguments, added.mock.calls.at(0)?.arguments.slice(0, 2))
    assert.equal(scene.state.wardrobe, before)
    grant.abort()
    assert.equal(removed.mock.callCount(), 1)
    assert.throws(restoring(scene, worn.id), /No replaced layer/u)
  }
)

await test(
  'replacing or successfully restoring releases only its own grant listener',
  /** @param {MockContext} context - Owns test-only listener spies. */
  context => {
    const first = new globalThis.AbortController(),
      next = new globalThis.AbortController(),
      scene = session(),
      firstAdded = context.mock.method(first.signal, 'addEventListener'),
      firstRemoved = context.mock.method(first.signal, 'removeEventListener'),
      nextAdded = context.mock.method(next.signal, 'addEventListener'),
      nextRemoved = context.mock.method(next.signal, 'removeEventListener')
    swap(scene, worn.id, first.signal)
    const stale = firstAdded.mock.calls.at(0)?.arguments.at(1)
    swap(scene, sleeve.id, next.signal)
    assert.equal(firstRemoved.mock.callCount(), 1)
    assert.equal(nextAdded.mock.callCount(), 1)
    first.abort()
    // Even a retained reference to the old callback cannot clear the newer record.
    assert.equal(typeof stale, 'function')
    if (typeof stale === 'function') {
      Reflect.apply(stale, first.signal, [new globalThis.Event('abort')])
    }
    assert.equal(nextRemoved.mock.callCount(), 0)
    const previous = new OutfitMesh(scene.editor).worn(worn.id)
    OutfitMesh.record({editor: scene.editor, grant: first.signal}, 'late', {previous})
    assert.equal(nextRemoved.mock.callCount(), 0)
    Object.assign(scene.mode, {refuse: true})
    assert.throws(restoring(scene, sleeve.id), /editor rejected/u)
    assert.equal(nextRemoved.mock.callCount(), 0)
    Object.assign(scene.mode, {refuse: false})
    restoring(scene, sleeve.id)()
    assert.equal(nextRemoved.mock.callCount(), 1)
    assert.deepEqual(
      nextRemoved.mock.calls.at(0)?.arguments,
      nextAdded.mock.calls.at(0)?.arguments.slice(0, 2)
    )
    assert.throws(restoring(scene, sleeve.id), /No replaced layer/u)
  }
)

await test(
  'a completed replacement cannot retain a restore copy for an already ended grant',
  /** @param {MockContext} context - Owns test-only listener spies. */
  context => {
    const grant = new globalThis.AbortController(),
      scene = session(),
      previous = new OutfitMesh(scene.editor).worn(worn.id),
      added = context.mock.method(grant.signal, 'addEventListener'),
      clone = context.mock.method(globalThis, 'structuredClone')
    grant.abort()
    assert.deepEqual(OutfitMesh.record({editor: scene.editor, grant: grant.signal}, 'after', {previous}), {
      id: worn.id,
      version: 'after'
    })
    assert.equal(added.mock.callCount(), 0)
    assert.equal(clone.mock.callCount(), 0)
    assert.throws(restoring(scene, worn.id), /No replaced layer/u)
  }
)
await test('a refused commit keeps the record, and a selected layer is revealed', () => {
  const scene = session()
  /** @type {string[]} */
  const shown = []
  swap(scene, worn.id)
  Object.assign(scene.editor, {clothing: {showOutfit: () => shown.push(worn.id)}, tab: 'Clothing'})
  Object.assign(scene.state.wardrobe, {selected: worn.id})
  Object.assign(scene.mode, {refuse: true})
  assert.throws(restoring(scene, worn.id), /editor rejected/u)
  Object.assign(scene.mode, {refuse: false})
  restoring(scene, worn.id)()
  assert.deepEqual(shown, [worn.id])
})

await test('a plain import passes through every step untouched', () => {
  const args = request({})
  const {editor, state} = session()
  const staged = {receipt: {added: 'new'}, wardrobe: {}}
  assert.partialDeepStrictEqual(OutfitMesh.target(editor, args), upload)
  assert.equal(OutfitMesh.vacated(args, state), state)
  assert.deepEqual(OutfitMesh.vacated({replace: worn.id}, state), {})
  assert.equal(OutfitMesh.place(editor, args, staged), staged)
  const receipt = OutfitMesh.record({editor, grant: editor}, 'after', staged.receipt)
  assert.deepEqual(receipt, {added: 'new', version: 'after'})
})

await test('an upload source identifies the project without holding it', () => {
  const origin = {}
  const project = {}
  const first = OutfitMesh.source({origin, s: project})
  const again = OutfitMesh.source({origin, s: project})
  assert.equal(again.s, first.s)
  assert.equal(again.origin, first.origin)
  assert.notEqual(first.s, project)
  assert.notEqual(first.origin, origin)
  assert.notEqual(OutfitMesh.source({origin, s: {}}).s, first.s)
  assert.notEqual(OutfitMesh.source({origin: {}, s: project}).origin, first.origin)
  assert.equal(OutfitMesh.source({origin: null, s: project}).origin, null)
})

await test('a map upload is keyed on its layer, region and version', () => {
  const {chunk, version} = upload
  const args = {chunk, id: worn.id, key: 'colorMap', version}
  const expected = {chunk, format: 'map', id: worn.id, region: 'whole', version}
  assert.deepEqual(OutfitMesh.mapTarget(args), expected)
})

await test('wrong targets, formats and types are refused without mutation', () => {
  const {editor, state} = session()
  for (const replace of [tee.id, 'gone']) {
    assert.throws(() => OutfitMesh.target(editor, request({replace})), /worn|project mesh/u)
  }
  assert.throws(
    () => OutfitMesh.target(editor, request({format: 'zfab', id: worn.id, replace: worn.id})),
    /garment\.json/u
  )
  const staged = {added: packet(sleeve.id), receipt: {}, wardrobe: {}}
  assert.throws(() => OutfitMesh.place(editor, {replace: worn.id}, staged), /project mesh/u)
  assert.deepEqual(state.wardrobe, session().state.wardrobe)
})

await test('the schemas bound replace and restore', () => {
  const {version} = upload
  const restore = outfits.humanoit_restore_layer.inputSchema
  for (const extra of [{id: worn.id}, {region: 'whole'}, {replace: 'no spaces'}]) {
    const bad = Object.assign(request({replace: worn.id}), extra)
    assert.ok(!imports.humanoit_import_garment.inputSchema.safeParse(bad).success)
  }
  assert.ok(restore.safeParse({id: worn.id, version}).success)
  assert.ok(!restore.safeParse({id: worn.id}).success && !restore.safeParse({version}).success)
  assert.equal(permission('humanoit_restore_layer', {}), 'control')
})

await test('resolve identical worn layers by scene owner, not name, topology or wardrobe order', () => {
  const a = Object.assign(globalThis.structuredClone(worn), {name: 'Twin', visible: true}),
    b = Object.assign(globalThis.structuredClone(a), {id: 'other'}),
    scene = session([a, b]),
    root = new Group(),
    first = new Group(),
    second = new Group(),
    mesh = new Mesh(
      new BufferGeometry()
        .setFromPoints([new Vector3(), new Vector3(1, 0, 0), new Vector3(0, 1, 0)])
        .setIndex([0, 1, 2])
    ),
    nested = new Group()
  first.userData = {ultrahumanGarment: {id: a.id, name: a.name}}
  second.userData = {ultrahumanGarment: {id: b.id, name: b.name}}
  nested.add(mesh.clone())
  first.add(mesh, nested)
  second.add(mesh.clone())
  root.add(first, second)
  Object.assign(scene.editor, {stage: {figure: {group: root}}})
  const binding = new OutfitMesh(scene.editor),
    before = globalThis.structuredClone(scene.state.wardrobe)
  assert.deepEqual(binding.resolveComponents({id: a.id, version: 'live'}, 'live'), {
    components: ['figure/0/0', 'figure/0/1/0'],
    id: a.id,
    version: 'live'
  })
  assert.deepEqual(binding.resolveComponents({id: b.id, version: 'live'}, 'live'), {
    components: ['figure/1/0'],
    id: b.id,
    version: 'live'
  })
  assert.deepEqual(scene.state.wardrobe, before)
  assert.deepEqual(root.children, [first, second])
  swap(scene, a.id)
  assert.deepEqual(binding.resolveComponents({id: a.id, version: 'after'}, 'after').components, [
    'figure/0/0',
    'figure/0/1/0'
  ])
  restoring(scene, a.id)()
  assert.deepEqual(scene.state.wardrobe, before)
  // The renderer keeps its own order; a layer reorder does not change its scene path.
  Object.assign(scene.state, {wardrobe: outfit([b, a])})
  assert.deepEqual(binding.resolveComponents({id: a.id, version: 'reordered'}, 'reordered').components, [
    'figure/0/0',
    'figure/0/1/0'
  ])
  assert.throws(() => binding.resolveComponents({id: a.id, version: 'live'}, 'reordered'), /Outfit changed/u)
  // After removal the other owner inherits the previous scene path.
  first.removeFromParent()
  Object.assign(scene.state, {wardrobe: outfit([b])})
  assert.throws(
    () => binding.resolveComponents({id: a.id, version: 'removed'}, 'removed'),
    /Unknown worn layer/u
  )
  assert.deepEqual(binding.resolveComponents({id: b.id, version: 'removed'}, 'removed').components, [
    'figure/0/0'
  ])
  const extraMeshes = Array.from({length: 256}, () => mesh.clone())
  second.add(...extraMeshes)
  assert.deepEqual(binding.resolveComponents({id: b.id, version: 'removed'}, 'removed'), {
    components: [],
    id: b.id,
    unavailable: 'Live component list exceeds the inspection limit.',
    version: 'removed'
  })
  second.remove(...extraMeshes)
  second.removeFromParent()
  assert.match(
    binding.resolveComponents({id: b.id, version: 'removed'}, 'removed').unavailable ?? '',
    /No live geometry/u
  )
})

await test('the component binding contract requires control and never accepts private fields', () => {
  const tool = outfits.humanoit_resolve_layer_components,
    args = {id: 'kept', version: globalThis.crypto.randomUUID()}
  assert.equal(tool.readOnly, true)
  assert.equal(permission('humanoit_resolve_layer_components', args), 'control')
  assert.equal(tool.inputSchema.safeParse(args).success, true)
  assert.equal(tool.inputSchema.safeParse({id: args.id}).success, false)
  assert.equal(tool.inputSchema.safeParse({...args, includeName: true}).success, false)
  assert.equal(tool.outputSchema.safeParse({...args, components: ['figure/0/0']}).success, true)
  assert.equal(
    tool.outputSchema.safeParse({...args, components: [], unavailable: 'No live geometry'}).success,
    true
  )
  assert.equal(tool.outputSchema.safeParse({...args, components: [], name: 'private'}).success, false)
  assert.equal(
    tool.outputSchema.safeParse({...args, components: Array.from({length: 257}, () => 'figure/0/0')}).success,
    false
  )
})

await test('hidden cached geometry cannot resolve until its worn layer and live mesh are visible', () => {
  const first = Object.assign(globalThis.structuredClone(worn), {visible: true}),
    scene = session([first]),
    root = new Group(),
    holder = new Group(),
    old = new Mesh(),
    replacement = new Mesh(new BufferGeometry().setFromPoints([new Vector3(2, 0, 0)]))
  holder.userData = {ultrahumanGarment: {id: first.id}}
  holder.add(old)
  root.add(holder)
  Object.assign(scene.editor, {stage: {figure: {group: root}}})
  const binding = new OutfitMesh(scene.editor),
    visible = {id: first.id, version: 'visible'}
  assert.deepEqual(binding.resolveComponents(visible, 'visible').components, ['figure/0/0'])
  Object.assign(scene.state, {
    wardrobe: outfit([Object.assign(globalThis.structuredClone(first), {visible: false})])
  })
  swap(scene, first.id)
  // The renderer has not updated the hidden layer; its old visible mesh must not be reported.
  assert.equal(holder.children.at(0), old)
  assert.deepEqual(binding.resolveComponents({id: first.id, version: 'after'}, 'after'), {
    components: [],
    id: first.id,
    unavailable: 'The worn layer is hidden. Show it and wait for the live geometry.',
    version: 'after'
  })
  Object.assign(scene.state, {
    wardrobe: outfit([Object.assign(globalThis.structuredClone(binding.worn(first.id)), {visible: true})])
  })
  holder.visible = false
  const shown = {id: first.id, version: 'shown'}
  assert.deepEqual(binding.resolveComponents(shown, 'shown').components, [])
  holder.remove(old).add(replacement)
  holder.visible = true
  assert.deepEqual(binding.resolveComponents(shown, 'shown').components, ['figure/0/0'])
  assert.equal(holder.children.at(0), replacement)
  Object.assign(scene.state, {look: {clothing: false}})
  assert.match(
    binding.resolveComponents({id: first.id, version: 'clothing-hidden'}, 'clothing-hidden').unavailable ??
      '',
    /hidden/u
  )
})

// Construct the future live relationship without enabling the still-disabled wardrobe reader.
/** @param {Scene} scene - Existing normalized synthetic editor. */
const attach = scene => {
  Object.assign(new OutfitMesh(scene.editor).worn(worn.id), {surfaceAttachment: {owner: sleeve.id}})
}

await test('replacement refuses a bound child and parent at upload input, final staging and restore', () => {
  const scene = session()
  const child = new OutfitMesh(scene.editor).worn(worn.id)
  attach(scene)
  Object.assign(scene.editor, {edit: () => assert.fail('A refused replacement must not enter history.')})
  const before = globalThis.structuredClone(scene.state.wardrobe)
  for (const id of [worn.id, sleeve.id]) {
    const args = request({replace: id}),
      staged = {added: packet(id), receipt: {}, wardrobe: {}},
      incomingCopy = globalThis.structuredClone(staged.added)
    assert.throws(() => OutfitMesh.target(scene.editor, args), /Unbind/u)
    assert.throws(() => OutfitMesh.place(scene.editor, args, staged), /Unbind/u)
    assert.deepEqual(staged.added, incomingCopy)
  }
  assert.deepEqual(scene.state.wardrobe, before)
  assert.equal(new OutfitMesh(scene.editor).worn(worn.id), child)
  const late = session([tee, worn, sleeve, incoming]),
    args = request({replace: sleeve.id})
  assert.equal(OutfitMesh.target(late.editor, args).id, sleeve.id)
  attach(late)
  const staged = {added: packet(sleeve.id), receipt: {}, wardrobe: {}}
  const lateBefore = globalThis.structuredClone(late.state.wardrobe)
  assert.throws(() => OutfitMesh.place(late.editor, args, staged), /Unbind/u)
  // An unrelated valid slot remains eligible; the guard does not match material or names.
  assert.equal(OutfitMesh.target(late.editor, request({replace: incoming.id})).id, incoming.id)
  assert.deepEqual(late.state.wardrobe, lateBefore)
  const earlier = session()
  swap(earlier, sleeve.id)
  attach(earlier)
  const after = globalThis.structuredClone(earlier.state.wardrobe)
  Object.assign(earlier.editor, {edit: () => assert.fail('A refused restore must not enter history.')})
  assert.throws(restoring(earlier, sleeve.id), /Unbind/u)
  assert.deepEqual(earlier.state.wardrobe, after)
  const malformed = session(),
    inherited = new OutfitMesh(malformed.editor).worn(worn.id)
  Object.setPrototypeOf(inherited, {id: worn.id})
  Reflect.deleteProperty(inherited, 'id')
  Object.assign(inherited, {surfaceAttachment: undefined})
  assert.throws(() => OutfitMesh.target(malformed.editor, request({replace: worn.id})), /Unbind/u)
  /** @type {unknown} */
  const inheritedOwner = Object.setPrototypeOf({}, {owner: sleeve.id})
  Object.assign(inherited, {surfaceAttachment: inheritedOwner})
  assert.throws(() => OutfitMesh.target(malformed.editor, request({replace: sleeve.id})), /Unbind/u)
})

// A one-pixel PNG, so the replacement has a map to decode after the file read.
const colorMap =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4XmOoAwAAgAB/8vS/KAAAAABJRU5ErkJggg=='

/** @param {string} id - Worn selection. @param {'initial' | 'chooser' | 'read' | 'decode'} timing - When the live link appears. */
const chooserRefuses = async (id, timing) => {
  const scene = session(),
    calls = {choose: 0, read: 0, decode: 0, edit: 0, notify: 0, errors: /** @type {string[]} */ ([])},
    source = globalThis.structuredClone(packet(id))
  Object.assign(source, {regions: {piece: {material: {color: '#345678', colorMap}}}})
  Object.assign(scene.state.wardrobe, {selected: id})
  if (timing === 'initial') {
    attach(scene)
  }
  Object.assign(scene.editor, {
    tab: 'Clothing',
    clothing: {showOutfit: () => assert.fail('Do not reveal a refused replacement.')},
    edit: () => {
      calls.edit += 1
    },
    notify: () => {
      calls.notify += 1
    },
    /** @param {unknown} error - Native caught refusal. */
    error: error => {
      calls.errors.push(String(error))
    }
  })
  const text = JSON.stringify({version: 1, items: [source]}),
    file = new globalThis.File([text], 'swap.garment.json')
  Object.defineProperty(file, 'text', {
    value: async () => {
      calls.read += 1
      await Promise.resolve()
      if (timing === 'read') {
        attach(scene)
      }
      return text
    }
  })
  const action = importAction(scene.editor, async () => {
    calls.choose += 1
    await Promise.resolve()
    if (timing === 'chooser') {
      attach(scene)
    }
    return file
  })
  assert.ok(action !== false)
  /** @type {unknown} */
  const bitmaps = Reflect.get(globalThis, 'createImageBitmap')
  Reflect.set(globalThis, 'createImageBitmap', async () => {
    calls.decode += 1
    await Promise.resolve()
    if (timing === 'decode') {
      attach(scene)
    }
    return {close: () => undefined, height: 1, width: 1}
  })
  try {
    await action.run()
  } finally {
    Reflect.set(globalThis, 'createImageBitmap', bitmaps)
  }
  if (timing === 'decode') {
    assert.equal(calls.decode, 1)
  }
  assert.equal(calls.choose, timing === 'initial' ? 0 : 1)
  assert.equal(calls.read, timing === 'read' || timing === 'decode' ? 1 : 0)
  assert.deepEqual([calls.edit, calls.notify, calls.errors.length], [0, 0, 1])
  assert.match(calls.errors.at(0) ?? '', /Unbind/u)
  assert.equal(new OutfitMesh(scene.editor).worn(worn.id).id, worn.id)
  assert.equal(new OutfitMesh(scene.editor).worn(sleeve.id).id, sleeve.id)
}

await test('native chooser refuses before opening or after a new parent link without committing', async () => {
  await chooserRefuses(worn.id, 'initial')
  await chooserRefuses(sleeve.id, 'initial')
  await chooserRefuses(sleeve.id, 'chooser')
  await chooserRefuses(sleeve.id, 'read')
})

await test('native chooser refuses a parent link added while the replacement image decodes', async () => {
  await chooserRefuses(sleeve.id, 'decode')
})

await test('whole-outfit changes refuse current and raw incoming attachments before normalization', () => {
  const plain = {version: 1, selected: worn.id, items: [worn, sleeve]},
    linked = {...plain, items: [{...worn, surfaceAttachment: {owner: sleeve.id}}, sleeve]},
    current = {wardrobe: linked, look: {clothing: true, shade: 'studio'}},
    before = globalThis.structuredClone(current)
  assert.throws(() => {
    wearOutfit(current, plain)
  }, /Unbind/u)
  assert.deepEqual(current, before)
  const raw = {...plain, items: [{...worn, surfaceAttachment: undefined}, sleeve]},
    ordinary = {wardrobe: plain, look: {clothing: false}},
    old = globalThis.structuredClone(ordinary)
  assert.throws(() => {
    wearOutfit(ordinary, raw)
  }, /surface attachment/u)
  assert.deepEqual(ordinary, old)
  /** @type {unknown} */
  const inheritedItems = Object.setPrototypeOf({version: 1}, {items: raw.items})
  assert.throws(() => {
    wearOutfit(ordinary, inheritedItems)
  }, /surface attachment/u)
  assert.deepEqual(ordinary, old)
})
