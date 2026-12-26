import {chromium} from 'playwright-core'
import {mkdtemp,readFile,rm,readdir,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {writeGlb} from '../../src/rig/sparse.js'
import assert from 'node:assert/strict'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {inspectParts} from '../fit/part-source.js'
import {resolve} from 'node:path'
import {commands as garments} from '../../src/automation/garment-import-protocol.js'
import {commands as outfits} from '../../src/automation/outfit-protocol.js'
import {commands as projects} from '../../src/automation/files-protocol.js'
const protocols={...garments,...outfits,...projects}

// Original rectangles in the head joint's rest frame. Swap changes both shape and color.
function fixture(green){
  const points=[]
  function quad(x,y,w,h){
    for(const [u,v] of [[0,0],[1,0],[1,1],[0,0],[1,1],[0,1]])points.push(x+w*u,y+h*v,.16)
  }
  quad(-.08,.125,.16,.018)
  quad(-.01,.035,.02,.08)
  quad(green?-.038:-.028,.08,green?.076:.056,.016)
  quad(.07,-.015,.024,.14)
  const bin=new Uint8Array(new Float32Array(points).buffer)
  const nodes=['Headpiece','Cross','Hair'].map((name,mesh)=>({name,mesh}))
  const materials=[[0,0,1,1],green?[0,1,0,1]:[1,0,0,1],[.3,.1,.04,1]].map(baseColorFactor=>({pbrMetallicRoughness:{baseColorFactor}}))
  const meshes=nodes.map(({mesh})=>({primitives:[{attributes:{POSITION:mesh},material:mesh}]}))
  const accessors=[0,6,18].map((start,i)=>({bufferView:0,byteOffset:start*12,type:'VEC3',componentType:5126,
    count:i===1?12:6,min:[-.08,-.015,.16],max:[.094,.143,.16]}))
  const byteLength=bin.length
  return writeGlb({asset:{version:'2.0'},scene:0,scenes:[{nodes:[0,1,2]}],nodes,meshes,materials,
    accessors,buffers:[{byteLength}],bufferViews:[{buffer:0,byteLength}]},bin)
}

// Optional private QA server. Only this server can be granted file access.
const home=await mkdtemp(resolve(tmpdir(),'humanoit-parts-'))
const disk=process.env.PARTS_DISK_TEST==='1'
let server
if(disk){
  assert.ok(process.env.HUMANOIT_HOME,'Set HUMANOIT_HOME for the installed petite runtime.')
  const {createServer}=await import('vite')
  const {projectMiddleware}=await import('../../services/projects.mjs')
  const projects=projectMiddleware(resolve(home,'projects'))
  server=await createServer({mode:'petite',cacheDir:'node_modules/.vite-parts-qa',plugins:[{
    name:'parts-qa-projects',enforce:'pre',
    configureServer(s){s.middlewares.use('/api/humanoit/projects',projects)}
  }],server:{host:'127.0.0.1',port:5976,strictPort:true}})
  await server.listen()
}
const origin=server?'http://127.0.0.1:5976':new URL(process.env.HUMANOIT_URL||'http://127.0.0.1:5848').origin
assert.ok(/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin))
const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome'})
const page=await browser.newPage({viewport:{width:1280,height:832},reducedMotion:'reduce'})
const client=new Client({name:'part-test',version:'1.0.0'})
const click=name=>page.getByRole('button',{name,exact:true}).first().click()
page.setDefaultTimeout(40000)
page.on('pageerror',e=>console.log(e.message.slice(0,200)))
page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,130))})
const shot=name=>page.screenshot({path:'output/qa/parts/'+name+'.png'})
try{
  // The approved synthetic bar is 76 mm wide. Only faces 2 and 3 are too short.
  const source=fixture(false),untouched=source.slice()
  const parts=await inspectParts(source),green=(await inspectParts(fixture(true)))[1]
  const cross=parts[1],faces=[2,3]
  assert.ok('partition' in cross&&cross.partition&&'partition' in green&&green.partition)
  const bar=await cross.partition(faces),reference=await green.partition(faces)
  const width=p=>Math.round(p.maxMm[0]-p.minMm[0])
  assert.deepEqual([width(bar.selected),width(reference.selected)],[56,76])
  assert.deepEqual(bar.rest.packet('head','Stem').items[0].geometry.parts[0].positions,
    reference.rest.packet('head','Stem').items[0].geometry.parts[0].positions)
  await page.goto(origin+'/scripts/fit/part-review.html')
  await page.locator('#anchor option[value=head]').waitFor({state:'attached'})
  await page.locator('#file').setInputFiles({name:'test.glb',mimeType:'model/gltf-binary',buffer:Buffer.from(source)})
  await page.locator('#list button').filter({hasText:'Cross'}).click()
  await page.locator('#anchor').selectOption('head')
  const download=async selector=>{
    const receipt=page.waitForEvent('download')
    await page.locator(selector).click()
    return JSON.parse(await readFile(await (await receipt).path(),'utf8'))
  }
  const assembled=await download('#save')
  await page.locator('#explode').press('Enter')
  assert.deepEqual(await download('#save'),assembled)
  const canvas=page.locator('canvas'),unmarked=await canvas.screenshot()
  await page.locator('#faces').fill('2,3')
  await click('Preview mask')
  await page.getByText('2 faces · 0 shared vertices',{exact:false}).waitFor()
  assert.ok(!unmarked.equals(await canvas.screenshot()),'Mask did not highlight the selected faces')
  assert.deepEqual(await download('#mask'),{id:cross.id,faces})
  await page.locator('#side').selectOption('selected')
  assert.deepEqual(await download('#save'),bar.selected.packet('head','Cross'))
  await shot('highlight')
  // Finish a pending hash after another mesh was selected.
  await page.evaluate(()=>{
    document.getElementById('preview').click()
    document.getElementById('list').getElementsByTagName('button')[0].click()
  })
  await page.locator('#reset').press('Enter')
  assert.ok((await page.locator('output').textContent()).includes(parts[0].id))
  assert.deepEqual(source,untouched)
  console.log('Selected 56 mm bar against 76 mm reference. Mask and assembled coordinates verified.')
  await page.route('**/companion/ports.mjs*',r=>r.fulfill({contentType:'application/javascript',body:'export const mcpPorts=[25867]'}))
  await page.goto(origin+'/?qa=1&motion=off&preset=asian&pose=asianFitted&tab=Style&tool=Clothing',{waitUntil:'domcontentloaded'})
  await page.waitForFunction(()=>document.documentElement.dataset.ready==='true'&&!window.humanoit?.loading,null,{timeout:160000})
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>window.pairLine=s}}))
  await click('Settings')
  await click('AI assistant (MCP)')
  for(const name of ['Allow editor control','Allow project files'])
    assert.ok(!await page.getByRole('checkbox',{name}).isChecked())
  await page.getByText('Allow editor control',{exact:true}).click()
  await click('Enable MCP')
  await click('Copy instructions')
  await page.waitForFunction(()=>window.pairLine?.includes('with code '))
  const pairing=await page.evaluate(()=>{
   const [,code]=window.pairLine.match(/with code ([a-f0-9-]+)(?: and port (\d+))?/)
   return {code,port:25867}
  })
  await client.connect(new StdioClientTransport({command:process.execPath,args:[resolve('mcp/server.mjs'),origin],env:{LOCALAPPDATA:home,HOME:home,USERPROFILE:home,XDG_CONFIG_HOME:home}}))
  /** @template {keyof typeof protocols} K
   * @overload
   * @param {K} name @param {import('zod').input<(typeof protocols)[K]['inputSchema']>} [args]
   * @returns {Promise<ReturnType<(typeof protocols)[K]['outputSchema']['parse']>>}
   */
  /** @param {keyof typeof protocols} name @param {Record<string,unknown>} [args] */
  async function run(name,args={}){
    const r=await client.callTool({name,arguments:args})
    assert(!r.isError,r.content[0].text)
    return protocols[name].outputSchema.parse(r.structuredContent)
  }
  assert(!(await client.callTool({name:'humanoit_pair',arguments:pairing})).isError)
  await page.waitForFunction(()=>document.body.innerText.includes('Connected'))
  await click('Cancel')
  const {tools}=await client.listTools()
  assert(!tools.find(t=>t.name==='humanoit_import_garment').inputSchema.properties.replaceId)
  assert(!tools.find(t=>t.name==='humanoit_adjust_garment').inputSchema.properties.label)
  for(const name of ['list_parts','edit_part','replace_part'])assert(tools.some(t=>t.name==='humanoit_'+name))
  assert(tools.some(t=>t.name==='humanoit_restore_part'))
  if(tools.some(t=>t.name==='humanoit_inspect_geometry')){
    const {inspectGLB}=await import('../inspect-glb.mjs')
    const query={id:'node:1/primitive:0',vertices:[6,7],point:[.026,.09,.16]}
    const [measured]=inspectGLB(source,query).rows
    assert.equal(measured.partId,cross.id)
    assert.equal(Math.round(1000*measured.distance),width(bar.selected))
    assert.ok(faces.includes(measured.nearest.triangle))
    assert.ok(inspectGLB(source,{id:'node:9/primitive:0'}).unavailable)
    console.log('Geometry inspector matched the selected primitive, face and width.')
  }
  let {version}=await run('humanoit_list_outfit')
  /** @param {import('../fit/part-source.js').Piece} p */
  const packet=p=>JSON.stringify(p.packet('head',p.node))
  async function send(p,replaceId){
   const data=Buffer.from(packet(p)).toString('base64')
   const chunk={data,offset:0,final:true}
   const r=replaceId?await run('humanoit_replace_part',{id:replaceId,version,chunk}):
    await run('humanoit_import_garment',{version,format:'garment.json',chunk})
   version=r.version
   const slot='added' in r?r.added:r.id
   if(typeof slot!=='string')throw Error('Missing committed part ID.')
   return slot
  }
  const ids=[]
  for(const p of parts){
    assert.ok('packet' in p)
    ids.push(await send(p))
  }
  const id=ids[1]
  async function adjust(changes){
   const r=await run('humanoit_adjust_garment',{id,version,...changes})
   version=r.version
  }
  version=(await run('humanoit_edit_part',{id,version,label:'Emblem',select:true})).version
  await adjust({visible:false})
  await adjust({visible:true})
  await page.waitForTimeout(600)
  await shot('before')
  const current=()=>page.evaluate(()=>JSON.parse(JSON.stringify(humanoit.s.wardrobe)))
  const original=await current()
  assert.equal(original.selected,id)
  const ordinary=(await run('humanoit_list_outfit')).layers.find(p=>p.id===id)
  assert(!('selected' in ordinary||'label' in ordinary||'anchor' in ordinary))
  const fresh=await run('humanoit_list_parts')
  assert.ok(fresh.layers.find(p=>p.id===id&&p.selected&&p.anchor==='head'&&!p.label))
  const wrong=Buffer.from(JSON.stringify(green.packet('neck_01','Cross'))).toString('base64')
  const attempt=(slot,offset,data,final)=>run('humanoit_replace_part',{id:slot,version,chunk:{offset,data,final}})
  await assert.rejects(attempt(id,0,wrong,true),/same project mesh type and joint/)
  assert.equal((await attempt(id,0,wrong.slice(0,8),false)).nextOffset,8)
  await assert.rejects(attempt(ids[0],8,wrong.slice(8),true),/changed or interrupted/)
  assert.deepEqual(await current(),original)
  const start=performance.now()
  for(let i=0;i<9;i++)assert.equal(await send(i%2?parts[1]:green,id),id)
  console.log('9 swaps ms',performance.now()-start)
  await page.waitForTimeout(700)
  await shot('after')
  const result=await current()
  assert.deepEqual(original.items.filter(p=>p.id!==id),result.items.filter(p=>p.id!==id))
  assert.notDeepEqual(original.items.find(p=>p.id===id).geometry.parts[0].positions,result.items.find(p=>p.id===id).geometry.parts[0].positions)
  const changed=result.items.find(p=>p.id===id)
  assert.equal(changed.regions.whole.material.color,'#00ff00')
  assert.deepEqual(changed.geometry,green.packet('head','Cross').items[0].geometry)
  await assert.rejects(run('humanoit_restore_part',{id:ids[0],version}),/No matching replacement/)
  await assert.rejects(run('humanoit_restore_part',{id,version:fresh.version}),/Outfit changed/)
  assert.deepEqual(await current(),result)
  version=(await run('humanoit_restore_part',{id,version})).version
  assert.deepEqual(await current(),original)
  await assert.rejects(run('humanoit_restore_part',{id,version}),/No matching replacement/)
  console.log('MCP restore exact')
  await send(green,id)
  await page.keyboard.press('Control+z')
  await page.waitForFunction(()=>!humanoit.loading&&humanoit.s.wardrobe.items.some(p=>p.name==="Emblem"&&p.regions.whole.material.color==="#ff0000"))
  assert.deepEqual(await current(),original)
  console.log('undo ok')
  await page.locator('.garment-pick').filter({hasText:'Hair'}).click()
  await page.locator('.garment-pick').filter({hasText:'Emblem'}).click()
  await page.locator('.garment-inspector').getByRole('button',{name:'Import',exact:true}).click()
  const chooser=page.waitForEvent('filechooser')
  await click('Replace selected mesh')
  await (await chooser).setFiles({name:'green.garment.json',mimeType:'application/json',buffer:Buffer.from(packet(green))})
  await page.waitForFunction(()=>humanoit.s.wardrobe.items.some(p=>p.name==='Emblem'&&p.regions.whole.material.color==='#00ff00'))
  assert.deepEqual(await current(),result)
  const restored=await page.evaluate(async()=>{
   const {bundle,readProject}=await import('/src/app/storage.js')
   const bytes=await bundle(humanoit.s)
   return JSON.parse(JSON.stringify((await readProject(bytes,humanoit.library)).wardrobe))
  })
  assert.deepEqual(restored,result)
  console.log('archive round trip ok')
  if(disk){
    await assert.rejects(run('humanoit_list_projects'),/allow project files/)
    await click('Settings')
    await click('AI assistant (MCP)')
    page.once('dialog',dialog=>dialog.message().startsWith('Allow the connected assistant to list, open and save projects')?dialog.accept():dialog.dismiss())
    await page.getByText('Allow project files',{exact:true}).click()
    assert.ok(await page.getByRole('checkbox',{name:'Allow project files'}).isChecked())
    await click('Cancel')
    assert.deepEqual((await run('humanoit_list_projects')).files,[])
    const fresh=await run('humanoit_list_parts')
    assert(!('label' in (await run('humanoit_list_outfit')).layers.find(p=>p.id===id)))
    assert.equal(fresh.layers.find(p=>p.id===id).label,'Emblem')
    console.log('granted access in temporary directory')
    const {file}=await run('humanoit_save_project',{name:'Parts QA'})
    assert.equal(file,'Parts QA.humanoit')
    // A checkpoint has no open tab, so opening it must read real project bytes.
    const copy=await run('humanoit_save_project',{expectedFile:file,mode:'checkpoint',name:'Parts Checkpoint'})
    assert.equal(copy.file,'Parts Checkpoint.humanoit')
    assert.deepEqual((await readdir(resolve(home,'projects'))).sort(),[copy.file,file])
    const bytes=(await stat(resolve(home,'projects',copy.file))).size
    assert.ok(bytes>0)
    version=(await run('humanoit_list_outfit')).version
    await adjust({visible:false})
    const read=page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).searchParams.get('file')===copy.file&&r.headers()['content-type']==='application/octet-stream')
    assert.equal((await run('humanoit_open_project',{name:copy.file})).file,copy.file)
    assert.equal((await read).status(),200)
    assert.deepEqual(await current(),result)
    const opened=await run('humanoit_list_parts')
    assert.ok(opened.layers.find(p=>p.id===id&&p.label==='Emblem'&&p.visible&&p.selected&&p.anchor==='head'))
    console.log('MCP disk save, checkpoint and reopen ok',bytes,'bytes')
    const motion=await page.evaluate(async id=>{
      const {body,stage,motion}=humanoit
      const index=body.jointNames.indexOf('head')*3
      const samples=[]
      const check=await motion.reviewGarments([0,1.4,3.6],()=>{},()=>{
        const frame=stage.model
        const mesh=frame.preview.group.children.find(m=>m.userData.previewGarmentId===id)
        const p=mesh?.geometry.attributes.position.array
        if(!p?.length||!p.every(Number.isFinite))throw Error('Missing animated part geometry')
        const joint=frame.joints.slice(index,index+3)
        const distances=[]
        for(let i=0;i<p.length;i+=3)distances.push(1000*Math.hypot(p[i]-joint[0],p[i+1]-joint[1],p[i+2]-joint[2]))
        samples.push({joint:[...joint],distances})
      })
      return {check,samples}
    },id)
    assert.ok(motion.check?.routine)
    assert.equal(motion.samples.length,3)
    assert.notDeepEqual(motion.samples[0].joint,motion.samples[1].joint)
    const baseline=motion.samples[0].distances
    const drift=Math.max(...motion.samples.flatMap(s=>s.distances.map((n,i)=>Math.abs(n-baseline[i]))))
    assert.ok(drift<.01,'Rigid distances to head joint changed more than 0.01 mm')
    assert.deepEqual(await current(),result)
    console.log('3 decoded frames',motion.check.routine,'max radial drift mm',drift)
    // The native alternative loses the UUID and layer order. Only time it on a throwaway copy.
    version=(await run('humanoit_list_outfit')).version
    let old=id
    const start=performance.now()
    for(let i=0;i<9;i++){
      version=(await run('humanoit_remove_garment',{id:old,version})).version
      old=await send(i%2?parts[1]:green)
      assert.notEqual(old,id)
    }
    console.log('9 native remove and reimport pairs ms',performance.now()-start)
  }
}finally{
  await client.close()
  await browser.close()
  await server?.close()
  await rm(home,{recursive:true,force:true})
}
