import {z} from 'zod'
import {shaderOptions,materialFields} from '../clothing/shader-settings.js'
import {chunk} from './garment-import-protocol.js'
import {shader} from './outfit-protocol.js'

const version=z.uuidv4()
const id=z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
const region=z.string().min(1).max(80)
const target={version,id,region:region.default('whole')}
const textures=shaderOptions.flatMap(([name])=>materialFields(name,2)).filter(f=>f.type==='texture')
const key=z.enum([...new Set(textures.map(f=>f.key))])
const tile=z.enum(['colorMap','normalMap','roughnessMap','occlusionMap'])
const repeat=z.number().positive()
// Keep the published numeric fields: they are UV-space reference lengths, not a world-space measurement.
const repeatMeaning = 'Nominal reference tile length in millimetres, not a measured surface pitch. Authored UV density, fit and pose can change the physical U and V tile lengths.'
const nominalRepeat = repeat.describe(repeatMeaning)
const map=z.strictObject({
  key:z.union([key,z.enum(['swatch','textile'])]),editable:z.boolean(),
  source:z.enum(['project','package','procedural','none']),
  status:z.enum(['active','loading','failed','fallback','inactive','unobserved','empty']),
  colorSpace:z.enum(['sRGB','linear']),repeatMm:nominalRepeat.optional().describe(repeatMeaning),
  scaleControl:z.enum(['mapScale','weaveTiling','detailTiling','emissionTiling','rimNoiseTiling']).optional(),
  repeatVMm:nominalRepeat.optional().describe(repeatMeaning),
  channels:z.array(z.enum(['color','normal','roughness','occlusion'])).max(3).optional(),
  width:z.int().positive().optional(),height:z.int().positive().optional()
})
const details=z.strictObject({
  region,fabric:id,shader,liveShader:shader.optional(),diagnostic:z.boolean().optional(),
  mapScale:repeat.describe('Texture repeats per UV unit. A unit is one metre only for metre-aligned UVs at the reference fit.'),repeatMm:nominalRepeat,rotation:z.number(),yarnPitchMm:repeat.optional().describe('Yarn pitch is a nominal millimetre length per thread or stitch at the reference UV density, not a measured fitted-surface spacing.'),panelGrain:z.number().optional(),
  maps:z.array(map).max(32)
})
const receipt=z.strictObject({version,id,region,keys:z.array(key).max(4),repeatMm:nominalRepeat})
export const commands={
  humanoit_inspect_garment_material:{
    description:'Inspect a worn layer by id, optionally one region. Reports physical fabric, optical shader, panel grain and UV rotation in degrees, mapScale in repeats per UV unit, nominal repeatMm and yarnPitchMm reference lengths and real shader bindings. These lengths are not measured physical pitch; authored UV density and fit can change each axis independently. Active means loaded on a visible material. Unobserved includes whole-layer defaults without their own mesh. No image data. Requires control.',
    inputSchema:z.strictObject({id,region:region.optional()}),
    outputSchema:z.strictObject({version,id,shaders:z.array(shader).max(64),regions:z.array(details).max(256)}),
    readOnly:true
  },
  humanoit_set_garment_map:{
    description:'Set or replace one editable project map, or pass clear:true to remove its override. Use version and key from humanoit_inspect_garment_material. Whole edits all compatible regions. Upload authorized PNG, JPEG or WebP up to 512 px per side and 1.5M encoded characters. No paths or URL prefixes. Send consecutive base64 chunks up to 49152 characters from offset 0, then nextOffset. Only final commits. The returned repeatMm is a nominal UV reference length, not a measured physical pitch. OpenGL +Y normals, white rough or exposed. Requires control. Undoable.',
    inputSchema:z.strictObject({...target,key,chunk:chunk.optional(),clear:z.literal(true).optional()})
      .refine(a=>!!a.chunk!==!!a.clear,'Provide chunk or clear.'),
    outputSchema:receipt.partial({id:true,region:true,keys:true,repeatMm:true}).extend({nextOffset:z.int().positive().optional()})
  },
  humanoit_create_garment_maps:{
    description:'Generate periodic 256px PNGs locally in a worn project. Defaults to registered OpenGL +Y normal, roughness and local occlusion. Optional colorMap multiplies dye. repeatMm sets nominal reference length (mapScale = 1000 / repeatMm, repeats per UV unit) for maps using that scale. It is not measured physical pitch; authored UV density and fit affect actual U and V cycles. Whole applies across regions. Use replace:true to overwrite existing channels. Requires control. Undoable.',
    inputSchema:z.strictObject({...target,weave:z.enum(['plain','twill','rib']),repeatMm:z.number().min(12.5).max(10000).describe('Set a nominal reference tile length; mapScale = 1000 / repeatMm. Does not guarantee physical pitch on the fitted surface.'),
      keys:z.array(tile).min(1).max(4).refine(a=>new Set(a).size===a.length).default(['normalMap','roughnessMap','occlusionMap']),
      replace:z.boolean().default(false)}),
    outputSchema:receipt
  }
}
