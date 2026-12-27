import {measureSurvey} from '../survey/index.js'
import {Vector3} from 'three'
import {inspectSurface,label,report} from '../conform/inspection.js'

function material(m,diagnostic=false){
  const maps={}
  for(const key of ['map','normalMap','roughnessMap','metalnessMap','alphaMap','emissiveMap','aoMap']){
    const image=m?.[key]?.image
    if(diagnostic&&m?.[key]&&!(image?.width&&image?.height))maps[key]=null
    else if(image)maps[key]=[image.width??null,image.height??null]
  }
  return {name:label(m?.name),type:label(m?.type),maps}
}

function bodyRig(body,model,query,count){
  if(!body.jointNames)return null
  const {offsets,jointIds,weights}=model?.skin??{}
  const fixed=!offsets
  const ids=fixed?body.skinIndices:jointIds,values=fixed?body.skinWeights:weights
  if(!ids||ids.length!==values?.length||(fixed?ids.length!==4*count:offsets.length!==count+1))return null
  const samples=(query.vertices??[]).map(i=>{
    if(i>=count)return null
    const start=fixed?4*i:offsets[i],end=fixed?start+4:offsets[i+1]
    const influences=[]
    for(let j=start;j<Math.min(end,start+12);j++)
      if(values[j])influences.push([label(body.jointNames[ids[j]]),values[j]])
    return influences
  })
  return {joints:body.jointNames.length,weightSlots:values.length,samples}
}

function editorRig(body,model,node,count){
  const matrix=node.matrixWorld
  if(!body){
    const bones=node.skeleton?.bones,{skinIndex:ids,skinWeight:weights}=node.geometry.attributes
    if(!bones||!ids||!weights||bones.length>4096)return null
    const indices=new Map(bones.map((bone,i)=>[bone,i]))
    return {names:bones.map(b=>label(b.name)),origins:bones.map(b=>b.matrixWorld.elements.slice(12,15)),
      parents:bones.map(b=>{
        let parent=b.parent
        while(parent&&!indices.has(parent))parent=parent.parent
        return indices.get(parent)??-1
      }),
      visit(i,fn){for(let k=0;k<4;k++)fn(ids.getComponent(i,k),weights.getComponent(i,k))}}
  }
  const {offsets,jointIds,weights}=model?.skin??{}
  if(!body.jointNames||!model?.joints||(!offsets&&body.skinIndices?.length!==count*4))return null
  return {names:body.jointNames.map(label),parents:body.parents,
    origins:body.jointNames.map((_,j)=>new Vector3().fromArray(model.joints,3*j).applyMatrix4(matrix).toArray()),
    visit(i,fn){
      if(offsets)for(let k=offsets[i];k<offsets[i+1];k++)fn(jointIds[k],weights[k])
      else for(let k=4*i;k<4*i+4;k++)fn(body.skinIndices[k],body.skinWeights[k])
    }}
}

function anatomy(body,model,matrix){
  const diagnostics={}
  const values=measureSurvey(body,model,{diagnostics})
  const world=p=>new Vector3(...p).multiplyScalar(.001).applyMatrix4(matrix).toArray()
  const {leftAcromion:left,rightAcromion:right}=diagnostics.landmarks
  return {height:values[12]/1000,chest:values[62]/1000,waist:values[63]/1000,hips:values[85]/1000,
    waistHipRatio:values[85]?values[63]/values[85]:null,shoulderHeightDelta:(left[1]-right[1])/1000,
    landmarks:Object.fromEntries(Object.entries(diagnostics.landmarks).map(([key,p])=>[key,world(p)]))}
}

function figureItems(ctx, query, captureBinding = false) {
  const {figure}=ctx.stage,model=ctx.stage.model??ctx.model
  const items=[]
  function visit(node,path,parent,visible){
    const body=node===figure.mesh,id=body?'body':path
    visible=visible&&node.visible
    const entry={id,path,parent,name:label(node.name),visible,
      localMatrix:node.matrix.toArray(),worldMatrix:node.matrixWorld.toArray()}
    items.push(entry)
    if(node.isMesh){
      // The fitted body uses the native CPU surface, before UV duplication and trimming.
      const g=body?figure.geometry:node.geometry,pos=g?.attributes.position
      const materials=Array.isArray(node.material)?node.material:[node.material]
      if (captureBinding) {
        entry.node = node
        entry.geometry = g
      }
      entry.vertices=pos?.count??0
      entry.primitives=g?.groups.length||1
      entry.read=(detail,collect)=>{
        if(!pos||node.isInstancedMesh||g.isInstancedBufferGeometry||pos.isGLBufferAttribute)
          return {unavailable:'No ordinary CPU position buffer.'}
        const p=new Vector3(),local=new Float64Array(pos.count*3),world=new Float64Array(local.length)
        const rest=body&&model?.restPositions?.length===local.length?model.restPositions:null
        const bind=rest?new Float64Array(local.length):null
        for(let i=0;i<pos.count;i++){
          if(body)p.fromBufferAttribute(pos,i)
          else node.getVertexPosition(i,p)
          p.toArray(local,3*i)
          p.applyMatrix4(node.matrixWorld).toArray(world,3*i)
          if(rest)p.fromArray(rest,i*3).applyMatrix4(node.matrixWorld).toArray(bind,3*i)
        }
        if (captureBinding) {
          const {origin, stage} = ctx,
            index = g.index,
            version = pos.version,
            revision = index?.version
          const transform = node.matrixWorld.clone(),
            weights = node.morphTargetInfluences?.slice()
          const route = path.split('/').slice(1).map(Number)
          // In-place attribute writes need not advance Three's upload version.
          function valid() {
            if (ctx.stage !== stage || ctx.origin !== origin || stage.figure !== figure) return false
            const selected = route.reduce((ancestor, i) => ancestor?.children[i], figure.group)
            if (selected !== node || !transform.equals(node.matrixWorld)) return false
            if ((body ? figure.geometry : node.geometry) !== g) return false
            if (g.attributes.position !== pos || pos.version !== version) return false
            if (g.index !== index || index?.version !== revision) return false
            return !weights?.some((value, i) => node.morphTargetInfluences?.[i] !== value)
          }
          entry.binding = {node, geometry: g, body, world, corners: index?.array.slice(), valid}
        }
        if(collect){
          const tex=g.attributes.uv
          let uv
          if(tex?.count===pos.count){
            uv=new Float32Array(2*pos.count)
            for(let i=0;i<pos.count;i++){uv[i*2]=tex.getX(i);uv[i*2+1]=tex.getY(i)}
          }
          const slots=materials.slice(0,16).map(m=>material(m,true).maps)
          const maps=slots.flatMap(slot=>Object.values(slot))
          const base=materials.length===1?materials[0]?.map:null
          const texture=base?.image&&!base.channel?material(materials[0],true).maps.map:null
          function materialAt(face) {
            if (!Array.isArray(node.material)) return 0
            const corner = face * 3
            return g.groups.find(group => corner >= group.start && corner < group.start + group.count)
              ?.materialIndex
          }
          function finish(slotMaterial, slot) {
            let mode = 'OPAQUE'
            if (slotMaterial?.transparent) mode = 'BLEND'
            else if (slotMaterial?.alphaTest) mode = 'MASK'
            return {
              metallic: slotMaterial?.metalness ?? null,
              roughness: slotMaterial?.roughness ?? null,
              opacity: slotMaterial?.opacity ?? null,
              mode,
              color: slotMaterial?.color?.toArray() ?? null,
              doubleSided: slotMaterial?.side === 2,
              channels: Object.keys(slots[slot]).sort()
            }
          }
          const missingUV = slots.map((maps, slot) =>
            Object.keys(maps).some(key => {
              const channel = materials[slot][key].channel ?? 0
              return !g.attributes[channel === 0 ? 'uv' : 'uv' + channel]
            })
          )
          collect({
            world,
            index: g.index?.array,
            uv,
            maps,
            texture,
            missingUV,
            unresolvedBaseColor: slots.some(slot => slot.map === null),
            morphCount: node.morphTargetInfluences?.length ?? 0,
            materialCount: materials.length,
            materialAt: g.groups.length > 256 ? null : materialAt,
            finishes: materials.slice(0, 8).map(finish),
            materialScanTruncated:materials.length>slots.length,draws:Array.isArray(node.material)?g.groups.length:1,
            rig:editorRig(body?ctx.body:null,model,node,pos.count),
            anatomy:body&&ctx.body.engine==='epic'?()=>anatomy(ctx.body,model,node.matrixWorld):null})
        }
        return {...inspectSurface({local,world,index:g.index?.array,bind},query,detail),
          surface:body?'native fitted body':'CPU buffer',normal:!!g.attributes.normal,tangent:!!g.attributes.tangent,
          uv:Object.keys(g.attributes).filter(k=>/^uv\d{0,4}$/.test(k)).slice(0,8),
          materials:materials.slice(0,detail?8:1).map(m=>material(m)),materialCount:materials.length,
          ...(detail&&{groups:g.groups.slice(0,16).map(({start,count,materialIndex})=>[start,count,materialIndex]),
            skin:body?bodyRig(ctx.body,model,query,pos.count):node.skeleton?{joints:node.skeleton.bones.length}:null,
            morphs:Object.entries(node.morphTargetDictionary??{}).slice(0,16).map(([name,i])=>[label(name),node.morphTargetInfluences[i]])})}
      }
    }
    node.children.forEach((child,i)=>visit(child,path+'/'+i,id,visible))
  }
  visit(figure.group,'figure',null,true)
  return items
}

function inspectFigure(ctx, query) {
  return report('editor', figureItems(ctx, query), query)
}
async function auditFigure(ctx, query, guard) {
  const {quality} = await import('../conform/character-quality.js')
  const {bindHighlights} = await import('./quality-highlight.js')
  guard()
  const {origin, body, stage, motion} = ctx,
    clip = motion?.id
  const items = figureItems(ctx, {}, true)
  const result = quality('editor', items, query)
  bindHighlights(ctx, items, motion?.playing ? [] : result.reports)
  const ids = query.components.flatMap(c => [c.id, c.against]).filter(Boolean)
  const selected = ids.map(id => items.find(item => item.id === id))
  let time = motion?.time
  for (let i = 0; i < (query.playbackFrames ?? 0); i++) {
    if (!motion?.playing) {
      result.playback.push({unavailable: 'Playback is not running.'})
      break
    }
    await new Promise(resolve => setTimeout(resolve, 100))
    guard()
    if (
      ctx.origin !== origin ||
      ctx.body !== body ||
      ctx.stage !== stage ||
      ctx.motion !== motion ||
      motion.id !== clip ||
      !motion.playing ||
      !Number.isFinite(motion.time) ||
      motion.time === time
    ) {
      result.playback.push({unavailable: 'Playback stopped, stalled or changed.'})
      break
    }
    time = motion.time
    const next = figureItems(ctx, {}, true)
    const changed = ids.some((id, k) => {
      const current = next.find(item => item.id === id)
      return current?.node !== selected[k]?.node || current?.geometry !== selected[k]?.geometry
    })
    if (changed) {
      result.playback.push({unavailable: 'Component changed during playback.'})
      break
    }
    const frame = quality('editor', next, query, null, true)
    result.playback.push({time, components: frame.reports.map(r => r.frame ?? {unavailable: r.unavailable})})
  }
  return result
}

export {auditFigure, inspectFigure}
