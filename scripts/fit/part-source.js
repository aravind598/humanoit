import {Box3,Vector3} from 'three'
import {chunks} from '../../src/rig/sparse.js'
import {readLocalGLB} from '../../src/wardrobe/import.js'
import {createGarment,packWardrobe} from '../../src/clothing/wardrobe.js'
import {checkRigidObject} from '../../src/clothing/project-geometry.js'

/** @typedef {number[]|Uint8Array|Uint16Array|Uint32Array} Corners */
/** @typedef {{id:string,node:string,role:string|null,material:string}} Source */
/** @typedef {Source & {kind:'primitive'|'index island'|'mask'|'remainder',triangles:number,
 * minMm:number[],maxMm:number[],color:string,packet:(anchor:string,name:string)=>NonNullable<ReturnType<typeof packWardrobe>>}} Piece */
/** @typedef {{selected:Piece,rest:Piece,sharedVertices:number}} Partition */
/** @typedef {Piece & {partition?:(faces:unknown)=>Promise<Partition>,warning?:string}} Candidate */

// Index connectivity only. Never weld seams or infer roles from proximity.
/** @param {Corners} indices @param {number} count */
function islands(indices,count){
  const parent=Array.from({length:count},(_,i)=>i)
  /** @param {number} i */
  function root(i){
    while(parent[i]!==i)i=parent[i]=parent[parent[i]]
    return i
  }
  for(let i=0;i<indices.length;i+=3){
    const a=root(indices[i])
    parent[root(indices[i+1])]=a
    parent[root(indices[i+2])]=a
  }
  return [...Map.groupBy(indices,root).values()]
}

export const maxSourceBytes=32_000_000
/** @param {Uint8Array<ArrayBuffer>} bytes
 * @returns {Promise<(Candidate | (Source & {blocked:string}))[]>}
 * @throws {Error} Invalid, unsupported or over-budget GLB.
 */
export async function inspectParts(bytes){
  if(!(bytes instanceof Uint8Array)||!(bytes.buffer instanceof ArrayBuffer)||bytes.length<28||bytes.length>maxSourceBytes)
    throw Error('Choose a binary GLB up to 32 MB.')
  const {json}=chunks(bytes)
  if(json.asset?.version!=='2.0'||json.buffers?.length!==1||json.buffers[0].uri!=null||
    json.animations?.length||json.images?.length||json.extensionsUsed?.length||json.extensionsRequired?.length)
    throw Error('Use a static GLB without images or extensions. Keep the original for its materials and motion.')
  if(json.meshes?.some(m=>m.primitives.some(p=>p.mode!==undefined&&p.mode!==4)))
    throw Error('Use triangle primitives.')
  // Sparse accessors and repeated instances can expand far beyond the file size.
  if(json.nodes?.length>10000||json.accessors?.some(a=>a.sparse||!Number.isSafeInteger(a.count)||a.count<1||a.count>240000))
    throw Error('Use ordinary, bounded GLB accessors.')
  const count=json.nodes?.reduce((n,node)=>n+(json.meshes?.[node.mesh]?.primitives.length??0),0)
  if(count>256)throw Error('Review up to 256 primitives at once.')
  const scene=await readLocalGLB(bytes)
  const digest=await crypto.subtle.digest('SHA-256',bytes)
  const source=Array.from(new Uint8Array(digest,0,8),x=>x.toString(16).padStart(2,'0')).join('')
  /** @type {(Candidate | (Source & {blocked:string}))[]} */
  const parts=[]
  let order=0,corners=0
  scene.traverse(mesh=>{
    if(!mesh.isMesh)return
    const {geometry:g,material,matrixWorld}=mesh
    const {position,uv}=g.attributes
    corners+=g.index?.count??position?.count??0
    if(corners>1_200_000)throw Error('Review up to 400,000 triangles at once.')
    const id='p'+source+'-'+order++
    const node=mesh.userData.name||mesh.parent?.userData.name||mesh.name
    const role=mesh.userData.role??mesh.parent?.userData.role
    const label=s=>typeof s==='string'?s.trim().slice(0,80):''
    const meta={node:label(node),role:label(role)||null,material:label(material.name)}
    if(mesh.isSkinnedMesh||mesh.isInstancedMesh||mesh.morphTargetInfluences||g.attributes.skinWeight||
      g.attributes.skinIndex||g.attributes.color||material.map||material.transparent||material.alphaTest||
      position?.itemSize!==3||position.count>40000||g.index?.count>240000||!matrixWorld.determinant()||
      uv&&(uv.count!==position.count||uv.itemSize!==2)){
      parts.push({id,...meta,blocked:'Use an opaque, unskinned, flat-color project mesh within project limits.'})
      return
    }
    const indices=g.index?.array??Array.from({length:position.count},(_,i)=>i)
    if(!indices.length||indices.length%3||indices.some(i=>!Number.isInteger(i)||i<0||i>=position.count))
      throw Error('Invalid triangle indices.')
    const groups=g.index?islands(indices,position.count):[]
    /** @param {string} key @param {Corners} triangles @param {Piece['kind']} kind @returns {Piece} */
    function make(key,triangles,kind){
      const box=new Box3(),v=new Vector3()
      for(const i of triangles)box.expandByPoint(v.fromBufferAttribute(position,i).applyMatrix4(matrixWorld).multiplyScalar(1000))
      if(![...box.min.toArray(),...box.max.toArray()].every(Number.isFinite))throw Error('Invalid part bounds.')
      const color='#'+material.color.getHexString()
      return {id:key,...meta,kind,triangles:triangles.length/3,minMm:box.min.toArray(),maxMm:box.max.toArray(),
        color,packet(anchor,name){
          if(typeof name!=='string'||!name.trim()||name.length>80)throw Error('Confirm a label of 1 to 80 characters.')
          const part={region:key,positions:[],indices:[],...(uv&&{uv:[]})},used=new Map()
          for(const i of triangles){
            if(!used.has(i)){
              used.set(i,used.size)
              v.fromBufferAttribute(position,i).applyMatrix4(matrixWorld).multiplyScalar(1000)
              part.positions.push(v.x,v.y,v.z)
              if(uv)part.uv.push(1000*uv.getX(i),1000*uv.getY(i))
            }
            part.indices.push(used.get(i))
          }
          if(matrixWorld.determinant()<0){
            const a=part.indices
            for(let i=0;i<a.length;i+=3)[a[i+1],a[i+2]]=[a[i+2],a[i+1]]
          }
          const flexible=anchor==='garment'
          const item=createGarment(flexible?'projectGarment':'projectProp',
            {id:key,name,geometry:{version:1,...(!flexible&&{anchor}),parts:[part]}})
          if(!flexible)checkRigidObject(item)
          for(const region of Object.values(item.regions))region.material.color=color
          return packWardrobe({items:[item],selected:key})
        }}
    }
    /** @type {Candidate} */
    const primitive=make(id,indices,'primitive')
    // Face numbers are always relative to the complete primitive.
    primitive.partition=async faces=>{
      if(!Array.isArray(faces)||faces.length>=indices.length/3)throw Error('Choose fewer faces than the whole primitive.')
      const mask=new Set(faces)
      if(!mask.size||mask.size!==faces.length||
        faces.some(i=>!Number.isInteger(i)||i<0||i>=indices.length/3))
        throw Error('Choose unique triangle numbers and leave at least one triangle outside the mask.')
      const inside=[],outside=[],vertices=new Set()
      for(let i=0;i<indices.length;i++){
        if(mask.has(Math.floor(i/3))){
          inside.push(indices[i])
          vertices.add(indices[i])
        }else outside.push(indices[i])
      }
      const bytes=new TextEncoder().encode([...mask].sort((a,b)=>a-b).join(','))
      const hash=await crypto.subtle.digest('SHA-256',bytes)
      const tag=Array.from(new Uint8Array(hash,0,6),x=>x.toString(16).padStart(2,'0')).join('')
      return {sharedVertices:new Set(outside.filter(i=>vertices.has(i))).size,
        selected:make(id+'-m'+tag,inside,'mask'),rest:make(id+'-r'+tag,outside,'remainder')}
    }
    parts.push(primitive)
    if(groups.length>256){primitive.warning='Too many index islands. Use a reviewed face mask.';return}
    if(groups.length>1)groups.forEach((group,i)=>parts.push(make(id+'-'+i,group,'index island')))
  })
  return parts
}
