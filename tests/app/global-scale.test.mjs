import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {gzipSync} from 'node:zlib'
import {zipSync} from 'fflate'
import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {measurementRows} from '../../src/app/measurement-report.js'
import {assistantRecovery} from '../../src/app/assistant-recovery.js'
import {createGarment} from '../../src/clothing/wardrobe.js'

// A single triangle, joint and accessory. No character package or texture bake.
const tables={'posing/solver-data.js':{drivers:[],twists:[],count:0,packed:gzipSync(Buffer.alloc(0)).toString('base64')}}
const hooks=registerHooks({load(url,ctx,next){
  if(url.endsWith('/epic/tables.js'))return {format:'module',shortCircuit:true,source:'export default '+JSON.stringify(tables)}
  return next(url,ctx)
}})
const {glb,obj}=await import('../../src/studio/rig-export.js')
const {normalizeProject,projectFiles,readProject}=await import('../../src/app/storage.js')
const {restoreTab}=await import('../../src/app/reset.js')
hooks.deregister()
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,a+' != '+b)

test('global size survives a project round trip and resets to the unscaled original',async()=>{
  const base=normalizeProject({engine:'epic',preset:'neutral'})
  for(const [input,expected] of [[2,2],[.01,.1],[20,10],['bad',1]]){
    const files=await projectFiles({...base,globalScale:input})
    const state=await readProject(zipSync(files))
    assert.equal(state.globalScale,expected)
    restoreTab(state,base,'Body','Params')
    assert.equal(state.globalScale,base.globalScale)
  }
})

function stage(){
  const geometry=new T.BufferGeometry()
  geometry.setAttribute('position',new T.Float32BufferAttribute([0,0,0,.42,0,0,0,1.68,0],3))
  geometry.setAttribute('uv',new T.Float32BufferAttribute([0,0,1,0,0,1],2))
  geometry.setIndex([0,1,2])
  geometry.computeVertexNormals()
  const group=new T.Group(),mesh=new T.Mesh(geometry),pin=new T.Mesh(geometry.clone())
  pin.name='Pin'
  pin.position.set(.1,.2,.3)
  group.add(mesh,pin)
  const body={indices:geometry.index.array,baseIndex:Uint32Array.of(0,1,2),uv:geometry.attributes.uv.array,
    jointNames:['head'],parents:[-1],skinIndices:new Uint16Array(12),
    skinWeights:Float32Array.of(1,0,0,0,1,0,0,0,1,0,0,0)}
  const figure={group,mesh,geometry,body,surface:{library:{ready:async()=>{}}},exportNormals:()=>geometry.attributes.normal}
  return {figure,look:{},model:{joints:[0,1,0],rotations:[0,0,0,1]}}
}

// A rigid panel spans two body surfaces with different skin weights. Its
// declared joint, not those neighboring triangles, must own every vertex.
/** @typedef {{readonly weights: 'mixed' | 'head' | 'neck', readonly rejoined: boolean, readonly anchor: string}} PropCase */
/** @param {PropCase} options */
async function propStage({weights, rejoined, anchor}) {
  const positions = new Float32Array([
    -0.01, -0.005, -0.02, 0.05, -0.005, -0.02, 0.05, 0.005, -0.02, -0.01, 0.005, -0.02, -0.01, 0.03, -0.02,
    0.05, 0.03, -0.02, 0.05, 0.04, -0.02, -0.01, 0.04, -0.02
  ])
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(16), 2))
  geometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7])
  geometry.computeVertexNormals()
  const group = new T.Group(),
    mesh = new T.Mesh(geometry)
  const skinIndices = new Uint16Array(32),
    skinWeights = new Float32Array(32)
  for (let vertex = 0; vertex < 8; vertex += 1) {
    skinIndices[vertex * 4] = Number(weights === 'head' || (weights === 'mixed' && vertex >= 4))
    skinWeights[vertex * 4] = 1
  }
  const body = {
    anchor: positions,
    indices: Uint32Array.from(geometry.getIndex()?.array ?? []),
    baseIndex: Uint32Array.of(0, 1, 2, 3, 4, 5, 6, 7),
    uv: new Float32Array(16),
    jointNames: ['neck_01', 'head'],
    parents: [-1, 0],
    skinIndices,
    skinWeights
  }
  const model = {joints: [0, -0.05, 0, 0, 0, 0], rotations: [0, 0, 0, 1, 0, 0, 0, 1], stature: 169}
  const a = [0, 0, 0],
    b = [31.25, 0, 0],
    c = [31.25, 31.25, 0],
    d = [0, 31.25, 0]
  const parts = rejoined
    ? [
        {region: 'plateA', positions: [...a, ...b, ...c], indices: [0, 1, 2]},
        {region: 'plateB', positions: [...a, ...c, ...d], indices: [0, 1, 2]}
      ]
    : [{region: 'plate', positions: [...a, ...b, ...c, ...d], indices: [0, 1, 2, 0, 2, 3]}]
  const item = {
    id: 'panel',
    type: 'projectProp',
    name: 'Panel',
    visible: true,
    geometry: {version: 1, anchor, parts},
    regions: {whole: {fit: {scale: 112, turn: 15}}}
  }
  const {cutPanels} = await import('../../src/clothing/stretch-fit.js')
  const cut = cutPanels(body, model, item)
  const panelGeometry = new T.BufferGeometry()
  panelGeometry.setAttribute('position', new T.BufferAttribute(cut.positions, 3))
  panelGeometry.setAttribute('uv', new T.BufferAttribute(cut.uv, 2))
  panelGeometry.setIndex(new T.BufferAttribute(cut.indices, 1))
  panelGeometry.computeVertexNormals()
  const materials = cut.groups.map(
    (/** @type {Readonly<{name: string, start: number, count: number}>} */ part, index) => {
      panelGeometry.addGroup(part.start, part.count, index)
      return new T.MeshStandardMaterial({name: part.name, color: '#668899', roughness: 0.37, metalness: 0.6})
    }
  )
  const panel = new T.Mesh(panelGeometry, materials),
    owner = new T.Group()
  panel.name = 'Panel'
  owner.userData.ultrahumanGarment = {id: item.id, type: item.type, name: item.name}
  owner.add(panel)
  // Existing fitted supports and rigid jewelry exercise the untouched dispatch paths.
  const fittedGeometry = panelGeometry.clone()
  const fitted = Object.assign(new T.Mesh(fittedGeometry), {
    fitSamples: Array.from({length: fittedGeometry.getAttribute('position').count}, (_, vertex) => ({
      ids: [vertex < 2 ? 0 : 4, 1, 2],
      coeff: [1, 0, 0]
    }))
  })
  fitted.userData.ultrahumanGarment = {id: 'fitted', type: 'projectGarment', name: 'Fitted'}
  const jewel = new T.Mesh(panelGeometry.clone())
  jewel.userData.ultrahumanGarment = {id: 'jewel', type: 'ring', name: 'Jewel'}
  jewel.userData.jewelryJoint = 'head'
  group.add(mesh, owner, fitted, jewel)
  const figure = {
    group,
    mesh,
    geometry,
    body,
    surface: {
      library: {
        ready: async () => {
          await Promise.resolve()
        }
      }
    },
    exportNormals: () => geometry.getAttribute('normal')
  }
  return {
    source: {figure, look: {}, model},
    state: {wardrobe: {items: [item]}},
    panelGeometry,
    fittedGeometry,
    item
  }
}

/** @param {unknown} object */
function meshParts(object) {
  assert.ok(object instanceof T.Object3D)
  /** @type {unknown[]} */
  const meshes = []
  object.traverse((/** @type {unknown} */ child) => {
    if (child instanceof T.Mesh) {
      meshes.push(child)
    }
  })
  return meshes
}

/** @param {unknown} panel */
function worldPoints(panel) {
  return meshParts(panel).flatMap((/** @type {unknown} */ part) => {
    assert.ok(part instanceof T.Mesh)
    /** @type {unknown} */
    const geometry = part.geometry
    assert.ok(geometry instanceof T.BufferGeometry)
    /** @type {unknown} */
    const position = geometry.getAttribute('position')
    assert.ok(position instanceof T.BufferAttribute)
    const indices = geometry.getIndex()
    return Array.from({length: indices?.count ?? position.count}, (_, index) =>
      part.localToWorld(part.getVertexPosition(indices?.getX(index) ?? index, new T.Vector3()))
    )
  })
}

/** @param {unknown} mesh @param {number} joint */
function verifyWeights(mesh, joint) {
  assert.ok(mesh instanceof T.SkinnedMesh)
  /** @type {unknown} */
  const geometry = mesh.geometry
  assert.ok(geometry instanceof T.BufferGeometry)
  /** @type {unknown} */
  const ids = geometry.getAttribute('skinIndex')
  /** @type {unknown} */
  const weights = geometry.getAttribute('skinWeight')
  assert.ok(ids instanceof T.BufferAttribute && weights instanceof T.BufferAttribute)
  for (let vertex = 0; vertex < ids.count; vertex += 1) {
    assert.equal(ids.getX(vertex), joint)
    assert.equal(weights.getX(vertex), 1)
    assert.equal(weights.getY(vertex) + weights.getZ(vertex) + weights.getW(vertex), 0)
  }
}

/** @param {PropCase} options */
async function checkRigidProp(options) {
  const {source, state, panelGeometry, fittedGeometry} = await propStage(options)
  const originalPositions = [...panelGeometry.getAttribute('position').array]
  const originalFitted = [...fittedGeometry.getAttribute('position').array]
  const bytes = await glb(source, 'Test', 512, null, {state, textures: false})
  const {scene} = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  scene.updateMatrixWorld(true)
  const joint = scene.getObjectByName(options.anchor)
  const panel = scene.getObjectByName('Panel')
  const fitted = scene.getObjectByName('Fitted')
  const jewel = scene.getObjectByName('Jewel')
  assert.ok(
    joint instanceof T.Bone &&
      panel instanceof T.Object3D &&
      fitted instanceof T.SkinnedMesh &&
      jewel instanceof T.Mesh
  )
  const primitives = meshParts(panel)
  assert.equal(primitives.length, options.rejoined ? 2 : 1)
  for (const primitive of primitives) {
    assert.ok(primitive instanceof T.Mesh)
    verifyWeights(primitive, options.anchor === 'head' ? 1 : 0)
    /** @type {unknown} */
    const material = primitive.material
    assert.ok(material instanceof T.MeshStandardMaterial)
    assert.ok(Math.abs(material.roughness - 0.37) < 1e-6)
    assert.ok(Math.abs(material.metalness - 0.6) < 1e-6)
    assert.equal(material.color.getHexString(), '668899')
    assert.equal(material.map, null)
  }
  assert.equal(jewel.parent?.name, 'head')
  const initial = worldPoints(panel)
  // Match the drawn vertices to the authored cut (including its turn and scale).
  const authored = panelGeometry.getAttribute('position')
  for (let vertex = 0; vertex < authored.count; vertex += 1) {
    const point = new T.Vector3().fromBufferAttribute(authored, vertex)
    assert.ok(initial.some((/** @type {Readonly<T.Vector3>} */ actual) => actual.distanceTo(point) < 0.00001))
  }
  const local = initial.map((/** @type {Readonly<T.Vector3>} */ point) => joint.worldToLocal(point.clone()))
  const jointStart = joint.position.clone()
  const jointRotation = joint.quaternion.clone()
  // Test world position, not just pairwise distances: a rigid panel on the wrong joint can stay square.
  for (const rotate of [false, true]) {
    joint.position.copy(jointStart)
    joint.quaternion.copy(jointRotation)
    if (rotate) {
      joint.rotateZ(Math.PI / 6)
    } else {
      joint.position.x += 0.02
    }
    scene.updateMatrixWorld(true)
    const moved = worldPoints(panel)
    let maxError = 0
    for (const [index, point] of moved.entries()) {
      const bind = local.at(index)
      assert.ok(bind !== undefined)
      maxError = Math.max(maxError, point.distanceTo(joint.localToWorld(bind.clone())))
      for (const [otherIndex, other] of moved.entries()) {
        const before = initial.at(index),
          beforeOther = initial.at(otherIndex)
        assert.ok(before !== undefined && beforeOther !== undefined)
        assert.ok(Math.abs(point.distanceTo(other) - before.distanceTo(beforeOther)) < 0.00001)
      }
    }
    assert.ok(maxError < 0.00001, `Rigid attachment error ${String(maxError * 1000)} mm`)
  }
  /** @type {unknown} */
  const fittedExport = fitted.geometry
  assert.ok(fittedExport instanceof T.BufferGeometry)
  /** @type {unknown} */
  const ids = fittedExport.getAttribute('skinIndex')
  assert.ok(ids instanceof T.BufferAttribute)
  assert.equal(ids.getX(0), options.weights === 'head' ? 1 : 0)
  assert.equal(ids.getX(2), options.weights === 'neck' ? 0 : 1)
  assert.deepEqual([...panelGeometry.getAttribute('position').array], originalPositions)
  assert.deepEqual([...fittedGeometry.getAttribute('position').array], originalFitted)
  assert.equal(panelGeometry.hasAttribute('skinWeight'), false)
  assert.equal(fittedGeometry.hasAttribute('skinWeight'), false)
}

const unsupportedSurface = /surface attachment/iu,
  attachedProp = async () => {
    const {source, item, panelGeometry} = await propStage({weights: 'mixed', rejoined: true, anchor: 'head'})
    // Export must refuse even an orphan or a future link it cannot decode.
    const child = {...item, surfaceAttachment: {version: 1, owner: 'fitted'}},
      state = {name: 'Test', look: {}, wardrobe: {items: [child]}}
    return {source, child, item, panelGeometry, state}
  }

async function verifySurfaceExport() {
  const {source, child, state, panelGeometry} = await attachedProp()
  const before = globalThis.structuredClone(state)
  const points = [...panelGeometry.getAttribute('position').array]
  await assert.rejects(async () => {
    await glb(source, 'Test', 512, null, {state, textures: false})
  }, unsupportedSurface)
  await assert.rejects(async () => {
    await obj(source, 'Test', state)
  }, unsupportedSurface)
  const {bindRigidExport} = await import('../../src/clothing/rigid-export.ts')
  assert.throws(() => bindRigidExport(panelGeometry, {type: child.type}, child, source.figure.body), unsupportedSurface)
  assert.throws(() => bindRigidExport(panelGeometry, child, {}, source.figure.body), unsupportedSurface)
  assert.deepEqual(state, before)
  assert.deepEqual([...panelGeometry.getAttribute('position').array], points)
  assert.equal(panelGeometry.hasAttribute('skinIndex'), false)
  assert.equal(panelGeometry.hasAttribute('skinWeight'), false)
  child.visible = false
  await assert.rejects(async () => {
    await glb(source, 'Test', 512, {state}, {state: {}})
  }, unsupportedSurface)
}

async function verifyExportAction() {
  const {exportAsset, packAssembly} = await import('../../src/app/export.js')
  const {source, state} = await attachedProp()
  const save = () => assert.fail('Unexpected file delivery.'),
    unexpected = () => {
      throw new Error('Reached the stage or snapshot.')
    },
    ctx = {s: state, stage: source, snapshot: unexpected, motion: {still: unexpected}}
  await Promise.all(
    ['glb', 'obj', 'assembly', 'animation', 'game'].map(async kind => {
      await assert.rejects(async () => {
        await exportAsset(ctx, kind, save, {names: 'original', textures: false})
      }, unsupportedSurface)
    })
  )
  await assert.rejects(async () => {
    await packAssembly(ctx)
  }, unsupportedSurface)
  // Measurements carry no attachment or mesh and must remain available.
  const measures = {
    body: {controls: [{id: 0, label: 'Height', metric: true}]},
    model: {values: [168]},
    s: {...state, targets: {0: 170}},
    bounds: {}
  }
  /** @param {unknown} text @param {unknown} name @param {unknown} type @param {unknown} terms */
  const readReport = async (text, name, type, terms) => {
    assert.equal(name, 'Test.csv')
    assert.equal(type, 'text/csv')
    assert.deepEqual(terms, {covered: false, kind: null})
    assert.ok(typeof text === 'string')
    const report = await new globalThis.Blob([text]).text()
    return report.includes('Height')
  }
  assert.equal(await exportAsset(measures, 'csv', readReport, {names: 'original'}), true)
}

async function verifyChangingObj() {
  const {source, item, child} = await attachedProp()
  /** @type {{wardrobe: {items: (typeof child | typeof item)[]}}} */
  const state = {wardrobe: {items: [child]}}
  const pending = obj(source, 'Test', state)
  state.wardrobe = {items: [item]}
  await assert.rejects(pending, unsupportedSurface)
  assert.match(await obj(source, 'Test', state), /Panel/u)
  const figure = {
    ...source.figure,
    /** @template Result @param {() => Result} collect */
    withSourcePortrait(collect) {
      const prepared = collect()
      state.wardrobe = {items: [{...child, visible: false}]}
      return prepared
    }
  }
  await assert.rejects(async () => {
    await obj({...source, figure}, 'Test', state)
  }, unsupportedSurface)
  assert.equal(state.wardrobe.items[0]?.visible, false)
}

async function verifyLateAttachment() {
  const {exportAsset, packAssembly} = await import('../../src/app/export.js')
  const {source, state, item} = await attachedProp(),
    open = {...state, wardrobe: {items: [item]}},
    options = {names: 'original', textures: false}
  let sent = 0
  /** @param {unknown} bytes */
  const readFile = async bytes => {
    assert.ok(bytes instanceof Uint8Array)
    const {scene} = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
    assert.ok(scene.getObjectByName('Panel') instanceof T.Object3D)
    sent += 1
    return true
  }
  const ctx = {
    stage: source,
    resolution: 512,
    s: open,
    notify: () => {
      // A second export encounters a new link after geometry preparation, before delivery.
      if (sent === 1) {
        open.wardrobe = state.wardrobe
      }
    }
  }
  assert.equal(await exportAsset(ctx, 'glb', readFile, options), true)
  await assert.rejects(async () => {
    await exportAsset(ctx, 'glb', readFile, options)
  }, unsupportedSurface)
  assert.equal(sent, 1)
  assert.equal(open.wardrobe, state.wardrobe)
  open.wardrobe = {items: [item]}
  await assert.rejects(async () => {
    await packAssembly({...ctx, snapshot: () => state})
  }, unsupportedSurface)
  const started = glb(source, 'Test', 512, null, {state: open, textures: false})
  open.wardrobe = state.wardrobe
  await assert.rejects(started, unsupportedSurface)
  open.wardrobe = {items: [item]}
  const onGarments = () => {
    open.wardrobe = state.wardrobe
  }
  const duringSerialization = {state: open, textures: false, onGarments}
  await assert.rejects(async () => {
    await glb(source, 'Test', 512, null, duringSerialization)
  }, unsupportedSurface)
  assert.equal(open.wardrobe, state.wardrobe)
}

async function verifyRigidProp() {
  await checkRigidProp({weights: 'mixed', rejoined: false, anchor: 'head'})
  await checkRigidProp({weights: 'mixed', rejoined: true, anchor: 'head'})
  await checkRigidProp({weights: 'head', rejoined: false, anchor: 'head'})
  await checkRigidProp({weights: 'neck', rejoined: false, anchor: 'head'})
  await checkRigidProp({weights: 'head', rejoined: true, anchor: 'neck_01'})
  const {source, state, item} = await propStage({weights: 'mixed', rejoined: false, anchor: 'head'})
  item.geometry.anchor = 'hand_l'
  await assert.rejects(async () => {
    const result = await glb(source, 'Test', 512, null, {state, textures: false})
    return result
  }, /Missing declared joint for rigid project prop/u)
}

test('global size scales the exported skin, joint and accessory together, once per export',async t=>{
  const reader=globalThis.FileReader
  globalThis.FileReader=class {async readAsArrayBuffer(blob){this.result=await blob.arrayBuffer();this.onloadend()}}
  t.after(()=>{if(reader)globalThis.FileReader=reader;else delete globalThis.FileReader})
  const source=stage()
  for(const [state,scale] of [[{},1],[{globalScale:2},2],[{globalScale:.1},.1],[{globalScale:10},10],[{},1]]){
    const bytes=await glb(source,'Test',512,null,{state,textures:false})
    const {scene}=await new GLTFLoader().parseAsync(bytes.buffer,'')
    scene.updateMatrixWorld(true)
    const body=scene.getObjectByName('Fitted_body')
    const size=new T.Box3().setFromObject(body,true).getSize(new T.Vector3())
    close(size.x,.42*scale)
    close(size.y,1.68*scale)
    close(body.skeleton.bones[0].getWorldPosition(new T.Vector3()).y,scale)
    const pin=scene.getObjectByName('Pin')
    close(pin.localToWorld(new T.Vector3().fromBufferAttribute(pin.geometry.attributes.position,0)).y,.2*scale)
    const vertices=(await obj(source,'Test',state)).split('\n').filter(l=>l.startsWith('v ')).map(l=>l.split(' ').slice(1).map(Number))
    close(vertices[1][0],.42*scale)
    close(vertices[2][1],1.68*scale)
    close(vertices[3][1],.2*scale)
    close(source.figure.geometry.attributes.position.getY(2),1.68)
    assert.equal(source.figure.group.scale.y,1)
  }
  await t.test('rigged GLB keeps a rigid project prop on its declared joint',verifyRigidProp)
  await t.test('GLB and OBJ refuse a surface attachment without changing source geometry', verifySurfaceExport)
  await t.test('mesh export actions refuse surface attachments before preparing a file', verifyExportAction)
  await t.test('a new attachment stops a pending export before delivery', verifyLateAttachment)
  await t.test('OBJ guards both entry and portrait preparation', verifyChangingObj)
})

test('the fitted height and its target stay independent of global size',()=>{
  const body={controls:[{id:0,label:'Height',metric:true}]},model={values:[168]}
  const ctx={body,model,s:{targets:{0:170}},bounds:{}}
  const original=measurementRows(ctx)
  assert.equal(original.length,1)
  ctx.s.globalScale=2
  const [height,scaled]=measurementRows(ctx)
  assert.deepEqual(height,original[0])
  assert.equal(scaled.value,336)
  assert.equal(scaled.unit,'cm')
  assert.equal(scaled.readOnly,true)
})

// Recovery stores raw editor snapshots. The project reader must accept what it wrote.
test('an attached decoration survives a reload through browser recovery', async () => {
  /** @type {unknown[]} */
  const rows = [],
    /** @type {{oncomplete: null | (() => void), objectStore: () => object}} */
    transaction = {
      oncomplete: null,
      objectStore: () => ({
        index: () => ({openKeyCursor: () => ({})}),
        put: (/** @type {unknown} */ row) => {
          rows.push(globalThis.structuredClone(row))
          return {}
        }
      })
    },
    /** @type {{onsuccess: null | (() => void), result: object}} */
    request = {
      onsuccess: null,
      result: {
        transaction: () => {
          globalThis.queueMicrotask(() => transaction.oncomplete?.())
          return transaction
        }
      }
    },
    history = {state: {}, replaceState: () => true},
    indexedDB = {
      open: () => {
        globalThis.queueMicrotask(() => request.onsuccess?.())
        return request
      }
    }
  Object.assign(globalThis, {history, indexedDB, location: {pathname: '/'}, IDBKeyRange: {upperBound: () => 0}})
  const panel = {region: 'panel', positions: [0, 0, 0, 30, 0, 0, 0, 30, 0], indices: [0, 1, 2]},
    surfaceAttachment = {
      version: 1,
      owner: 'parent',
      source: {parent: '0'.repeat(64), child: '0'.repeat(64)},
      region: 'panel',
      part: 0,
      triangle: 0,
      sites: [0, 1, 2],
      restOffset: {translation: [0, 0, 0], rotation: [0, 0, 0, 1]}
    },
    parent = createGarment('projectGarment', {id: 'parent', geometry: {version: 1, parts: [panel]}}),
    child = createGarment('projectProp', {id: 'child', geometry: {version: 1, anchor: 'head', parts: [panel]}}),
    wardrobe = {version: 1, selected: 'child', items: [parent, {...child, surfaceAttachment}]},
    state = {...normalizeProject({engine: 'epic', preset: 'neutral'}), wardrobe},
    editor = {origin: {state}, s: state, assistant: {linked: true, control: true}, snapshot: () => state},
    recovery = assistantRecovery(
      editor,
      () => ({}),
      () => true
    )
  recovery.changed()
  assert.equal(await recovery.flush(), true)
  const [row] = rows
  assert.ok(typeof row === 'object' && row !== null && 'state' in row && 'base' in row)
  for (const saved of [row.state, row.base]) {
    assert.match(JSON.stringify(normalizeProject(saved)), /"surfaceAttachment":\{"version":1,"owner":"parent"/u)
  }
  assert.equal(state.wardrobe, wardrobe)
}).catch(assert.ifError)
