import {z} from 'zod'
import {shaderOptions} from '../clothing/shader-settings.js'

export const shader=z.enum(shaderOptions.map(([id])=>id))

const id=z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
const version=z.uuidv4()
const region=z.string().min(1).max(80)
const color=z.string().regex(/^#[0-9a-f]{6}$/i)
const value=z.union([z.number(),z.boolean(),color])
const change=z.strictObject({group:z.enum(['fit','material','physical']),key:id,value})
const control=change.extend({min:z.number().optional(),max:z.number().optional(),unit:z.string().max(16).optional()})
const baseCoverage=z.enum(['none','top','bottom','both'])
const layer=z.strictObject({
  id,type:id,visible:z.boolean(),color,regions:z.array(region).max(256),
  preset:id.optional(),fitStatus:z.string().max(80).optional(),baseCoverage:baseCoverage.optional()
})
const studioBase=z.strictObject({top:z.boolean(),bottom:z.boolean()})
const outfit=z.strictObject({version,clothing:z.boolean(),studioBase,layers:z.array(layer).max(32)})
const details=z.strictObject({id,region,shader:shader.optional(),controls:z.array(control).max(256)})
const preset=z.strictObject({id,type:id,name:z.string().max(80)})
const kind=z.enum(['shirt','skirt','dress','custom'])
const unit=z.number().min(0).max(1)
const mm=z.number().min(-50000).max(50000)
const point=z.strictObject({x:mm,y:mm})
const corner=point.extend({
  cx:mm.optional(),cy:mm.optional(),pin:z.boolean().optional(),
  elastic:z.strictObject({enabled:z.boolean(),ratio:z.number().min(.1).max(2).optional(),strength:unit.optional()}).optional()
})
const offset=z.number().min(-5000).max(5000).optional()
const spacing=z.number().min(5).max(100).optional()
const panel=z.strictObject({
  id:region,spacing,name:z.string().max(96).optional(),placement:z.enum(['front','back','leftArm','rightArm']).optional()
    .describe('Sleeves use wearer side. X wraps once with the center on the outer arm. Y runs from shoulder to wrist. Use rotation to turn around the arm.'),
  points:z.array(corner).min(3).max(256),grain:z.number().min(-360).max(360).optional(),
  offsetX:offset,offsetY:offset,offsetZ:offset,rotation:offset,layout:point.optional()
})
const span=z.strictObject({panel:region,edge:z.number().int().min(0).max(255),start:unit.optional(),end:unit.optional()})
const ease=z.strictObject({
  side:z.enum(['a','b']).describe('Longer span to gather onto the other panel. Align edges in 3D before sewing.'),
  count:z.int().min(1).max(64).describe('Folds along the seam. Allow at least four particle steps per fold.'),
  reach:z.number().min(5).max(500).describe('Distance into the panel in mm, at least two particle steps.'),
  profile:z.enum(['soft','pleat']).optional().describe('Rounded gathers (default) or pressed returns. Incompatible with skirt block pleats.'),
  press:z.number().min(0).max(100).optional().describe('NeDO crease strength in percent. Defaults to zero.')
})
const seam=z.strictObject({a:span,b:span,strength:unit.optional(),tear:z.number().min(1).max(10).optional(),ease:ease.optional()})
const pleats=z.strictObject({
  count:z.number().int().min(8).max(32).multipleOf(2),depth:z.number().min(3).max(45),
  press:z.number().min(0).max(100),stitch:z.number().min(0).max(250),hem:z.number().min(0).max(60)
})
const endpoint=point.extend({panel:region})
const tack=z.strictObject({
  a:endpoint,b:endpoint,
  length:z.number().min(1).max(500).optional().describe('Rest length in mm. Defaults to 3.'),
  strength:unit.optional().describe('Spring strength. Defaults to 1. Set to 0 to release.')
})
const pattern=z.strictObject({
  kind,panels:z.array(panel).min(1).max(64),spacing,
  seams:z.array(seam).max(1024).optional(),pins:z.array(endpoint).max(4096).optional(),
  tacks:z.array(tack).max(512).optional().describe('Join two cloth points on or inside their panels in draft mm. Place layers close in 3D. Edge and pleat marks snap to mesh samples.'),
  block:z.literal('knife').optional(),pleats:pleats.optional()
})
const count=z.number().nonnegative()
const load=z.strictObject({lattice:count,edges:count,stitches:count,pins:count,work:count})
const meshBudget=load.extend({
  limits:load.extend({vertices:count}),sharedRows:count.optional(),
  panels:z.array(load.extend({id:region,spacing:z.number(),vertices:count.optional()})).max(64)
})
const fabric=z.enum(['wool','woven','jersey','denim','satin','velvet','leather','lace','rib','hosiery','silk'])
const dye=z.strictObject({region,fabric:fabric.optional(),color:color.optional()})
const garmentName=z.string().trim().min(1).max(80)

export const commands={
  humanoit_read_pattern:{
    description:'Read a native sewing block by kind or an existing project layer by id. Use one only. Returns drafting coordinates, seams, pins, garment tacks, meshBudget estimates and fabric choices without texture data. Requires control and, for existing layers, project files access.',
    inputSchema:z.strictObject({kind:kind.optional(),id:id.optional()}),
    outputSchema:z.strictObject({version,id:id.optional(),name:garmentName,pattern,meshBudget,baseCoverage,
      fabrics:z.array(fabric),regions:z.array(z.strictObject({region,fabric,color})).max(65)}),readOnly:true
  },
  humanoit_set_pattern:{
    description:'Create an editable sewn layer from kind or a complete pattern, or update a layer by id in one undoable edit. Get version and a starting block from humanoit_read_pattern. Draft in mm with Y down. Use tacks between fabric points and pins for body support. Optional panel.spacing overrides pattern.spacing (5–100 mm). Use refine with panel IDs, target spacing and optional maxVertices to adapt density within the budget. Read meshBudget for achieved distances. The denser seam wins. Knife pleats share rows. Preview returns panel vertex counts and meshBudget. Outgoing edges own pin, elastic and quadratic control. Seam edge indices start at 0, spans are directed 0–1. Whole fabric resets physical settings and finishes before region overrides. baseCoverage replaces entire parts of the Studio one-piece while visible. Defaults to none for new layers. Preview validates the mesh without editing. Requires control and, with id, project files access.',
    inputSchema:z.strictObject({version,id:id.optional(),kind:kind.optional(),name:garmentName.optional(),
      pattern:pattern.optional(),fabric:fabric.optional(),color:color.optional(),regions:z.array(dye).max(65).optional(),
      refine:z.strictObject({panels:z.array(region).min(1).max(64),spacing:z.number().min(5).max(100),
        maxVertices:z.int().min(3).max(16000).optional()}).optional(),
      baseCoverage:baseCoverage.optional(),preview:z.boolean().default(false)}),
    outputSchema:z.strictObject({version,id:id.optional(),applied:z.boolean(),vertices:z.number().int(),triangles:z.number().int(),meshBudget})
  },
  humanoit_list_outfit:{
    description:'List included Clothing Library presets and current layers, outermost first. studioBase shows which halves of the painted Studio one-piece remain active. Sewn layers and projectGarment report baseCoverage. Pass a worn id and region for fit and material controls. Sewn patterns also expose physical settings per panel. NeDO averages warp, weft and shear into one isotropic stiffness. Each welded seam particle uses the earliest joined panel in pattern order. Returns the version required by outfit edits. Requires control.',
    inputSchema:z.strictObject({id:id.optional(),region:region.optional()}),
    outputSchema:outfit.extend({presets:z.array(preset).max(256),details:details.optional()}),readOnly:true
  },
  humanoit_digest_outfit: {
    description:
      'Compare worn layers before and after an edit. Returns the outfit version and one SHA-256 per layer, outermost first. An equal digest means the same stored geometry, fit, materials, maps, pattern, drape and visibility. Compare by id: a different id sequence means layers were added, removed or reordered. The layer name and the region open in the inspector are left out. Requires control.',
    inputSchema: z.strictObject({}),
    outputSchema: z.strictObject({
      layers: z.array(z.strictObject({digest: z.string().regex(/^[0-9a-f]{64}$/u), id})).max(32),
      version
    }),
    readOnly: true
  },
  humanoit_wear_garment:{
    description:'Add one included preset to the outfit as a new layer. Conflicting alternatives may be hidden. Requires control. Undoable.',
    inputSchema:z.strictObject({version,preset:id}),
    outputSchema:outfit.extend({added:id})
  },
  humanoit_set_outfit_visibility:{
    description:'Switch visible layers in one undoable edit. Pass version and unique instance IDs from humanoit_list_outfit. Omitted layers keep their visibility. Showing a layer enables Studio clothing. Requires control.',
    inputSchema:z.strictObject({version,layers:z.array(z.strictObject({id,visible:z.boolean()})).min(1).max(32)}),
    outputSchema:outfit
  },
  humanoit_adjust_garment:{
    description:
      'With select:true, select one worn projectProp or projectGarment in Clothing without an Undo step. Send select alone. With name and project files access, rename one projectProp or projectGarment in the same undoable edit as other adjustments. Use controls from humanoit_list_outfit. Optional shader resets the optical finish before changes. Inspect overrides with humanoit_inspect_garment_material first. Whole material and physical changes apply across regions. For sewn patterns, set fabric before physical overrides, then bake again and inspect the drape. On a whole sewn layer or projectGarment, baseCoverage replaces parts of the Studio one-piece while visible. Check openings from every angle. Set visible to hide or show, or index to reorder (0 outermost). Requires control.',
    inputSchema:z.strictObject({version,id,region:region.default('whole'),shader:shader.optional(),changes:z.array(change).max(64).default([]),
      name: garmentName.optional(),
      select: z.literal(true).optional(),
      baseCoverage:baseCoverage.optional(),visible:z.boolean().optional(),index:z.number().int().min(0).max(31).optional()}),
    outputSchema:outfit.extend({details})
  },
  humanoit_identify_layer: {
    description:
      'Identify one worn projectProp or projectGarment by ID and the current outfit version. Returns whether it is the exact selected layer and, for a projectProp, the body joint it is attached to. Allowed during motion. Request includeName only with project files access. Requires control.',
    inputSchema: z.strictObject({id, includeName: z.literal(true).optional(), version}),
    outputSchema: z.strictObject({
      id,
      joint: id.optional(),
      name: garmentName.optional(),
      selected: z.boolean(),
      version
    }),
    readOnly: true
  },
  humanoit_resolve_layer_components: {
    description:
      'Link a worn projectProp or projectGarment ID and current outfit version to its live mesh component IDs for humanoit_inspect_geometry and humanoit_audit_character. Requires control. Stop motion and show the worn layer first. Hidden or not-yet-fitted layers are unavailable. Re-resolve after edits or changes to the scene; neither a path nor layout is a persistent layer identity. No names, files or selection changes.',
    inputSchema: z.strictObject({id, version}),
    outputSchema: z.strictObject({
      components: z.array(z.string().min(1).max(256)).max(256),
      id,
      unavailable: z.string().max(180).optional(),
      version
    }),
    readOnly: true
  },
  humanoit_restore_layer: {
    description:
      'Put back the layer that the last humanoit_import_garment replace swapped out. Pass its ID and the version returned by that replacement. Works once, only before any other outfit change and while editor control is kept. Requires control. Undoable.',
    inputSchema: z.strictObject({id, version}),
    outputSchema: outfit
  },
  humanoit_attach_decoration: {
    description:
      'Attach a worn projectProp to one triangle of a worn projectGarment so it follows the cloth rigidly, or remove that link. Pass its ID, the current outfit version and either face or detach:true. In face, owner is the garment ID, part and triangle are zero-based in its authored geometry, and sites are that triangle\'s three part-local vertex indices in order. Place the object first: attaching keeps its current position. Stop motion and show both layers. Attaching is one editor Undo step that humanoit_undo_edit cannot take back. Detaching can be taken back with it. A new link reports fitStatus Attachment unavailable until its source check finishes; read humanoit_list_outfit again. Requires control.',
    inputSchema: z.strictObject({
      version,
      id,
      face: z
        .strictObject({
          owner: id,
          region,
          part: z.int().min(0).max(23),
          triangle: z.int().min(0).max(79999),
          sites: z.array(z.int().min(0).max(39999)).length(3)
        })
        .optional(),
      detach: z.literal(true).optional()
    }),
    outputSchema: outfit
  },
  humanoit_remove_garment:{
    description:'Remove one authorized worn layer from the current project by instance id. Does not delete library items. Undoable. Requires control.',
    inputSchema:z.strictObject({version,id}),outputSchema:outfit
  }
}
