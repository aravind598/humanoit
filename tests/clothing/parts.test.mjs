import test from 'node:test'
import assert from 'node:assert/strict'
import {chunks,writeGlb} from '../../src/rig/sparse.js'
import {inspectParts} from '../../scripts/fit/part-source.js'
import {normalizeWardrobe,packWardrobe,PartReplacementError,replaceProjectPart} from '../../src/clothing/wardrobe.js'
import {commands as imports} from '../../src/automation/garment-import-protocol.js'
import {textileMaps} from '../../src/clothing/project-textile.js'
import {poseProjectGeometry} from '../../src/clothing/project-geometry.js'

// Two adjacent quads share an edge. The second primitive uses disconnected indices.
function fixture(){
  const positions=new Float32Array([0,0,0,.05,0,0,.1,0,0,0,.05,0,.05,.05,0,.1,.05,0])
  const uv=new Float32Array([0,0,.5,0,1,0,0,1,.5,1,1,1])
  const fused=new Uint16Array([0,1,3,1,4,3,1,2,4,2,5,4])
  const locks=new Uint16Array([0,1,3,2,5,4])
  const arrays=[positions,uv,fused,locks]
  let byteLength=0
  const bufferViews=arrays.map(a=>{
    const byteOffset=byteLength
    byteLength+=a.byteLength
    return {buffer:0,byteOffset,byteLength:a.byteLength}
  })
  const accessors=arrays.map((a,i)=>({bufferView:i,componentType:i<2?5126:5123,
    type:['VEC3','VEC2','SCALAR','SCALAR'][i],count:a.length/[3,2,1,1][i],
    ...(!i&&{min:[0,0,0],max:[.1,.05,0]})}))
  const names=['Fused','Hair locks','Garment']
  const meshes=names.map((name,i)=>({name,primitives:[{attributes:{POSITION:0,TEXCOORD_0:1},indices:i===1?3:2}]}))
  const nodes=names.map((name,mesh)=>({name,mesh,translation:mesh===2?[.32,1.35,.07]:[.1,0,0],scale:[-1,1,1]}))
  return writeGlb({asset:{version:'2.0'},scene:0,scenes:[{nodes:[0,1,2]}],meshes,nodes,
    buffers:[{byteLength}],bufferViews,accessors},Buffer.concat(arrays.map(a=>Buffer.from(a.buffer))))
}

test('reviewable partition preserves seam, UV, winding, complete coverage and source',async()=>{
  const bytes=fixture(),original=bytes.slice()
  const parts=await inspectParts(bytes)
  assert.ok(parts.every(p=>'packet' in p))
  assert.equal(parts.length,5)
  assert.equal(parts.filter(p=>p.kind==='index island').length,2)
  const [p]=parts
  const {selected,rest,sharedVertices}=await p.partition([1,0])
  assert.equal(sharedVertices,2)
  assert.equal(selected.triangles+rest.triangles,4)
  assert.equal((await p.partition([0,1])).selected.id,selected.id)
  for(const bad of [[],[0,0],[-1],[4],[0,1,2,3]])await assert.rejects(p.partition(bad))
  const packet=selected.packet('head','Cross')
  const w=normalizeWardrobe(packet)
  const part=w.items[0].geometry.parts[0]
  assert.deepEqual(part.indices.slice(0,3),[0,2,1])
  assert.deepEqual(part.uv.slice(0,6),[0,0,500,0,0,1000])
  assert.equal(part.positions[0],100)
  w.items[0].visible=false
  w.items[0].regions.whole.fit.turn=30
  const next=rest.packet('head','Patch').items[0]
  const untouched=structuredClone(w)
  assert.throws(()=>replaceProjectPart(w,selected.id,rest.packet('neck_01','Patch').items[0]),PartReplacementError)
  assert.throws(()=>replaceProjectPart(w,selected.id,{...next,name:'Left sleeve'}),/projectGarment/)
  assert.throws(()=>replaceProjectPart(w,'missing',next),/Select a garment/)
  assert.deepEqual(w,untouched)
  replaceProjectPart(w,selected.id,next)
  assert.equal(w.items[0].name,'Cross')
  assert.equal(w.items[0].visible,false)
  assert.equal(w.items[0].regions.whole.fit.turn,30)
  assert.equal(w.items[0].geometry.parts[0].region,rest.id)
  assert.deepEqual(normalizeWardrobe(packWardrobe(w)),w)
  const garment=parts.at(-1).packet('garment','Garment').items[0]
  assert.equal(garment.type,'projectGarment')
  assert.throws(()=>replaceProjectPart(w,selected.id,garment))
  assert.deepEqual(bytes,original)
  const posed=new Float32Array(3)
  poseProjectGeometry({positions:[1,0,0]},{joints:[0,0,0],rotations:[0,0,0,1]},
    {joints:[1,2,3],rotations:[0,0,1,0]},{jointNames:['head']},posed,w.items[0])
  assert.deepEqual([...posed],[0,2,3])
})

test('part operations are opt-in and the original wardrobe schemas remain strict',async()=>{
  const {commands,permission}=await import('../../src/automation/protocol.js')
  const version=crypto.randomUUID(),id='cross'
  const chunk={offset:0,data:'AQ==',final:true}
  const packet={version,format:'garment.json',chunk}
  const parse=(key,args)=>commands['humanoit_'+key].inputSchema.safeParse(args).success
  assert.ok(parse('import_garment',packet))
  assert.ok(!parse('import_garment',{...packet,replaceId:id}))
  assert.ok(parse('adjust_garment',{version,id,visible:false}))
  assert.ok(!parse('adjust_garment',{version,id,select:true}))
  assert.ok(!parse('adjust_garment',{version,id,label:'Emblem'}))
  assert.ok(parse('edit_part',{version,id,select:true,label:'Emblem'}))
  assert.ok(!parse('edit_part',{version,id,label:' '}))
  assert.ok(!parse('edit_part',{version,id}))
  assert.ok(parse('replace_part',{version,id,chunk}))
  assert.ok(!parse('replace_part',{version,id,chunk,path:'file.json'}))
  assert.ok(!parse('replace_part',{version,chunk}))
  const receipt=imports.humanoit_replace_part.outputSchema
  assert.deepEqual(receipt.parse({version,id}),{version,id})
  assert.deepEqual(receipt.parse({version,nextOffset:4}),{version,nextOffset:4})
  for(const bad of [{version},{version,id,nextOffset:4},{version,nextOffset:-1},{version,id,path:'local'}])
    assert.ok(!receipt.safeParse(bad).success)
  for(const key of ['list_parts','edit_part','replace_part','restore_part'])
    assert.equal(permission('humanoit_'+key,{}),'control')
})

test('a flexible replacement preserves the worn slot and coverage and survives native packing',async()=>{
  const [source,,replacement]=await inspectParts(fixture())
  assert.ok('packet' in source&&'packet' in replacement)
  const first=source.packet('garment','Sleeve')
  const wardrobe=normalizeWardrobe(first)
  const original=wardrobe.items[0]
  original.baseCoverage='top'
  original.visible=false
  const next=replacement.packet('garment','Different').items[0]
  replaceProjectPart(wardrobe,original.id,next)
  const current=wardrobe.items[0]
  assert.equal(current.id,original.id)
  assert.equal(current.name,'Sleeve')
  assert.equal(current.visible,false)
  assert.equal(current.baseCoverage,'top')
  assert.deepEqual(current.geometry,next.geometry)
  assert.deepEqual(normalizeWardrobe(packWardrobe(wardrobe)),wardrobe)
})

test('invalid, too large and unsafe GLBs cannot become replacement packets',async()=>{
  const {json,bin}=chunks(fixture())
  const change=alter=>{
    const doc=structuredClone(json)
    alter(doc)
    return inspectParts(writeGlb(doc,bin))
  }
  await assert.rejects(inspectParts(new Uint8Array(10)),/binary GLB/)
  await assert.rejects(change(d=>d.animations=[{}]),/static GLB/)
  await assert.rejects(change(d=>d.images=[{uri:'material.png'}]),/static GLB/)
  await assert.rejects(change(d=>d.accessors[0].count=240001),/bounded GLB/)
  await assert.rejects(change(d=>d.meshes[0].primitives[0].mode=1),/triangle primitives/)
  await assert.rejects(change(d=>{
    d.nodes=Array.from({length:257},()=>({mesh:0}))
    d.scenes[0].nodes=d.nodes.map((_,i)=>i)
  }),/256 primitives/)
  const [blocked]=await change(d=>d.nodes[0].scale=[0,1,1])
  assert.ok('blocked' in blocked&&blocked.blocked&&!('packet' in blocked))
  const [first]=await inspectParts(fixture())
  const [changed]=await change(d=>d.nodes[0].translation[0]+=.01)
  assert.ok('packet' in first&&first.partition)
  assert.notEqual(changed.id,first.id)
  assert.throws(()=>first.packet('head',' '),/label/)
  await assert.rejects(first.partition([0.5]),/triangle numbers/)
  await assert.rejects(first.partition(['1']),/triangle numbers/)
})

test('a reviewed fabric mask can return with new dye and embedded twill, leaving its seam partner intact',async()=>{
  const bytes=fixture(),original=bytes.slice()
  const garment=(await inspectParts(bytes)).at(-1)
  assert.ok('partition' in garment&&garment.partition)
  const {selected,rest,sharedVertices}=await garment.partition([0,1])
  assert.equal(sharedVertices,2)
  const packet=selected.packet('garment','Left arm fabric')
  const wardrobe=normalizeWardrobe(packet)
  wardrobe.items.push(normalizeWardrobe(rest.packet('garment','Neighbor')).items[0])
  const before=structuredClone(wardrobe)
  const edited=normalizeWardrobe(packet).items[0]
  const keys=['colorMap','normalMap','roughnessMap','occlusionMap']
  Object.assign(edited.regions[selected.id].material,textileMaps('twill',keys),{color:'#187586',mapScale:32})
  replaceProjectPart(wardrobe,selected.id,edited)
  const archive=packWardrobe(wardrobe)
  assert.equal(archive.maps.length,4)
  const [left,neighbor]=normalizeWardrobe(archive).items
  assert.deepEqual(left.geometry,before.items[0].geometry)
  assert.deepEqual(neighbor,before.items[1])
  const material=left.regions[selected.id].material
  assert.equal(material.color,'#187586')
  for(const key of keys)assert.ok(material[key].startsWith('data:image/png;base64,'))
  assert.deepEqual(bytes,original)
})
