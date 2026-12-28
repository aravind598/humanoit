import {reflectionSession} from './reflection-session.js'
import {bindControls, bindLive} from './controls.ts'
import {StudioTracer} from './advanced.ts'
import {checkGLB} from './contract.js'
import {addClassicLamps} from './lighting.ts'
import {bindPortrait, PortraitLook} from './portrait.ts'
import {lifetime} from './lifetime.js'
import {releaseScene} from './scene-resources.js'
import {framing} from './framing.js'
const resources=lifetime()
import * as T from 'three/webgpu'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'

const $=id=>document.getElementById(id)
const status=document.querySelector('output'),dialog=document.querySelector('dialog')
const canvasHost=document.querySelector('section'),key=document.body.dataset.key
const next=()=>new Promise(resolve=>requestAnimationFrame(resolve))
let renderer,tracer,root,request,result,disposed=false,revision=0

function releaseImage(){
  if(result)URL.revokeObjectURL(result)
  result=null
  dialog.querySelector('img').removeAttribute('src')
  dialog.querySelector('a').removeAttribute('href')
}
function dispose(){
  if(disposed)return
  disposed=true
  revision++
  request?.abort()
  releaseImage()
  resources.close()
}
function fail(message){
  if(disposed)return
  status.textContent=message
  $('controls').hidden=true
  dispose()
}
addEventListener('pagehide',dispose,{once:true})
addEventListener('photo-close',dispose,{once:true})

async function start(snapshot){
  checkGLB(new Uint8Array(snapshot))
  if(!navigator.gpu)throw Error('No WebGPU')
  let module=null
  if(__PHOTO_LIVE__){
    try{
      module=await import('./live/adapter.js')
      if(disposed)return
      renderer=await module.createReflectionsRenderer({antialias:false})
    }catch{module=null}
  }
  if(disposed){renderer?.dispose();return}
  renderer??=new T.WebGPURenderer({powerPreference:'high-performance'})
  try{await renderer.init()}catch(error){renderer.dispose();throw error}
  if(!resources.own(()=>renderer.dispose()))return
  if(!renderer.backend.isWebGPUBackend)throw Error('No WebGPU backend')
  const device=renderer.backend.device
  device.lost.then(()=>fail('WebGPU disconnected. Return to the editor and reopen Photo Studio.'))
  device.addEventListener('uncapturederror',()=>fail('WebGPU failed. Use Viewport image in the editor.'))
  $('device').textContent='WebGPU · '+(device.adapterInfo?.vendor||'local device')
  const loader=new GLTFLoader()
  root=(await loader.parseAsync(snapshot,'')).scene
  if(!resources.own(()=>releaseScene(root)))return
  const {size,center,head}=framing(root)
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(31,1,.01,20)
  scene.add(root)
  scene.background=new T.Color(0)
  addClassicLamps(scene)
  const canvas=renderer.domElement
  canvasHost.append(canvas)
  let full=false,yaw=.28,moving=false,dirty=true,px=512
  const live = reflectionSession()
  const target=()=>full?center:head
  const studio = new StudioTracer(renderer, () => ({moving, px, revision}), {camera, center, scene, size})
  const look = new PortraitLook(renderer, scene, camera, studio)
  function change(){
    revision++
    dirty=true
    status.textContent='Refining…'
    $('save').disabled=true
    const radius=full?Math.max(size.x,size.y,size.z)*2.14:Math.max(.48*size.y,.65)
    camera.position.set(Math.sin(yaw)*radius,0,Math.cos(yaw)*radius).add(target())
    look.lens(target())
    camera.lookAt(target())
    camera.updateMatrixWorld()
    look.present(live.active, () => {
      live.move()
      studio.showLiveStatus()
    })
  }
  tracer = studio.attach(change)
  change()
  Object.assign(tracer,{maxBounces:4,maxSamples:48,renderDelay:0,fadeDuration:0,adaptiveFrameBudget:false,
    dynamicLowRes:false,frameBudget:262144})
  try{await tracer.setScene(scene,camera)}catch(error){tracer.dispose();throw error}
  if(!resources.own(()=>tracer.dispose()))return
  $('controls').hidden=false
  let building=false
  const {controls, fallback} = bindLive({
    state: () => ({px, revision, building, disposed}),
    update: patch => {
      ;({revision = revision, dirty = dirty, building = building} = patch)
    },
    own: release => resources.own(release),
    change,
    live,
    adapter: module,
    renderer,
    scene,
    root,
    tracer: studio,
    key
  })
  controls()
  bindPortrait(look, {resources, refresh: controls, tracer: studio, px: () => px, change})
  bindControls({
    state: () => ({yaw, moving, px, revision, building, disposed}),
    update: patch => {
      ;({yaw = yaw, full = full, moving = moving, dirty = dirty, px = px, revision = revision} = patch)
      if (patch.request !== undefined) {
        request = patch.request
      }
      if (patch.result !== undefined) {
        result = patch.result
      }
    },
    releaseImage,
    change,
    refresh: controls,
    live,
    tracer: look.tracer(() => px),
    camera: () => ({position: camera.position.toArray(), target: target().toArray()}),
    snapshot,
    key
  })
  while(!disposed){
    await tracer.frame(next)
    if(disposed||building||request||dialog.open)continue
    dirty = look.rest(dirty, px)
    if(live.active){
      try{
        if(live.frame(camera)){
          await device.queue.onSubmittedWorkDone()
          if(live.active&&!live.remaining&&!moving)status.textContent='Live reflections · settled'
        }
      }catch{if(!disposed)fallback()}
      continue
    }
    if(moving||!dirty)continue
    dirty=false
    const stamp=revision,start=performance.now()
    tracer.updateCamera()
    tracer.reset()
    for(let i=0;stamp===revision;i++){
      tracer.renderSample()
      if(i%5===0){
        await device.queue.onSubmittedWorkDone()
        if(stamp!==revision)break
        const samples=await tracer.getSampleCountsAsync()
        if(stamp!==revision)break
        status.textContent=samples.avg.toFixed(1)+' / 48 samples'
        if(samples.finished>=1){
          tracer.renderSample()
          $('save').disabled=false
          status.textContent='Ready · '+px+' px · 48 samples'
          break
        }
        if(performance.now()-start>180000)throw Error('Preview timeout')
      }
      await next()
    }
  }
}

function receive(e){
  if(disposed)return
  if(e.origin!==location.origin||e.source!==parent||e.data?.kind!=='active'||!(e.data.snapshot instanceof ArrayBuffer))return
  removeEventListener('message',receive)
  start(e.data.snapshot).catch(()=>fail('Unable to preview this model with WebGPU. Return to the editor and use Viewport image.'))
}
addEventListener('message',receive)
parent.postMessage('photo-ready',location.origin)
