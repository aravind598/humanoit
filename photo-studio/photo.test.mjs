import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DirectionalLight,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshBasicNodeMaterial,
  MeshPhysicalMaterial,
  MeshPhysicalNodeMaterial,
  MeshStandardMaterial,
  MeshStandardNodeMaterial,
  PassNode,
  PerspectiveCamera,
  PlaneGeometry,
  RenderPipeline,
  Scene,
  Skeleton,
  SkinnedMesh,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  Vector3,
  WebGPURenderer
} from 'three/webgpu'
import {context} from 'three/tsl'
import GTAONode from 'three/addons/tsl/display/GTAONode.js'
import {bindControls, bindLive} from './controls.ts'
import {dressEyes} from './eye.ts'
import {eyeFrame, lidMargins} from './eye-lids.ts'
import {framing} from './framing.js'
import {fittedHair} from './hair.ts'
import {addClassicLamps} from './lighting.ts'
import {bindPortrait, PortraitLook} from './portrait.ts'
import {skinAreas} from './skin-areas.ts'
import {dressSkin} from './skin.ts'
import {widenStrands} from './strands.ts'
import {reflectionSession} from './reflection-session.js'
import {lifetime} from './lifetime.js'
import {releaseScene} from './scene-resources.js'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {photoStudio, showSnapshot} from '../src/app/photo-studio.js'
import {photoRoutes} from './server.mjs'
import {checkCamera, checkGLB} from './contract.js'

await test('switching projects during lazy import or editing in place never starts export', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {configurable: true, value: new EventTarget()})
  t.after(() => {
    if (previous) {
      Object.defineProperty(globalThis, 'window', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'window')
    }
  })

  const state = {name: 'first'},
    origin = {},
    ctx = {s: state, origin, snapshot: () => ctx.s, task: () => assert.fail('stale request')}

  const launch = async () => {
    const fingerprint = JSON.stringify(state)
    // Leave one microtask for the project to change before the lazy import resolves.
    await Promise.resolve()
    await photoStudio(ctx, state, origin, fingerprint)
  }
  /** @type {(change: () => void) => Promise<void>} */
  const check = async change => {
    const pending = launch()
    change()
    await pending
  }
  await check(() => {
    ctx.s = {...state}
  })
  await check(() => {
    ctx.s = state
    ctx.origin = {}
  })
  await check(() => {
    ctx.origin = origin
    state.name = 'edit'
  })
})

/** @type {(stage: string) => Promise<void>} */
const checkLateRelease = async stage => {
  await test(`close before ${stage} resolves releases late resources exactly once`, async () => {
    const owner = lifetime()
    /** @type {string[]} */
    const calls = []
    owner.own(() => {
      calls.push('early')
    })
    const pending = Promise.resolve().then(() =>
      owner.own(() => {
        calls.push(stage)
      })
    )
    owner.close()
    assert.equal(await pending, false)
    owner.close()
    assert.deepEqual(calls, ['early', stage])
  })
}
await checkLateRelease('renderer.init')
await checkLateRelease('parseAsync')
await checkLateRelease('setScene')

await test('lifetime drains cleanup after a callback throws, even with reentrant registration', t => {
  const owner = lifetime(),
    failure = new Error('Cleanup failed.')
  /** @type {string[]} */
  const calls = []
  /** @type {unknown[]} */
  const warnings = []
  t.mock.method(globalThis.console, 'warn', (/** @type {unknown} */ warning) => {
    warnings.push(warning)
  })
  assert.equal(owner.closed, false)
  assert.equal(
    owner.own(() => {
      calls.push('first')
    }),
    true
  )
  assert.equal(
    owner.own(() => {
      calls.push('throws')
      throw failure
    }),
    true
  )
  assert.equal(
    owner.own(() => {
      calls.push('reenter')
      assert.equal(owner.closed, true)
      assert.equal(
        owner.own(() => {
          calls.push('registered while closing')
        }),
        false
      )
    }),
    true
  )
  owner.close()
  owner.close()
  assert.equal(owner.closed, true)
  assert.deepEqual(calls, ['reenter', 'registered while closing', 'throws', 'first'])
  assert.deepEqual(warnings, [failure])
  assert.throws(
    () =>
      owner.own(() => {
        throw failure
      }),
    error => error === failure
  )
  assert.deepEqual(warnings, [failure])
})

await test('exclude backdrop and floor, use material eye landmarks, reject empty scenes', () => {
  const root = new Group(),
    /** @type {(name: string, size: readonly [number, number, number], y: number) => void} */
    add = (name, size, y) => {
      const mesh = new Mesh(new BoxGeometry(...size), new MeshBasicMaterial({name}))
      mesh.position.y = y
      root.add(mesh)
    }
  add('set', [8, 5, 0.01], 2.5)
  add('floor', [8, 0.01, 8], 0)
  const ground = new Group()
  ground.name = 'Ground_Plane'
  ground.add(new Mesh(new BoxGeometry(50, 1, 50)))
  root.add(ground)
  assert.throws(() => framing(root))

  add('skin', [0.4, 1.8, 0.25], 0.9)
  // Without eye landmarks the fallback follows the subject in world space.
  root.position.set(3, 2, -4)
  const fallback = framing(root)
  assert.equal(fallback.head.x, 3)
  assert.equal(fallback.head.z, -4)
  assert.ok(Math.abs(fallback.head.y - (3.8 - 0.086 * 1.8)) < 0.001)

  root.position.set(0, 0, 0)
  add('sclera', [0.08, 0.01, 0.01], 1.63)
  const {head, size} = framing(root)
  assert.ok(Math.abs(head.y - 1.63) < 0.001 && Math.abs(size.y - 1.8) < 0.001)
})
const camera = {position: [0, 1, 2], target: [0, 1, 0], size: 512}

/**
 * @param {Readonly<Record<string, unknown>>} [extra] - Synthetic GLB overrides.
 * @returns {Buffer<ArrayBuffer>} A self-contained buffer with a padded JSON chunk and four data bytes.
 */
function binary(extra = {}) {
  const json = JSON.stringify({
    asset: {version: '2.0'},
    buffers: [{byteLength: 4}],
    bufferViews: [{buffer: 0, byteLength: 4}],
    meshes: [{}],
    ...extra
  })
  const end = 20 + Math.ceil(json.length / 4) * 4
  const bytes = globalThis.Buffer.alloc(end + 12, 32)
  const header = [0x4654_6c67, 2, bytes.length, end - 20, 0x4e4f_534a]
  for (const [index, value] of header.entries()) {
    bytes.writeUInt32LE(value, index * 4)
  }
  bytes.write(json, 20)
  bytes.writeUInt32LE(4, end)
  bytes.writeUInt32LE(0x004e_4942, end + 4)
  return bytes
}
await test('reject malformed, external and animated snapshots and arbitrary output settings', () => {
  checkGLB(binary())
  for (const bytes of [
    binary().subarray(1),
    binary({images: [{uri: 'file:///image.png'}]}),
    binary({animations: [{}]}),
    binary({bufferViews: [{buffer: 0, byteLength: 20}]})
  ]) {
    assert.throws(() => {
      checkGLB(bytes)
    })
  }
  for (const extra of [{size: 4096}, {path: 'out.png'}, {target: camera.position}, {target: [21, 0, 0]}]) {
    assert.throws(() => checkCamera({...camera, ...extra}))
  }
  assert.throws(() => photoRoutes({host: 'localhost', blender: 'relative'}))
})
await test('camera contract retains accepted XYZ coordinates and rejects malformed inputs', () => {
  const position = [-20, 20, 0],
    target = [-20, 20, 0.01]
  for (const size of [512, 1024]) {
    const view = checkCamera({size, position, target})
    assert.equal(view.position, position)
    assert.equal(view.target, target)
    assert.equal(view.size, size)
  }
  const sparse = [0, 1, 2]
  Reflect.deleteProperty(sparse, 1)
  /** @type {readonly unknown[]} */
  const invalid = [
    {...camera, position: sparse},
    null,
    undefined,
    [],
    '',
    {},
    {size: 512, position},
    {...camera, target: [0, 1, 2.001]},
    {...camera, position: [0, Number.NaN, 2]},
    {...camera, position: [0, Number.POSITIVE_INFINITY, 2]},
    {...camera, position: ['0', 1, 2]},
    {...camera, position: [0, 20.001, 2]},
    {...camera, position: [0, 1]},
    {...camera, target: [0, 1, 2, 3]},
    {...camera, path: 'out.png'}
  ]
  for (const input of invalid) {
    assert.throws(() => checkCamera(input), /Invalid camera/u)
  }
})
await test('local worker is optional, origin and key bound, serialized and cancellable', async t => {
  const server = createServer()
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address !== null && typeof address !== 'string')
  const host = `127.0.0.1:${address.port}`,
    origin = `http://${host}`,
    url = `${origin}/__photo/`
  let route = photoRoutes({host, blender: undefined})
  /** @typedef {Readonly<Pick<import('node:http').ServerResponse, 'end' | 'destroy'>>} Reply */
  /** @type {(request: Readonly<Pick<import('node:http').IncomingMessage, 'method' | 'url'>>, response: Reply) => void} */
  const handle = (request, response) => {
    route(request, response, () => {
      response.end()
    }).catch(() => {
      response.destroy()
    })
  }
  server.on('request', handle)

  /** @type {Record<string, string>} */
  const headers = {
    origin,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-dest': 'iframe',
    'content-type': 'model/gltf-binary',
    'x-view': JSON.stringify(camera)
  }
  /** @typedef {{readonly body?: Readonly<ArrayBuffer>, readonly signal?: Readonly<AbortSignal>, readonly path?: string}} RenderRequest */
  /** @type {(options?: RenderRequest) => Promise<number>} */
  const post = async ({body = binary().buffer, signal = null, path = 'render'} = {}) => {
    const response = await globalThis.fetch(url + path, {method: 'POST', headers, body, signal})
    return response.status
  }
  assert.equal(await post(), 404)

  const events = new EventTarget()
  const started = once(events, 'started')
  const stopped = once(events, 'stopped')
  /** @type {(blender: string, bytes: unknown, view: unknown, signal: Readonly<AbortSignal>) => Promise<Buffer<ArrayBuffer>>} */
  const worker = async (_blender, _bytes, _view, signal) => {
    events.dispatchEvent(new Event('started'))
    await once(signal, 'abort')
    events.dispatchEvent(new Event('stopped'))
    return globalThis.Buffer.alloc(0)
  }
  route = photoRoutes({host, blender: globalThis.process.execPath, worker})
  assert.equal(await post(), 403)
  const response = await globalThis.fetch(url, {headers})
  const html = await response.text()
  const key = /data-key="([0-9a-f]+)"/u.exec(html)?.[1]
  assert.ok(key !== undefined)
  headers['x-photo'] = key
  headers.origin = 'http://localhost'
  assert.equal(await post(), 403)
  headers.origin = origin
  assert.equal(await post({path: 'render?path=x'}), 404)
  headers['x-view'] = JSON.stringify({...camera, target: [21, 0, 0]})
  assert.equal(await post({signal: globalThis.AbortSignal.timeout(1000)}), 400)
  headers['x-view'] = JSON.stringify(camera)
  assert.equal(await post({body: binary({images: [{uri: 'x'}]}).buffer}), 400)
  assert.equal(await post({body: new ArrayBuffer(2)}), 413)

  const controller = new AbortController()
  const pending = post({signal: controller.signal})
  await started
  assert.equal(await post(), 409)
  controller.abort()
  await assert.rejects(pending, {name: 'AbortError'})
  await stopped
})

function previewFixture() {
  /** @type {string[]} */
  const calls = []
  const viewer = new EventTarget()
  viewer.addEventListener('photo-close', () => {
    calls.push('release')
  })
  const frame = {
    contentWindow: viewer,
    remove() {
      calls.push('frame')
    },
    style: {}
  }
  const host = Object.assign(new EventTarget(), {
    close() {
      this.open = false
    },
    isConnected: true,
    open: true,
    remove() {
      calls.push('dialog')
    },
    style: {}
  })
  const main = {
    append() {
      calls.push('append')
    },
    style: {}
  }
  const body = {}
  const doc = {
    activeElement: body,
    body,
    createElement(tag = '') {
      if (tag === 'dialog') {
        return host
      }
      if (tag === 'div') {
        return main
      }
      return Object.assign(new EventTarget(), frame)
    },
    querySelector(selector = '') {
      calls.push(selector)
    }
  }
  return {calls, doc, host}
}

function startPreview() {
  const session = new AbortController()
  const events = new EventTarget()
  const {calls, doc, host} = previewFixture()
  /** @type {Parameters<typeof showSnapshot>[2]['modal']} */
  const modal = (title, options) => {
    assert.equal(globalThis.document, doc)
    assert.equal(title, 'Photo Studio')
    assert.equal(options.cls, 'photo-studio')
    return {
      dialog: globalThis.document.createElement('dialog'),
      main: globalThis.document.createElement('div')
    }
  }

  Object.defineProperty(globalThis, 'window', {configurable: true, value: events})
  Object.defineProperty(globalThis, 'document', {configurable: true, value: doc})
  events.addEventListener(
    'pagehide',
    () => {
      session.abort()
    },
    {signal: session.signal}
  )
  const byteLength = 1
  const pending = showSnapshot(new ArrayBuffer(byteLength), session, {
    current: () => true,
    modal,
    valid: () => true
  })
  return {calls, events, host, pending, session}
}

/**
 * @param {'close'|'pagehide'} reason - First event ending the preview.
 * @returns {Promise<void>} Resolves after the isolated frame is gone.
 */
async function checkRelease(reason) {
  try {
    const {calls, events, host, pending, session} = startPreview()
    const target = {close: host, pagehide: events}[reason]
    target.dispatchEvent(new Event(reason))
    assert.equal(session.signal.aborted, true)
    events.dispatchEvent(new Event('pagehide'))
    await pending
    assert.deepEqual(calls, ['append', 'release', 'frame', 'dialog', 'button.export'])
  } finally {
    Reflect.deleteProperty(globalThis, 'window')
    Reflect.deleteProperty(globalThis, 'document')
  }
}

await test('pagehide releases the frame before modal removal', async () => {
  await checkRelease('pagehide')
})
await test('close releases the frame before modal removal', async () => {
  await checkRelease('close')
})

/** @param {boolean} failGeometry - Whether disposal of the shared geometry throws. */
function sceneCleanupFixture(failGeometry) {
  const root = new Group()
  const geometry = new BoxGeometry()
  const skeleton = new Skeleton()
  const texture = new Texture()
  const material = new MeshStandardMaterial({metalnessMap: texture, roughnessMap: texture})
  const secondMaterial = new MeshBasicMaterial({map: texture})
  const lastGeometry = new BoxGeometry()
  const lastMaterial = new MeshBasicMaterial()
  const borrowed = new Texture()
  const shared = new SkinnedMesh(geometry, [material, secondMaterial, material])
  const second = new SkinnedMesh(geometry, material)
  shared.skeleton = skeleton
  second.skeleton = skeleton
  root.add(shared, second, new Mesh(lastGeometry, lastMaterial))
  /** @type {string[]} */
  const calls = []
  const tracked = {
    geometry,
    skeleton,
    texture,
    material,
    secondMaterial,
    lastGeometry,
    lastMaterial,
    borrowed
  }
  for (const [name, resource] of Object.entries(tracked)) {
    resource.dispose = () => {
      calls.push(name)
      if (failGeometry && name === 'geometry') {
        throw new Error('Sensitive fixture detail')
      }
    }
  }
  return {root, calls}
}

const sceneReleases = [
  'geometry',
  'skeleton',
  'texture',
  'material',
  'secondMaterial',
  'lastGeometry',
  'lastMaterial'
]

await test('scene close releases every owned resource once, before renderer', () => {
  const {root, calls} = sceneCleanupFixture(false)
  const owner = lifetime()
  owner.own(() => calls.push('renderer'))
  owner.own(() => {
    releaseScene(root)
  })
  owner.close()
  owner.close()
  assert.deepEqual(calls, [...sceneReleases, 'renderer'])
})

await test('scene disposal continues after a shared geometry throws', context => {
  const {root, calls} = sceneCleanupFixture(true)
  /** @type {unknown[]} */
  const warnings = []
  context.mock.method(globalThis.console, 'warn', (/** @type {unknown} */ message) => warnings.push(message))
  const owner = lifetime()
  owner.own(() => calls.push('renderer'))
  owner.own(() => {
    releaseScene(root)
  })
  owner.close()
  owner.close()
  assert.deepEqual(calls, [...sceneReleases, 'renderer'])
  assert.deepEqual(warnings, ['Photo Studio scene cleanup failed.'])
})

await test('scene arriving after viewer closes releases late shared resources', async context => {
  const {root, calls} = sceneCleanupFixture(true)
  /** @type {unknown[]} */
  const warnings = []
  context.mock.method(globalThis.console, 'warn', (/** @type {unknown} */ message) => warnings.push(message))
  const owner = lifetime()
  owner.own(() => calls.push('renderer'))
  const pending = Promise.resolve().then(() =>
    owner.own(() => {
      releaseScene(root)
    })
  )
  owner.close()
  const accepted = await pending
  assert.equal(accepted, false)
  owner.close()
  assert.deepEqual(calls, ['renderer', ...sceneReleases])
  assert.deepEqual(warnings, ['Photo Studio scene cleanup failed.'])
})

await test('shared resources from the actual snapshot loader are released once', async () => {
  const gltf = {
    asset: {version: '2.0'},
    scene: 0,
    scenes: [{nodes: [0, 1]}],
    nodes: [{mesh: 0}, {mesh: 0}],
    buffers: [{byteLength: 36}],
    bufferViews: [{buffer: 0, byteLength: 36, target: 34962}],
    accessors: [{bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0]}],
    meshes: [{primitives: [{attributes: {POSITION: 0}}]}]
  }
  const source = new globalThis.TextEncoder().encode(JSON.stringify(gltf))
  const jsonSize = Math.ceil(source.length / 4) * 4
  const snapshot = new ArrayBuffer(28 + jsonSize + 36)
  const bytes = new Uint8Array(snapshot)
  const view = new DataView(snapshot)
  bytes.fill(32)
  for (const [offset, value] of [
    [0, 0x46546c67],
    [4, 2],
    [8, bytes.length],
    [12, jsonSize],
    [16, 0x4e4f534a],
    [20 + jsonSize, 36],
    [24 + jsonSize, 0x004e4942]
  ]) {
    assert.ok(offset !== undefined && value !== undefined)
    view.setUint32(offset, value, true)
  }
  bytes.set(source, 20)
  for (const [index, value] of [0, 0, 0, 1, 0, 0, 0, 1, 0].entries()) {
    view.setFloat32(28 + jsonSize + index * 4, value, true)
  }
  const {scene} = await new GLTFLoader().parseAsync(snapshot, '')
  /** @type {{geometry: unknown, material: unknown}[]} */
  const meshes = []
  scene.traverse((/** @type {unknown} */ node) => {
    if (typeof node === 'object' && node !== null && 'geometry' in node && 'material' in node) {
      meshes.push({geometry: node.geometry, material: node.material})
    }
  })
  assert.equal(meshes.length, 2)
  const [first, second] = meshes
  assert.ok(first && second)
  assert.equal(first.geometry, second.geometry)
  assert.equal(first.material, second.material)
  assert.ok(first.geometry instanceof BufferGeometry && first.material instanceof MeshStandardMaterial)
  /** @type {string[]} */
  const calls = []
  first.geometry.addEventListener('dispose', () => {
    calls.push('geometry')
  })
  first.material.addEventListener('dispose', () => {
    calls.push('material')
  })
  releaseScene(scene)
  assert.deepEqual(calls, ['geometry', 'material'])
})

await test('closing the preview releases live reflections that are on or still building', async t => {
  class Element extends EventTarget {
    hidden = true
    disabled = false
    checked = true
    textContent = ''
  }
  /** @type {Map<string, Element>} */
  const elements = new Map()
  /** @param {string} selector - Control. */
  const find = selector => {
    const element = elements.get(selector) ?? new Element()
    elements.set(selector, element)
    return element
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', {configurable: true, value: {querySelector: find}})
  t.after(() => {
    if (previous) {
      Object.defineProperty(globalThis, 'document', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'document')
    }
  })
  const root = new Group()
  root.add(new Mesh(new BoxGeometry()))
  let disposals = 0
  const history = {resetHistory: () => history}
  const effect = {
    ssr: history,
    hybrid: history,
    render: () => history,
    dispose: () => {
      disposals += 1
    }
  }
  const settle = async () => {
    await new Promise(resolve => {
      globalThis.setImmediate(resolve)
    })
  }
  /** @param {Readonly<Promise<unknown>>} built - When the effect is ready. */
  const open = async built => {
    const resources = lifetime(),
      live = reflectionSession(),
      state = {px: 512, revision: 0, building: false, disposed: false}
    bindLive({
      state: () => state,
      update: patch => {
        Object.assign(state, patch)
      },
      own: release => resources.own(release),
      change: () => {
        state.revision += 1
      },
      live,
      adapter: {
        buildEffect: async () => {
          await built
          return effect
        }
      },
      renderer: null,
      scene: null,
      root,
      tracer: {
        idle: async () => {
          await Promise.resolve()
        }
      },
      key: ''
    })
    find('#live').dispatchEvent(new Event('change'))
    await settle()
    return resources
  }
  const on = await open(Promise.resolve())
  on.close()
  assert.equal(disposals, 1)
  /** @type {((value: boolean) => void)[]} */
  const gates = []
  const building = await open(
    new Promise(resolve => {
      gates.push(resolve)
    })
  )
  building.close()
  for (const gate of gates) {
    gate(true)
  }
  await settle()
  assert.equal(disposals, 2)
})

await test('preview controls move the view, block a second still and drop a cancelled one', async t => {
  class Element extends EventTarget {
    hidden = false
    disabled = false
    checked = false
    textContent = ''
    value = '1024'
    matches() {
      return false
    }
    setPointerCapture() {
      this.textContent = 'captured'
    }
    click() {
      this.textContent = 'clicked'
    }
    toDataURL() {
      return this.value
    }
  }
  /** @type {Map<string, Element>} */
  const elements = new Map()
  /** @param {string} selector - Control. */
  const find = selector => {
    const element = elements.get(selector) ?? new Element()
    elements.set(selector, element)
    return element
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const value = {querySelector: find, createElement: find}
  Object.defineProperty(globalThis, 'document', {configurable: true, value})
  t.after(() => {
    if (previous) {
      Object.defineProperty(globalThis, 'document', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'document')
    }
  })
  /** @type {((value: boolean) => void)[]} */
  const gates = []
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    await new Promise(resolve => {
      gates.push(resolve)
    })
    return new globalThis.Response('', {headers: {'Content-Type': 'image/png'}})
  })
  const state = {
    yaw: 1,
    full: false,
    moving: false,
    dirty: false,
    px: 512,
    revision: 0,
    building: false,
    disposed: false
  }
  /** @type {number[]} */
  const sizes = []
  let released = 0
  bindControls({
    state: () => state,
    update: patch => {
      Object.assign(state, patch)
    },
    releaseImage: () => {
      released += 1
    },
    change: () => {
      state.revision += 1
    },
    refresh: () => {
      sizes.push(0)
    },
    live: reflectionSession(),
    tracer: {
      renderSample: () => {
        released += 100
      },
      resize: px => {
        sizes.push(px)
      }
    },
    camera: () => ({position: [0, 0, 1], target: [0, 0, 0]}),
    snapshot: new ArrayBuffer(1),
    key: 'synthetic'
  })
  /** @param {string} selector - Control. @param {string} type - Event. @param {object} [detail] - Pointer fields. */
  const send = (selector, type, detail) => {
    find(selector).dispatchEvent(Object.assign(new Event(type), detail))
  }
  assert.equal(find('#render').hidden, false)
  send('#body', 'click')
  assert.deepEqual([state.full, state.yaw], [true, 0.28])
  send('#size', 'change')
  assert.deepEqual([state.px, sizes], [1024, [0, 1024]])
  send('canvas', 'pointerdown', {pointerId: 1})
  send('canvas', 'pointermove', {movementX: 100})
  assert.ok(state.moving && Math.abs(state.yaw - 1.18) < 1e-9)
  send('canvas', 'lostpointercapture')
  send('#render', 'click')
  send('#render', 'click')
  send('canvas', 'pointerdown', {pointerId: 1})
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(state.moving, false)
  send('#cancel', 'click')
  for (const open of gates) {
    open(true)
  }
  await new Promise(resolve => {
    globalThis.setImmediate(resolve)
  })
  assert.ok(!('result' in state))
  assert.deepEqual([released, state.dirty], [1, true])
  assert.equal(find('#controls').hidden, false)
  send('#save', 'click')
  assert.equal(released, 101)
})

/** @type {(calls: Readonly<{push: (name: string) => unknown}>) => (name: string) => () => void} */
const recorder = calls => name => () => {
  calls.push(name)
}

await test('the portrait look swaps lamps and lens, stands in for the tracer and restores', t => {
  // Node has no document, so removing the stub restores the global.
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {createElementNS: () => ({style: {}})}
  })
  t.after(() => Reflect.deleteProperty(globalThis, 'document'))
  const renderer = new WebGPURenderer()
  /** @type {number[]} */
  const sizes = []
  t.mock.method(renderer, 'setSize', (/** @type {number} */ side) => {
    sizes.push(side)
  })
  const freed = t.mock.method(PassNode.prototype, 'dispose')
  // The occlusion also holds GPU memory.
  const occlusion = t.mock.method(GTAONode.prototype, 'dispose')
  let drawn = 0
  t.mock.method(RenderPipeline.prototype, 'render', () => {
    drawn += 1
  })
  /** @type {string[]} */
  const calls = []
  const record = recorder(calls)
  const scene = new Scene(),
    camera = new PerspectiveCamera(31),
    target = new Vector3(0, 1, 0)
  addClassicLamps(scene)
  scene.background = new Color(0)
  const classic = [...scene.children]
  const studio = {present: record('present'), renderSample: record('sample'), resize: record('resize')}
  const look = new PortraitLook(renderer, scene, camera, studio)
  const tracer = look.tracer(() => 512)
  const strands = new MeshPhysicalMaterial({anisotropy: 1}),
    hair = new Mesh(new BoxGeometry(), strands)
  const lashes = new Mesh(new BoxGeometry(), new MeshStandardMaterial({transparent: true}))
  const surface = new MeshStandardMaterial({name: 'Character surface'}),
    body = new Mesh(new BoxGeometry(), surface)
  const lashed = new MeshStandardMaterial({name: 'Lashes', color: 0x808080, transparent: true}),
    fringe = new Mesh(new BoxGeometry(), lashed)
  const colour = lashed.color.clone()
  scene.add(hair, lashes, body, fringe)
  classic.push(hair, lashes, body, fringe)
  const flags = () => [renderer.shadowMap.enabled, hair.castShadow, hair.receiveShadow, lashes.castShadow]
  const untouched = flags()
  const rebuilt = t.mock.method(lashes.material, 'dispose')
  const stand = () => {
    camera.position.set(0, 1, 2)
    look.lens(target)
    return camera.position.z
  }
  assert.deepEqual([stand(), look.rest(true, 512), drawn], [2, true, 0])
  look.present(false, record('move'))
  tracer.renderSample()
  tracer.resize(1024)
  assert.deepEqual(calls.splice(0), ['present', 'sample', 'resize'])
  look.on()
  look.on()
  assert.equal(scene.children.length, 9)
  const dark = fringe.material
  assert.ok(dark instanceof MeshPhysicalMaterial && dark.transparent && dark.name === 'Lashes')
  assert.deepEqual([dark.specularIntensity, dark.color.r], [0.04, colour.r * 0.4])
  const released = t.mock.method(dark, 'dispose')
  assert.ok(body.material !== surface)
  assert.deepEqual(flags(), [true, true, true, false])
  const lamp = scene.children.find(
    (/** @type {Readonly<{castShadow: boolean, type: string}>} */ child) =>
      child.castShadow && child.type === 'DirectionalLight'
  )
  assert.ok(lamp instanceof DirectionalLight)
  const dropped = t.mock.method(lamp.shadow, 'dispose')
  const calm = hair.material
  assert.ok(calm !== strands && calm.anisotropy === 0 && calm.specularIntensity === 0)
  assert.equal(new Set([...classic, ...scene.children]).size, 12)
  const back = stand()
  assert.ok(camera.fov === 20 && back > 3.1 && back < 3.2)
  // The key keeps its direction from the lit target, and its shadow map covers what is framed.
  assert.deepEqual(lamp.target.position.toArray(), target.toArray())
  assert.ok(Math.abs(lamp.position.distanceTo(target) - Math.hypot(2.45, 3.2, 3.25)) < 1e-9)
  const reach = lamp.shadow.camera.right
  assert.ok(reach > 0.6 && reach < 0.7)
  // The penumbra stays 4 mm however tight the framing.
  assert.ok(Math.abs((lamp.shadow.radius * reach * 2) / lamp.shadow.mapSize.x - 0.004) < 1e-9)
  // The rear lamps cast too, from their own directions, so neither shines through the head.
  const casters = /** @type {DirectionalLight[]} */ ([])
  for (const child of scene.children) {
    if (child instanceof DirectionalLight && child.castShadow) {
      casters.push(child)
    }
  }
  const rear = casters.slice(1)
  assert.equal(rear.length, 2)
  for (const light of rear) {
    assert.ok(light.position.z < target.z && light.target.position.equals(target))
  }
  // Maps are redrawn on request only: not for an orbit, again for another target or framing.
  const pending = () => {
    const flags = []
    for (const {shadow} of casters) {
      flags.push(!shadow.autoUpdate && shadow.needsUpdate)
      shadow.needsUpdate = false
    }
    return flags
  }
  assert.deepEqual(pending(), [true, true, true])
  camera.position
    .sub(target)
    .applyAxisAngle(new Vector3(0, 1, 0), 0.4)
    .add(target)
  const orbit = camera.position
    .clone()
    .sub(target)
    .multiplyScalar(Math.tan((10 * Math.PI) / 180))
  camera.position.copy(target).add(orbit.divideScalar(Math.tan((15.5 * Math.PI) / 180)))
  look.lens(target)
  assert.deepEqual(pending(), [false, false, false])
  target.y += 0.1
  stand()
  assert.deepEqual(pending(), [true, true, true])
  // A close view keeps the rear maps wide enough to hold the head.
  camera.position.set(0, 1.1, 0.1)
  look.lens(target)
  assert.deepEqual(pending(), [true, true, true])
  // So does the key, or long hair's shadow area ends in a straight edge across the brow.
  assert.equal(lamp.shadow.camera.right, 0.2)
  const freedRear = []
  for (const {shadow} of rear) {
    assert.equal(shadow.camera.right, 0.2)
    freedRear.push(t.mock.method(shadow, 'dispose'))
  }
  target.y -= 0.1
  look.present(false, record('move'))
  look.draw(1024)
  assert.deepEqual([calls, sizes, drawn], [[], [1024], 1])
  look.off()
  look.off()
  assert.ok(fringe.material === lashed && lashed.color.equals(colour))
  assert.equal(released.mock.callCount(), 1)
  assert.ok(hair.material === strands && strands.anisotropy === 1 && body.material === surface)
  assert.deepEqual(flags(), untouched)
  const counts = [freed, occlusion, dropped, rebuilt].map(
    (/** @type {Readonly<{mock: Readonly<{callCount: () => number}>}>} */ spy) => spy.mock.callCount()
  )
  assert.deepEqual(counts, [2, 1, 1, 1])
  for (const spy of freedRear) {
    assert.equal(spy.mock.callCount(), 1)
  }
  // Occlusion at half size, to save frame time.
  const occluder = occlusion.mock.calls[0]?.this
  assert.ok(occluder instanceof GTAONode)
  assert.equal(occluder.resolutionScale, 0.5)
  // A draw that throws inside a shadow or occlusion pass must not leave Three's pass state behind.
  const drawState = () => [
    scene.background,
    scene.backgroundNode,
    scene.overrideMaterial,
    scene.matrixWorldAutoUpdate,
    renderer.getRenderObjectFunction(),
    renderer.getClearColor(new Color()).getHex(),
    renderer.getClearAlpha(),
    renderer.contextNode,
    renderer.outputColorSpace
  ]
  const clean = drawState()
  t.mock.method(RenderPipeline.prototype, 'render', () => {
    renderer.outputColorSpace = 'srgb-linear'
    scene.background = null
    scene.backgroundNode = null
    scene.overrideMaterial = new MeshBasicMaterial()
    scene.matrixWorldAutoUpdate = false
    renderer.setRenderObjectFunction(record('shadow'))
    renderer.setClearColor(0xffffff, 0.5)
    renderer.contextNode = context()
    throw new Error('No shader')
  })
  look.on()
  assert.throws(() => {
    look.draw(512)
  })
  assert.deepEqual(drawState(), clean)
  look.off()
  assert.equal(body.material, surface)
  assert.deepEqual(new Set(scene.children), new Set(classic))
  assert.deepEqual([stand(), camera.fov, look.active], [2, 31, false])
  assert.throws(() => new PortraitLook(null, scene, camera, studio), TypeError)
})

await test('only eyeballs with lids around them change material, and get the original back', t => {
  const globe = new SphereGeometry(0.01309, 32, 16),
    position = globe.getAttribute('position'),
    uv = globe.getAttribute('uv')
  for (let at = 0; at < uv.count; at += 1) {
    uv.setXY(at, position.getX(at) / 0.02618 + 0.5, position.getY(at) / 0.02618 + 0.5)
  }
  const original = new MeshStandardMaterial({name: 'Cornea and iris'}),
    eye = new Mesh(globe, original),
    skin = new MeshStandardMaterial({name: 'Character surface'}),
    lids = [0.012, -0.012].map(
      height => new Mesh(new PlaneGeometry(0.04, 0.016).translate(0, height, 0.014), skin)
    ),
    scene = new Scene().add(eye)
  dressEyes(scene)()
  assert.equal(eye.material, original)
  scene.add(...lids)
  const freed = t.mock.method(MeshBasicNodeMaterial.prototype, 'dispose')
  const restore = dressEyes(scene)
  assert.ok(eye.material !== original && lids[0]?.material === skin)
  assert.ok(Object.hasOwn(Reflect.getPrototypeOf(eye.material) ?? {}, 'setupAmbientOcclusion'))
  const middle = lidMargins(lids, eyeFrame(eye))?.margins[16]
  assert.ok(middle && Math.abs(middle.x - 4) < 0.01 && Math.abs(middle.y + 4) < 0.01)
  restore()
  assert.deepEqual([eye.material === original, freed.mock.callCount()], [true, 1])
  const broken = Object.defineProperty(original.clone(), 'map', {
    get: () => assert.fail('broken eye')
  })
  scene.add(new Mesh(globe, broken))
  assert.throws(() => dressEyes(scene), /broken eye/u)
  assert.equal(eye.material, original)
})

await test('the portrait box applies and removes the look, and unticks itself when it fails', t => {
  const box = Object.assign(new EventTarget(), {checked: false}),
    note = {textContent: ''}
  const advanced = new EventTarget(),
    live = new EventTarget()
  const controls = new Map(
    Object.entries({'#portrait': box, '#job': note, '#advancedRT': advanced, '#live': live})
  )
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {querySelector: (/** @type {string} */ id) => controls.get(id)}
  })
  t.after(() => Reflect.deleteProperty(globalThis, 'document'))
  /** @type {string[]} */
  const calls = []
  const record = recorder(calls)
  t.mock.method(globalThis.console, 'warn', record('warn'))
  const owner = lifetime()
  const look = {on: record('on'), show: record('show'), off: record('off')}
  bindPortrait(look, {
    resources: owner,
    refresh: record('refresh'),
    tracer: {resize: record('restore')},
    px: () => 512,
    change: record('change')
  })
  const tick = (/** @type {boolean} */ checked) => {
    box.checked = checked
    box.dispatchEvent(new Event('change'))
  }
  tick(true)
  assert.deepEqual(calls.splice(0), ['on', 'change', 'show', 'refresh'])
  tick(false)
  assert.deepEqual(calls.splice(0), ['off', 'restore', 'refresh', 'change'])
  for (const [target, type] of /** @type {const} */ ([
    [advanced, 'click'],
    [live, 'change']
  ])) {
    tick(true)
    calls.length = 0
    target.dispatchEvent(new Event(type))
    target.dispatchEvent(new Event(type))
    assert.deepEqual([box.checked, calls.splice(0)], [false, ['off', 'restore', 'refresh', 'change']])
  }
  t.mock.method(look, 'show', () => {
    throw new Error('No shader')
  })
  tick(true)
  assert.deepEqual(calls.splice(0), ['on', 'change', 'warn', 'off', 'restore', 'refresh', 'change'])
  assert.deepEqual([box.checked, note.textContent], [false, 'Portrait look unavailable.'])
  owner.close()
  assert.deepEqual(calls, ['off'])
})

await test('only the standard skin material changes, all or nothing, and comes back freed', t => {
  const bumps = new Texture()
  const original = new MeshStandardMaterial({
    name: 'Character surface',
    map: new Texture(),
    normalMap: bumps,
    aoMap: bumps
  })
  const cloth = new MeshStandardMaterial({name: 'jersey'}),
    coated = new MeshPhysicalMaterial({name: 'Character surface'}),
    flat = new MeshBasicMaterial({name: 'Character surface'})
  const wear = (/** @type {Readonly<{name: string}>} */ material) =>
    Object.assign(new Mesh(new BoxGeometry()), {material})
  const meshes = [wear(original), wear(original), wear(cloth), wear(coated), wear(flat)]
  const scene = new Scene().add(...meshes)
  const worn = () => meshes.map((/** @type {Readonly<{material: unknown}>} */ mesh) => mesh.material)
  const before = worn()
  const freed = t.mock.method(MeshPhysicalNodeMaterial.prototype, 'dispose')
  const restore = dressSkin(scene)
  const [first, second, ...rest] = worn()
  assert.ok(first instanceof MeshPhysicalNodeMaterial && first === second)
  assert.deepEqual(
    [first.name, first.map, first.normalMap, first.aoMap, first.ior],
    [original.name, original.map, bumps, bumps, 1.4]
  )
  assert.ok(first.normalNode && first.outputNode)
  assert.deepEqual(rest, before.slice(2))
  restore()
  assert.deepEqual(worn(), before)
  assert.equal(freed.mock.callCount(), 1)
  // A material that fails to build leaves every mesh as it was.
  const broken = Object.defineProperty(original.clone(), 'map', {
    get: () => assert.fail('broken skin')
  })
  scene.add(new Mesh(new BoxGeometry(), broken))
  assert.throws(() => dressSkin(scene), /broken skin/u)
  assert.deepEqual(worn(), before)
})

// A 16 by 16 colour map: skin, with a redder patch in the middle when it has lips.
function colourMap(/** @type {boolean} */ lips) {
  const data = new Uint8Array(16 * 16 * 4)
  for (let at = 0; at < 16 * 16; at += 1) {
    const inside = Math.abs((at % 16) - 7.5) < 4 && Math.abs(Math.floor(at / 16) - 7.5) < 3
    data.set(lips && inside ? [170, 80, 85, 255] : [200, 150, 130, 255], at * 4)
  }
  const map = new DataTexture(data, 16, 16)
  map.colorSpace = SRGBColorSpace
  return map
}

// Eyeballs 64 mm apart, lids leaving 8 mm open, skin around the mouth and two ears 3 mm thick.
function face(lips = true) {
  const globe = new SphereGeometry(0.01309)
  const at = globe.getAttribute('position')
  const uv = globe.getAttribute('uv')
  for (let index = 0; index < uv.count; index += 1) {
    uv.setXY(index, at.getX(index) / 0.02618 + 0.5, at.getY(index) / 0.02618 + 0.5)
  }
  const eyes = [-0.032, 0.032].map(x => {
    const eye = new Mesh(globe, new MeshStandardMaterial({name: 'Cornea and iris'}))
    eye.position.set(x, 1.6, 0)
    return eye
  })
  const material = new MeshStandardMaterial({name: 'Character surface', map: colourMap(lips)})
  const lids = [-0.032, 0.032].flatMap(x =>
    [0.012, -0.012].map(
      y => new Mesh(new PlaneGeometry(0.03, 0.016, 30, 32).translate(x, 1.6 + y, 0.014), material)
    )
  )
  const mouth = new PlaneGeometry(0.08, 0.05, 40, 25).translate(0, 1.6 - 1.15 * 0.064, 0.012)
  const lower = new Mesh(mouth, material)
  const ears = [-1, 1].flatMap(side =>
    [0, 0.003].map(depth => {
      const flap = new PlaneGeometry(0.02, 0.03, 10, 12)
        .rotateY((side * (depth ? 1 : -1) * Math.PI) / 2)
        .translate(side * (0.07 + depth), 1.6, -0.07)
      return new Mesh(flap, material)
    })
  )
  const scene = new Scene().add(...eyes, ...lids, lower, ...ears)
  scene.updateMatrixWorld()
  return {scene, eyes, lids, lower, ears, skin: [...lids, lower, ...ears]}
}

// The largest of one channel's weights over the skin meshes in those places: the four lids (upper
// then lower, each eye), the mouth, then the four ear faces.
function most(
  /** @type {readonly ArrayLike<number>[]} */ weights,
  /** @type {readonly number[]} */ places,
  /** @type {number} */ channel
) {
  const values = places.flatMap(place => Array.from(weights[place] ?? []))
  return Math.max(0, ...values.filter((_, index) => index % 4 === channel))
}

await test('lips, lid lines and ears are found where they are, and nowhere else', () => {
  const {eyes, skin} = face()
  const areas = skinAreas(skin, eyes)
  assert.ok(areas.lips && areas.lips.skin - areas.lips.lip > 0.1)
  const [upper, under, mouth, sides] = [[0, 2], [1, 3], [4], [5, 6, 7, 8]]
  const {weights} = areas
  const found = [most(weights, mouth, 0), most(weights, upper, 1), most(weights, sides, 2)]
  const elsewhere = [most(weights, sides, 0), most(weights, under, 1), most(weights, mouth, 2)]
  assert.ok(Math.min(...found) > 0.9)
  assert.deepEqual(elsewhere, [0, 0, 0])
  // The lower lids' margins are marked, and nothing on the mouth or ears.
  assert.ok(most(weights, under, 3) > 0.9)
  assert.deepEqual([most(weights, mouth, 3), most(weights, sides, 3)], [0, 0])
  // The band is narrow: gone 2 mm from the margin, which lies 4 mm under the eyes' centres here.
  /** @type {number[]} */
  const marked = []
  for (const [slot, mesh] of skin.entries()) {
    const at = mesh.geometry.getAttribute('position')
    for (let index = 0; index < at.count; index += 1) {
      if ((weights[slot]?.[index * 4 + 3] ?? 0) > 0) {
        marked.push(at.getY(index) - 1.6)
      }
    }
  }
  assert.ok(Math.max(...marked) - Math.min(...marked) < 0.0041)
})

await test('an area that is not clearly there is left alone', () => {
  const plain = face(false)
  const areas = skinAreas(plain.skin, plain.eyes)
  assert.equal(areas.lips, undefined)
  assert.equal(most(areas.weights, [4], 0), 0)
  const {eyes, skin, lower} = face()
  assert.equal(skinAreas(skin, eyes.slice(1)).weights.length, 0)
  assert.equal(skinAreas([], eyes).weights.length, 0)
  // Thick ears let no light through, and without lids there is no lid line.
  const bare = skinAreas([lower, skin[5], skin[7]], eyes)
  assert.ok(bare.lips)
  assert.deepEqual([most(bare.weights, [0, 1, 2], 1), most(bare.weights, [0, 1, 2], 2)], [0, 0])
})

await test('the areas go onto the skin with its material and come off again, or not at all', t => {
  const {scene, eyes, skin, lower} = face()
  const original = lower.material
  const marked = () =>
    Array.from(skin.keys()).filter(at => skin[at]?.geometry.hasAttribute('portraitArea') === true)
  const freed = t.mock.method(BufferGeometry.prototype, 'dispose')
  const restore = dressSkin(scene)
  const material = lower.material
  assert.ok(material instanceof MeshPhysicalNodeMaterial)
  assert.ok(material.colorNode && material.roughnessNode && material.specularIntensityNode)
  assert.equal(marked().length, skin.length)
  restore()
  assert.equal(lower.material, original)
  assert.deepEqual([marked().length, freed.mock.callCount()], [0, skin.length])
  // Without eyes nothing is found, and the plain skin material goes on with no weights.
  scene.remove(...eyes)
  const plain = dressSkin(scene)
  const bare = lower.material
  assert.ok(bare instanceof MeshPhysicalNodeMaterial)
  assert.deepEqual([bare.colorNode, bare.roughnessNode, marked().length], [null, null, 0])
  plain()
})

// Two stations of one ribbon, by default 0.2 mm across with the texture u and v of the editor's export.
function ribbon(width = 0.0002, swapped = false) {
  const geometry = new BufferGeometry()
  const position = [0, 0, 0, width, 0, 0, 0, 0.01, 0, width, 0.01, 0]
  let uv = [0, 0, 1, 0, 0, 1, 1, 1]
  if (swapped) {
    uv = [0, 0, 0, 1, 1, 0, 1, 1]
  }
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3))
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2))
  return geometry
}

/** @param {string} name */
function hairs(name, width = 0.0002, swapped = false, transparent = true) {
  return new Mesh(ribbon(width, swapped), new MeshStandardMaterial({name, transparent, opacity: 0.8}))
}

/**
 * A named part of a shader node.
 * @param {unknown} node
 * @param {string} name
 * @returns {unknown}
 */
function part(node, name) {
  if (typeof node !== 'object' || node === null) {
    throw new TypeError('Expected a shader node')
  }
  return Reflect.get(node, name)
}

await test('brow and lash ribbons are widened and restored exactly', t => {
  const brows = hairs('Eyebrows')
  const lashes = new Mesh(ribbon(), new MeshPhysicalMaterial({name: 'Lashes', transparent: true}))
  lashes.material.specularIntensity = 0.04
  const originals = [brows.material, lashes.material]
  const freed = t.mock.method(brows.geometry, 'dispose')
  const restore = widenStrands(new Scene().add(brows, lashes))
  const wide = /** @type {unknown} */ (brows.material)
  const lashed = /** @type {unknown} */ (lashes.material)
  assert.ok(wide instanceof MeshStandardNodeMaterial && lashed instanceof MeshPhysicalNodeMaterial)
  assert.deepEqual([wide.opacity, wide.transparent, lashed.specularIntensity], [0.8, true, 0.04])
  assert.ok(wide.vertexNode && wide.opacityNode)
  // The thinning is clamped, or a partly covered pixel can extrapolate it into a black dot.
  const factor = part(wide.opacityNode, 'bNode')
  assert.equal(part(factor, 'method'), 'clamp')
  assert.equal(part(part(factor, 'aNode'), 'isVaryingNode'), true)
  // Each edge is offset from the centre line by half the width, away from the other.
  const offsets = brows.geometry.getAttribute('strandHalf')
  assert.ok(Math.abs(offsets.getX(0) + 0.0001) < 1e-9 && offsets.getX(1) === -offsets.getX(0))
  const released = t.mock.method(wide, 'dispose')
  restore()
  assert.deepEqual([brows.material, lashes.material], originals)
  assert.equal(brows.geometry.hasAttribute('strandHalf'), false)
  assert.deepEqual([freed.mock.callCount(), released.mock.callCount()], [1, 1])
})

await test('other materials and geometry that is not a paired ribbon are left alone', () => {
  const odd = hairs('Eyebrows')
  odd.geometry.setAttribute('position', new BufferAttribute(new Float32Array(9), 3))
  const bare = hairs('Eyebrows')
  bare.geometry.deleteAttribute('uv')
  const meshes = [
    hairs('Hair'),
    hairs('Lashes', 0.0002, false, false),
    hairs('Lashes', 0.01),
    hairs('Eyebrows', 0.0002, true),
    odd,
    bare
  ]
  const worn = () => Array.from(meshes.keys(), at => meshes[at]?.material)
  const materials = worn()
  widenStrands(new Scene().add(...meshes))
  assert.deepEqual(worn(), materials)
  assert.equal(
    Array.from(meshes.keys()).some(at => meshes[at]?.geometry.hasAttribute('strandHalf') === true),
    false
  )
})

/** Hair cards as the editor exports them, `size` metres wide, high and deep. */
function hairCards(/** @type {Readonly<[number, number, number]>} */ size) {
  const geometry = new BoxGeometry(...size)
  const count = geometry.getAttribute('position').count
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(4 * count), 4))
  const material = new MeshPhysicalMaterial({
    name: 'Fitted cards',
    map: new Texture(),
    anisotropy: 1,
    transparent: true,
    vertexColors: true
  })
  return {mesh: new Mesh(geometry, material), material}
}

/** The two eyeballs, the standard head's distance apart. */
function eyePair() {
  return [-0.032, 0.032].map(x => {
    const eye = new Mesh(new SphereGeometry(0.0131), new MeshStandardMaterial({name: 'Cornea and iris'}))
    eye.position.x = x
    return eye
  })
}

await test('a short cut stays short at any head pose and size, and the Bob never counts as one', () => {
  // The boxes of the editor's crew cut, its longest short cut, and its Bob, its shortest other one.
  const crew = hairCards([0.191, 0.222, 0.211]),
    bob = hairCards([0.27, 0.26, 0.277])
  const head = new Group().add(crew.mesh, bob.mesh, ...eyePair())
  const scene = new Scene().add(head)
  for (const [pitch, size] of [
    [0, 1],
    [25, 1],
    [-60, 1],
    [90, 1],
    [25, 0.5],
    [0, 2.5]
  ]) {
    head.rotation.set(((pitch ?? 0) * Math.PI) / 180, 0.4, 0.3)
    head.scale.setScalar(size ?? 1)
    scene.updateMatrixWorld()
    const worn = fittedHair(crew.mesh)
    assert.ok(worn, `crew at ${pitch} degrees and size ${size}`)
    worn.dispose()
    assert.equal(fittedHair(bob.mesh), undefined, `Bob at ${pitch} degrees and size ${size}`)
  }
  assert.equal(fittedHair(new Scene().add(hairCards([0.19, 0.2, 0.2]).mesh).children[0]), undefined)
})

await test('only short hair cards get the hair material and cast, and all of it comes off again', t => {
  const short = hairCards([0.2, 0.2, 0.2]),
    long = hairCards([0.3, 0.4, 0.3])
  const scene = new Scene().add(short.mesh, long.mesh, ...eyePair())
  const full = fittedHair(short.mesh)
  assert.ok(full instanceof MeshPhysicalNodeMaterial && full.transparent && !full.vertexColors)
  assert.equal(full.specularIntensity, 0)
  full.dispose()
  assert.equal(fittedHair(long.mesh), undefined)
  assert.equal(fittedHair(new Mesh(short.mesh.geometry, new MeshPhysicalMaterial())), undefined)
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {createElementNS: () => ({style: {}})}
  })
  t.after(() => Reflect.deleteProperty(globalThis, 'document'))
  addClassicLamps(scene)
  const record = recorder(/** @type {string[]} */ ([]))
  const look = new PortraitLook(new WebGPURenderer(), scene, new PerspectiveCamera(31), {
    present: record('present'),
    renderSample: record('sample'),
    resize: record('resize')
  })
  look.on()
  const worn = short.mesh.material
  assert.ok(worn !== short.material && long.mesh.material !== long.material)
  assert.deepEqual([short.mesh.castShadow, long.mesh.castShadow], [true, false])
  assert.ok(!Array.isArray(worn))
  const freed = t.mock.method(worn, 'dispose')
  look.off()
  assert.ok(short.mesh.material === short.material && long.mesh.material === long.material)
  assert.deepEqual([short.mesh.castShadow, short.material.anisotropy, freed.mock.callCount()], [false, 1, 1])
})

/** @returns {Readonly<{mesh: Mesh, material: MeshPhysicalMaterial, scene: Scene, look: PortraitLook}>} */
function longScene(/** @type {Readonly<{after: (undo: () => unknown) => void}>} */ t) {
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {createElementNS: () => ({style: {}})}
  })
  t.after(() => Reflect.deleteProperty(globalThis, 'document'))
  const {mesh, material} = hairCards([0.3, 0.4, 0.3])
  const scene = new Scene().add(mesh, ...eyePair())
  addClassicLamps(scene)
  const record = recorder(/** @type {string[]} */ ([]))
  const look = new PortraitLook(new WebGPURenderer(), scene, new PerspectiveCamera(31), {
    present: record('present'),
    renderSample: record('sample'),
    resize: record('resize')
  })
  return {mesh, material, scene, look}
}

await test('long hair is drawn in three steps and comes off exactly', t => {
  const {mesh, material, look} = longScene(t)
  const attributes = Object.keys(mesh.geometry.attributes)
  for (const tangents of [false, true]) {
    if (tangents) {
      mesh.geometry.computeTangents()
      attributes.push('tangent')
    }
    look.on()
    const steps = [...mesh.children, mesh]
    const worn = []
    for (const step of steps) {
      assert.ok(step instanceof Mesh && step.geometry === mesh.geometry)
      assert.ok(
        step.material instanceof MeshBasicNodeMaterial || step.material instanceof MeshPhysicalNodeMaterial
      )
      // Transparent keeps all three out of the occlusion pass.
      assert.ok(step.material.transparent)
      worn.push(step.material)
    }
    // Depth only, then solid, then the soft rest; only the depth step casts.
    const flags = []
    for (const {renderOrder, castShadow, receiveShadow} of steps) {
      flags.push([renderOrder, castShadow, receiveShadow])
    }
    assert.deepEqual(flags, [
      [-1, true, false],
      [-0.5, false, false],
      [0, false, false]
    ])
    // Lit steps take no shadow and are shaded from the head's middle, or thin cards flicker.
    for (const one of worn.slice(1)) {
      assert.ok(one instanceof MeshPhysicalNodeMaterial && one.normalNode)
    }
    assert.deepEqual([worn[0]?.colorWrite, worn[0]?.depthWrite, worn[1]?.depthWrite], [false, true, false])
    // Just behind, so the lit step over the same cards passes.
    assert.deepEqual([worn[0]?.polygonOffsetFactor, worn[0]?.polygonOffsetUnits], [0, 4])
    const freed = []
    for (const one of worn) {
      freed.push(t.mock.method(one, 'dispose'))
    }
    look.off()
    assert.ok(mesh.material === material && mesh.children.length === 0)
    assert.deepEqual([mesh.castShadow, mesh.receiveShadow, mesh.renderOrder], [false, false, 0])
    assert.deepEqual(Object.keys(mesh.geometry.attributes), attributes)
    for (const spy of freed) {
      assert.equal(spy.mock.callCount(), 1)
    }
  }
})

await test('a failure after the long hair is dressed leaves nothing on', t => {
  const {mesh, material, scene, look} = longScene(t)
  const broken = new Mesh(new BoxGeometry(), new MeshPhysicalMaterial({anisotropy: 1}))
  scene.add(broken)
  t.mock.method(broken.material, 'clone', () => {
    throw new Error('no memory')
  })
  assert.throws(() => {
    look.on()
  }, /no memory/u)
  look.off()
  assert.ok(mesh.material === material && mesh.children.length === 0 && !look.active)
})
