import {RigidClothingError} from '../clothing/project-geometry.js'
import {PartReplacementError,replaceProjectPart,addGarment,createWardrobe,normalizeWardrobe,packWardrobe} from '../clothing/wardrobe.js'
import {checkWardrobeSize} from '../clothing/wardrobe-size.js'
import {garmentSlot} from '../clothing/definitions.js'
import {materialFields} from '../clothing/shader-settings.js'
import {readZmod} from '../clothing/wardrobe-zmod.js'
import {applyZfab} from '../clothing/wardrobe-zfab.js'
import {CommandError} from './errors.js'
import {maxBytes} from './garment-import-protocol.js'
import {versionOf} from './outfit.js'
import {checkPattern} from './pattern.js'

// One partial upload per editor grant. Only the final chunk can change the
// project. Keep byte buffers outside the undo history and never read paths.
const transfers=new WeakMap()
// versionOf is scoped to one editor state. Do not retain a closed project here.
/** @type {WeakMap<AbortSignal, {version:string,selected:string,item:ReturnType<typeof replaceProjectPart>}>} */
const swaps=new WeakMap()
export function discardUpload(transfer){transfers.delete(transfer)}
export function collect(transfer,{s,origin},{version,format,id,region,chunk},mapKey){
  const {offset,data,final}=chunk
  const key=JSON.stringify([version,format,id,region,mapKey])
  const upload=offset?transfers.get(transfer):{key,s,origin,parts:[],offset:0}
  transfers.delete(transfer)
  if(upload?.key!==key||upload.s!==s||upload.origin!==origin||upload.offset!==offset)
    throw new CommandError('Garment upload changed or interrupted. Start again at offset 0.')
  upload.offset+=data.length
  if(mapKey&&upload.offset>1_500_000)throw new CommandError('Use a map up to 1.5 million encoded characters.')
  if(upload.offset>Math.ceil(maxBytes/3)*4||upload.parts.length>=8192)
    throw new CommandError('Use a garment file up to 32 MB and no more than 8192 chunks.')
  if(!final&&data.endsWith('='))throw new CommandError('Only the final chunk can contain base64 padding.')
  upload.parts.push(data)
  if(!final){
    transfers.set(transfer,upload)
    return {version,nextOffset:upload.offset}
  }
  if(upload.offset%4)throw new CommandError('Incomplete garment upload. Supply the full base64 file.')
  const encoded=upload.parts.join(''),binary=atob(encoded)
  if(mapKey)return {binary,encoded}
  if(binary.length>maxBytes)throw new CommandError('Choose a garment file up to 32 MB.')
  return byteArray(binary)
}

function byteArray(binary){
  const bytes=new Uint8Array(binary.length)
  for(let i=0;i<bytes.length;i++)bytes[i]=binary.charCodeAt(i)
  return bytes
}

export async function decodeMap(raw,header){
  const mime=raw.startsWith('\x89PNG\r\n\x1a\n')?'png':raw.startsWith('\xff\xd8\xff')?'jpeg':
    raw.startsWith('RIFF')&&raw.slice(8,12)==='WEBP'?'webp':null
  if(!mime||header!==undefined&&header!=='data:image/'+mime+';base64')throw new CommandError('Invalid garment image format.')
  const buffer=byteArray(raw)
  const bitmap=await createImageBitmap(new Blob([buffer],{type:'image/'+mime})).catch(()=>null)
  if(!bitmap)throw new CommandError('Could not decode a garment texture.')
  const {width,height}=bitmap
  bitmap.close()
  return {width,height,mime}
}

async function readGarment(bytes,signal){
  const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
  if(!Array.isArray(data?.items)||data.items.length!==1)
    throw new CommandError('Upload one saved .garment.json with exactly one item.')
  if(data.maps?.length>64)throw new CommandError('Use up to 64 distinct garment maps.')
  const wardrobe=normalizeWardrobe(data)
  const item=wardrobe.items[0]
  for(const [region,{material}] of Object.entries(item.regions)){
    const original=data.items[0].regions?.[region]?.material
    for(const {type,key} of materialFields(material.shader,material.knitVersion)){
      if(type==='texture'&&original?.[key]&&!material[key])
        throw new CommandError('Use embedded PNG, JPEG or WebP garment maps. Paths and external images cannot be imported.')
    }
  }
  // The native importer resolves map references and filters material fields.
  // Check the remaining embedded raster data before the renderer sees it.
  const {maps=[]}=packWardrobe(wardrobe)
  if(maps.length>64)throw new CommandError('Use up to 64 distinct garment maps.')
  let pixels=0
  for(const map of maps){
    signal.throwIfAborted()
    const [header,payload]=map.split(',')
    const raw=atob(payload)
    const {width,height}=await decodeMap(raw,header)
    pixels+=width*height
    if(Math.max(width,height)>4096||pixels>32e6)
      throw new CommandError('Use garment maps up to 4096 px and 32 megapixels total.')
  }
  return item
}

export function ready(ctx,version){
  if(ctx.s.engine!=='epic')throw new CommandError('Choose a MetaHuman character to edit the outfit.')
  if(versionOf(ctx)!==version)throw new CommandError('Outfit changed. Read humanoit_list_outfit again.')
  if(ctx.motion?.active||ctx.motion?.dynamic||ctx.motion?.baking||ctx.clothing?.pattern)
    throw new CommandError('Stop motion and exit Pattern before editing the outfit.')
}

// Stage on a detached layer, retaining all other wardrobe items. Validate the
// entire texture table before a single undoable edit, as for a manual import.
async function prepare(s,bytes,{format,id,region='whole'},signal){
  const wardrobe=s.wardrobe?{...s.wardrobe,items:[...s.wardrobe.items]}:createWardrobe()
  const {items}=wardrobe
  if(format==='zfab'){
    const index=items.findIndex(item=>item.id===id)
    const target=items[index]
    if(!target?.pattern||!Object.hasOwn(target.regions,region))
      throw new CommandError('Choose a sewn layer and region from humanoit_list_outfit.')
    const copy=items[index]=structuredClone(target)
    applyZfab(copy,region,bytes)
    return {wardrobe,receipt:{id,region}}
  }
  if(format!=='replacement'&&items.length>=32)throw new CommandError('The outfit already has 32 layers.')
  const receipt={}
  const item=format==='zmod'?readZmod(bytes,({omittedJoins,skippedParts})=>{
    Object.assign(receipt,{omittedJoins,skippedParts})
  }):await readGarment(bytes,signal)
  checkPattern(item)
  if(format==='replacement'){
    const target=items.find(layer=>layer.id===id)
    if(!isProject(target))throw new CommandError('Choose a worn project mesh from humanoit_list_parts.')
    replaceProjectPart(wardrobe,id,item)
    return {wardrobe,receipt:{id}}
  }
  // addGarment can hide previous footwear. Detach those layer headers
  // first so a rejected import cannot change their visibility.
  if(garmentSlot(item.type)==='feet'){
    for(const [i,other] of items.entries())
      if(garmentSlot(other.type)==='feet')items[i]={...other,visible:false}
  }
  const added=addGarment(wardrobe,item.type,{...item,id:crypto.randomUUID(),visible:true})
  return {wardrobe,receipt:{...receipt,added:added.id},added}
}

const isProject=item=>item?.type==='projectProp'||item?.type==='projectGarment'

export async function run(ctx,name,args,{signal,guard,transfer=ctx,files}){
  const {s,origin}=ctx
  if(name==='humanoit_list_parts'){
    if(s.engine!=='epic')throw new CommandError('Choose a MetaHuman character to inspect the outfit.')
    const layers=(s.wardrobe?.items??[]).filter(isProject).map(item=>({
      id:item.id,type:item.type,visible:item.visible,selected:s.wardrobe.selected===item.id,
      anchor:item.geometry.anchor,regions:Object.keys(item.regions),...(files&&{label:item.name})
    }))
    return {version:versionOf(ctx),layers}
  }
  if(name==='humanoit_edit_part'){
    ready(ctx,args.version)
    const item=s.wardrobe?.items.find(i=>i.id===args.id)
    if(!isProject(item))throw new CommandError('Choose a worn project mesh from humanoit_list_parts.')
    guard()
    let applied=false
    ctx.edit(state=>{
      if(args.select){
        state.wardrobe.selected=item.id
        if(ctx.tab==='Clothing')ctx.clothing.showOutfit()
      }
      if(args.label)item.name=args.label
      applied=true
    },'commit',{panel:true})
    if(!applied||ctx.s!==s)throw new CommandError('The editor rejected the part edit.')
    return {id:args.id,version:versionOf(ctx)}
  }
  // A distinct internal format keeps replacement chunks separate from imports.
  const replace=name==='humanoit_replace_part'
  if(replace)args={...args,format:'replacement'}
  try{
    ready(ctx,args.version)
    if(name==='humanoit_restore_part'){
      const prev=swaps.get(transfer)
      if(!prev||prev.version!==args.version||prev.item.id!==args.id)
        throw new CommandError('No matching replacement in this session.')
      const wardrobe={...s.wardrobe,selected:prev.selected,
        items:s.wardrobe.items.map(item=>item.id===args.id?prev.item:item)}
      checkWardrobeSize(wardrobe)
      guard()
      ctx.edit(state=>{state.wardrobe=wardrobe},'commit',{panel:true})
      if(ctx.s!==s||s.wardrobe!==wardrobe)throw new CommandError('The editor rejected the restore.')
      swaps.delete(transfer)
      return {id:args.id,version:versionOf(ctx)}
    }
    const bytes=collect(transfer,ctx,args)
    if(!(bytes instanceof Uint8Array))return bytes
    const {wardrobe,added,receipt}=await prepare(s,bytes,args,signal)
    guard()
    if(ctx.s!==s||ctx.origin!==origin)throw new CommandError('The project changed during garment import.')
    ready(ctx,args.version)
    try{checkWardrobeSize(wardrobe)}
    catch{throw new CommandError('Reduce garment textures or layers to fit the wardrobe budget.')}
    const previous=s.wardrobe
    ctx.edit(state=>{
      state.wardrobe=wardrobe
      if(replace&&ctx.tab==='Clothing')ctx.clothing.showOutfit()
      if(!added)return
      state.look.clothing=true
      state.look.shade='studio'
      if(added.type==='stocking')state.look.stockings=0
      if(['skirt','dress'].includes(added.type))state.look.skirt=false
      if(ctx.tab==='Clothing')ctx.clothing.showOutfit()
    },'commit',{panel:true})
    if(ctx.s!==s||s.wardrobe!==wardrobe)throw new CommandError('The editor rejected the garment import.')
    const version=versionOf(ctx)
    if(replace)swaps.set(transfer,{version,selected:previous.selected,
      item:previous.items.find(i=>i.id===args.id)})
    return {version,...receipt}
  }catch(error){
    transfers.delete(transfer)
    signal.throwIfAborted()
    if(error instanceof CommandError)throw error
    if(error instanceof RigidClothingError||error instanceof PartReplacementError)throw new CommandError(error.message)
    if(name==='humanoit_restore_part')throw new CommandError('Could not restore the previous mesh.')
    if(replace)throw new CommandError('Invalid replacement. Check the .garment.json and restart at offset 0.')
    throw new CommandError('Invalid or unsupported .'+args.format+' file. Check the data and upload again from offset 0.')
  }
}
