import {qualityQuery, qualityResult} from '../src/automation/quality-protocol.js'
// Local operator selects the stream. No filesystem, network or MCP file API.
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import {Vector3} from 'three'
import {glbScene} from '../src/conform/geometry.js'
import {inspectSurface,label,report} from '../src/conform/inspection.js'
import {quality} from '../src/conform/character-quality.js'
import {sampleAnimation} from './inspect-animation.mjs'
import {z} from 'zod'
import {geometryQuery} from '../src/automation/controls-protocol.js'

const limit=128*1024*1024
function check(ok){if(!ok)throw Error('Invalid or oversized GLB.')}
function dimensions(scene,bytes,image){
  const view=scene.raw.bufferViews?.[image?.bufferView]
  if(!view||view.buffer!==0)return null
  const start=view.byteOffset??0,n=view.byteLength
  if(![start,n].every(x=>Number.isSafeInteger(x)&&x>=0)||start+n>scene.length)return null
  const v=new DataView(bytes.buffer,bytes.byteOffset+scene.offset+start,n)
  if(n>=24&&v.getUint32(0)===0x89504e47&&v.getUint32(12)===0x49484452)
    return [v.getUint32(16),v.getUint32(20)]
  if(n>=4&&v.getUint16(0)===0xffd8){
    for(let i=2;i+9<n&&i<65536&&v.getUint8(i)===255;){
      const marker=v.getUint8(i+1)
      if(marker>=192&&marker<=195)return [v.getUint16(i+7),v.getUint16(i+5)]
      i+=2+v.getUint16(i+2)
    }
  }
  return null
}

function primitive(scene, bytes, i, prim, query, detail, collect, extended) {
  const {raw,nodes,values,pose}=scene,node=nodes[i],mesh=raw.meshes[node.mesh]
  const attr=prim.attributes,targets=prim.targets??[],weights=node.weights??mesh.weights
  check(Array.isArray(targets))
  const m=raw.materials?.[prim.material],maps={}
  let missingUV = false
  for(const channel of ['baseColorTexture','metallicRoughnessTexture','normalTexture','occlusionTexture','emissiveTexture']){
    const slot=m?.[channel]??m?.pbrMetallicRoughness?.[channel]
    if (!slot) continue
    const set = slot.extensions?.KHR_texture_transform?.texCoord ?? slot.texCoord ?? 0
    if (attr['TEXCOORD_' + set] == null) missingUV = true
    maps[channel] = dimensions(scene, bytes, raw.images?.[raw.textures?.[slot.index]?.source])
  }
  const info={normal:attr.NORMAL!=null,tangent:attr.TANGENT!=null,
    uv:Object.keys(attr).filter(k=>/^TEXCOORD_\d{1,4}$/.test(k)).slice(0,8),
    material:{id:prim.material??null,name:label(m?.name),maps},morphCount:targets.length}
  if((prim.mode??4)!==4||prim.extensions?.KHR_draco_mesh_compression||node.extensions?.EXT_mesh_gpu_instancing)
    return {...info,unavailable:'Requires ordinary triangle primitives.'}
  const count=raw.accessors[attr.POSITION].count
  const skin=raw.skins?.[node.skin],sets=Object.keys(attr).filter(k=>/^JOINTS_\d+$/.test(k))
  check(node.skin===undefined||Number.isInteger(node.skin)&&node.skin>=0&&Array.isArray(skin?.joints)&&skin.joints.length)
  if(sets.length>4||targets.length>256||count*(1+sets.length+targets.length)>12000000||
      (skin?.joints.length??0)>4096)return {...info,unavailable:'Deformation budget exceeded.'}
  function vec3(id){
    const a=raw.accessors[id]
    check(a.count===count&&count<=scene.pointLimit)
    if(!a.sparse)return values(id,3)
    // Humanoit exports sparse expression offsets. Decode only one target at a time.
    const {sparse,...base}=a
    const n=sparse.count
    check(a.type==='VEC3'&&a.componentType===5126&&Number.isInteger(n)&&n>0&&n<=count)
    const out=a.bufferView==null?new Float32Array(count*3):scene.decode(base,3)
    const ids=scene.decode({...sparse.indices,type:'SCALAR',count:n},1,'index')
    const offsets=scene.decode({...sparse.values,type:'VEC3',componentType:5126,count:n},3)
    for(let k=0;k<n;k++){
      check(ids[k]<count&&(!k||ids[k]>ids[k-1]))
      out.set(offsets.subarray(3*k,3*k+3),3*ids[k])
    }
    return out
  }
  const local=vec3(attr.POSITION),world=local.slice()
  const morphs=targets.map((target,k)=>{
    const weight=weights?.[k]??0
    check(Number.isFinite(weight))
    let min=Infinity,max=-Infinity
    if(target.POSITION!=null){
      const delta=vec3(target.POSITION)
      for(let j=0;j<delta.length;j++){
        min=Math.min(min,delta[j])
        max=Math.max(max,delta[j])
        world[j]+=weight*delta[j]
      }
    }
    return {name:label(mesh.extras?.targetNames?.[k]),weight,deltaRange:Number.isFinite(min)?[min,max]:null}
  })
  if(skin){
    check(sets.length>0&&sets.length===Object.keys(attr).filter(k=>/^WEIGHTS_\d+$/.test(k)).length)
    for(let k=0;k<sets.length;k++){
      const j=raw.accessors[attr['JOINTS_'+k]],w=raw.accessors[attr['WEIGHTS_'+k]]
      check(j.count===count&&w.count===count&&[5121,5123].includes(j.componentType)&&!j.normalized)
      check(w.componentType===5126?!w.normalized:[5121,5123].includes(w.componentType)&&w.normalized===true)
    }
  }
  if(skin?.inverseBindMatrices!=null)check(raw.accessors[skin.inverseBindMatrices].count===skin.joints.length)
  if(skin)check(skin.joints.every(j=>Number.isInteger(j)&&nodes[j]))
  const posed=pose(i,prim,world)
  check(!skin||posed.sets.length===sets.length&&sets.length>0)
  let invalidWeights=0,maxInfluences=0
  if(skin)for(let j=0;j<count*4;j+=4){
    let sum=0,used=0,bad=false
    for(const set of posed.sets)for(let t=j;t<j+4;t++){
      const w=set.weights[t]
      if(!Number.isFinite(w)||w<0||!Number.isInteger(set.joints[t])||set.joints[t]<0||set.joints[t]>=skin.joints.length)bad=true
      if(w>0)used++
      sum+=w
    }
    if(bad||Math.abs(sum-1)>1e-4)invalidWeights++
    maxInfluences=Math.max(maxInfluences,used)
  }
  if(invalidWeights)return {...info,skin:{joints:skin.joints.length,invalidWeights,maxInfluences},
    unavailable:'Invalid joint indices or weights. Posed measurements omitted.'}
  // glTF skin matrices already produce world coordinates. Ignore the mesh node transform.
  const bind=local.slice()
  if(!skin){
    const p=new Vector3(),matrix=scene.matrix(i)
    for(let j=0;j<bind.length;j+=3)p.fromArray(local,j).applyMatrix4(matrix).toArray(bind,j)
  }
  const index=prim.indices==null?null:values(prim.indices,1,'index')
  if(collect){
    let rig,uv
    if(skin){
      const ids=new Map(skin.joints.map((j,k)=>[j,k]))
      rig={names:skin.joints.map(j=>label(nodes[j].name)),
        origins:skin.joints.map(j=>scene.matrix(j).elements.slice(12,15)),
        parents:skin.joints.map(j=>{
          let p=scene.parent[j]
          while(p>=0&&!ids.has(p))p=scene.parent[p]
          return ids.get(p)??-1
        }),
        visit(i,fn){
          for(const set of posed.sets)for(let k=i*4;k<i*4+4;k++)fn(set.joints[k],set.weights[k])
        }}
    }
    if(attr.TEXCOORD_0!=null&&raw.accessors[attr.TEXCOORD_0]?.count===count){
      try{uv=values(attr.TEXCOORD_0,2)}catch{ /* UV analysis unavailable. Retain geometry. */ }
    }
    const base=m?.pbrMetallicRoughness?.baseColorTexture
    const pbr = m?.pbrMetallicRoughness
    function scalar(value, fallback) {
      if (value === undefined) return fallback
      return Number.isFinite(value) ? value : null
    }
    const rgba = pbr?.baseColorFactor
    if (extended && rgba !== undefined)
      check(Array.isArray(rgba) && rgba.length === 4 && rgba.every(Number.isFinite))
    const channelNames = {
      baseColorTexture: 'map',
      normalTexture: 'normalMap',
      occlusionTexture: 'aoMap',
      emissiveTexture: 'emissiveMap'
    }
    const finishes = []
    if (extended && m) {
      const channels = Object.keys(maps).flatMap(key => {
        if (key === 'metallicRoughnessTexture') return ['roughnessMap', 'metalnessMap']
        return [channelNames[key]]
      })
      finishes.push({
        metallic: scalar(pbr?.metallicFactor, 1),
        roughness: scalar(pbr?.roughnessFactor, 1),
        opacity: scalar(rgba?.[3], 1),
        mode: ['OPAQUE', 'MASK', 'BLEND'].includes(m.alphaMode) ? m.alphaMode : 'OPAQUE',
        color: rgba?.slice(0, 3) ?? [1, 1, 1],
        doubleSided: m.doubleSided === true,
        channels: channels.sort()
      })
    }
    collect({
      world,
      index,
      rig,
      uv,
      finishes,
      missingUV: [missingUV],
      materialAt: () => prim.material,
      maps: Object.values(maps),
      unresolvedBaseColor: !!base && !maps.baseColorTexture,
      texture:(base?.texCoord??0)===0&&!base?.extensions?.KHR_texture_transform?maps.baseColorTexture:null})
  }
  return {...info,...inspectSurface({local,world,bind,index,reference:skin?'bind-local to posed-world':'base-world to posed-world'},query,detail),
    skin:skin?{joints:skin.joints.length,invalidWeights,maxInfluences,
      jointIds:skin.joints.slice(0,detail?32:4).map(j=>'node:'+j)}:null,morphs:morphs.slice(0,detail?32:4)}
}

function inventory(bytes, query, frame, extended = false) {
  check(bytes.length<=limit)
  const scene=glbScene(bytes),{raw,nodes,matrix,parent}=scene
  check(raw.asset?.version==='2.0'&&raw.buffers[0].uri==null)
  check(!raw.images?.some(image=>image.uri!=null)&&nodes.length<=10000)
  if (frame) sampleAnimation(scene, frame.clip, frame.time)
  const source=createHash('sha256').update(bytes).digest('hex').slice(0,16)
  const compatible=raw.scene!=null&&!raw.animations?.length&&!raw.images?.length&&!raw.extensionsUsed?.length&&
    raw.meshes?.every(m=>m.primitives.every(p=>(p.mode??4)===4))
  const items=[],seen=new Set()
  let order=0
  function visit(i,path,depth){
    check(depth<=64&&!seen.has(i))
    seen.add(i)
    const n=nodes[i],id='node:'+i,mesh=raw.meshes?.[n.mesh]
    const local=scene.localMatrix(i)
    check(local.elements.every(Number.isFinite))
    items.push({id,path,name:label(n.name??mesh?.name),parent:parent[i]<0?null:'node:'+parent[i],
      localMatrix:local.toArray(),worldMatrix:matrix(i).toArray(),primitives:mesh?.primitives.length??0})
    for(const [k,p] of (mesh?.primitives??[]).entries()){
      check(items.length<20000)
      check(p.material===undefined||Number.isSafeInteger(p.material))
      const vertices=raw.accessors?.[p.attributes?.POSITION]?.count
      check(Number.isSafeInteger(vertices)&&vertices>0)
      items.push({id:id+'/primitive:'+k,parent:id,path:path+'/primitive:'+k,
        ...(extended && {role: label(n.extras?.role ?? mesh.extras?.role)}),
        partId: compatible ? 'p' + source + '-' + order++ : null,
        vertices,
        read: (detail, collect) =>
          primitive(scene, bytes, i, p, detail ? query : {}, detail, collect, extended)
      })
    }
    for(const child of n.children??[])visit(child,path+'/'+child,depth+1)
  }
  const roots=raw.scene==null?nodes.map((_,i)=>i).filter(i=>parent[i]<0):raw.scenes[raw.scene].nodes
  for(const i of roots)visit(i,'/'+i,0)
  check(seen.size===(raw.scene==null?nodes.length:scene.active.size))
  return {items, fingerprint: source}
}

function inspectGLB(bytes, input = {}) {
  const query = geometryQuery.parse(input)
  const {items, fingerprint} = inventory(bytes, query)
  return {...report('glb', items, query), fingerprint}
}

const auditInput = qualityQuery.omit({playbackFrames: true}).extend({
  referenceIds: z.array(z.string().min(1).max(256)).min(1).max(4).optional(),
  clip: z.int().nonnegative().optional(),
  times: z.array(z.number().min(0).max(86400)).min(1).max(8).optional()
})
function auditGLB(bytes, input, reference) {
  const query = auditInput.parse(input)
  check(
    !!reference === !!query.referenceIds &&
      (!reference || query.referenceIds.length === query.components.length)
  )
  check(query.clip === undefined || query.times)
  const current = inventory(bytes, {}, null, true)
  const other = reference ? {...inventory(reference, {}, null, true), ids: query.referenceIds} : null
  const result = quality('glb', current.items, query, other)
  for (const time of query.times ?? []) {
    try {
      const sample = inventory(bytes, {}, {clip: query.clip ?? 0, time}, true)
      const frame = quality('glb', sample.items, query, null, true)
      result.playback.push({
        time,
        components: frame.reports.map(r => r.frame ?? {unavailable: r.unavailable})
      })
    } catch {
      result.playback.push({
        time,
        unavailable: 'Invalid or unsupported clip. Use embedded LINEAR or STEP float keys.'
      })
      break
    }
  }
  return qualityResult.parse(result)
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const audit = process.argv[2] === '--audit',
      chunks = []
    let size=0
    for await(const chunk of process.stdin){
      size+=chunk.length
      check(size <= (audit ? 2 : 1) * limit)
      chunks.push(chunk)
    }
    const data = Buffer.concat(chunks),
      input = JSON.parse(process.argv[audit ? 3 : 2] ?? '{}')
    if (audit) {
      const split = data.readUInt32LE(8)
      check(split > 0 && split <= data.length)
      console.log(
        JSON.stringify(
          auditGLB(data.subarray(0, split), input, split < data.length ? data.subarray(split) : null)
        )
      )
    } else console.log(JSON.stringify(inspectGLB(data, input)))
  }catch{
    console.error('Invalid query or unsupported GLB. Use embedded binary data up to 128 MiB.')
    process.exitCode=1
  }
}
export {auditGLB, inspectGLB}
