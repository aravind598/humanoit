import {Color, NoBlending, NormalBlending, Object3D, Vector3} from 'three'
import {commands} from './controls-protocol.js'
import {inspectSurface, label} from '../conform/inspection.js'
import {materialAudit} from '../conform/diagnostic-schema.js'
import {fiberState} from '../portrait/fiber-light.js'
import {measureSurvey} from '../survey/index.js'
import {wallReport as report} from '../conform/spatial-quality.js'

/** The editor's three.js materials, read for the same checks as GLB ones without changing them. */
const liveMaterials = {
  /**
   * @param {unknown} collect - Set only for an audit.
   * @param {unknown} slots - Material slots of the mesh.
   * @param {unknown} node - The mesh. Its own geometry is what the textures are drawn with.
   * @returns {unknown} Readings, only for an audit.
   */
  finishes(collect, slots, node) {
    /** @type {{readings?: unknown}} - Stays empty without an audit, so JSON drops the row's key. */
    const found = {}
    if (typeof collect === 'function') {
      found.readings = liveMaterials.read(slots, node)
    }
    return found.readings
  },
  /**
   * @param {Readonly<Record<string, unknown>>} surface - Live material properties.
   * @param {Readonly<Record<string, unknown>>} attributes - Attributes of the drawn geometry.
   * @returns {readonly string[]} Texture fields whose UV set is absent or does not fit the positions.
   */
  missingUV(surface, attributes) {
    const {limits} = materialAudit,
      {position} = attributes,
      {count: vertices} = materialAudit.fields(position)
    return (
      Object.keys(surface)
        // Environment and gradient maps are not sampled with mesh UVs.
        .filter(field => /^(?!envMap|gradientMap)(?:map|[a-zA-Z]{0,57}Map)$/u.test(field))
        .filter(field => {
          // Channel 0 is `uv`, channel n is `uvN`.
          const {channel, isTexture} = materialAudit.fields(surface[field]),
            {count} = materialAudit.fields(attributes[`uv${String(Number(channel) || '')}`])
          return isTexture === true && (typeof count !== 'number' || count !== vertices)
        })
        .slice(limits.zero, limits.bindings)
    )
  },
  /**
   * @param {Readonly<Record<string, unknown>>} surface - Live material properties.
   * @returns {'OPAQUE' | 'MASK' | 'BLEND'} How three uses its opacity.
   */
  mode({alphaHash, alphaTest, alphaToCoverage, blending, transparent}) {
    // Follows the `opaque` program flag in three's WebGLPrograms.js. Alpha tests still use opacity.
    if (blending !== NoBlending && (blending !== NormalBlending || transparent !== false)) {
      return 'BLEND'
    }
    if (Number(alphaTest) > materialAudit.limits.zero || alphaHash === true || alphaToCoverage === true) {
      return 'MASK'
    }
    return 'OPAQUE'
  },
  /**
   * @param {unknown} slots - Material slots of the mesh.
   * @param {unknown} node - The mesh.
   * @returns {unknown} Finishes of the first slots.
   */
  read(slots, node) {
    const {limits} = materialAudit,
      {geometry} = materialAudit.fields(node),
      {attributes} = materialAudit.fields(geometry),
      materials = [slots].flat(),
      readings = materials.slice(limits.zero, limits.shown).flatMap((surface, slot) => {
        // A shader keeps its factors and maps in uniforms, which are not read.
        if (!materialAudit.isObject(surface) || surface.isShaderMaterial === true) {
          return []
        }
        return [
          Object.assign(liveMaterials.shading(surface), {
            missingUV: liveMaterials.missingUV(surface, materialAudit.fields(attributes)),
            mode: liveMaterials.mode(surface),
            slot
          })
        ]
      })
    return materialAudit.normalise({readings, total: materials.length})
  },
  /**
   * @param {Readonly<Record<string, unknown>>} surface - Live material properties.
   * @returns {object} Opacity, and the color, metalness and roughness factors that its type has.
   */
  shading(surface) {
    const {color, opacity} = surface,
      factors = {opacity: materialAudit.number(opacity)}
    if ('color' in surface) {
      /** @type {unknown[]} - Stays empty, and so reads as null, unless the color is a three.js one. */
      let channels = []
      if (color instanceof Color) {
        channels = color.toArray()
      }
      Object.assign(factors, {color: materialAudit.color(channels)})
    }
    for (const [property, field] of Object.entries({metalness: 'metallic', roughness: 'roughness'})) {
      if (property in surface) {
        Object.assign(factors, {[field]: materialAudit.number(surface[property])})
      }
    }
    return factors
  }
}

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

/**
 * @param {unknown} group - The figure root.
 * @param {unknown} id - The requested source or neighbor ID.
 * @returns {boolean} Whether the named facial fiber mesh is GPU-posed.
 */
function gpuPosedAt(group, id) {
  if (!(group instanceof Object3D) || typeof id !== 'string') {
    return false
  }
  const [root, ...steps] = id.split('/')
  if (root !== 'figure') {
    return false
  }
  /** @type {Object3D | undefined} */
  let mesh = group
  for (const step of steps) {
    const index = Number(step)
    mesh =
      Number.isSafeInteger(index) && index >= 0 && String(index) === step
        ? mesh?.children.at(index)
        : undefined
  }
  /** @type {unknown} */
  const state = fiberState(mesh)
  return Boolean(materialAudit.fields(state).pose)
}

/**
 * @param {unknown} figure - The native figure.
 * @param {readonly unknown[]} items - Inventory built in this call.
 * @param {unknown} query - The inspector's request, left unchanged.
 * @returns {ReturnType<typeof commands.humanoit_inspect_geometry.outputSchema.parse>} Validated report.
 */
function figureReport(figure, items, query) {
  const {against, audit, baseline, budget, id, poses, zone} = materialAudit.fields(query),
    {group} = materialAudit.fields(figure)
  let rows = items
  /*
   * The GPU can advance facial fibers before their lazy CPU cache refreshes.
   * Refuse position-dependent audits of either surface, without refreshing the pose.
   * Preserve raw CPU buffer inspection, including when it contains zeros.
   */
  if (
    [audit, budget, against, zone, poses, baseline].some(Boolean) &&
    [id, against].some(part => gpuPosedAt(group, part))
  ) {
    rows = items.map(item => {
      const row = materialAudit.fields(item)
      return row.id === id && typeof row.read === 'function'
        ? {
            ...row,
            read: () => ({unavailable: 'GPU-posed facial fibers have no validated current CPU positions.'})
          }
        : item
    })
  }
  return commands.humanoit_inspect_geometry.outputSchema.parse(report('editor', rows, query))
}

// Measures the fitted body on its native CPU surface, before UV duplication and trimming.
export function inspectFigure(ctx,query){
  const {figure}=ctx.stage,model=ctx.stage.model??ctx.model
  const items = Array.of()
  function visit(node,path,parent,visible){
    const body=node===figure.mesh,id=body?'body':path
    visible=visible&&node.visible
    const entry={id,path,parent,name:label(node.name),visible,
      localMatrix:node.matrix.toArray(),worldMatrix:node.matrixWorld.toArray()}
    items.push(entry)
    if(node.isMesh){
      const g=body?figure.geometry:node.geometry,pos=g?.attributes.position
      const materials=Array.isArray(node.material)?node.material:[node.material]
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
          collect({world,index:g.index?.array,uv,maps,texture,unresolvedBaseColor:slots.some(slot=>slot.map===null),
            materialScanTruncated:materials.length>slots.length,draws:Array.isArray(node.material)?g.groups.length:1,
            rig:editorRig(body?ctx.body:null,model,node,pos.count),
            anatomy:body&&ctx.body.engine==='epic'?()=>anatomy(ctx.body,model,node.matrixWorld):null})
        }
        return {...inspectSurface({local,world,index:g.index?.array,bind},query,detail),
          surface:body?'native fitted body':'CPU buffer',normal:!!g.attributes.normal,tangent:!!g.attributes.tangent,
          uv:Object.keys(g.attributes).filter(k=>/^uv\d{0,4}$/.test(k)).slice(0,8),
          materials:materials.slice(0,detail?8:1).map(m=>material(m)),materialCount:materials.length,
          finishes: liveMaterials.finishes(collect, materials, node),
          ...(detail&&{groups:g.groups.slice(0,16).map(({start,count,materialIndex})=>[start,count,materialIndex]),
            skin:body?bodyRig(ctx.body,model,query,pos.count):node.skeleton?{joints:node.skeleton.bones.length}:null,
            morphs:Object.entries(node.morphTargetDictionary??{}).slice(0,16).map(([name,i])=>[label(name),node.morphTargetInfluences[i]])})}
      }
    }
    node.children.forEach((child,i)=>visit(child,path+'/'+i,id,visible))
  }
  visit(figure.group,'figure',null,true)
  return figureReport(figure, items, query)
}
