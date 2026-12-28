import {fitsLiveBudget, reflectionSession, liveControlState} from './reflection-session.js'
import {StudioTracer} from './advanced.ts'
import {lifetime} from './lifetime.js'
import {framing} from './framing.js'
const resources = lifetime()
import * as T from 'three/webgpu'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {checkGLB, lamps} from './contract.js'

const $ = id => document.getElementById(id)
const status = document.querySelector('output'),
  dialog = document.querySelector('dialog')
const canvasHost = document.querySelector('section'),
  key = document.body.dataset.key
const next = () => new Promise(resolve => requestAnimationFrame(resolve))
let renderer,
  tracer,
  root,
  request,
  result,
  disposed = false,
  revision = 0

function releaseImage() {
  if (result) {
    URL.revokeObjectURL(result)
  }
  result = null
  dialog.querySelector('img').removeAttribute('src')
  dialog.querySelector('a').removeAttribute('href')
}
function dispose() {
  if (disposed) {
    return
  }
  disposed = true
  revision++
  request?.abort()
  releaseImage()
  resources.close()
}
function releaseScene(root) {
  root.traverse(o => {
    o.geometry?.dispose()
    o.skeleton?.dispose()
    for (const m of [o.material].flat().filter(Boolean)) {
      for (const field of Object.values(m)) {
        if (field?.isTexture) {
          field.dispose()
        }
      }
      m.dispose()
    }
  })
}
function fail(message) {
  if (disposed) {
    return
  }
  status.textContent = message
  $('controls').hidden = true
  dispose()
}
addEventListener('pagehide', dispose, {once: true})
addEventListener('photo-close', dispose, {once: true})

async function start(snapshot) {
  checkGLB(new Uint8Array(snapshot))
  if (!navigator.gpu) {
    throw Error('No WebGPU')
  }
  let module = null
  if (__PHOTO_LIVE__) {
    try {
      module = await import('./live/adapter.js')
      if (disposed) {
        return
      }
      renderer = await module.createReflectionsRenderer({antialias: false})
    } catch {
      module = null
    }
  }
  if (disposed) {
    renderer?.dispose()
    return
  }
  renderer ??= new T.WebGPURenderer({powerPreference: 'high-performance'})
  try {
    await renderer.init()
  } catch (error) {
    renderer.dispose()
    throw error
  }
  if (!resources.own(() => renderer.dispose())) {
    return
  }
  if (!renderer.backend.isWebGPUBackend) {
    throw Error('No WebGPU backend')
  }
  const device = renderer.backend.device
  device.lost.then(() => fail('WebGPU disconnected. Return to the editor and reopen Photo Studio.'))
  device.addEventListener('uncapturederror', () => fail('WebGPU failed. Use Viewport image in the editor.'))
  $('device').textContent = 'WebGPU · ' + (device.adapterInfo?.vendor || 'local device')
  const loader = new GLTFLoader()
  root = (await loader.parseAsync(snapshot, '')).scene
  if (!resources.own(() => releaseScene(root))) {
    return
  }
  const {size, center, head} = framing(root)
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(31, 1, 0.01, 20)
  scene.add(root)
  scene.background = new T.Color(0)
  for (const [rgb, power, position] of lamps) {
    const light = new T.DirectionalLight(rgb, power)
    light.position.fromArray(position)
    scene.add(light)
  }
  const canvas = renderer.domElement
  canvasHost.append(canvas)
  let full = false,
    yaw = 0.28,
    moving = false,
    dirty = true,
    px = 512
  const live = reflectionSession(),
    toggle = $('live')
  const target = () => (full ? center : head)
  const studio = new StudioTracer(renderer, () => ({moving, px, revision}), {camera, center, scene, size})
  function change() {
    revision++
    dirty = true
    status.textContent = 'Refining…'
    $('save').disabled = true
    const radius = full ? Math.max(size.x, size.y, size.z) * 2.14 : Math.max(0.48 * size.y, 0.65)
    camera.position.set(Math.sin(yaw) * radius, 0, Math.cos(yaw) * radius).add(target())
    camera.lookAt(target())
    camera.updateMatrixWorld()
    studio.present(live.active, () => {
      live.move()
      studio.showLiveStatus()
    })
  }
  tracer = studio.attach(change)
  change()
  Object.assign(tracer, {
    maxBounces: 4,
    maxSamples: 48,
    renderDelay: 0,
    fadeDuration: 0,
    adaptiveFrameBudget: false,
    dynamicLowRes: false,
    frameBudget: 262144
  })
  try {
    await tracer.setScene(scene, camera)
  } catch (error) {
    tracer.dispose()
    throw error
  }
  if (!resources.own(() => tracer.dispose())) {
    return
  }
  $('controls').hidden = false
  $('render').hidden = !key
  resources.own(() => live.close())
  let building = false
  const guide = $('guide'),
    standardGuide = guide.textContent
  let allowed = !!module && fitsLiveBudget(root)
  controls()
  function controls() {
    const state = liveControlState(allowed, px, building)
    $('liveOption').hidden = state.hidden
    $('liveHint').hidden = !state.hint
    toggle.disabled = state.disabled
    guide.textContent = live.active
      ? 'Turn off live reflections for progressive preview, PNG save' +
        (key ? ' or a Cycles OptiX still.' : '.')
      : standardGuide
    for (const id of ['face', 'body']) {
      $(id).disabled = building
    }
    $('size').disabled = $('render').disabled = building || live.active
  }
  function fallback() {
    live.stop()
    allowed = false
    toggle.checked = false
    $('job').textContent = 'Live reflections unavailable. Progressive preview retained.'
    controls()
    change()
  }
  toggle.onchange = async () => {
    if (disposed || building || request || !allowed || px !== 512) {
      return
    }
    revision++
    dirty = false
    $('save').disabled = true
    if (toggle.checked) {
      building = true
      controls()
      status.textContent = 'Preparing reflections…'
      try {
        await device.queue.onSubmittedWorkDone()
        if (!(await live.start(() => module.buildEffect(renderer, scene)))) {
          return
        }
      } catch {
        if (!disposed) {
          fallback()
        }
        return
      } finally {
        building = false
        if (!disposed) {
          controls()
        }
      }
    } else {
      live.stop()
      controls()
    }
    if (!disposed) {
      change()
    }
  }
  canvas.onpointerdown = e => {
    if (request || building) {
      return
    }
    canvas.setPointerCapture(e.pointerId)
    moving = true
    change()
  }
  canvas.onpointermove = e => {
    if (moving) {
      yaw += e.movementX * 0.009
      change()
    }
  }
  canvas.onlostpointercapture = () => {
    moving = false
    change()
  }
  $('face').onclick = () => {
    full = false
    yaw = 0.28
    live.reset()
    change()
  }
  $('body').onclick = () => {
    full = true
    yaw = 0.28
    live.reset()
    change()
  }
  $('size').onchange = () => {
    px = +$('size').value
    controls()
    renderer.setSize(px, px)
    change()
  }
  $('save').onclick = () => {
    tracer.renderSample()
    const link = document.createElement('a')
    link.download = 'preview.png'
    link.href = canvas.toDataURL()
    link.click()
  }
  $('back').onclick = () => dialog.close()
  dialog.onclose = releaseImage
  $('cancel').onclick = () => request?.abort()
  $('render').onclick = async () => {
    if (request || moving || disposed || building || live.active) {
      return
    }
    const stamp = ++revision
    request = new AbortController()
    const {signal} = request
    $('controls').hidden = true
    $('cancel').hidden = false
    $('job').textContent = 'Rendering in local Blender…'
    try {
      const view = {size: px, position: camera.position.toArray(), target: target().toArray()}
      const response = await fetch('/__photo/render', {
        method: 'POST',
        signal,
        redirect: 'error',
        body: snapshot,
        headers: {'Content-Type': 'model/gltf-binary', 'X-Photo': key, 'X-View': JSON.stringify(view)}
      })
      if (!response.ok || response.headers.get('Content-Type') !== 'image/png') {
        throw Error('Render unavailable')
      }
      const blob = await response.blob()
      if (stamp !== revision || signal.aborted) {
        return
      }
      result = URL.createObjectURL(blob)
      const img = dialog.querySelector('img')
      img.src = dialog.querySelector('a').href = result
      await img.decode()
      if (stamp === revision && !signal.aborted) {
        dialog.showModal()
      }
      $('job').textContent = ''
    } catch {
      $('job').textContent = signal.aborted
        ? 'Render cancelled.'
        : 'Still unavailable. Check local Blender and OptiX. Preview remains available.'
    } finally {
      if (!dialog.open) {
        releaseImage()
      }
      request = null
      $('cancel').hidden = true
      $('controls').hidden = disposed
      dirty = true
    }
  }
  while (!disposed) {
    await tracer.frame(next)
    if (disposed || building || request || dialog.open) {
      continue
    }
    if (live.active) {
      try {
        if (live.frame(camera)) {
          await device.queue.onSubmittedWorkDone()
          if (live.active && !live.remaining && !moving) {
            status.textContent = 'Live reflections · settled'
          }
        }
      } catch {
        if (!disposed) {
          fallback()
        }
      }
      continue
    }
    if (moving || !dirty) {
      continue
    }
    dirty = false
    const stamp = revision,
      start = performance.now()
    tracer.updateCamera()
    tracer.reset()
    for (let i = 0; stamp === revision; i++) {
      tracer.renderSample()
      if (i % 5 === 0) {
        await device.queue.onSubmittedWorkDone()
        if (stamp !== revision) {
          break
        }
        const samples = await tracer.getSampleCountsAsync()
        if (stamp !== revision) {
          break
        }
        status.textContent = samples.avg.toFixed(1) + ' / 48 samples'
        if (samples.finished >= 1) {
          tracer.renderSample()
          $('save').disabled = false
          status.textContent = 'Ready · ' + px + ' px · 48 samples'
          break
        }
        if (performance.now() - start > 180000) {
          throw Error('Preview timeout')
        }
      }
      await next()
    }
  }
}

function receive(e) {
  if (disposed) {
    return
  }
  if (
    e.origin !== location.origin ||
    e.source !== parent ||
    e.data?.kind !== 'active' ||
    !(e.data.snapshot instanceof ArrayBuffer)
  ) {
    return
  }
  removeEventListener('message', receive)
  start(e.data.snapshot).catch(() =>
    fail('Unable to preview this model with WebGPU. Return to the editor and use Viewport image.')
  )
}
addEventListener('message', receive)
parent.postMessage('photo-ready', location.origin)
