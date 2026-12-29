import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import test from 'node:test'
import {Group,Mesh,MeshStandardMaterial} from 'three'
import {z} from 'zod'
import {toolCatalog} from '../../src/automation/tool-catalog.js'
import {materialFields} from '../../src/clothing/shader-settings.js'
import {unzlibSync} from 'fflate'
import {runEditorCommand} from '../../src/automation/editor.js'
import {addGarment,createWardrobe,normalizeWardrobe,packWardrobe} from '../../src/clothing/wardrobe.js'
import {textileMaps} from '../../src/clothing/project-textile.js'
import {linearPng} from '../../src/platform/linear-png.js'
import {cutPanels} from '../../src/clothing/stretch-fit.js'

const hooks=registerHooks({load(url,ctx,next){
  if(url.endsWith('/epic/tables.js'))return {format:'module',shortCircuit:true,source:'export default {}'}
  return next(url,ctx)
}})
const {createGarmentMaterial,updateGarmentMaterial}=await import('../../src/clothing/shader.js')
hooks.deregister()

const encoded=value=>Buffer.from(linearPng(Uint8Array.of(value),1,1)).toString('base64')
const upload=value=>({offset:0,data:encoded(value),final:true})
function fixture(t,type='shirt'){
  const original={document:globalThis.document,createImageBitmap:globalThis.createImageBitmap,Image:globalThis.Image}
  t.after(()=>Object.assign(globalThis,original))
  globalThis.document={querySelector:()=>null}
  const undo=[],wardrobe=createWardrobe(),item=addGarment(wardrobe,type)
  item.name='Private layer'
  const ctx={s:{engine:'epic',look:{clothing:true},wardrobe},clothing:{hasDraft:()=>false},
    edit(fn,phase,options){
      assert.equal(phase,'commit')
      assert.equal(options.panel,true)
      undo.push(structuredClone(ctx.s))
      fn(ctx.s)
    }}
  const call=async(name,args={},options={},access='control')=>
    runEditorCommand(ctx,access,'humanoit_'+name,{id:item.id,...args},options)
  const inspect=region=>call('inspect_garment_material',{region})
  const set=(args,options,access)=>call('set_garment_map',{key:'colorMap',...args},options,access)
  return {ctx,item,call,inspect,set,undo}
}

test('an optical shader and a generated tile keep the sewn fabric, panel grain and other regions on reopen',async t=>{
  const {ctx,item,call,inspect,undo}=fixture(t)
  const region='front',front=item.regions.front,physical=structuredClone(front.physical)
  item.pattern.panels.find(p=>p.id===region).grain=-23
  const {version,shaders}=await inspect()
  assert.ok(shaders.includes('fineWoven'))
  const proposal={version,region,shader:'fineWoven'}
  await assert.rejects(call('adjust_garment',{...proposal,changes:[{group:'material',key:'yarnPitch',value:99}]}),/controls/)
  assert.equal(undo.length,0)
  const result=await call('adjust_garment',{...proposal,changes:[
    {group:'material',key:'rotation',value:34},{group:'material',key:'yarnPitch',value:.4}
  ]})
  assert.equal(result.details.shader,proposal.shader)
  const tile={region,weave:'twill',repeatMm:20}
  const generated=await call('create_garment_maps',{...tile,version:result.version})
  assert.deepEqual(generated.keys,['normalMap','roughnessMap','occlusionMap'])
  assert.equal(front.material.mapScale,50)
  assert.equal(item.regions.back.material.normalMap,'')
  assert.deepEqual(front.physical,physical)
  assert.equal(undo.length,2)
  const packed=packWardrobe(ctx.s.wardrobe)
  assert.equal(packed.maps.length,3)
  ctx.s.wardrobe=normalizeWardrobe(JSON.parse(JSON.stringify(packed)))
  const report=await inspect(region)
  const [panel]=report.regions
  assert.equal(report.version,generated.version)
  assert.equal(panel.yarnPitchMm,.4)
  assert.equal(panel.rotation,34)
  assert.equal(panel.panelGrain,-23)
  assert.equal(panel.repeatMm,20)
  assert.equal(panel.maps.find(s=>s.key==='textile').repeatMm,12.8)
  for(const key of generated.keys){
    const slot=panel.maps.find(s=>s.key===key)
    assert.equal(slot.status,'unobserved')
    assert.equal(slot.source,'project')
    assert.equal(slot.colorSpace,'linear')
    assert.equal(slot.repeatMm,20)
  }
  assert.doesNotMatch(JSON.stringify([generated,report]),/data:image|base64|Private layer/)
  const replace={...tile,region:'whole',version:report.version}
  await assert.rejects(call('create_garment_maps',replace),/replace/)
  assert.equal(undo.length,2)
  await call('create_garment_maps',{...replace,weave:'rib',replace:true})
  assert.equal(packWardrobe(ctx.s.wardrobe).maps.length,3)
  assert.equal(undo.length,3)
})

test('chunks target a grant and a map, then replace and clear that one override in place',async t=>{
  const {ctx,item,inspect,set,undo}=fixture(t)
  const {version}=await inspect(),region='front'
  const grant={transfer:{}},data=encoded(125)
  const start={version,region,chunk:{offset:0,data:data.slice(0,19),final:false}}
  const finish={version,region,chunk:{offset:19,data:data.slice(19),final:true}}
  await assert.rejects(set(start,grant,'inspect'),/Inspect only/)
  await assert.rejects(set({...start,path:'/private'}),/arguments/)
  await assert.rejects(set({...start,clear:true}),/arguments/)
  await assert.rejects(set({...start,key:'footMask'}),/editable/)
  assert.deepEqual(await set(start,grant),{version,nextOffset:19})
  await assert.rejects(set(finish,{transfer:{}}),/interrupted/)
  await assert.rejects(set({...finish,key:'normalMap'},grant),/interrupted/)
  await set(start,grant)
  assert.equal(undo.length,0)
  let closed=0
  globalThis.createImageBitmap=async()=>({width:1,height:1,close(){closed++}})
  const first=await set(finish,grant)
  const front=item.regions.front
  assert.equal(front.material.colorMap,'data:image/png;base64,'+data)
  assert.equal(item.regions.back.material.colorMap,'')
  await assert.rejects(set(finish,grant),/changed/)
  const second=await set({version:first.version,region,chunk:upload(17)})
  assert.equal(closed,2)
  const saved=packWardrobe(ctx.s.wardrobe)
  assert.deepEqual(saved.maps,['data:image/png;base64,'+encoded(17)])
  assert.deepEqual(normalizeWardrobe(saved),ctx.s.wardrobe)
  const result=await set({version:second.version,region,clear:true})
  assert.equal(front.material.colorMap,'')
  assert.equal(packWardrobe(ctx.s.wardrobe).maps,undefined)
  assert.equal(undo.length,3)
  assert.doesNotMatch(JSON.stringify([first,second,result]),/image|base64/)
})

test('bad raster data, project switches and interactive edits invalidate an upload without a commit',async t=>{
  const {ctx,item,inspect,set,undo}=fixture(t)
  const {version}=await inspect()
  const args={version,chunk:upload(50)}
  await assert.rejects(set({...args,chunk:{...args.chunk,data:btoa('<svg/>')}}),/format/)
  globalThis.createImageBitmap=async()=>{throw Error('Private file name')}
  await assert.rejects(set(args),/Could not decode/)
  let closed=0
  const bitmap=(width=1)=>({width,height:1,close(){closed++}})
  globalThis.createImageBitmap=async()=>bitmap(513)
  await assert.rejects(set(args),/512/)
  globalThis.createImageBitmap=async()=>{ctx.origin={};return bitmap()}
  await assert.rejects(set(args),/project changed/)
  globalThis.createImageBitmap=async()=>{item.visible=false;return bitmap()}
  await assert.rejects(set(args),/Outfit changed/)
  assert.equal(closed,3)
  assert.equal(undo.length,0)
  assert.equal(item.regions.whole.material.colorMap,'')
})

test('only a visible live binding reports active and missing private swatches report fallback',async t=>{
  const {ctx,item,inspect}=fixture(t,'hoodie')
  const images=[]
  globalThis.Image=class {
    constructor(){images.push(this);this.naturalWidth=this.naturalHeight=1}
  }
  const settings=item.regions.body.material,options={type:'hoodie',region:'body'}
  settings.colorMap='data:image/png;base64,'+encoded(201)
  settings.normalMap='data:image/png;base64,'+encoded(128)
  const m=createGarmentMaterial(settings,options),group=new Group()
  const mesh=new Mesh(undefined,[m])
  t.after(()=>{m.dispose();mesh.geometry.dispose()})
  group.add(mesh)
  ctx.clothing.instances=()=>[{item,instance:{group}}]
  const status=async key=>(await inspect('body')).regions[0].maps.find(s=>s.key===key)
  assert.equal((await status('swatch')).status,'fallback')
  assert.equal((await status('normalMap')).status,'loading')
  for(const image of images)image.src===settings.normalMap?image.onerror():image.onload()
  assert.equal((await status('normalMap')).status,'failed')
  const color=await status('colorMap')
  assert.equal(color.status,'active')
  assert.equal(color.colorSpace,'sRGB')
  assert.equal(color.width,1)
  const loaded=settings.colorMap
  settings.colorMap='data:image/png;base64,'+encoded(202)
  assert.equal((await status('colorMap')).status,'inactive')
  settings.colorMap=loaded
  updateGarmentMaterial(m,settings,{...options,diagnostic:'strain'})
  assert.equal((await status('colorMap')).status,'inactive')
  Object.assign(settings,{shader:'washedTwill',yarnPitch:.75})
  updateGarmentMaterial(m,settings,options)
  const tile=await status('textile')
  assert.equal(tile.status,'active')
  assert.equal(tile.repeatMm,24)
  assert.deepEqual(tile.channels,['normal','roughness'])
  group.visible=false
  assert.equal((await status('colorMap')).status,'unobserved')
})

test('synthetic tiles are deterministic, registered and encode OpenGL +Y with periodic gradients',()=>{
  const keys=['colorMap','roughnessMap','normalMap','occlusionMap']
  const tiles=new Set()
  for(const weave of ['plain','twill','rib']){
    const output=textileMaps(weave,keys)
    tiles.add(output.normalMap)
    assert.deepEqual(output,textileMaps(weave,keys))
    const [color,rough,normal,ao]=keys.map(key=>{
      const bytes=Buffer.from(output[key].split(',')[1],'base64')
      assert.equal(bytes.readUInt32BE(16),256)
      assert.equal(bytes.readUInt32BE(20),256)
      return unzlibSync(bytes.subarray(41,41+bytes.readUInt32BE(33)))
    })
    let edges=0
    for(let y=0;y<256;y+=3)for(let x=0;x<256;x+=5){
      const i=257*y+x+1
      assert.ok(Math.abs(color[i]-231-(254-rough[i])*24/44)<2)
      assert.ok(Math.abs(ao[i]-255+65*(1-(254-rough[i])/44)**3)<6)
      const dy=rough[((y+255)%256)*257+x+1]-rough[((y+1)%256)*257+x+1]
      if(Math.abs(dy)<2)continue
      assert.equal(Math.sign(normal[y*769+3*x+2]-127.5),Math.sign(dy))
      edges++
    }
    assert.ok(edges>100)
  }
  assert.equal(tiles.size,3)
})

test('published map repeats explicitly describe the nominal UV convention', () => {
  const catalog = z
    .array(
      z.object({
        name: z.string(),
        description: z.string(),
        inputSchema: z.unknown(),
        outputSchema: z.unknown()
      })
    )
    .parse(toolCatalog())
  const tools = catalog.filter(tool =>
    [
      'humanoit_inspect_garment_material',
      'humanoit_create_garment_maps',
      'humanoit_set_garment_map'
    ].includes(tool.name)
  )
  assert.equal(tools.length, 3)
  for (const tool of tools) {
    assert.match(tool.description, /nominal/u)
    assert.match(JSON.stringify(tool.outputSchema), /not a measured surface pitch/u)
  }
  const create = tools.find(tool => tool.name === 'humanoit_create_garment_maps')
  assert.ok(create)
  assert.match(JSON.stringify(create.inputSchema), /nominal/u)
  const fields = z.array(z.object({key: z.string(), label: z.string()})).parse(materialFields('woven'))
  assert.equal(fields.find(field => field.key === 'mapScale')?.label, 'Repeats per UV unit')
  const laceFields = z.array(z.object({key: z.string(), label: z.string()})).parse(materialFields('lace'))
  assert.equal(laceFields.find(field => field.key === 'laceScale')?.label, 'Repeats per UV unit')
  const inspector = tools.find(tool => tool.name === 'humanoit_inspect_garment_material')
  assert.ok(inspector)
  const pitchField = z
    .object({
      properties: z.object({
        regions: z.object({
          items: z.object({properties: z.object({yarnPitchMm: z.object({description: z.string()})})})
        })
      })
    })
    .parse(inspector.outputSchema)
  assert.match(
    pitchField.properties.regions.items.properties.yarnPitchMm.description,
    /nominal.*reference UV/u
  )
}).catch((/** @type {unknown} */ error) => {
  throw error
})

// A 31.25 mm edge spans either half a UV unit or a metric fallback coordinate.
// Use the actual fitted positions, UV buffer and native shader's scale (rotation zero).
test(
  'nominal map repeat survives generation, upload and fit while world pitch varies by UV axis',
  /** @param {Readonly<{after: (cleanup: () => void) => void}>} context - Restore the synthetic browser stand-ins. */
  async context => {
    const edgeMm = 31.25,
      region = 'lower',
      requested = 50,
      authored = [250, 750, 750, 750, 750, 250],
      lower = {
        region,
        positions: [0, 0, 0, edgeMm, 0, 0, edgeMm, edgeMm, 0],
        indices: [0, 1, 2],
        uv: authored
      },
      upper = {
        region: 'upper',
        positions: [0, 0, 0, edgeMm, edgeMm, 0, 0, edgeMm, 0],
        indices: [0, 1, 2],
        uv: [250, 750, 750, 250, 250, 250]
      },
      geometry = {version: 1, anchor: 'head', parts: [lower, upper]},
      saved = {
        id: 'panel',
        type: 'projectProp',
        geometry,
        regions: {
          whole: {fit: {turn: 0, scale: 100}},
          lower: {material: {color: '#ffffff', shader: 'woven', rotation: 0}}
        }
      },
      /** @type {unknown} */
      wardrobe = normalizeWardrobe({items: [saved], version: 1}),
      materialSettings = z.record(z.string(), z.unknown()),
      layer = z.object({
        items: z.array(
          z.object({regions: z.object({lower: z.object({material: materialSettings}), upper: z.unknown()})})
        )
      }),
      read = () => {
        const part = layer.parse(wardrobe).items[0]
        assert.ok(part)
        return part.regions
      },
      sibling = read().upper,
      /** @type {unknown} */
      documentBefore = Reflect.get(globalThis, 'document'),
      /** @type {unknown} */
      decoderBefore = Reflect.get(globalThis, 'createImageBitmap')
    Reflect.set(globalThis, 'document', {querySelector: () => undefined})
    context.after(() => {
      Reflect.set(globalThis, 'document', documentBefore)
      Reflect.set(globalThis, 'createImageBitmap', decoderBefore)
    })
    let edits = 0
    const editor = {
        s: {engine: 'epic', look: {clothing: true}, wardrobe},
        clothing: {hasDraft: () => false},
        edit: (/** @type {() => void} */ write) => {
          edits += 1
          write()
        }
      },
      /** @type {(name: string, args: Readonly<Record<string, unknown>>) => Promise<unknown>} */
      call = async (name, args) => {
        /** @type {unknown} */
        const result = await runEditorCommand(editor, 'control', `humanoit_${name}`, {
          id: 'panel',
          region,
          ...args
        })
        return result
      },
      receipt = z.object({version: z.string(), repeatMm: z.number()}),
      inspected = z.object({
        version: z.string(),
        regions: z.array(
          z.object({
            region: z.string(),
            mapScale: z.number(),
            repeatMm: z.number(),
            maps: z.array(z.object({key: z.string(), repeatMm: z.number().optional()}))
          })
        )
      }),
      initial = inspected.parse(await call('inspect_garment_material', {})),
      generated = receipt.parse(
        await call('create_garment_maps', {
          version: initial.version,
          weave: 'plain',
          keys: ['colorMap'],
          repeatMm: requested,
          replace: true
        })
      ),
      {garmentUniforms} = await import('../../src/clothing/shader.js'),
      /** @type {unknown} */
      material = createGarmentMaterial(read().lower.material, {type: 'projectProp', region})
    assert.equal(generated.repeatMm, requested)
    assert.ok(material instanceof MeshStandardMaterial)
    context.after(() => {
      material.dispose()
    })
    const uniform = z.object({
        g_mapScale: z.object({value: z.number()}),
        g_rotation: z.object({value: z.number()})
      }),
      before = uniform.parse(garmentUniforms(material))
    assert.equal(before.g_mapScale.value, 20)
    assert.equal(before.g_rotation.value, 0)
    // Upload a distinct opaque two-colour tile. Only the map changes, not the scale.
    const width = 32,
      channels = 3,
      pixels = new Uint8Array(width * width * channels)
    for (let index = 0; index < pixels.length; index += channels) {
      const firstHalf = index < pixels.length / 2
      pixels[index] = firstHalf ? 255 : 0
      pixels[index + 2] = firstHalf ? 0 : 255
    }
    const data = globalThis.btoa(String.fromCodePoint(...linearPng(pixels, width, width, channels))),
      close = () => undefined
    Reflect.set(globalThis, 'createImageBitmap', async () => {
      await Promise.resolve()
      return {width, height: width, close}
    })
    const uploaded = receipt.parse(
      await call('set_garment_map', {
        version: generated.version,
        key: 'colorMap',
        chunk: {offset: 0, data, final: true}
      })
    )
    assert.equal(uploaded.repeatMm, requested)
    updateGarmentMaterial(material, read().lower.material, {type: 'projectProp', region})
    const {
        g_mapScale: {value: scale}
      } = uniform.parse(garmentUniforms(material)),
      report = inspected.parse(await call('inspect_garment_material', {})),
      panel = report.regions[0]
    assert.equal(scale, 20)
    assert.ok(panel)
    assert.equal(panel.repeatMm, requested)
    assert.equal(panel.maps.find(map => map.key === 'colorMap')?.repeatMm, requested)
    assert.equal(panel.mapScale, scale)
    const body = {jointNames: ['head']},
      frame = {stature: 169, joints: [0, 0, 0]},
      cutOutput = z.object({positions: z.instanceof(Float32Array), uv: z.instanceof(Float32Array)}),
      cases = [
        {fit: 100, uv: authored, expected: [3.125, 3.125]},
        {fit: 112, uv: authored, expected: [3.5, 3.5]},
        {fit: 100, uv: null, expected: [50, 50]},
        {fit: 112, uv: null, expected: [56, 56]},
        {fit: 100, uv: [250, 375, 750, 375, 750, 125], expected: [3.125, 6.25]}
      ]
    for (const {fit, uv, expected} of cases) {
      const candidate = {
          type: 'projectProp',
          geometry: {...geometry, parts: [{...lower, uv}, upper]},
          regions: {whole: {fit: {scale: fit, turn: 0}}}
        },
        cut = cutOutput.parse(cutPanels(body, frame, candidate)),
        // The first horizontal and vertical edges each vary along exactly one UV axis.
        horizontalMm = Math.abs(Number(cut.positions[3]) - Number(cut.positions[0])) * 1000,
        verticalMm = Math.abs(Number(cut.positions[7]) - Number(cut.positions[4])) * 1000,
        horizontalCycles = Math.abs(Number(cut.uv[2]) - Number(cut.uv[0])) * scale,
        verticalCycles = Math.abs(Number(cut.uv[5]) - Number(cut.uv[3])) * scale
      assert.ok(Math.abs(horizontalMm / horizontalCycles - Number(expected[0])) < 0.001)
      assert.ok(Math.abs(verticalMm / verticalCycles - Number(expected[1])) < 0.001)
    }
    assert.equal(edits, 2)
    assert.deepEqual(read().upper, sibling)
    assert.deepEqual(normalizeWardrobe(packWardrobe(wardrobe)), wardrobe)
  }
).catch((/** @type {unknown} */ error) => {
  throw error
})
