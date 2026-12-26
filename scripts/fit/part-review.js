import {animate} from 'animejs'
import * as T from 'three'
import {OrbitControls} from 'three/addons/controls/OrbitControls.js'
import {inspectParts,maxSourceBytes} from './part-source.js'

const $=s=>document.querySelector(s)
const canvas=$('canvas'),report=msg=>$('output').textContent=msg
const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true})
const camera=new T.PerspectiveCamera(38,1,.01,100000)
const controls=new OrbitControls(camera,canvas)
const scene=new T.Scene(),ray=new T.Raycaster()
const render=()=>renderer.render(scene,camera)
controls.addEventListener('change',render)
for(const key of ['head','neck_01','spine_03','pelvis','hand_l','hand_r','foot_l','foot_r','garment'])
  $('#anchor').add(new Option(key==='garment'?'Garment · spread-arm pose':key,key))
/** @type {import('./part-source.js').Candidate | null} */
let active=null
let animation,down
const entries=new Map(),spread={amount:0}
function fit(){
  if(!scene.children.length)return
  const sphere=new T.Box3().setFromObject(scene).getBoundingSphere(new T.Sphere())
  const direction=camera.position.clone().sub(controls.target).normalize()
  if(!direction.length())direction.z=1
  controls.target.copy(sphere.center)
  camera.position.copy(sphere.center).addScaledVector(direction,3.5*sphere.radius/Math.min(1,camera.aspect))
  controls.update()
  render()
}
new ResizeObserver(()=>{
  const w=canvas.clientWidth,h=canvas.clientHeight
  renderer.setSize(w,h,false)
  camera.aspect=w/h
  camera.updateProjectionMatrix()
  fit()
}).observe(canvas)
function arrange(){
  for(const {mesh,offset} of entries.values())mesh.position.copy(offset).multiplyScalar(spread.amount)
  fit()
}
function move(amount){
  animation?.pause()
  if(matchMedia('(prefers-reduced-motion: reduce)').matches){
    spread.amount=amount
    arrange()
  }else animation=animate(spread,{amount,duration:450,ease:'inOutQuad',onUpdate:arrange})
}
$('#explode').onclick=()=>move(1)
$('#reset').onclick=()=>move(0)

function highlight(faces=[]){
  for(const [part,{mesh,button}] of entries){
    const selected=part===active
    button.setAttribute('aria-pressed',String(selected))
    mesh.material.opacity=selected?1:.45
    const colors=mesh.geometry.attributes.color
    const base=new T.Color(selected?'#ffc46a':part.color)
    for(let i=0;i<colors.count;i++)colors.setXYZ(i,base.r,base.g,base.b)
    if(selected)for(const face of faces)for(let i=0;i<3;i++)colors.setXYZ(face*3+i,0,1,.8)
    colors.needsUpdate=true
  }
  render()
}
function select(part){
  active=part
  $('section').hidden=false
  $('#faces').value=''
  $('#side').value='whole'
  $('#label').value=part.role||part.node||part.material
  highlight()
  report(part.id+' · '+part.triangles+' triangles · '+part.color+(part.material?' · '+part.material:''))
}
/** @param {NonNullable<typeof active>} part */
function add(part){
  // All geometry belongs to this disposable preview. No offsets enter packets.
  const data=part.packet('garment','Preview').items[0].geometry.parts[0]
  const g=new T.BufferGeometry()
  g.setAttribute('position',new T.Float32BufferAttribute(data.positions,3))
  g.setIndex(data.indices)
  const geometry=g.toNonIndexed()
  geometry.setAttribute('color',new T.BufferAttribute(new Float32Array(data.indices.length*3),3))
  const mesh=new T.Mesh(geometry,new T.MeshBasicMaterial({vertexColors:true,transparent:true,side:T.DoubleSide}))
  const button=document.createElement('button')
  button.textContent=(part.node||part.material||'Part')+' · '+part.triangles+' faces'
  button.onclick=()=>select(part)
  $('#list').append(button)
  scene.add(mesh)
  entries.set(part,{mesh,button,offset:new T.Vector3()})
}
function clearPreview(){
  $('#anchor').value=''
  $('#paint').checked=false
  animation?.pause()
  spread.amount=0
  $('#list').replaceChildren()
  $('section').hidden=true
  active=null
  for(const {mesh} of entries.values()){
    mesh.geometry.dispose()
    mesh.material.dispose()
  }
  entries.clear()
  scene.clear()
  render()
}
$('#file').onchange=async e=>{
  const file=e.target.files[0]
  if(!file)return
  clearPreview()
  $('#file').disabled=true
  try{
    if(file.size>maxSourceBytes)throw Error('Choose a GLB up to 32 MB.')
    const parts=await inspectParts(new Uint8Array(await file.arrayBuffer()))
    for(const part of parts){
      if('blocked' in part)throw Error(part.blocked)
      if(part.partition)add(part)
    }
    if(!entries.size)throw Error('No triangles.')
    const size=new T.Box3().setFromObject(scene).getSize(new T.Vector3()).length()
    let i=0
    for(const {offset} of entries.values()){
      const angle=2*Math.PI*i++/entries.size
      offset.set(Math.cos(angle),Math.sin(angle),0).multiplyScalar(size*.7)
    }
    select(entries.keys().next().value)
    arrange()
  }catch(error){clearPreview();report(error.message)}
  finally{$('#file').disabled=false}
}
const numbers=()=>$('#faces').value.trim().split(/[ ,]+/).filter(Boolean).map(Number)
// Hashing a mask is asynchronous. Never attach an old result to a new selection.
async function reviewedMask(){
  const part=active,input=$('#faces').value,faces=numbers()
  if(!part?.partition)return
  const current=()=>part===active&&input===$('#faces').value
  try{
    const split=await part.partition(faces)
    if(current())return {id:part.id,faces,...split}
  }catch(error){
    if(current()){highlight();report(error.message)}
  }
}
async function preview(){
  const mask=await reviewedMask()
  if(!mask)return
  highlight(mask.faces)
  report(mask.selected.triangles+' faces · '+mask.sharedVertices+' shared vertices · check seams on both sides')
}
$('#faces').oninput=()=>{highlight();report('Preview the updated face numbers before exporting.')}
$('#preview').onclick=preview
$('#clear').onclick=()=>select(active)
canvas.onpointerdown=e=>{down=[e.clientX,e.clientY]}
canvas.onpointerup=e=>{
  if(!active||!down||Math.hypot(e.clientX-down[0],e.clientY-down[1])>5)return
  const box=canvas.getBoundingClientRect()
  ray.setFromCamera({x:2*(e.clientX-box.left)/box.width-1,y:1-2*(e.clientY-box.top)/box.height},camera)
  const hit=ray.intersectObjects($('#paint').checked&&active?[entries.get(active).mesh]:scene.children)[0]
  if(!hit)return
  if(!$('#paint').checked)return select([...entries].find(([,entry])=>entry.mesh===hit.object)[0])
  const faces=new Set(numbers())
  if(!faces.delete(hit.faceIndex))faces.add(hit.faceIndex)
  $('#faces').value=[...faces].join(',')
  if(faces.size)preview()
  else select(active)
}
function save(data,name){
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}))
  link.download=name
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),10000)
}
$('#mask').onclick=async()=>{
  const mask=await reviewedMask()
  if(mask)save({id:mask.id,faces:mask.faces},mask.id+'.faces.json')
}
$('#save').onclick=async()=>{
  try{
    const name=$('#label').value.trim(),anchor=$('#anchor').value,side=$('#side').value
    if(!name||!anchor)throw Error('Confirm label and frame first.')
    const part=side==='whole'?active:(await reviewedMask())?.[side]
    if(part)save(part.packet(anchor,name),part.id+'.garment.json')
  }catch(error){report(error.message)}
}
