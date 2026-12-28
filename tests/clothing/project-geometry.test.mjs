import assert from 'node:assert/strict'
import test from 'node:test'
import {Box3,BufferAttribute,BufferGeometry,Matrix4,Mesh,Quaternion,Vector3} from 'three'
import {addGarmentPreset,garmentPresets} from '../../src/clothing/atelier.js'
import {cutPanels,refitStretch} from '../../src/clothing/stretch-fit.js'
import {poseProjectGeometry} from '../../src/clothing/project-geometry.js'
import {addGarment,createGarment,duplicateGarment,editRegion,normalizeWardrobe,packWardrobe,resetGarment,resetRegion} from '../../src/clothing/wardrobe.js'
import {underLayer} from '../../src/clothing/definitions.js'

function shoes(){
  return {version:1,closed:true,shoe:{sections:[
    [-52,12,50,0,-4],[-30,35,54,21,-4],[24,38,31,35,-5],[70,43,29,38,-6],
    [110,52,47,0,-9,3],[150,46,39,0,-9,2],[195,2,4,0,-7]],
    heel:{from:-45,to:0,bottom:-9,taper:.68}}}
}
const trim=()=>({region:'detail',positions:[0,0,0,12,0,0,0,10,0],indices:[0,1,2],uv:[0,0,12,0,0,10]})
const prop=()=>({version:1,parts:[trim()],anchor:'head'})
const approx=(a,b,tol=1e-6)=>assert.ok(Math.abs(a-b)<tol,a+' ≠ '+b)
const roundtrip=wardrobe=>normalizeWardrobe(JSON.parse(JSON.stringify(packWardrobe(wardrobe))))

test('custom footwear travels with the project and hides competing shoes in either order',()=>{
  const s={look:{}}
  const boots=addGarmentPreset(s,'boots')
  const geometry=shoes()
  const pumps=addGarment(s.wardrobe,'projectShoes',{geometry,name:'Private pair',
    regions:{upper:{material:{color:'#863522'}}}})
  assert.ok(!garmentPresets.some(item=>item.type==='projectShoes'||item.type==='projectProp'))
  assert.ok(!boots.visible&&pumps.visible)
  assert.equal(underLayer(s.look,s.wardrobe.items).closedFootwear,true)
  assert.equal(pumps.regions.upper.material.color,'#863522')
  editRegion(pumps,'whole','fit','length',107)
  editRegion(pumps,'lining','material','opacity',.5)
  assert.equal(underLayer(s.look,s.wardrobe.items).closedFootwear,undefined)
  assert.deepEqual(roundtrip(s.wardrobe),s.wardrobe)
  resetRegion(pumps,'whole')
  assert.equal(pumps.regions.whole.fit.length,100)
  assert.equal(pumps.regions.lining.material.opacity,1)
  const copy=duplicateGarment(s.wardrobe,pumps.id)
  copy.geometry.shoe.sections[0][2]=12
  assert.deepEqual(pumps.geometry.shoe,geometry.shoe)
  assert.deepEqual(resetGarment(s.wardrobe,pumps.id).geometry.shoe,geometry.shoe)
  addGarmentPreset(s,'highTops')
  assert.equal(s.wardrobe.items.filter(i=>i.visible).length,1)
  const first=addGarment(s.wardrobe,'projectProp',{geometry:prop()})
  addGarment(s.wardrobe,'projectProp',{geometry:prop()})
  assert.ok(first.visible)
  assert.deepEqual(roundtrip(s.wardrobe),s.wardrobe)
})

function synthetic(){
  const jointNames=['foot_l','ball_l','foot_r','ball_r','head']
  const positions=[],joints=[],triangles=[]
  for(const sign of [1,-1]){
    joints.push(sign*.125,.077,0,sign*.125,.04,.122)
    const start=positions.length/3
    for(const [x,y,z] of [[-.0455,0,.12],[.0455,0,.12],[0,.04,-.045],[0,.012,.176]])
      positions.push((.125+x)*sign,y,z)
    for(const [a,b,c] of [[0,1,2],[1,0,3],[2,1,3],[0,2,3]])triangles.push(start+a,start+b,start+c)
  }
  joints.push(0,1.55,0)
  return {
    body:{jointNames,triangles:Uint32Array.from(triangles)},
    frame:{positions:Float32Array.from(positions),stature:169,joints:Float32Array.from(joints),
      rotations:Float32Array.from(jointNames.flatMap(()=>[0,0,0,1]))}
  }
}

test('one left last creates a mirrored pair with aligned heels, independent refits and mapped material groups',()=>{
  const {body,frame}=synthetic()
  const geometry={...shoes(),parts:[trim()]}
  const item=createGarment('projectShoes',{geometry})
  const cut=cutPanels(body,frame,item)
  assert.deepEqual(cut.groups.map(g=>g.name),['upper','lining','sole','heel','detail'])
  const n=cut.positions.length/2
  for(let i=0;i<n;i+=3){
    approx(cut.positions[i],-cut.positions[i+n])
    approx(cut.positions[i+1],cut.positions[i+n+1])
    approx(cut.positions[i+2],cut.positions[i+n+2])
  }
  const left=cut.positions.slice(0,n)
  const minY=name=>Math.min(...cut.regions.map((region,i)=>region===name?cut.positions[i*3+1]:Infinity))
  approx(minY('sole'),-.009)
  approx(minY('heel'),-.009)
  approx(Math.max(...left.filter((_,i)=>i%3===2)),.195)
  assert.equal(cut.indices.length%3,0)
  assert.ok(cut.indices.every(i=>i<cut.positions.length/3))
  assert.equal(new Set(cut.indices).size,cut.positions.length/3)
  for(const g of cut.groups)for(let i=0;i<g.count/2;i+=3){
    const id=g.start+i,other=id+g.count/2
    assert.deepEqual([0,1,2].map(k=>cut.indices[id+k]+n/3),[0,2,1].map(k=>cut.indices[other+k]))
  }
  const frame2=structuredClone(frame)
  frame2.positions[3*3+2]=.2112
  const other=cutPanels(body,frame2,item)
  assert.deepEqual(cut.indices,other.indices)
  assert.deepEqual(cut.positions.slice(n),other.positions.slice(n))
  approx(Math.max(...other.positions.slice(0,n).filter((_,i)=>i%3===2)),.234)
  const refit=refitStretch(body,frame2,item)
  assert.deepEqual(refit.positions,other.positions)
  assert.ok(refit.base.every(Number.isFinite))
  assert.equal(refit.occlusion.length,other.regions.length)
  editRegion(item,'whole','fit','length',110)
  const longer=cutPanels(body,frame,item)
  approx(Math.max(...longer.positions.filter((_,i)=>i%3===2)),.2145)
})

test('object and shoe points follow their assigned joint and preserve rigid distances',()=>{
  const {body,frame}=synthetic()
  const next=structuredClone(frame)
  const angle=new Quaternion().setFromAxisAngle(new Vector3(0,0,1),Math.PI/2)
  angle.toArray(next.rotations,4*4)
  next.joints[12]=.02
  const item=createGarment('projectProp',{geometry:prop()})
  const cut=cutPanels(body,frame,item)
  const posed=cut.positions.slice()
  poseProjectGeometry(cut,frame,next,body,posed,item)
  approx(posed[0],.02)
  approx(posed[3],.02)
  approx(posed[4],1.562)
  approx(posed[6],.01)
  approx(cut.uv[2],.012)
  const pair=createGarment('projectShoes',{geometry:shoes()})
  const both=cutPanels(body,frame,pair),moved=both.positions.slice()
  next.joints[1]+=.125
  poseProjectGeometry(both,frame,next,body,moved,pair)
  const half=moved.length/2
  assert.deepEqual(moved.slice(half),both.positions.slice(half))
  for(let i=1;i<half;i+=3)approx(moved[i]-both.positions[i],.125)
})

test('reject malformed, unbounded and unsupported mesh recipes before changing an outfit',()=>{
  const invalid=[
    undefined,{}, {...prop(),anchor:'other'}, {...prop(),version:3},{...prop(),parts:[]},
    {...prop(),parts:Array(25).fill(trim())},
    ...[{region:'__proto__'},{region:'whole'},{indices:[0,1,3]},{indices:[0,0,0]},
      {positions:Array(120003).fill(1)},{positions:[0,0,0,0,1,0,0,0,NaN]},
      {positions:[0,0,0,0,1,0,0,0,5000]},{uv:[1,2]}].map(v=>({...prop(),parts:[{...trim(),...v}]}))
  ]
  for(const geometry of invalid){
    const s={look:{}}
    addGarmentPreset(s,'boots')
    assert.throws(()=>addGarment(s.wardrobe,'projectProp',{geometry}))
    assert.equal(s.wardrobe.items.length,1)
    assert.equal(s.wardrobe.items[0].visible,true)
  }
  for(const change of [s=>s.closed='yes',s=>s.shoe.sections.reverse(),s=>s.shoe.sections[0][3]=1,
    s=>s.shoe.sections[2][3]=99,s=>s.shoe.heel.taper=0,s=>s.shoe.heel.bottom=-1]){
    const geometry=shoes()
    change(geometry)
    assert.throws(()=>createGarment('projectShoes',{geometry}))
  }
  const extra={...prop(),script:'untrusted',parts:[{...trim(),url:'https://example.invalid/file'}]}
  assert.deepEqual(createGarment('projectProp',{geometry:extra}).geometry,prop())
})

test('a project garment binds independently to two moving surfaces after reopening',async()=>{
  const {createTailored}=await import('../../src/clothing/tailored.js')
  const {body,frame}=synthetic()
  body.jointNames.push('hand_l','upperarm_l')
  frame.joints=Float32Array.from([...frame.joints,.7,1,0,.2,1,0])
  // Skin each patch to an independent neutral root. Supply the rig names
  // used by the real fitting poser without requiring a character package.
  const {templates,templateRotations}=await import('../../src/posing/templates.js')
  const channels=Object.values(templates).flatMap(t=>Object.keys(templateRotations(t)))
  body.jointNames=[...new Set([...body.jointNames,'patchA','patchB',...channels])]
  while(body.jointNames.length<342)body.jointNames.push('joint'+body.jointNames.length)
  body.parents=body.jointNames.map(()=>-1)
  body.anchor=frame.restPositions=frame.positions
  const joints=new Float32Array(3*body.jointNames.length)
  joints.set(frame.joints)
  frame.joints=joints
  frame.rotations=Float32Array.from(body.jointNames.flatMap(()=>[0,0,0,1]))
  frame.rest={positions:frame.positions,joints,rotations:frame.rotations}
  frame.skin={offsets:[0,1,2,3,4,5,6,7,8],jointIds:[7,7,7,7,8,8,8,8],weights:Array(8).fill(1)}
  const geometry={version:1,parts:[{region:'fabric',positions:[125,70,0,-125,70,0,125,80,15],indices:[0,1,2]}]}
  assert.throws(()=>createGarment('projectGarment',{geometry:{...geometry,anchor:'head'}}),/anchor/)
  const original=createGarment('projectGarment',{geometry,baseCoverage:'both'})
  const [item]=roundtrip({items:[original],selected:original.id}).items
  assert.deepEqual(item,original)
  assert.equal(underLayer({},[item]).meshTop,true)
  const layer=createTailored(body,item,{identity:()=>frame})
  layer.update(frame,item,0)
  // Sample the actual solved mesh. Reopening or disposal must not revive a previous face reader.
  /** @type {unknown} */
  const owner = item
  /** @type {(value: unknown) => value is {readonly id: string}} */
  const identified = value =>
    typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string'
  assert.ok(identified(owner))
  const site = {owner: owner.id, version: 'worn', part: 0, triangle: 0, region: 'fabric', sites: [0, 1, 2]}
  const resolve = () => ({version: 'worn', items: [owner]})
  const review = layer.reviewFace(site, resolve)
  assert.ok(review.kind === 'reviewed')
  approx(layer.positions[0],.125)
  approx(layer.positions[3],-.125)
  for(const delta of [.1,-.03,0]){
    const pose=structuredClone(frame)
    for(let i=1;i<12;i+=3)pose.positions[i]+=delta
    layer.update(pose,item,0)
    approx(layer.positions[1],.07+delta)
    approx(layer.positions[4],.07)
    approx(layer.positions[7],.08+delta)
  }
  const translated={...frame,positions:frame.positions.slice(),joints:joints.slice()}
  for(const array of [translated.positions,translated.joints])
    for(let i=2;i<array.length;i+=3)array[i]+=.2
  layer.update(translated,item,0)
  const fresh=createTailored(body,item)
  fresh.update(translated,item,0)
  approx(layer.positions[2],.2)
  assert.deepEqual(fresh.positions,layer.positions)
  const moved = review.sample()
  assert.ok(moved.kind === 'ready')
  approx(new Vector3(0.125, 0.07, 0).applyMatrix4(moved.transform).z, 0.2)
  const broken = createTailored(body, item, {identity: () => frame})
  assert.throws(() => {
    broken.update({}, item, 0)
  })
  const failed = broken.reviewFace(site, resolve)
  broken.update(frame, item, 0)
  assert.equal(broken.reviewFace(site, resolve).kind, 'reviewed')
  broken.dispose()
  fresh.dispose()
  const meshes = layer.group.children.slice()
  layer.dispose()
  assert.equal(review.sample().kind, 'unavailable')
  layer.group.add(...meshes)
  assert.deepEqual([failed.kind, review.sample().kind], ['unavailable', 'unavailable'])
})

test('rigid suit hardware remains importable and mislabeled garments leave the outfit alone',()=>{
  const wardrobe={items:[]}
  const buttons=addGarment(wardrobe,'projectProp',{geometry:prop(),name:'Suit buttons'})
  assert.throws(()=>addGarment(wardrobe,'projectProp',{geometry:prop(),name:'Tailored suit'}),/projectGarment/)
  assert.deepEqual(wardrobe.items,[buttons])
})

test('a buried project prop keeps its shape when updated and previewed, and reports the overlap',async()=>{
  const {createTailored}=await import('../../src/clothing/tailored.js')
  const {body,frame}=synthetic()
  body.jointNames.push('hand_l','upperarm_l')
  // Spread arms, so the fitter uses this pose as it is. The head joint sits inside the closed right foot.
  const joints=Float32Array.from([...frame.joints,.7,1,0,.2,1,0])
  joints.set([-.125,.012,.09],3*body.jointNames.indexOf('head'))
  const posed={...frame,joints,restPositions:frame.positions}
  const wearer={...body,anchor:frame.positions}
  const item=createGarment('projectProp',{geometry:prop()})
  const authored=cutPanels(wearer,posed,item).positions
  const layer=createTailored(wearer,item,{identity:()=>posed})
  layer.update(posed,item,0)
  assert.deepEqual(layer.positions,authored)
  assert.match(String(layer.group.userData.fitStatus),/^Overlaps body [1-9]\d* mm$/u)
  assert.ok(layer.previewSurface)
  const shown=new Box3().setFromObject(layer.group,true)
  layer.previewSurface({delta:new Float32Array(posed.positions.length).fill(.01),scale:1})
  assert.deepEqual(new Box3().setFromObject(layer.group,true),shown)
  layer.dispose()
}).catch(assert.ifError)

// Deliberately use the actual rigid tailored layer and synthetic spread-arm identity; no body package.
test('a surface child stages only the current owned native prop cut', async () => {
  const {createTailored} = await import('../../src/clothing/tailored.js'),
    {readSurfaceAttachment} = await import('../../src/clothing/surface-attachment.ts'),
    {bindOffset} = await import('../../src/clothing/surface-pose.ts'),
    {body, frame} = synthetic()
  body.jointNames.push('hand_l', 'upperarm_l')
  const joints = Float32Array.from([...frame.joints, 0.7, 1, 0, 0.2, 1, 0]),
    reference = {...frame, joints, stature: 175, restPositions: frame.positions},
    wearer = {...body, anchor: frame.positions},
    item = createGarment('projectProp', {geometry: prop(), regions: {whole: {fit: {scale: 113, turn: 17}}}}),
    layer = createTailored(wearer, item, {identity: () => reference}),
    parent = new Matrix4().makeTranslation(0.04, 0.02, 0),
    currentPoints = () => {
      /** @type {unknown} */
      const value = layer.positions
      assert.ok(value instanceof Float32Array)
      return value
    }
  joints.set([-0.125, 0.012, 0.09], 12)
  const neutral = cutPanels(wearer, reference, item).positions
  assert.equal(layer.reviewAttachmentChild(item, reference).kind, 'unavailable')
  const posed = {...reference, positions: reference.positions.slice(), joints: reference.joints.slice(), rotations: reference.rotations.slice()}
  posed.positions[0] = (posed.positions[0] ?? 0) + 0.01
  posed.joints[13] = (posed.joints[13] ?? 0) + 0.03
  new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 6).toArray(posed.rotations, 16)
  layer.update(posed, item, 0)
  const jointPose = currentPoints().slice(),
    bind = layer.reviewAttachmentChild(item, posed)
  assert.ok(bind.kind === 'reviewed')
  for (let i = 0; i < neutral.length; i += 3) {
    const point = new Vector3().fromArray(neutral, i).applyMatrix4(bind.childFromRest)
    assert.ok(point.distanceTo(new Vector3().fromArray(jointPose, i)) < 1e-6)
  }
  const offset = bindOffset(parent, bind.childFromRest)
  assert.ok(offset.kind === 'bound')
  const attachment = globalThis.structuredClone(readSurfaceAttachment({version: 1, owner: 'parent', source: {parent: 'a'.repeat(64), child: 'b'.repeat(64)}, region: 'fabric', part: 0, triangle: 0, sites: [0, 1, 2], restOffset: offset.restOffset}))
  assert.equal(bind.apply(parent, attachment).kind, 'unavailable')
  const linked = {...item, surfaceAttachment: attachment}
  /** @param {unknown} [value] */
  const reviewAfterUpdate = (value = linked) => {
    layer.update(posed, value, 0)
    const reviewed = layer.reviewAttachmentChild(value, posed)
    assert.ok(reviewed.kind === 'reviewed')
    return reviewed
  }
  const live = reviewAfterUpdate()
  assert.equal(bind.apply(parent, attachment).kind, 'unavailable')
  assert.equal(live.apply(parent, attachment).kind, 'applied')
  for (let i = 0; i < jointPose.length; i++) {
    assert.ok(Math.abs((currentPoints()[i] ?? Number.NaN) - (jointPose[i] ?? Number.NaN)) < 1e-6)
  }
  const motion = new Matrix4().makeTranslation(0.1, 0.02, 0),
    mesh = layer.group.children.at(0)
  assert.ok(mesh instanceof Mesh)
  /** @type {unknown} */
  const geometry = mesh.geometry
  assert.ok(geometry instanceof BufferGeometry)
  /** @param {unknown} value */
  const buffer = value => {
    assert.ok(value instanceof BufferAttribute)
    return value
  }
  const positionAttribute = buffer(geometry.getAttribute('position')),
    uvAttribute = buffer(geometry.getAttribute('uv')),
    indexAttribute = buffer(geometry.getIndex())
  const uv = uvAttribute.array.slice(), indices = indexAttribute.array.slice(), bounds = geometry.boundingBox?.clone()
  assert.equal(live.apply(motion, attachment).kind, 'applied')
  assert.notDeepEqual(layer.positions, jointPose)
  assert.notDeepEqual(geometry.boundingBox, bounds)
  assert.ok(geometry.boundingSphere !== null)
  assert.ok(buffer(geometry.getAttribute('normal')).array.every(value => Number.isFinite(value)))
  assert.deepEqual(uvAttribute.array, uv)
  assert.deepEqual(indexAttribute.array, indices)
  // The native cut was originally fitted into the body. Moving to that exact rest placement
  // reports overlap; translating it clear recomputes and removes the stale warning.
  const restParent = bind.childFromRest.clone().invert().multiply(parent)
  assert.equal(live.apply(restParent, attachment).kind, 'applied')
  assert.match(String(layer.group.userData.fitStatus), /^Overlaps body [1-9]\d* mm$/u)
  const clearParent = new Matrix4().makeTranslation(0, 1, 0).multiply(restParent)
  assert.equal(live.apply(clearParent, attachment).kind, 'applied')
  assert.equal(layer.group.userData.fitStatus, undefined)
  const held = currentPoints().slice(), malformed = new Matrix4().makeScale(2, 1, 1)
  assert.equal(live.apply(malformed, attachment).kind, 'unavailable')
  assert.equal(live.apply(parent, {...attachment}).kind, 'unavailable')
  assert.deepEqual(currentPoints(), held)
  const originalX = attachment.restOffset.translation[0]
  assert.ok(Reflect.set(attachment.restOffset.translation, '0', originalX + 0.3))
  assert.equal(live.apply(parent, attachment).kind, 'unavailable')
  assert.deepEqual(currentPoints(), held)
  assert.ok(Reflect.set(attachment.restOffset.translation, '0', originalX))
  layer.group.visible = false
  assert.equal(live.apply(parent, attachment).kind, 'unavailable')
  assert.equal(layer.reviewAttachmentChild(linked, posed).kind, 'unavailable')
  layer.group.visible = true
  assert.equal(live.apply(parent, attachment).kind, 'unavailable')
  // Resume a completed solve before each independent buffer substitution control.
  const positioned = reviewAfterUpdate()
  geometry.setAttribute('position', new BufferAttribute(currentPoints().slice(), 3))
  assert.equal(positioned.apply(parent, attachment).kind, 'unavailable')
  assert.deepEqual(currentPoints(), jointPose)
  geometry.setAttribute('position', positionAttribute)
  assert.equal(positioned.apply(parent, attachment).kind, 'unavailable')
  const indexed = reviewAfterUpdate()
  geometry.setIndex(new BufferAttribute(indexAttribute.array.slice(), 1))
  assert.equal(indexed.apply(parent, attachment).kind, 'unavailable')
  geometry.setIndex(indexAttribute)
  // Native authored objects are mutable. A same-reference edit must not authorize the old cut.
  const stale = reviewAfterUpdate()
  assert.throws(() => editRegion(linked, 'whole', 'fit', 'scale', 125), /Unbind the surface attachment/u)
  // The editor now refuses that edit. Change the record in place, as a stray writer still could.
  assert.ok(Reflect.set(linked.regions.whole.fit, 'scale', 125))
  assert.equal(stale.apply(parent, attachment).kind, 'unavailable')
  assert.deepEqual(currentPoints(), jointPose)
  reviewAfterUpdate()
  assert.ok(Reflect.set(linked.regions.whole.fit, 'scale', 113))
  layer.update(posed, linked, 0)
  /** @type {unknown} */
  const authored = Reflect.get(linked, 'geometry')
  assert.ok(typeof authored === 'object' && authored !== null && 'parts' in authored && Array.isArray(authored.parts))
  /** @type {unknown} */
  const part = authored.parts.at(0)
  assert.ok(typeof part === 'object' && part !== null && 'positions' in part && 'indices' in part && 'uv' in part)
  for (const [target, key, changed] of [[authored, 'anchor', 'neck_01'], [part.positions, '0', 4], [part.indices, '0', 2], [part.uv, '0', 3]]) {
    assert.ok(typeof target === 'object' && target !== null && typeof key === 'string')
    const reviewed = reviewAfterUpdate()
    /** @type {unknown} */
    const original = Reflect.get(target, key)
    assert.ok(Reflect.set(target, key, changed))
    assert.equal(reviewed.apply(parent, attachment).kind, 'unavailable')
    layer.update(posed, linked, 0)
    assert.equal(layer.reviewAttachmentChild(linked, posed).kind, 'unavailable')
    assert.ok(Reflect.set(target, key, original))
  }
  const failed = reviewAfterUpdate()
  assert.throws(() => { layer.update({}, linked, 0) })
  assert.equal(failed.apply(parent, attachment).kind, 'unavailable')
  const recovered = reviewAfterUpdate()
  assert.equal(recovered.apply(clearParent, attachment).kind, 'applied')
  const unbound = reviewAfterUpdate(item)
  assert.deepEqual(currentPoints(), jointPose)
  assert.equal(recovered.apply(parent, attachment).kind, 'unavailable')
  const rebuilt = createGarment('projectProp', {geometry: prop(), regions: {whole: {fit: {scale: 125, turn: 17}}}})
  const final = reviewAfterUpdate(rebuilt)
  assert.equal(unbound.apply(parent, attachment).kind, 'unavailable')
  assert.equal(layer.reviewAttachmentChild(item, posed).kind, 'unavailable')
  const finalMesh = layer.group.children.at(0)
  assert.ok(finalMesh instanceof Mesh)
  layer.dispose()
  layer.group.add(finalMesh)
  assert.equal(layer.reviewAttachmentChild(rebuilt, posed).kind, 'unavailable')
  assert.equal(final.apply(parent, attachment).kind, 'unavailable')
}).catch(assert.ifError)

// Cached playback reads the reviewed corners from the drawn parent, so a section worker must keep
// the live cut's triangle order and vertex count through the sample it stores and decodes.
test('a motion sample keeps the reviewed cut order and count', async () => {
  const {createTailored} = await import('../../src/clothing/tailored.js'),
    {encodePreview} = await import('../../src/motion/preview-encode.js'),
    {previewDecoder} = await import('../../src/motion/preview-decode.js'),
    {body, frame} = synthetic()
  body.jointNames.push('hand_l', 'upperarm_l')
  const {templates, templateRotations} = await import('../../src/posing/templates.js')
  for (const template of Object.values(templates)) {
    body.jointNames.push(...Object.keys(templateRotations(template)).filter(name => !body.jointNames.includes(name)))
  }
  while (body.jointNames.length < 342) {
    body.jointNames.push(`joint${body.jointNames.length}`)
  }
  const joints = new Float32Array(3 * body.jointNames.length)
  joints.set([...frame.joints, 0.7, 1, 0, 0.2, 1, 0])
  const rotations = Float32Array.from(body.jointNames.flatMap(() => [0, 0, 0, 1])),
    rest = {positions: frame.positions, joints, rotations},
    reference = {...frame, joints, rotations, rest, restPositions: frame.positions, skin: {offsets: [0, 1, 2, 3, 4, 5, 6, 7, 8], jointIds: [7, 7, 7, 7, 8, 8, 8, 8], weights: [1, 1, 1, 1, 1, 1, 1, 1]}},
    wearer = {...body, anchor: frame.positions, parents: body.jointNames.map(() => -1)},
    item = createGarment('projectGarment', {geometry: {version: 1, parts: [{region: 'fabric', positions: [125, 70, 0, -125, 70, 0, 125, 180, 15, -125, 180, 0], indices: [0, 1, 2, 2, 1, 3]}]}}),
    cut = cutPanels(wearer, reference, item),
    worker = createTailored({...wearer, dynamicPreview: true}, item, {identity: () => reference})
  worker.update(reference, item, 0)
  const head = {anchor: joints, teeth: joints, eyeLeft: joints, eyeRight: joints, lashes: joints, raw: joints},
    encode = encodePreview()
  /** @type {unknown} */
  const sample = encode({...reference, head, dynamics: {loads: [0, 0]}}, worker.group.children.map(/** @param {unknown} mesh */ mesh => ({mesh, id: 'panel'})))
  assert.ok(typeof sample === 'object' && sample !== null && 'layout' in sample)
  const {layout} = sample
  assert.ok(typeof layout === 'object' && layout !== null && 'meshes' in layout && Array.isArray(layout.meshes))
  /** @type {unknown} */
  const drawn = layout.meshes.at(0)
  assert.ok(typeof drawn === 'object' && drawn !== null && 'index' in drawn && 'count' in drawn)
  assert.deepEqual(drawn.index, cut.indices)
  assert.equal(drawn.count, cut.positions.length / 3)
  Object.assign(sample, {id: 0})
  /** @type {unknown} */
  const decoded = previewDecoder({anchor: frame.positions, triangles: body.triangles}, [sample], [layout], 3, undefined, 0, [item])({index: 1, buffer: undefined, boundary: undefined, hidden: undefined})
  assert.ok(typeof decoded === 'object' && decoded !== null && 'positions' in decoded && Array.isArray(decoded.positions))
  assert.deepEqual(decoded.positions.at(6), worker.positions)
  worker.dispose()
}).catch(assert.ifError)
