import assert from 'node:assert/strict'
import {editorSession} from '../../src/automation/session.js'
import {pairedTab} from '../wizard/paired-tab.mjs'
import {registerHooks} from 'node:module'
import test from 'node:test'

/**
 * @typedef {Readonly<{id: string, drape?: unknown}>} Layer
 * @typedef {Readonly<{error: string, result: Readonly<{job: string, nextOffset: number, status: string}>}>} Reply
 * @typedef {Readonly<{onclose: () => void, onmessage: (event: Readonly<{data: string}>) => Promise<void>, last: Reply}>} Socket
 * @typedef {Readonly<{enabled: boolean, disable: () => unknown, leaveProject: () => unknown,
 *   replacePairing: () => unknown, setPermission: (scope: string, allowed: boolean) => unknown}>} Assistant
 * @typedef {Readonly<{assistant: Assistant, socket: Socket}>} Tab
 * @typedef {Readonly<{aborted: boolean}>} Signal
 * @typedef {Readonly<{mock: Readonly<{timers: Readonly<{reset: () => void}>}>}>} Context
 * @typedef {Tab & Readonly<{drape: unknown, item: Layer, solver: Readonly<{signal?: Signal, edits: readonly unknown[]}>,
 *   finish: (dialog?: string) => Promise<void>, pair: () => Promise<void>, send: (name: string, args: object) => Promise<Reply>,
 *   version: () => unknown}>} Scene
 * @typedef {Readonly<{dropped: () => Promise<void>, kept: () => Promise<void>}>} Work
 */

// Empty private tables, and a wizard provider that only records the signal its work would hold.
const stubs = {
  '/src/epic/tables.js': 'export default {}',
  '/src/posing/solver-data.js':
    'export const drivers=[],twists={},count=0,rows=[],columns=[],basis=[],packed=null,predictor=null',
  '/src/wizard/controller.js': `export async function wizardCommand(name,args,signal){
    globalThis.wizardSignal=signal
    return {id:args.wizardId,revision:args.revision??args.since}
  }`
}
registerHooks({
  /** @type {(url: string, context: object, next: Parameters<import('node:module').LoadHookSync>[2]) =>
   *   ReturnType<import('node:module').LoadHookSync>} */
  load: (url, context, nextLoad) => {
    for (const [path, source] of Object.entries(stubs)) {
      if (url.endsWith(path)) {
        return {format: 'module', shortCircuit: true, source}
      }
    }
    return nextLoad(url, context)
  }
})
const {addGarment, createWardrobe} = await import('../../src/clothing/wardrobe.js')
const {bakeProjectDrape} = await import('../../src/clothing/project-bake.js')
const {packDrape} = await import('../../src/clothing/drape.js')
const {versionOf} = await import('../../src/automation/outfit.js')

const fixture = {chunk: 'AAAA', coordinates: 9, drift: 0.001, keyLength: 24, offset: 0, quaternion: 4}

/** @type {(value: unknown) => value is Layer} */
const isLayer = value => typeof value === 'object' && value !== null && 'id' in value

const heldSolver = () => {
  /** @type {TransformStream<unknown, unknown>} */
  const release = new globalThis.TransformStream()
  const reader = release.readable.getReader()
  /** @type {{writer: WritableStreamDefaultWriter<unknown>, signal?: Signal, baked?: unknown, edits: unknown[]}} */
  const solver = {edits: [], writer: release.writable.getWriter()}
  /** @type {(layer: unknown, taken: unknown, signal: Signal) => Promise<unknown>} */
  const solve = async (_layer, _taken, signal) => {
    solver.signal = signal
    const {value} = await reader.read()
    return value
  }
  return {solve, solver}
}

const drapedLayer = () => {
  const wardrobe = createWardrobe()
  /** @type {unknown} */
  const item = addGarment(wardrobe, 'custom', {name: 'Draft'})
  assert.ok(isLayer(item))
  const base = new Float32Array(fixture.coordinates)
  const rotations = new Float32Array(fixture.quaternion)
  const snapshot = {base, key: 'a'.repeat(fixture.keyLength), rotations, valid: () => true}
  Object.assign(item, {drape: packDrape(snapshot, [...base])})
  return {base, item, snapshot, wardrobe}
}

// The fake mesh has nothing to reset and the test has no panel to redraw.
const ignore = () => false

const editorContext = () => {
  const {base, item, snapshot, wardrobe} = drapedLayer()
  const instance = {bakeInput: () => snapshot, reset: ignore}
  const {solve, solver} = heldSolver()
  const state = {engine: 'epic', look: {}, wardrobe}
  const ctx = {
    clothing: {
      /** @type {(target: Layer, request: Readonly<{signal: Signal, valid: unknown, progress: unknown}>) => unknown} */
      bakeGarment: (target, request) => {
        const options = Object.assign(request, {interactive: false, solve})
        solver.baked = bakeProjectDrape(ctx, target, instance, options)
        return solver.baked
      },
      baked: () => true,
      hasDraft: () => false
    },
    /** @type {(change: (state: object) => void) => void} */
    edit(change) {
      solver.edits.push(change)
      change(state)
    },
    files: {},
    motion: {},
    origin: {},
    panel: ignore
  }
  // `s` is the editor's own key for its project state.
  Reflect.set(ctx, 's', state)
  /** @type {(dialog?: string) => Promise<void>} */
  const finish = async (dialog = 'hw-root') => {
    // Behave like a page with this dialog open: a class in the selector's :not() list does not match.
    /** @type {(selector: string) => boolean} */
    const find = selector => !selector.includes(`.${dialog}`)
    Reflect.set(globalThis.document, 'querySelector', find)
    const positions = Array.from(base, value => value + fixture.drift)
    await solver.writer.write({positions, stats: {backend: 'cpu', meanMovementMm: 1}})
    // The editor attached its handlers first, so they have run once this settles.
    await Promise.allSettled([solver.baked])
    Reflect.set(globalThis.document, 'querySelector', () => false)
  }
  return {ctx, finish, item, solver}
}

/** @type {(value: unknown) => value is Tab} */
const isTab = value =>
  typeof value === 'object' && value !== null && 'assistant' in value && 'socket' in value

/** @type {(context: Context) => Promise<Scene>} */
const garmentTab = async context => {
  const {ctx, finish, item, solver} = editorContext()
  /** @type {() => Promise<Tab>} */
  const pair = async () => {
    /** @type {unknown} */
    const tab = await pairedTab(context, editorSession, ctx)
    // The solver only runs for a local editor.
    globalThis.location.hostname = '127.0.0.1'
    assert.ok(isTab(tab))
    return tab
  }
  const tab = await pair()
  return Object.assign(tab, {
    drape: item.drape,
    finish,
    item,
    pair: async () => {
      Object.assign(tab, await pair())
    },
    /** @type {(name: string, args: object) => Promise<Reply>} */
    send: async (name, args) => {
      const packet = {api: 2, args, id: globalThis.crypto.randomUUID(), name: `humanoit_${name}`}
      await tab.socket.onmessage({data: JSON.stringify(packet)})
      return tab.socket.last
    },
    solver,
    /** @returns {unknown} The outfit version a command has to quote. */
    version: () => versionOf(ctx)
  })
}

/** @type {(name: string, target: (scene: Scene) => object, mimeType?: string) => (scene: Scene) => Promise<Work>} */
const upload = (name, target, mimeType) => async scene => {
  const input = target(scene)
  /** @type {(offset: number) => Promise<Reply>} */
  const sendAt = async offset => {
    const chunk = {data: fixture.chunk, final: false, mimeType, offset}
    const reply = await scene.send(name, Object.assign(input, {chunk}))
    return reply
  }
  const started = await sendAt(fixture.offset)
  assert.equal(started.result.nextOffset, fixture.chunk.length)
  return {
    dropped: async () => {
      const reply = await sendAt(fixture.chunk.length)
      assert.match(reply.error, /upload changed or interrupted/u)
    },
    kept: async () => {
      const reply = await sendAt(fixture.chunk.length)
      assert.equal(reply.result.nextOffset, fixture.chunk.length + fixture.chunk.length)
    }
  }
}

/** @type {(scene: Scene, aborted: boolean) => void} */
const assertAborted = (scene, aborted) => {
  assert.ok(scene.solver.signal)
  assert.equal(scene.solver.signal.aborted, aborted)
}

/** @type {(scene: Scene) => Promise<Work & Readonly<{status: () => Promise<string>}>>} */
const bake = async scene => {
  const {id} = scene.item
  const started = await scene.send('bake_garment', {id, version: scene.version()})
  const status = async () => {
    const reply = await scene.send('garment_bake_status', {id, job: started.result.job})
    return reply.result.status
  }
  return {
    dropped: async () => {
      assertAborted(scene, true)
      await scene.finish()
      assert.equal(scene.item.drape, scene.drape)
    },
    kept: async () => {
      assert.equal(await status(), 'baking')
      await scene.finish()
      assert.equal(await status(), 'baked')
    },
    status
  }
}

const garmentWork = {
  bake,
  'garment upload': upload('import_garment', scene => ({format: 'garment.json', version: scene.version()})),
  'map upload': upload('set_garment_map', scene => ({
    id: scene.item.id,
    key: 'normalMap',
    version: scene.version()
  }))
}
const wizardImage = upload(
  'wizard_publish',
  () => ({nodeId: 'head', revision: 1, slot: 'eyes', wizardId: globalThis.crypto.randomUUID()}),
  'image/png'
)
/** @type {Record<string, (assistant: Assistant) => unknown>} */
const stops = {
  'closing the page': () => globalThis.window.dispatchEvent(new globalThis.Event('pagehide')),
  'disabling MCP': assistant => assistant.disable(),
  'leaving the project': assistant => assistant.leaveProject(),
  'turning off editor control': assistant => assistant.setPermission('control', false)
}

/** @type {Promise<void>[]} */
const tests = []
/** @type {(name: string, run: (context: Context) => Promise<void>) => unknown} */
const scenario = (name, run) => tests.push(test(name, run))

for (const [work, begin] of Object.entries(garmentWork)) {
  for (const [scope, label] of Object.entries({capture: 'captures', files: 'project files'})) {
    scenario(`turning off ${label} keeps a running ${work}`, async context => {
      const scene = await garmentTab(context)
      const running = await begin(scene)
      scene.assistant.setPermission(scope, false)
      await running.kept()
    })
  }
  for (const [stop, apply] of Object.entries(stops)) {
    scenario(`${stop} drops a running ${work}`, async context => {
      const scene = await garmentTab(context)
      const running = await begin(scene)
      apply(scene.assistant)
      // Grant control again: in the same tab, or through a new pairing after a full stop.
      if (scene.assistant.enabled) {
        scene.assistant.setPermission('control', true)
      } else {
        context.mock.timers.reset()
        await scene.pair()
      }
      await running.dropped()
    })
  }
}
scenario('turning off captures still stops wizard work and its image upload', async context => {
  const scene = await garmentTab(context)
  const running = await wizardImage(scene)
  /** @type {unknown} */
  const provider = Reflect.get(globalThis, 'wizardSignal')
  assert.ok(provider instanceof globalThis.AbortSignal)
  scene.assistant.setPermission('capture', false)
  assert.equal(provider.aborted, true)
  scene.assistant.setPermission('capture', true)
  await running.dropped()
})

scenario('renewing a reconnecting pairing keeps a bake running and revocable', async context => {
  const scene = await garmentTab(context)
  await bake(scene)
  scene.socket.onclose()
  scene.assistant.replacePairing()
  assertAborted(scene, false)
  scene.assistant.disable()
  assertAborted(scene, true)
})

for (const [dialog, outcome] of Object.entries({modal: 'stale', 'settings-window': 'baked'})) {
  scenario(`a solve that ends behind a ${dialog} dialog is ${outcome}`, async context => {
    const scene = await garmentTab(context)
    const running = await bake(scene)
    assert.equal(await running.status(), 'baking')
    await scene.finish(dialog)
    assert.equal(await running.status(), outcome)
    assert.equal(scene.solver.edits.length, Number(outcome === 'baked'))
    assert.equal(scene.item.drape === scene.drape, outcome === 'stale')
  })
}
await Promise.all(tests)

/**
 * @template T
 * @returns {Readonly<{promise: Promise<Readonly<T>>, resolve: (value: Readonly<T>) => void, reject: (reason: Readonly<Error>) => void}>} Held result.
 */
const deferredImport = () => {
  /** @type {(value: Readonly<T>) => void} */
  let finish = () => assert.fail('Missing promise resolver')
  /** @type {(reason: Readonly<Error>) => void} */
  let fail = () => assert.fail('Missing rejection handler')
  /** @type {Promise<Readonly<T>>} */
  const promise = new Promise((resolve, reject) => {
    finish = resolve
    fail = reject
  })
  return {promise, resolve: finish, reject: fail}
}
/** @type {(value: unknown) => value is {motionPlayback: (ctx: object) => unknown, stopForSetup: (editor: object, continuing: boolean, newProject: boolean) => void}} */
const isPlaybackModule = value =>
  typeof value === 'object' &&
  value !== null &&
  'stopForSetup' in value &&
  'motionPlayback' in value &&
  typeof value.motionPlayback === 'function'
/** @type {(value: unknown) => value is {panel: () => unknown, stop: (redraw?: boolean) => void, cancelPreview: () => void, startRoutine: () => void, reviewGarments: (times: readonly number[], guard: () => void) => Promise<unknown>, readonly playing: boolean, readonly id: string, hasClip: (id: string) => boolean}} */
const isPlayback = value =>
  typeof value === 'object' &&
  value !== null &&
  ['panel', 'stop', 'cancelPreview', 'startRoutine', 'hasClip'].every(key => key in value) &&
  'playing' in value &&
  'id' in value
// Real panel callbacks, stubbed boundaries; entry signals keep the test from racing its stubs.
/** @type {(context: Readonly<{after: (cleanup: () => void) => void}>) => Promise<void>} */
const libraryImportRace = async context => {
  /** @type {Map<string, () => Promise<void>>} */
  const buttons = new Map()
  /** @type {string[]} */
  const previews = []
  /** @type {string[]} */
  const errors = []
  /** @type {string[]} */
  const notices = []
  /** @type {object[]} */
  const bakedModels = []
  let redraws = 0
  /** @type {(() => unknown) | null} */
  let onPreviewStopFailure = null
  const clip = {length: 1, fps: 30, frames: 30, external: true, body: true}
  /** @type {() => ReturnType<typeof deferredImport<Readonly<File> | null>>} */
  const holdFile = deferredImport
  /** @type {() => ReturnType<typeof deferredImport<ArrayBuffer>>} */
  const holdBytes = deferredImport
  /** @type {() => ReturnType<typeof deferredImport<boolean>>} */
  const holdSignal = deferredImport
  /** @type {() => ReturnType<typeof deferredImport<Readonly<typeof clip>>>} */
  const holdClip = deferredImport
  /** @type {Map<string, {entered: () => void, pending: Promise<Readonly<typeof clip>>}>} */
  const parsers = new Map()
  /** @type {Promise<Readonly<File> | null>[]} */
  const picks = []
  /** @type {{task: string, play: (id: string) => Promise<void>}[]} */
  const players = []
  const fixture = {
    buttons,
    previews,
    bakedModels,
    stopPreview: () => {
      const failure = onPreviewStopFailure
      if (failure !== null) {
        onPreviewStopFailure = null
        failure()
        throw new Error('Current preview setup failure')
      }
    },
    pick: async () => {
      const next = picks.shift()
      assert.ok(next)
      const selected = await next
      return selected
    },
    /** @param {string} name */
    decode: async name => {
      const parser = parsers.get(name)
      parser?.entered()
      const decoded = await (parser?.pending ?? clip)
      return decoded
    },
    clip,
    players
  }
  // Stub these dependencies for this instance of the playback module only.
  const fixtureCode = 'const f = globalThis.humanoitLibraryFixture;'
  /** @type {Readonly<Record<string, string>>} */
  const mocks = {
    './ui.js': String.raw`${fixtureCode}
      const node = () => { const child = {textContent:'', dataset:{}}; return {children:[], lastChild:child, dataset:{}, style:{setProperty(){}},
        append(){}, after(){}, insertBefore(){}, replaceChildren(){}, setAttribute(){}, querySelector(){return child}} }
      export const div=node, span=node, h=node, info=node, row=node, icon=node, select=node, choose=node, toggle=node, tool=node,
        pressed=()=>{}, attr=x=>x, clamp=(v,a,b)=>Math.min(b,Math.max(v,a)), download=()=>{}, slug=x=>x
      export const button=(label, action)=>{f.buttons.set(label,action);return node()}; export const readFile=()=>f.pick()`,
    '../motion/external.js': `${fixtureCode}export const readMotion=(_,name)=>f.decode(name); export const readSomaMotion=()=>({...f.clip,soma:true,bind(){}})`,
    './preview-bake.js': `${fixtureCode}export const previewBake=()=>({stop:()=>f.stopPreview(),pending:false,request(_,options){if(options.take)f.previews.push(options.take.label)}})`,
    './prompt-panel.js': `${fixtureCode}export const promptPanel=(_,player)=>{f.players.push(player);return ()=>null}`,
    './voice-panel.js': 'export const voiceLibrary=()=>({})',
    './preferences.js': 'export const pref=(_,fallback)=>fallback, setPref=()=>{}, preference=()=>false',
    '../dynamics/cache.js': `${fixtureCode}export const openBake=(_,model)=>{f.bakedModels.push(model);return {...f.clip,sample(){return {}}}}`,
    '../motion/frame.js': 'export const animateIdentity=()=>({pose(){return {}}})'
  }
  const hooks = registerHooks({
    /** @type {(specifier: string, info: object, next: Parameters<import('node:module').ResolveHookSync>[2]) => ReturnType<import('node:module').ResolveHookSync>} */
    resolve: (specifier, info, next) => {
      const source = specifier.endsWith('.css') ? '' : mocks[specifier]
      if (
        'parentURL' in info &&
        typeof info.parentURL === 'string' &&
        (info.parentURL.endsWith('/src/app/motion.js?library-import') || specifier.endsWith('.css')) &&
        source !== undefined
      ) {
        return {shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(source)}`}
      }
      return next(specifier, info)
    }
  })
  const globals = {
    humanoitLibraryFixture: fixture,
    // Other scenarios can leave a browser location behind in this headless host.
    location: undefined,
    document: {addEventListener: ignore},
    cancelAnimationFrame: ignore,
    requestAnimationFrame: () => 1
  }
  context.after(() => {
    hooks.deregister()
  })
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
    context.after(() => {
      if (descriptor === undefined) {
        Reflect.deleteProperty(globalThis, key)
      } else {
        Object.defineProperty(globalThis, key, descriptor)
      }
    })
    Object.defineProperty(globalThis, key, {value, configurable: true})
  }
  /** @type {unknown} */
  const module = await import(
    new globalThis.URL('../../src/app/motion.js?library-import', import.meta.url).href
  )
  assert.ok(isPlaybackModule(module))
  const createState = () => ({engine: 'epic', look: {}, digits: {}})
  const ctx = {
    s: createState(),
    model: {rest: {}},
    tab: 'Animation',
    sub: 'Library',
    loading: false,
    dom: {references: {active: false}},
    updateView: ignore,
    refresh: ignore,
    runtime: {root: {}},
    eyes: {mode: 'off', set: ignore},
    stage: {update: ignore},
    dynamics: {compare: ignore, active: ignore, hasGarments: ignore, update: ignore},
    panel: () => {
      redraws += 1
    },
    error: (/** @type {Readonly<Error>} */ error) => errors.push(error.message),
    notify: (/** @type {string} */ notice) => notices.push(notice)
  }
  const motion = module.motionPlayback(ctx)
  assert.ok(isPlayback(motion))
  motion.panel()
  const [player] = players
  assert.ok(player)
  const launch = buttons.get('Import GLB, FBX or bake')
  const soma = buttons.get('Import SOMA-X motion')
  assert.ok(launch && soma)
  /** @param {string} name */
  const file = name => new globalThis.File([], name)
  /** @param {Readonly<File>} picked */
  const chooseFile = picked => {
    picks.push(Promise.resolve(picked))
  }
  const openPicker = (button = launch) => {
    const held = holdFile()
    picks.push(held.promise)
    return {resolve: held.resolve, reject: held.reject, run: button()}
  }
  const older = openPicker()
  chooseFile(file('new.fbx'))
  await launch()
  assert.equal(motion.playing, true)
  older.resolve(file('old.glb'))
  await older.run
  assert.deepEqual(previews, ['new.fbx'])
  assert.deepEqual([motion.playing, redraws, motion.id], [true, 1, 'Local1'])
  assert.deepEqual([motion.hasClip('Local2'), errors], [false, []])
  const read = holdBytes()
  const reading = holdSignal()
  const delayed = file('old.uhmotion')
  Object.defineProperty(delayed, 'arrayBuffer', {
    value: async () => {
      reading.resolve(true)
      const value = await read.promise
      return value
    }
  })
  chooseFile(delayed)
  const second = launch()
  await reading.promise
  motion.stop(false)
  ctx.s = createState()
  ctx.model = {rest: {}}
  read.resolve(new ArrayBuffer(0))
  await second
  assert.deepEqual([bakedModels, redraws], [[], 1])
  /** @param {string} name */
  const importing = async name => {
    const parser = holdClip()
    const parsing = holdSignal()
    parsers.set(name, {
      entered: () => {
        parsing.resolve(true)
      },
      pending: parser.promise
    })
    chooseFile(file(name))
    const run = launch()
    await parsing.promise
    return {
      parser,
      run,
      finish: async () => {
        parser.resolve(clip)
        await run
      }
    }
  }
  const third = await importing('old.glb')
  chooseFile(file('newer.glb'))
  await launch()
  await third.finish()
  assert.deepEqual(previews, ['new.fbx', 'newer.glb'])
  assert.deepEqual([motion.playing, redraws, motion.id, motion.hasClip('Local3')], [true, 2, 'Local2', false])
  const fourth = await importing('failed.fbx')
  motion.stop(false)
  ctx.s = createState()
  fourth.parser.reject(new Error('Old decoder failure'))
  await fourth.run
  assert.deepEqual(errors, [])
  const failedCurrent = await importing('current.glb')
  failedCurrent.parser.reject(new Error('Current decoder failure'))
  await failedCurrent.run
  assert.deepEqual(errors, ['Current decoder failure'])
  chooseFile(file('current.uhmotion'))
  await launch()
  assert.deepEqual(bakedModels, [ctx.model, ctx.model])
  assert.deepEqual(previews, ['new.fbx', 'newer.glb', 'current.uhmotion'])
  const somaPicker = openPicker(soma)
  motion.stop(false)
  ctx.s = createState()
  somaPicker.resolve(file('old.json'))
  await somaPicker.run
  assert.equal(redraws, 3)
  chooseFile(file('current.json'))
  await soma()
  assert.deepEqual([redraws, errors, notices], [4, ['Current decoder failure'], []])
  // A stale picker must not emit the size warning or pause a newer clip.
  const staleLarge = openPicker()
  chooseFile(file('last.fbx'))
  await launch()
  const oversized = file('large.glb')
  Object.defineProperty(oversized, 'size', {value: 256_000_001})
  staleLarge.resolve(oversized)
  await staleLarge.run
  assert.deepEqual([notices, motion.playing], [[], true])
  chooseFile(oversized)
  await launch()
  const warning = 'Choose a GLB or FBX motion file up to 256 MB.'
  assert.deepEqual([notices, motion.playing, redraws, motion.hasClip('Local6')], [[warning], true, 5, false])
  // Reject a cancelled or stale picker without reporting an old error.
  const stalePicker = openPicker()
  motion.stop(false)
  ctx.s = createState()
  stalePicker.reject(new Error('Old picker failure'))
  await stalePicker.run
  assert.deepEqual(errors, ['Current decoder failure'])
  // A setup error after start advances the task still belongs to this import.
  onPreviewStopFailure = ignore
  chooseFile(file('setup-error.glb'))
  await launch()
  assert.deepEqual(
    [errors, motion.playing],
    [['Current decoder failure', 'Current preview setup failure'], false]
  )
  chooseFile(file('retry.glb'))
  await launch()
  assert.equal(motion.playing, true)
  assert.equal(previews.at(-1), 'retry.glb')
  const retryId = motion.id
  // Switch projects before the rejected start promise reaches the import catch.
  onPreviewStopFailure = () => {
    globalThis.queueMicrotask(() => {
      motion.stop(false)
      ctx.s = createState()
      ctx.model = {rest: {}}
    })
  }
  chooseFile(file('abandoned-setup.glb'))
  await launch()
  assert.deepEqual(errors, ['Current decoder failure', 'Current preview setup failure'])
  assert.deepEqual([motion.id, motion.playing, previews.at(-1)], [retryId, false, 'retry.glb'])
  // A picker that yields no usable file leaves the running import and prompt jobs alone.
  const kept = await importing('kept.glb')
  const {task} = player
  picks.push(Promise.resolve(null))
  await launch()
  chooseFile(oversized)
  await launch()
  picks.push(Promise.resolve(null))
  await soma()
  assert.equal(player.task, task)
  await kept.finish()
  assert.equal(previews.at(-1), 'kept.glb')
  // A picker already open outlives the first import starting playback.
  const earlier = await importing('first.glb')
  const later = openPicker()
  await earlier.finish()
  assert.equal(previews.at(-1), 'first.glb')
  later.resolve(file('second.glb'))
  await later.run
  assert.equal(previews.at(-1), 'second.glb')
  // Choosing a file outdates an older prompt job. Leaving the page without stopping keeps the file.
  const beforeChoice = player.task
  const away = await importing('away.glb')
  assert.notEqual(player.task, beforeChoice)
  ctx.tab = 'Pose'
  await away.finish()
  assert.equal(previews.at(-1), 'away.glb')
  const broken = await importing('broken.glb')
  broken.parser.reject(new Error('Error after leaving'))
  await broken.run
  assert.deepEqual(errors.slice(-1), ['Error after leaving'])
  // SOMA-X still requires the Library page.
  const awayId = motion.id
  chooseFile(file('away.json'))
  await soma()
  assert.equal(motion.id, awayId)
  ctx.tab = 'Animation'
  // A redraw refits the model, a comparison restores a copy of the character, a PNG capture holds loading.
  const redrawn = await importing('redrawn.glb')
  ctx.model = {rest: {}}
  ctx.s = createState()
  await redrawn.finish()
  assert.equal(previews.at(-1), 'redrawn.glb')
  const captured = await importing('captured.glb')
  const next = `Local${Number(motion.id.slice('Local'.length)) + 1}`
  ctx.loading = true
  await captured.finish()
  ctx.loading = false
  assert.equal(motion.hasClip(next), true)
  // A file chosen after a prompt clip starts is the newest selection.
  const chosen = openPicker()
  await player.play(retryId)
  chosen.resolve(file('chosen.glb'))
  await chosen.run
  assert.equal(previews.at(-1), 'chosen.glb')
  // Playback that starts after the file was chosen is newer than the file.
  const outplayed = await importing('outplayed.glb')
  await player.play(retryId)
  await outplayed.finish()
  assert.deepEqual([motion.id, previews.at(-1)], [retryId, 'retry.glb'])
  // Same-project setup (hairstyle, undo) and a garment review keep the file. A new project drops it.
  Object.assign(ctx, {motion})
  const replaced = await importing('replaced.glb')
  const open = openPicker()
  module.stopForSetup(ctx, false, false)
  ctx.s = createState()
  ctx.tab = 'Body'
  await assert.rejects(motion.reviewGarments([0], () => assert.fail('Review over')))
  await replaced.finish()
  assert.equal(previews.at(-1), 'replaced.glb')
  open.resolve(file('picked.glb'))
  await open.run
  assert.equal(previews.at(-1), 'picked.glb')
  const opened = await importing('opened.glb')
  module.stopForSetup(ctx, false, true)
  await opened.finish()
  assert.equal(previews.at(-1), 'picked.glb')
  // Navigation ends only the preview; Stop and a dynamic routine end the import.
  const navigated = await importing('navigated.glb')
  motion.stop()
  await navigated.finish()
  assert.equal(previews.at(-1), 'navigated.glb')
  const cancelled = await importing('cancelled.glb')
  motion.cancelPreview()
  await cancelled.finish()
  assert.equal(previews.at(-1), 'navigated.glb')
  const routine = await importing('routine.glb')
  ctx.tab = 'Body'
  motion.startRoutine()
  await routine.finish()
  assert.equal(previews.at(-1), 'navigated.glb')
}
await test('Library import ownership survives delayed picker, reads and decoders', libraryImportRace)

await test('an assistant binds and unbinds a surface decoration', async () =>
  (await import('./surface-review-checks.mjs')).checks())
