import {BufferAttribute, BufferGeometry, Group, Mesh, PerspectiveCamera} from 'three'
import {normalizeWardrobe, packWardrobe} from '../../src/clothing/wardrobe.js'
import {garmentFrames} from '../../src/clothing/garment-frame.ts'
import {poseProjectGeometry} from '../../src/clothing/project-geometry.js'
import {runSessionCommand} from '../../src/automation/session-work.ts'
import {surfaceChild} from '../../src/clothing/surface-child.ts'
import {surfaceHold} from '../../src/clothing/surface-hold.ts'
import {isCallable} from '../../src/clothing/rigid-seat.ts'
import {surfaceAttach, surfaceControls} from '../../src/clothing/surface-attach.ts'

// Run by capture-switch.test.mjs, which already stubs the private tables that outfit.js imports.
/**
 * @typedef {Readonly<{region: string, positions: readonly number[], indices: readonly number[]}>} Part
 * @typedef {Readonly<{id: string, type: string, geometry: {readonly parts: readonly Part[]}}>} Item
 * @typedef {{readonly items: readonly Item[], selected: string}} Wardrobe
 * @typedef {Readonly<{joints: Readonly<ArrayLike<number>>, rotations: Readonly<ArrayLike<number>>}>} Frame
 * @typedef {{s: {engine: string, look: {clothing: boolean}, wardrobe: Wardrobe}, origin: null}} Step
 */

/** @type {(label: string, passed: boolean) => void} */
const verify = (label, passed) => {
  if (!passed) {
    throw new Error(label)
  }
}
/** @type {(value: unknown) => Wardrobe} */
const reopen = value => Object.assign({items: [], selected: ''}, normalizeWardrobe(value))

// One head joint turns and shifts between the two poses, and the parent face turns with it.
const reference = {joints: Float32Array.from([0, 1.55, 0]), rotations: Float32Array.from([0, 0, 0, 1])},
  posed = {joints: Float32Array.from([0.03, 1.55, 0.01]), rotations: Float32Array.from([0, 0, 0.6, 0.8])},
  piece = {region: 'piece', positions: [0, 1500, 0, 90, 1500, 0, 0, 1590, 0], indices: [0, 1, 2]},
  object = {type: 'projectProp', geometry: {version: 1, anchor: 'head', parts: [piece]}},
  others = Array.from({length: 10}, (_, at) => `other-${String(at)}`),
  start = reopen({
    version: 1,
    items: [
      {id: 'cloth', type: 'projectGarment', geometry: {version: 1, parts: [piece]}},
      {...object, id: 'badge'},
      ...others.map(id => ({...object, id}))
    ],
    selected: 'badge'
  }),
  face = {owner: 'cloth', region: 'piece', part: 0, triangle: 0, sites: [0, 1, 2]},
  tool = 'humanoit_attach_decoration'

// The real face reader and rigid child over a minimal cut. Tailoring needs a character package.
/** @param {Item} initial */
function layerOf(initial) {
  let item = initial
  const {parts} = initial.geometry,
    rest = Float32Array.from(
      parts.flatMap(part => part.positions),
      mm => mm / 1000
    ),
    positions = rest.slice(),
    indices = Uint32Array.from(parts.flatMap(part => part.indices)),
    mesh = new Mesh(
      new BufferGeometry()
        .setAttribute('position', new BufferAttribute(positions, 3))
        .setIndex(new BufferAttribute(indices, 1))
    ),
    group = new Group().add(mesh),
    frames = garmentFrames(() => item),
    child = surfaceChild(() => item, {jointNames: ['head']}),
    cut = {positions: rest, indices, regions: parts.flatMap(part => part.indices.map(() => part.region))}
  frames.connect(group, mesh, cut, positions)
  child.connect(group, mesh, cut, positions, reference)
  child.setPublisher(() => undefined)
  return {
    group,
    positions,
    reviewFace: frames.review,
    reviewAttachmentChild: child.review,
    /** @type {(frame: Frame, next: Item) => void} */
    update: (frame, next) => {
      frames.begin()
      child.begin()
      item = next
      child.captureMotion(frame, item, frame === reference)
      // The garment only turns, so a followed face differs from the decoration's joint pose.
      const pose = item.type === 'projectProp' ? frame : {...reference, rotations: frame.rotations}
      poseProjectGeometry(cut, reference, pose, {jointNames: ['head']}, positions, {
        geometry: {anchor: 'head'}
      })
      frames.finish()
      child.finish(frame)
    }
  }
}

/** @type {Map<string, Readonly<{item: Item, instance: ReturnType<typeof layerOf>}>>} */
const records = new Map()
/** @type {Step[]} */
const undo = []
/** @type {Step[]} */
const redo = []
/** @type {{s: Step['s'], frame: Frame, stage: Readonly<{figure: Readonly<{group: Group}>}>}} */
const world = {
  s: {engine: 'epic', look: {clothing: true}, wardrobe: start},
  frame: reference,
  stage: {figure: {group: new Group()}}
}
const session = {access: 'control', socket: {}, wizard: new globalThis.AbortController()},
  solver = surfaceHold(world),
  checkpoint = () => ({origin: null, s: globalThis.structuredClone(world.s)})

// The order of the workspace update: parents before the linked child, then the final surface pose.
const solve = () => {
  const {items} = world.s.wardrobe
  solver.begin(items, records)
  const order = [...items]
  order.reverse()
  for (const item of order) {
    const instance = records.get(item.id)?.instance ?? layerOf(item)
    records.set(item.id, {item, instance})
    world.stage.figure.group.add(instance.group)
    instance.group.visible = true
    solver.withhold(item, instance)
    instance.update(world.frame, item)
    solver.restored(item, instance)
  }
  solver.finish(records, world.frame)
}

/** @type {string[]} */
const said = []
/** @type {(message: unknown) => number} */
const say = message => said.push(String(message))

const editor = Object.assign(world, {
  notify: say,
  error: say,
  motion: {},
  origin: null,
  /** @type {unknown} */
  pending: null,
  comparing: false,
  tab: 'Clothing',
  undo,
  redo,
  checkpoint,
  /** @type {(write: () => void) => void} */
  edit: write => {
    const before = checkpoint()
    write()
    undo.push(before)
    redo.length = 0
    solve()
  },
  /** @type {(direction: number) => Promise<void>} */
  travel: async direction => {
    await Promise.resolve()
    const step = (direction < 0 ? undo : redo).pop()
    ;(direction < 0 ? redo : undo).push(checkpoint())
    world.s = step?.s ?? world.s
    solve()
  },
  clothing: {
    hasDraft: () => false,
    instances: () => [],
    /** @type {(ids: readonly string[]) => unknown} */
    liveSurface: ids => solver.live(ids)
  }
})

let client = new globalThis.AbortController()
/** @type {(name: string, args: Readonly<Record<string, unknown>>) => Promise<Record<string, unknown>>} */
const call = async (name, args) => {
  const {signal} = client,
    result = await runSessionCommand(editor, session, {args, name, progress: undefined, signal})
  return result
}
const version = async () => String((await call('humanoit_list_outfit', {}))['version'])
/** @type {(id: string) => number[]} */
const drawn = id => [...(records.get(id)?.instance.positions ?? [])]
const neighbors = () =>
  JSON.stringify(others.map(id => [editor.s.wardrobe.items.find(item => item.id === id), drawn(id)]))
/** @type {(first: readonly number[], second: readonly number[]) => boolean} */
const close = (first, second) => first.every((value, i) => Math.abs(value - (second.at(i) ?? 9)) < 1e-5)
const linked = () => editor.s.wardrobe.items.some(item => Object.hasOwn(item, 'surfaceAttachment'))

/** @type {(reason: string, args: Readonly<Record<string, unknown>>, name?: string) => Promise<void>} */
const refuses = async (reason, args, name = tool) => {
  const before = JSON.stringify([editor.s, undo.length, redo.length])
  let message = ''
  try {
    await call(name, args)
  } catch (error) {
    message = String(error)
  }
  verify(
    `expected "${reason}", got "${message}"`,
    message.includes(reason) && JSON.stringify([editor.s, undo.length, redo.length]) === before
  )
}

// Once the source check publishes the link, the reference pose follows the face, not the joint.
/** @type {(rest: readonly number[]) => Promise<void>} */
const follows = async rest => {
  editor.frame = reference
  /** @type {Promise<boolean>} */
  const redrawn = new Promise(resolve => {
    solver.connect(() => {
      solve()
      resolve(true)
    })
  })
  solve()
  if (solver.unavailable('badge')) {
    await redrawn
  }
  verify('the decoration follows its face', !solver.unavailable('badge') && !close(rest, drawn('badge')))
  editor.frame = posed
  solve()
}

// Three parts over two regions: the cut groups faces by region, not by authored order.
const grouped = () => {
  const parts = ['a', 'b', 'a'].map(region => Object.assign({}, piece, {region})),
    indices = Uint32Array.from([0, 1, 2, 6, 7, 8, 3, 4, 5]),
    positions = new Float32Array(27),
    item = {id: 'cloth', type: 'projectGarment', geometry: {version: 1, parts}, regions: {a: {}, b: {}}},
    group = new Group(),
    regions = ['a', 'a', 'a', 'b', 'b', 'b', 'a', 'a', 'a']
  garmentFrames(() => item).connect(group, null, {positions, indices, regions}, positions)
  /** @type {unknown} */
  const picker = Reflect.get(group.userData, 'faceAt')
  verify(
    'a picked face maps back to its authored part',
    JSON.stringify([0, 1, 2, 3].map(at => isCallable(picker) && Reflect.apply(picker, undefined, [at]))) ===
      JSON.stringify([
        {...face, region: 'a'},
        {...face, region: 'a', part: 2},
        {...face, region: 'b', part: 1},
        undefined
      ])
  )
}

// A canvas and its host that only dispatch events. The camera and raycast are real.
const viewport = () => {
  const parent = new globalThis.EventTarget(),
    canvas = Object.assign(new globalThis.EventTarget(), {
      parentElement: parent,
      getBoundingClientRect: () => ({left: 0, top: 0, width: 100, height: 100}),
      tabs: new Set(),
      setAttribute: () => canvas.tabs.add('tabindex'),
      removeAttribute: () => canvas.tabs.delete('tabindex'),
      focus: () => undefined
    }),
    camera = new PerspectiveCamera(50, 1, 0.01, 10)
  camera.position.set(0.03, 1.53, 0.5)
  camera.updateMatrixWorld()
  return {
    canvas,
    parent,
    stage: {camera, figure: {group: world.stage.figure.group}, renderer: {domElement: canvas}}
  }
}

// The Clothing panel drives the same connector with the face under a real viewport click.
const panelChecks = async () => {
  const noop = () => undefined,
    element = {style: {}, setAttribute: noop, append: noop, appendChild: noop, remove: noop}
  Object.assign(globalThis.document, {
    createElement: () => Object.assign(new globalThis.EventTarget(), element),
    createElementNS: () => element
  })
  const {canvas, parent, stage} = viewport()
  Object.defineProperty(globalThis, 'addEventListener', {
    configurable: true,
    value: canvas.addEventListener.bind(canvas)
  })
  Object.assign(editor, {stage, dom: {host: parent}})
  // The control props lie on the garment, so only the front one can be hit there.
  let shown = ['other-0', 'cloth', 'badge']
  Object.assign(editor.clothing, {instances: () => shown.map(id => records.get(id))})
  editor.frame = reference
  solve()
  const panel = surfaceAttach(editor),
    steps = undo.length
  if (!panel) {
    throw new Error('the panel needs the editor')
  }
  /** @type {(target: Readonly<EventTarget>, type: string, fields: object) => boolean} */
  const fire = (target, type, fields) =>
    target.dispatchEvent(Object.assign(new globalThis.Event(type, {cancelable: true}), fields))
  /** @type {(type: string, clientX: number, altKey?: boolean) => boolean} */
  const send = (type, clientX, altKey = false) =>
    fire(parent, type, {altKey, button: 0, clientX, clientY: 50})
  /** @type {(clientX: number, to?: number) => void} */
  const click = (clientX, to = clientX) => {
    send('pointerdown', clientX)
    send('pointermove', to)
    send('pointerup', to)
  }
  panel.toggle('badge')
  click(99)
  verify('a click on empty space keeps picking', panel.child === 'badge' && said.length === 0)
  click(50)
  verify('only a garment face is accepted', panel.child === 'badge' && said.splice(0).length === 1)
  shown = ['cloth', 'badge']
  click(48, 55)
  verify('an orbit drag does not pick', panel.child === 'badge' && !linked() && said.length === 0)
  // A modified press belongs to the camera, and a held Enter must not pick.
  send('pointerdown', 50, true)
  send('pointerup', 50)
  fire(canvas, 'keydown', {key: 'Enter', repeat: true})
  verify('a modified click or a held Enter does not pick', panel.child === 'badge')
  panel.toggle('badge')
  verify('Cancel returns focus and drops the tab stop', panel.refocus === 'badge' && canvas.tabs.size === 0)
  // Escape or leaving the tab while the sources are hashed must leave the outfit alone.
  /** @type {(leave: () => void) => Promise<void>} */
  const interrupted = async leave => {
    const digest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle),
      get = () => {
        leave()
        return digest
      }
    Object.defineProperty(globalThis.crypto.subtle, 'digest', {configurable: true, get})
    if (panel.child === undefined) {
      panel.toggle('badge')
    }
    click(50)
    await panel.settled
    Reflect.deleteProperty(globalThis.crypto.subtle, 'digest')
    verify('an interrupted attach writes nothing', !linked() && undo.length === steps)
  }
  await interrupted(() => {
    fire(canvas, 'keydown', {key: 'Escape'})
  })
  await interrupted(() => {
    editor.tab = 'Body'
  })
  editor.tab = 'Clothing'
  said.splice(0)
  panel.toggle('badge')
  click(50)
  await panel.settled
  verify(`a clicked face attaches in one step: ${said.join(' | ')}`, linked() && undo.length === steps + 1)
  verify('picking ends after the click', panel.child === undefined)
  const detach = surfaceControls(editor, {id: 'badge', type: 'projectProp', surfaceAttachment: {}}),
    kept = detach instanceof globalThis.EventTarget && !fire(detach, 'keydown', {key: 'Enter', repeat: true})
  verify('a held Enter cannot press the button that takes focus', kept)
  const {wardrobe} = editor.s
  editor.s.wardrobe = {...wardrobe, items: wardrobe.items.filter(item => item.id !== 'cloth')}
  editor.pending = {}
  await panel.detach('badge')
  verify('a refused detach keeps no focus request', linked() && panel.refocus === undefined)
  editor.pending = null
  solver.preview(records)
  verify('a temporary preview offers no surface to bind', solver.live(['cloth']) === undefined)
  solve()
  await panel.detach('badge')
  verify('detach works without the garment', !linked() && undo.length === steps + 2)
}

const checks = async () => {
  grouped()
  Object.defineProperty(globalThis, 'document', {configurable: true, value: {querySelector: () => null}})
  solve()
  const rest = drawn('badge')
  editor.frame = posed
  solve()
  const atBind = drawn('badge'),
    beside = neighbors(),
    stale = await version()
  // Every refusal leaves the outfit and both history lists alone.
  editor.s.wardrobe.selected = 'other-0'
  await refuses('Outfit changed', {id: 'badge', face, version: stale})
  editor.s.wardrobe.selected = 'badge'
  const current = await version(),
    request = {id: 'badge', version: current}
  await refuses('face or detach', {...request, face, detach: true})
  await refuses('face or detach', request)
  await refuses('unavailable', {...request, face: {...face, sites: [1, 0, 2]}})
  await refuses('bound decoration', {...request, detach: true})
  editor.pending = {}
  await refuses('Finish the active edit', {...request, face})
  editor.pending = null
  Object.assign(records.get('cloth')?.instance.group ?? {}, {visible: false})
  await refuses('unavailable', {...request, face})
  solve()
  // A cancelled call or a busy editor during the source hash must not write.
  const {subtle} = globalThis.crypto,
    digest = subtle.digest.bind(subtle)
  /** @type {(reason: string, interrupt: () => void) => Promise<void>} */
  const interrupted = async (reason, interrupt) => {
    const get = () => {
      interrupt()
      return digest
    }
    Object.defineProperty(subtle, 'digest', {configurable: true, get})
    await refuses(reason, {...request, face})
    Reflect.deleteProperty(subtle, 'digest')
  }
  await interrupted('abort', () => {
    client.abort()
  })
  client = new globalThis.AbortController()
  await interrupted('Exit comparison', () => {
    editor.comparing = true
  })
  editor.comparing = false
  const reply = await call(tool, {id: 'badge', version: current, face})
  verify('bind writes one step', linked() && reply['version'] !== current && undo.length === 1)
  await follows(rest)
  verify(
    'bind moves nothing',
    !close(rest, atBind) && close(drawn('badge'), atBind) && neighbors() === beside
  )
  await refuses('not one you can undo', {tool}, 'humanoit_undo_edit')
  await refuses('Unbind the existing', {id: 'badge', version: reply['version'], face})
  const bound = JSON.stringify(editor.s)
  await call('humanoit_adjust_garment', {
    id: 'badge',
    version: reply['version'],
    changes: [{group: 'material', key: 'color', value: '#123456'}]
  })
  const edited = JSON.stringify(editor.s)
  verify('material edit keeps the link', linked() && edited !== bound)
  await editor.travel(-1)
  verify('Undo restores the bound outfit', JSON.stringify(editor.s) === bound)
  await editor.travel(-1)
  verify('Undo removes the link only', !linked() && neighbors() === beside)
  await editor.travel(1)
  await editor.travel(1)
  verify('Redo restores link and material', JSON.stringify(editor.s) === edited && neighbors() === beside)
  const saved = JSON.stringify(packWardrobe(editor.s.wardrobe))
  records.clear()
  world.stage.figure.group.clear()
  solver.clear()
  editor.s.wardrobe = reopen(JSON.parse(saved))
  await follows(rest)
  verify('reopen keeps the pose and ten neighbors', close(drawn('badge'), atBind) && neighbors() === beside)
  await refuses('Outfit changed', {id: 'badge', version: current, detach: true})
  await call(tool, {id: 'badge', version: await version(), detach: true})
  verify('detach restores the joint pose', !linked() && close(drawn('badge'), atBind))
  await call('humanoit_undo_edit', {tool})
  verify('detach is credited', linked())
  await call('humanoit_redo_edit', {tool})
  verify('detach and its history leave ten neighbors', !linked() && neighbors() === beside)
  await panelChecks()
  solver.clear()
}

export {checks}
