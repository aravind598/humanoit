import {isKnownRefusal} from './garment-refusal.ts'
import {addGarment,createWardrobe,normalizeWardrobe,packWardrobe} from '../clothing/wardrobe.js'
import {checkWardrobeSize} from '../clothing/wardrobe-size.js'
import {byteArray, decodeGarmentImage, mapHeaderProblem, mapSizeProblem} from '../clothing/garment-image.ts'
import {garmentSlot} from '../clothing/definitions.js'
import {materialFields} from '../clothing/shader-settings.js'
import regionBindingProblem from '../clothing/region-binding.ts'
import {readZmod} from '../clothing/wardrobe-zmod.js'
import {applyZfab} from '../clothing/wardrobe-zfab.js'
import {CommandError} from './errors.js'
import OutfitMesh from './outfit-mesh.ts'
import {maxBytes} from './garment-import-protocol.js'
import {versionOf} from './outfit.js'
import {checkPattern} from './pattern.js'

// Only the final chunk of one upload per editor grant can change the project.
// Keep byte buffers outside the undo history and never read paths.
const transfers = new WeakMap()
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

/**
 * @param {string} raw - Binary image string returned by atob.
 * @param {string} [header] - Declared media type of an embedded map.
 * @returns {Promise<import('../clothing/garment-image.ts').DecodedMap>} Decoded dimensions in pixels.
 */
export async function decodeMap(raw, header) {
  const result = await decodeGarmentImage(raw, header)
  if (typeof result === 'string') {
    throw new CommandError(result)
  }
  return result
}

/**
 * @typedef {Readonly<{
 *   type: string,
 *   regions: Readonly<Record<string, Readonly<{material: Readonly<Record<string, unknown>>}>>>
 * }>} ImportedGarment
 */

/**
 * @param {unknown} bytes - One saved packet, before wardrobe normalization.
 * @param {unknown} signal - Upload lifetime.
 * @param {boolean} replacement - Check the mesh, its finishes and its displayable maps before replacing a worn layer.
 * @returns {Promise<ImportedGarment>} Detached native garment.
 */
async function readGarment(bytes, signal, replacement) {
  if (!(bytes instanceof globalThis.Uint8Array) || !(signal instanceof globalThis.AbortSignal)) {
    throw new CommandError('Restart the garment upload from offset 0.')
  }
  const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
  if(!Array.isArray(data?.items)||data.items.length!==1)
    throw new CommandError('Upload one saved .garment.json with exactly one item.')
  if(data.maps?.length>64)throw new CommandError('Use up to 64 distinct garment maps.')
  /** @type {Readonly<{items: readonly ImportedGarment[]}> | undefined} */
  const wardrobe = normalizeWardrobe(data)
  const item = wardrobe?.items.at(0)
  if (!item) {
    throw new CommandError('Upload one saved .garment.json with exactly one item.')
  }
  for(const [region,{material}] of Object.entries(item.regions)){
    const original=data.items[0].regions?.[region]?.material
    for(const {type,key} of materialFields(material.shader,material.knitVersion)){
      if(type==='texture'&&original?.[key]&&!material[key])
        throw new CommandError('Use embedded PNG, JPEG or WebP garment maps. Paths and external images cannot be imported.')
    }
  }
  if (replacement) {
    const problem = regionBindingProblem(data, item.regions)
    if (problem !== undefined) {
      throw new CommandError(problem)
    }
  }
  // The native importer resolves map references and filters material fields.
  // Check the remaining embedded raster data before the renderer sees it.
  const {maps=[]}=packWardrobe(wardrobe)
  if(maps.length>64)throw new CommandError('Use up to 64 distinct garment maps.')
  let pixels=0
  for(const map of maps){
    signal.throwIfAborted()
    const [header, payload = ''] = String(map).split(','),
      raw = globalThis.atob(payload)
    const use = replacement ? 'replacement' : 'embedded'
    const problem = mapHeaderProblem(raw, use, pixels)
    if (problem !== undefined) {
      throw new CommandError(problem)
    }
    const {width,height}=await decodeMap(raw,header)
    const decodedProblem = mapSizeProblem(width, height, use, pixels)
    if (decodedProblem !== undefined) {
      throw new CommandError(decodedProblem)
    }
    pixels+=width*height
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
  if(items.length>=32)throw new CommandError('The outfit already has 32 layers.')
  const receipt={}
  const item=format==='zmod'?readZmod(bytes,({omittedJoins,skippedParts})=>{
    Object.assign(receipt,{omittedJoins,skippedParts})
  }):await readGarment(bytes, signal, typeof id === 'string')
  checkPattern(item)
  // addGarment can hide previous footwear. Detach those layer headers
  // first so a rejected import cannot change their visibility.
  if(garmentSlot(item.type)==='feet'){
    for(const [i,other] of items.entries())
      if(garmentSlot(other.type)==='feet')items[i]={...other,visible:false}
  }
  const added=addGarment(wardrobe,item.type,{...item,id:crypto.randomUUID(),visible:true})
  return {wardrobe,receipt:{...receipt,added:added.id},added}
}

export async function run(ctx,name,args,{signal,guard,transfer=ctx}){
  const {s,origin}=ctx
  try{
    ready(ctx,args.version)
    const bytes = collect(transfer, OutfitMesh.source(ctx), OutfitMesh.target(ctx, args))
    if(!(bytes instanceof Uint8Array))return bytes
    const {wardrobe, added, receipt} = OutfitMesh.place(
      ctx,
      args,
      await prepare(OutfitMesh.vacated(args, s), bytes, OutfitMesh.target(ctx, args), signal)
    )
    guard()
    if(ctx.s!==s||ctx.origin!==origin)throw new CommandError('The project changed during garment import.')
    ready(ctx,args.version)
    try{checkWardrobeSize(wardrobe)}
    catch{throw new CommandError('Reduce garment textures or layers to fit the wardrobe budget.')}
    ctx.edit(state=>{
      state.wardrobe=wardrobe
      if(!added)return
      state.look.clothing=true
      state.look.shade='studio'
      if(added.type==='stocking')state.look.stockings=0
      if(['skirt','dress'].includes(added.type))state.look.skirt=false
      if(ctx.tab==='Clothing')ctx.clothing.showOutfit()
    },'commit',{panel:true})
    if(ctx.s!==s||s.wardrobe!==wardrobe)throw new CommandError('The editor rejected the garment import.')
    return OutfitMesh.record({editor: ctx, grant: transfer}, versionOf(ctx), receipt)
  }catch(error){
    transfers.delete(transfer)
    signal.throwIfAborted()
    if(error instanceof CommandError)throw error
    if (isKnownRefusal(error)) {
      throw new CommandError(error.message)
    }
    throw new CommandError('Invalid or unsupported .'+args.format+' file. Check the data and upload again from offset 0.')
  }
}
