import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {
  BoxGeometry,
  BufferGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Skeleton,
  SkinnedMesh,
  Texture
} from 'three/webgpu'
import {framing} from './framing.js'
import {lifetime} from './lifetime.js'
import {releaseScene} from './scene-resources.js'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {photoStudio,showSnapshot} from '../src/app/photo-studio.js'
import {photoRoutes} from './server.mjs'
import {checkCamera,checkGLB} from './contract.js'

test('switching projects during lazy import or editing in place never starts export',async t=>{
  const events=new EventTarget()
  globalThis.window=events
  t.after(()=>{delete globalThis.window})
  const state={name:'first'},origin={}
  const ctx={s:state,origin,snapshot:()=>ctx.s,task:()=>assert.fail('stale request')}
  for(const change of [()=>{ctx.s={...state}},()=>{ctx.s=state;ctx.origin={}},()=>{ctx.origin=origin;state.name='edit'}]){
    const fingerprint=JSON.stringify(state)
    const pending=Promise.resolve().then(()=>photoStudio(ctx,state,origin,fingerprint))
    change()
    await pending
  }
})
for(const stage of ['renderer.init','parseAsync','setScene']){
  test('close before '+stage+' resolves releases late resources exactly once',async()=>{
    const owner=lifetime(),calls=[]
    owner.own(()=>calls.push('early'))
    const pending=Promise.resolve().then(()=>owner.own(()=>calls.push(stage)))
    owner.close()
    assert.equal(await pending,false)
    owner.close()
    assert.deepEqual(calls,['early',stage])
  })
}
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
const view={position:[0,1,2],target:[0,1,0],size:512}
function binary(extra={}){
  const json=JSON.stringify({asset:{version:'2.0'},buffers:[{byteLength:4}],bufferViews:[{buffer:0,byteLength:4}],meshes:[{}],...extra})
  const end=20+Math.ceil(json.length/4)*4
  const b=Buffer.alloc(end+12,32)
  ;[0x46546c67,2,b.length,end-20,0x4e4f534a].forEach((n,i)=>b.writeUInt32LE(n,i*4))
  b.write(json,20)
  b.writeUInt32LE(4,end)
  b.writeUInt32LE(0x004e4942,end+4)
  return b
}
test('reject malformed, external and animated snapshots and arbitrary output settings',()=>{
  checkGLB(binary())
  for(const b of [binary().subarray(1),binary({images:[{uri:'file:///image.png'}]}),binary({animations:[{}]}),
    binary({bufferViews:[{buffer:0,byteLength:20}]})])assert.throws(()=>checkGLB(b))
  for(const extra of [{size:4096},{path:'out.png'},{target:view.position},{target:[21,0,0]}])
    assert.throws(()=>checkCamera({...view,...extra}))
  assert.throws(()=>photoRoutes({host:'localhost',blender:'relative'}))
})
test('local worker is optional, origin and key bound, serialized and cancellable',async t=>{
  let route
  const server=createServer((req,res)=>route(req,res,()=>res.end()))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  const host='127.0.0.1:'+server.address().port,origin='http://'+host,url=origin+'/__photo/'
  const headers={origin,'sec-fetch-site':'same-origin','sec-fetch-dest':'iframe','content-type':'model/gltf-binary','x-view':JSON.stringify(view)}
  const post=(body=binary(),signal,path='render')=>fetch(url+path,{method:'POST',headers,body,signal})
  route=photoRoutes({host})
  assert.equal((await post()).status,404)
  const started=Promise.withResolvers(),stopped=Promise.withResolvers()
  route=photoRoutes({host,blender:process.execPath,worker:async(b,data,v,signal)=>{
    started.resolve()
    await once(signal,'abort')
    stopped.resolve()
  }})
  assert.equal((await post()).status,403)
  const html=await (await fetch(url,{headers})).text()
  headers['x-photo']=html.match(/data-key="([0-9a-f]+)"/)[1]
  headers.origin='http://localhost'
  assert.equal((await post()).status,403)
  headers.origin=origin
  assert.equal((await post(binary(),undefined,'render?path=x')).status,404)
  assert.equal((await post(binary({images:[{uri:'x'}]}))).status,400)
  assert.equal((await post(Buffer.alloc(2))).status,413)
  const controller=new AbortController()
  const pending=post(binary(),controller.signal)
  await started.promise
  assert.equal((await post()).status,409)
  controller.abort()
  await assert.rejects(pending,{name:'AbortError'})
  await stopped.promise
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
