import {meshComparison,sameComparison} from '../clothing/mesh-snapshot.js'
import {addGarmentPreset,garmentPresets} from '../clothing/atelier.js'
import {surfaceFamily,templates,underLayer} from '../clothing/definitions.js'
import {editRegion,moveGarment,packWardrobe,patternPhysicalRanges,removeGarment,setBaseCoverage} from '../clothing/wardrobe.js'
import {inspectSewing} from './sewing.js'
import {materialControls} from '../clothing/shader-settings.js'
import {readPattern} from './pattern.js'
import {CommandError} from './errors.js'
import OutfitMesh from './outfit-mesh.ts'
import {studioTint} from '../studio/base-layer.js'
import {bindDecoration,unbindDecoration} from '../clothing/surface-review.ts'

const presets=garmentPresets.map(({id,type,name})=>({id,type,name}))
const versions=new WeakMap()

// Keep only the latest comparison in the editor. Never return a serialized
// wardrobe to a client: it can include private maps, patterns and baked data.
export function versionOf(ctx){
  const {wardrobe,look:{clothing,shade,skirt,stockings}}=ctx.s
  const snapshot=meshComparison({wardrobe:packWardrobe(wardrobe),clothing,shade,skirt,stockings})
  const prev=versions.get(ctx.s)
  if(prev&&sameComparison(prev.snapshot,snapshot))return prev.version
  const version=crypto.randomUUID()
  versions.set(ctx.s,{snapshot,version})
  return version
}

export function outfit(ctx){
  const items=ctx.s.wardrobe?.items??[]
  const look=underLayer(ctx.s.look,items)
  const visible=studioTint.opacity>0
  return {version:versionOf(ctx),clothing:ctx.s.look.clothing!==false,
    studioBase:{top:visible&&!look.meshTop,bottom:visible&&!look.meshShorts},
    layers:items.map(item=>({
      id:item.id,type:item.type,visible:item.visible,color:item.regions.whole.material.color,
      ...((item.pattern||item.type==='projectGarment')&&{baseCoverage:item.baseCoverage??'none'}),
      regions:Object.keys(item.regions),preset:item.preset,fitStatus:ctx.clothing?.restStatus?.(item.id)
    }))}
}

// Match the cut-specific limits of the Fit inspector. Only fields already
// present on the selected region are editable.
function fitRanges(item,region){
  const {type}=item
  if(surfaceFamily(item)==='jewelry')return {
    height:[0,100],scale:[40,150],thickness:[.5,4,'mm'],roundness:[0,100],
    clearance:[0,5,'mm'],bandShadow:[0,100],inclination:[-15,15,'°'],turn:[-180,180,'°']
  }
  if(templates[type].slot)return {
    ease:type==='cargo'?[-8,36]:[-5,16],height:[0,100],length:type==='cargo'?[62,108]:[85,115],
    scale:[85,115],tilt:[-18,18,'°'],clearance:[0,5,'mm'],offset:[0,type==='lockChain'?50:14,'mm'],
    thickness:[.5,4,'mm'],roundness:[0,100],turn:[-180,180,'°'],stretch:[80,120],fine:true
  }
  if(type==='sandTop'||type==='sandShorts')return {
    whole:{ease:[-4,18],offset:[3,14,'mm'],length:type==='sandTop'?[80,115]:[92,130]},
    sleeves:{ease:[-5,25],length:[75,103]},cuffs:{length:[50,150]},waistband:{height:[0,100]}
  }[region]
  if(type==='jacket'||type==='sweater')return {
    whole:{ease:[-5,30],offset:[1,22,'mm'],length:[80,115]},sleeves:{ease:[-5,30],length:[70,110]},
    cuffs:{length:[50,150]},neckline:{tilt:[-2,18,'°'],height:[55,100]},collar:{height:[30,100]},
    bow:{scale:[40,155]},backTie:{scale:[40,155]}
  }[region]
  if(item.pattern&&region==='whole')return {autoSize:true,ease:[-50,100],length:[25,250],offset:[0,50,'mm']}
  if(type==='ribbon'||type==='stocking')return {
    whole:{offset:[.25,5,'mm'],stretch:[25,200]},
    band:type==='ribbon'?{height:[0,100],tilt:[-18,18,'°']}:{highTop:true,height:[0,140],tilt:[-18,18,'°']},
    bow:{scale:[20,220],turn:[-180,180,'°'],fan:true}
  }[region]
}

function details(item,region){
  if(!Object.hasOwn(item.regions,region))throw new CommandError('Choose a region from humanoit_list_outfit.')
  const {fit,material,physical}=item.regions[region]
  const controls=[]
  for(const [key,range] of Object.entries(fitRanges(item,region)??{})){
    if(!Object.hasOwn(fit,key))continue
    const control={group:'fit',key,value:fit[key]}
    if(range!==true){
      const [min,max,unit='%']=range
      Object.assign(control,{min,max,unit})
    }
    controls.push(control)
  }
  if(item.pattern){
    for(const [key,[min,max]] of Object.entries(patternPhysicalRanges)){
      controls.push({group:'physical',key,value:physical[key],min,max,unit:key==='weight'?'g/m²':'%'})
    }
  }
  for(const {fields} of materialControls(material.shader,material.knitVersion)){
    for(const {key,type,min,max,unit} of fields){
      if(type==='texture'||!Object.hasOwn(material,key))continue
      if(surfaceFamily(item)==='jewelry'&&!['color','roughness','metalness'].includes(key))continue
      controls.push({group:'material',key,value:material[key],min,max,unit})
    }
  }
  return {id:item.id,region,shader:surfaceFamily(item)==='jewelry'?undefined:material.shader,controls}
}

/** @typedef {typeof import('./outfit-protocol.js').commands & typeof import('./sewing-protocol.js').commands} Catalog */
/**
 * @template Value - Parsed command arguments.
 * @typedef {{readonly [Key in keyof Value]: View<Value[Key]>}} View
 */
/** @typedef {{[Key in keyof Catalog]: View<import('zod').output<Catalog[Key]['inputSchema']>>}} Inputs */

class Outfit extends OutfitMesh {
  /**
   * @type {typeof validate}
   * @readonly
   */
  #validator

  /** @readonly @type {Readonly<{grant: Readonly<{aborted: boolean}>, guard: () => void}>} */
  #lifetime

  /**
   * @param {ConstructorParameters<typeof OutfitMesh>[0]} ctx - Native editor after access checks.
   * @param {typeof validate} validator - Checks declared below this class.
   * @param {Readonly<{grant: Readonly<{aborted: boolean}>, guard: () => void}>} lifetime - Write checks.
   */
  constructor(ctx, validator, lifetime) {
    super(ctx)
    this.#validator = validator
    this.#lifetime = lifetime
  }

  /**
   * @template {keyof Catalog} Name - Registered command.
   * @param {Name} name - Registered command.
   * @param {Inputs[Name]} args - Arguments already parsed by editor.js.
   * @returns {object} Result for the command's output schema.
   */
  dispatch(name, args) {
    if (this.state.engine !== 'epic') {
      throw new CommandError('Choose a MetaHuman character to edit the outfit.')
    }
    if ('id' in args && typeof args.id === 'string') {
      this.worn(args.id)
    }
    return this.#commands()[name](args)
  }

  /** @returns {{[Key in keyof Catalog]: (args: Inputs[Key]) => object}} One entry for each command served. */
  #commands() {
    return {
      humanoit_adjust_garment: args => {
        if (args.select === true) {
          return this.#select(args)
        }
        if (typeof args.name === 'string') {
          this.mesh(args.id)
        }
        return this.#adjust(args)
      },
      humanoit_attach_decoration: async args => {
        // Detach commits before this first await, so Undo can still credit it.
        await this.#attach(args)
        /** @type {object} */
        const reply = outfit(this.context)
        return reply
      },
      humanoit_digest_outfit: async () => {
        const reply = await this.digest(versionOf(this.context))
        return reply
      },
      humanoit_identify_layer: args => this.identify(args, versionOf(this.context)),
      humanoit_resolve_layer_components: args => this.resolveComponents(args, versionOf(this.context)),
      humanoit_inspect_sewing: args => inspectSewing(this.layer(args.id), versionOf(this.context)),
      humanoit_list_outfit: args => this.#list(args),
      humanoit_read_pattern: args => readPattern(this.layer(args.id), args, versionOf(this.context)),
      humanoit_remove_garment: args => {
        this.check(versionOf(this.context), args.version)
        const item = this.worn(args.id)
        this.commit(() => {
          removeGarment(this.state.wardrobe, item.id)
          this.detach(item.id)
        })
        return outfit(this.context)
      },
      humanoit_restore_layer: args => {
        this.restore(args, versionOf(this.context))
        return outfit(this.context)
      },
      humanoit_set_outfit_visibility: args => {
        this.check(versionOf(this.context), args.version)
        this.setVisibility(args.layers)
        return outfit(this.context)
      },
      humanoit_set_pattern: args => {
        const receipt = this.setPattern(args, versionOf(this.context))
        return Object.assign(receipt, {version: receipt.version ?? String(versionOf(this.context))})
      },
      humanoit_wear_garment: args => this.#wear(args)
    }
  }

  /** @param {Inputs['humanoit_attach_decoration']} args - Version, object and exactly one of face or detach. */
  async #attach({id, version, face, detach}) {
    if (Boolean(face) === Boolean(detach)) {
      throw new CommandError('Send either face or detach.')
    }
    const command = {...this.#lifetime, child: id, expected: version, version: () => String(versionOf(this.context))}
    if (face) {
      await bindDecoration(this.context, {...command, face})
    } else {
      unbindDecoration(this.context, command)
    }
  }

  /**
   * @param {Inputs['humanoit_list_outfit']} args - Optional layer and region.
   * @returns {object} Outfit with presets and, for a layer, its controls.
   */
  #list(args) {
    const item = this.layer(args.id)
    if (typeof args.region === 'string' && !item) {
      throw new CommandError('Choose a worn layer id to inspect a region.')
    }
    return Object.assign(outfit(this.context), {
      details: item && details(item, args.region ?? 'whole'),
      presets
    })
  }

  /**
   * @param {Inputs['humanoit_wear_garment']} args - Version and preset ID.
   * @returns {object} Outfit with the new instance ID.
   */
  #wear(args) {
    let added = '',
      known = false
    this.check(versionOf(this.context), args.version)
    for (const entry of presets) {
      known ||= entry.id === args.preset
    }
    if (!known) {
      throw new CommandError('Choose a preset from humanoit_list_outfit.')
    }
    this.checkCapacity()
    this.commit(() => {
      added = OutfitMesh.identified(addGarmentPreset(this.state, args.preset))
      this.reveal()
    })
    return Object.assign(outfit(this.context), {added})
  }

  /**
   * @param {Inputs['humanoit_adjust_garment']} args - Version and layer, with no other edit.
   * @returns {object} Outfit with the selected layer's controls.
   */
  #select(args) {
    this.select(args, versionOf(this.context))
    return Object.assign(outfit(this.context), {details: details(this.worn(args.id), 'whole')})
  }

  /**
   * @param {Inputs['humanoit_adjust_garment']} args - Version, layer and edits.
   * @returns {object} Outfit with the edited region's controls.
   */
  #adjust(args) {
    this.check(versionOf(this.context), args.version)
    const {baseCoverage, changes, index, name, region, shader, visible} = args,
      item = this.worn(args.id)
    // Only the presence of visible is tested there, so a rename counts as an edit.
    this.#validator(
      item,
      {baseCoverage, changes, index, region, shader, visible: visible ?? name},
      this.items.length
    )
    this.commit(() => {
      if (typeof shader === 'string') {
        editRegion(item, region, 'material', 'shader', shader)
      }
      for (const change of changes) {
        editRegion(item, region, change.group, change.key, change.value)
      }
      if (typeof index === 'number') {
        moveGarment(this.state.wardrobe, item.id, index)
      }
      if (typeof baseCoverage === 'string') {
        setBaseCoverage(item, baseCoverage)
      }
      this.show(item.id, visible, name)
    })
    return Object.assign(outfit(this.context), {details: details(item, region)})
  }
}

function validate(item,{region,shader,changes,index,visible,baseCoverage},count){
  if(!shader&&!baseCoverage&&index===undefined&&visible===undefined&&!changes.length)
    throw new CommandError('Specify changes, base coverage, visibility or a layer index.')
  if(baseCoverage&&(!item.pattern&&item.type!=='projectGarment'||region!=='whole'))throw new CommandError('Set base coverage on a whole sewn garment or projectGarment.')
  if(index>=count)throw new CommandError('Choose an existing layer index.')
  if(shader){
    if(surfaceFamily(item)==='jewelry')throw new CommandError('This accessory uses a fixed metal finish.')
    if(!Object.hasOwn(item.regions,region))throw new CommandError('Choose a region from humanoit_list_outfit.')
    // Validate a combined edit against the new shader before touching the worn layer.
    const target={...item.regions[region]}
    item={...item,regions:{[region]:target}}
    editRegion(item,region,'material','shader',shader)
  }
  const available=details(item,region).controls
  const seen=new Set()
  for(const {group,key,value} of changes){
    const field=available.find(c=>c.group===group&&c.key===key)
    if(!field||seen.has(field)||typeof field.value!==typeof value||value<field.min||value>field.max)
      throw new CommandError('Use unique controls, types and ranges from humanoit_list_outfit.')
    seen.add(field)
  }
}

/**
 * @template {keyof Catalog} Name - Registered command.
 * @param {ConstructorParameters<typeof OutfitMesh>[0]} ctx - Native editor after access checks.
 * @param {Name} name - Registered command.
 * @param {Inputs[Name]} args - Arguments validated by editor.js.
 * @param {Readonly<{signal: Readonly<Pick<AbortSignal, 'aborted'>>, guard: () => void,
 *   transfer?: Readonly<Pick<AbortSignal, 'aborted'>>}>} options - Command lifetimes and late check.
 * @returns {object} The dispatcher validates the result before returning it to the client.
 */
export function run(ctx,name,args,{signal,guard,transfer:grant=signal}){
  return new Outfit(ctx, validate, {grant, guard}).dispatch(name, args)
}
