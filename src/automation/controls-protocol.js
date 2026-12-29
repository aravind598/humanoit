import {z} from 'zod'
import {validAsset} from '../platform/project-file.js'
import {animeFields,realisticFields} from '../studio/preview-fields.js'

// Keep the MCP limits and labels in sync with the viewport without bundling
// the render passes into Companion.
const previewSettings=fields=>Object.fromEntries(fields.map(f=>[f.id,
  f.type==='boolean'?z.boolean().describe(f.label+' (default '+f.default+')'):
  z.number().min(f.min).max(f.max).describe(f.label+' ('+f.unit+', step '+f.step+', default '+f.default+')')
]))
const realistic=previewSettings(realisticFields),anime=previewSettings(animeFields)
const renderStyle=z.enum(['realistic','anime'])
const mode=z.enum(['studio','clay','wire','rig'])
const preview=z.strictObject({
  mode,renderStyle,animeFace:z.boolean(),animeFaceAvailable:z.boolean(),animeFaceActive:z.boolean(),
  settings:z.strictObject({realistic:z.strictObject(realistic),anime:z.strictObject(anime)})
})

const id=z.string().min(1).max(128)
const int=z.number().int().nonnegative()
const text=z.string().max(160)
const change=z.strictObject({id,value:z.number()})
const control=change.extend({
  label:text,group:text,unit:text,min:z.number(),max:z.number(),step:z.number().positive(),readOnly:z.boolean()
})
const optionalValue=z.number().nullable()
const measurement=z.strictObject({
  id,group:text,label:text,unit:text,target:optionalValue,fitted:optionalValue,value:optionalValue,
  min:optionalValue,max:optionalValue,readOnly:z.boolean()
})
const landmark=z.strictObject({id,label:text,x:z.number(),y:z.number(),z:z.number()})
const extremity={area:z.enum(['hands','feet']),side:z.enum(['left','right'])}
const mm=z.number().nonnegative()
const section=mm.nullable()
const digit=z.strictObject({
  id,label:text,segmentsMm:z.array(mm).min(2).max(3),lengthMm:mm,widthMm:section,depthMm:section,
  pipWidthMm:section,midShaftWidthMm:section,pipToShaft:z.number().nonnegative().nullable()
})
const size=z.number().int().min(64).max(2048)
const capture={
  angle:z.enum(['front','threeQuarter','45','left','right','back','top','bottom','triptych','current']),
  focus:z.enum(['full','far','head','eyes','mouth','torso','hips','handPair','hands','legs','feet']),
  side:z.enum(['left','right','both']),width:size,height:size
}
const coordinate=z.number().min(0).max(1)
const faceVertex=int.lt(24049) // Welded head range, checked again against the fitted skin.
const facePoint=z.strictObject({
  x:coordinate.describe('Fraction from the left of the capture or tile.'),
  y:coordinate.describe('Fraction from the top of the capture or tile.'),
  focus:z.enum(['head','mouth','eyes']).default('head'),
  side:capture.side.default('both'),
  angle:z.enum(['front','threeQuarter','45','left','right']).default('front'),
  width:size.default(1024),height:size.default(1024)
})
const metres=z.number().min(-1e6).max(1e6)
const xyz=z.tuple([metres,metres,metres])
const componentId=z.string().min(1).max(256)
const poseProbe=z.strictObject({
  joint:z.string().min(1).max(64),axis:z.enum(['x','y','z']),degrees:z.number().min(-120).max(120)
})
const baseline=z.strictObject({
  id:componentId,source:z.enum(['editor','glb']),against:componentId.nullable(),zone:z.string().max(32).nullable(),
  regions:z.array(z.tuple([z.string().max(32),z.int()])).max(32),
  targetLayout:z.string().max(64).nullable(),
  layout:z.string().max(64),bounds:z.tuple([xyz,xyz]),vertices:z.array(z.int()).max(8),
  landmarks:z.array(xyz.nullable()).max(8),metrics:z.array(z.number().nullable()).length(7)
  }),
  bound = z.number().nonnegative(),
  qualityLimits = z.strictObject({
    attachment: z.strictObject({joint: poseProbe.shape.joint, maxDistance: bound, vertex: int}).optional(),
    jointMargin: bound.optional(),
    minThickness: bound.optional(),
    shoulderTolerance: bound.optional(),
    waistHipRange: z.tuple([bound, bound]).optional()
  }),
  limits = {components: 4, faces: 8, findings: 8, frames: 6, layout: 64, sampled: 3, version: 1}
export const geometryQuery=z.strictObject({
  budget:z.strictObject({triangles:z.int().min(0).optional(),estimatedDraws:z.int().min(0).optional(),
    rgba8Bytes:z.int().min(0).optional()}).optional(),
  audit:z.boolean().optional(),against:componentId.optional(),baseline:baseline.optional(),
  zone:z.string().regex(/^[a-zA-Z]{1,32}$/).optional(),poses:z.array(poseProbe).min(1).max(4).optional(),
  offset:z.int().min(0).max(100000).optional(),
  id:componentId.optional(),
  vertices:z.array(z.int().min(0).max(1500000)).max(8).optional(),
  point:xyz.optional(),
    limits: qualityLimits.optional(),
  region:z.tuple([xyz,xyz]).optional()
  })
  .refine(
    /**
     * @param {Readonly<{audit?: boolean | undefined, limits?: object | undefined}>} query - Parsed fields.
     * @returns {boolean} Whether limits come with the audit they are compared against.
     */
    ({audit, limits: asked}) => !asked || audit === true,
    'Limits need audit: true.'
  ),
  requestedComponents = z
    .strictObject({
      against: geometryQuery.shape.against,
      expectedLayout: z.string().nonempty().max(limits.layout).optional(),
      id: geometryQuery.shape.id.unwrap(),
      zone: geometryQuery.shape.zone
    })
    .array()
    .nonempty()
    .max(limits.components),
  // Keyed by component ID, beside `components`, so the items keep their published shape.
  componentLimits = z.record(geometryQuery.shape.id.unwrap(), geometryQuery.shape.limits.unwrap()).optional(),
  limitsMatch = (
    /** @type {Readonly<{components: readonly Readonly<{id: string}>[], limits?: object | undefined}>} */ query
  ) => Object.keys(query.limits ?? {}).every(key => query.components.some(part => part.id === key))

export const commands={
  humanoit_inspect_geometry:{
    description:
      'Read current CPU figure geometry in metres. Requires control. Page with offset. Select id (e.g. body) for topology, up to eight vertex landmarks, world point distance and region [min,max]. Use nearest.indices as vertices to sample the surface. Set audit for rig regions, anatomy, islands, UV and cost. Use zone to filter joints, against for mesh clearance, poses for weighted rotation probes and baseline for differences. Set limits with audit to compare measurements with your own values. No images or files.',
    inputSchema:geometryQuery,readOnly:true,
    outputSchema:z.object({version:z.literal(1),source:z.literal('editor'),units:z.literal('m'),axes:z.string(),
      confidence:z.string(),count:z.int(),next:z.int().nullable(),rows:z.array(z.record(z.string(),z.unknown())).max(8),unavailable:z.string().optional()})
  },
  humanoit_audit_character: {
    description:
      'Audit one to four figure components in the open editor and list findings with their unknown checks, world bounds and layout. Requires control. Get IDs from humanoit_inspect_geometry. An unknown check is not clear. Pass a layout back as expectedLayout to refuse a changed mesh. Reads one moment. limits, keyed by component ID, compares it with your values; an attachment limit adds attachmentDistance in metres, null when unmeasured. No files or images.',
    inputSchema: z
      .strictObject({components: requestedComponents, limits: componentLimits})
      .refine(limitsMatch, 'Limits must name a requested component.'),
    // Records stay open because the compatibility check rejects any later output schema change.
    outputSchema: z.object({
      components: z.record(z.string(), z.unknown()).array().max(limits.components),
      findings: z.record(z.string(), z.unknown()).array().max(limits.findings),
      omitted: int,
      source: z.literal('editor'),
      units: z.literal('m'),
      version: z.literal(limits.version)
    }),
    readOnly: true
  },
  humanoit_observe_playback: {
    description:
      'Audit one to four components at up to six later moments of a clip that is already playing. Requires control. Never starts, stops or seeks motion. Each sample gives the clip time, components with bounds, layout and edge length change, and findings. An unknown check or a null edge length change is not clear. Ends early with a reason when playback stops, stalls, changes clip or a component is replaced. limits works as in humanoit_audit_character. No files or images.',
    inputSchema: z
      .strictObject({
        components: requestedComponents,
        frames: int.positive().max(limits.frames).default(limits.sampled),
        limits: componentLimits
      })
      .refine(limitsMatch, 'Limits must name a requested component.'),
    // Samples stay open for the same reason as the audit records.
    outputSchema: z.object({
      clip: z.string(),
      frames: z.record(z.string(), z.unknown()).array().max(limits.frames),
      reason: z.string().optional(),
      source: z.literal('editor'),
      units: z.literal('m'),
      version: z.literal(limits.version)
    }),
    readOnly: true
  },
  humanoit_highlight_faces: {
    description:
      'Outline one to eight triangles of one component above the editor view for 15 seconds. Requires control. Give id, expectedLayout and faces together, taken from humanoit_audit_character, or {} to clear. shown counts triangles projecting into the view at first draw; covering surfaces are not tested. Refused while a clip plays or the mesh is hidden. Changes no project data.',
    inputSchema: z.strictObject({
      expectedLayout: requestedComponents.element.shape.expectedLayout,
      faces: int.array().nonempty().max(limits.faces).optional(),
      id: geometryQuery.shape.id
    }),
    outputSchema: z.object({shown: int.max(limits.faces)})
  },
  humanoit_get_preview:{
    description:'Read the preview mode, saved fill, both sets of adjustments and saved, available and visible Anime face rig flags. Studio means Full. Requires control.',
    inputSchema:z.strictObject({}),outputSchema:preview,readOnly:true
  },
  humanoit_set_preview:{
    description:'Select Realistic or Anime in Full and patch only that fill’s settings in one undoable edit. Omit animeFace to preserve the rig choice. The illustrated head hides native face edits. Read humanoit://stylization. Requires control.',
    inputSchema:z.strictObject({
      renderStyle,mode:mode.default('studio').describe('Full by default. Use the previous mode to restore a diagnostic view.'),
      animeFace:z.boolean().optional().describe('Switch the illustrated head on or off with Anime fill.'),
      settings:z.strictObject({...realistic,...anime}).partial().optional().describe('Only fields of the requested fill. Face shading requires the Anime face rig.'),
      expected:preview.optional().describe('Pass the complete latest humanoit_get_preview result to reject stale edits.')
    }),outputSchema:preview
  },
  humanoit_list_controls:{
    description:'Search sliders and color channels by ID, label or group. Query pose. for local pelvis, spine, arm, finger and leg rotations in degrees. Query posture for local neck and head pitch. Query iris for the active eye material on each side, baseColor for skin, lipColor or browColor for face pigments. Returns values, ranges and units. Query eyebrow for individual hairs, browFill for the skin tint under them, lidShade and lipDepth for shading, lashes for shape, grooms and dye, beard for fitted-head facial hair. Raise beardDensity for stubble. Use beardChin for chin coverage and beardMustacheDensity for independent mustache density (-1 links to beard). beardChin scales chin coverage. beardSoulPatchDensity sets local density directly below the lower lip, 0–100 or −1 to follow the chin. beardMustacheDensity 0–100 overrides beard density and beardMustache coverage, −1 restores linked behavior. Use appearance.faceFidelity 1 to enable fitted-face strands and expression detail. Set length in mm (0 for shaved) independently from density (0 for bare). Use fiberOutput for GLB export options. Legacy mesh exports omit facial hair. For exact reads pass ids. Set gazeProvenance: true to list only read-only gazeOverride. direction records: 0 inherits, 1 explicitly overrides even when zero. Requires control.',
    inputSchema:z.strictObject({
      query:z.string().max(100).optional(),ids:z.array(id).min(1).max(128).optional(), gazeProvenance:z.boolean().optional(),
      offset:int.default(0),limit:int.min(1).max(128).default(50)
    }),
    outputSchema:z.strictObject({total:int,offset:int,controls:z.array(control).max(128)}),readOnly:true
  },
  humanoit_set_controls:{
    description:'Apply character sliders together as one undoable edit. Use IDs and units from humanoit_list_controls. Pass expected from the latest read to reject stale batches. Body measurements set pins. Sculpt edits enable sculpt. Hand and foot surface edits enable detail on that side. Color channels use whole sRGB bytes (0–255). Color edits select Studio shading and preserve the active eye material. Use innerMix, lipTint and lipLowerMix for pigment strength. Requires control.',
    inputSchema:z.strictObject({changes:z.array(change.extend({expected:z.number().optional()})).min(1).max(128)}),
    outputSchema:z.strictObject({applied:z.array(change).max(128)})
  },
  humanoit_set_pose:{
    description:'Pose an editable Creator body in one undoable edit. Supply rotations to set named local offsets over the current stance, preserving other joints, or source to replace the body pose with a Projects GLB frame like Keep this frame. Stop motion first. Requires control, plus project files for source. Bake clothing after posing and export with preset rigged to keep the pose.',
    inputSchema:z.strictObject({
      rotations:z.record(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),z.array(z.number().min(-180).max(180)).length(3))
        .optional().describe('Joint names from pose.<name>.x mapped to [x,y,z] local degrees. Example: {"spine_03":[0,0,-10]}.'),
      space:z.literal('local').optional(),
      source:z.string().max(255).refine(file=>validAsset(file)&&/\.glb$/i.test(file)).optional()
        .describe('Self-contained animated GLB filename in Projects. Uses the first skeletal clip.'),
      frame:int.optional().describe('Zero-based frame at 30 fps. Defaults to 0. Only with source.'),
      rootOffsetMm:z.array(z.number().min(-4000).max(4000)).length(3).optional()
        .describe('Set root translation [x,y,z] in mm, Y up, after grounding or imported motion.')
    }).refine(a=>a.source?a.rotations===undefined:
      a.frame===undefined&&(a.rotations?Object.keys(a.rotations).length>0:!!a.rootOffsetMm),
      'Use source and optional frame, or local rotations. Either accepts rootOffsetMm.'),
    outputSchema:z.strictObject({applied:z.literal(true),joints:int,frame:int.optional(),seconds:z.number().nonnegative().optional()})
  },
  humanoit_smooth_face:{
    description:'Smooth a local patch of facial skin or restore earlier brush work. One undoable edit. Requires control. Supply either a welded vertex or a point on exposed skin in a humanoit_capture image (also requires capture permission). Match the head, mouth or eyes focus, side and image dimensions. For a triptych use one tile and its angle. Preview first to check the location and displacement without editing.',
    inputSchema:z.strictObject({
      vertex:faceVertex.optional().describe('Editable face vertex ID, for example from a preview.'),
      point:facePoint.optional(),
      expectedVertex:faceVertex.optional().describe('For point edits, reject the edit if the pick differs from this preview vertex.'),
      radiusMm:z.number().min(2).max(40).default(12),strength:z.number().min(1).max(100).default(40),
      mirror:z.boolean().default(false),passes:z.number().int().min(1).max(32).default(1),
      mode:z.enum(['smooth','restore']).default('smooth'),preview:z.boolean().default(false)
    }).refine(({vertex,point,expectedVertex})=>point?vertex===undefined:vertex!==undefined&&expectedVertex===undefined,
      'Use exactly one vertex or point. Only a point accepts expectedVertex.'),
    outputSchema:z.strictObject({
      vertex:faceVertex,count:int.describe('Number of distinct vertices moved across all passes.'),
      peakMm:z.number().nonnegative().describe('Largest displacement in millimetres across all passes.'),
      applied:z.boolean()
    })
  },
  humanoit_measurements:{
    description:'Read the current measurement CSV values plus named landmarks in posed model space (millimetres, Y up). Requires control.',
    inputSchema:z.strictObject({}),
    outputSchema:z.strictObject({
      measurements:z.array(measurement).max(512),landmarks:z.array(landmark).max(1024),
      space:z.literal('posed'),unit:z.literal('mm'),up:z.literal('Y')
    }),readOnly:true
  },
  humanoit_measure_extremity:{
    description:'Read one MetaHuman hand or foot in the rest pose (mm). Length follows the digit chain. Width and depth use the middle of the distal segment. PIP to shaft is a unitless ratio. Missing sections and inapplicable ratios are null. Use humanoit_list_controls for slider units and locks. Requires control.',
    inputSchema:z.strictObject(extremity),
    outputSchema:z.strictObject({
      ...extremity,space:z.literal('rest'),unit:z.literal('mm'),
      overall:z.array(z.strictObject({id,label:text,mm:section,controlId:id.nullable()})).min(3).max(4),
      digits:z.array(digit).length(5)
    }),readOnly:true
  },
  humanoit_check_garment_motion:{
    description:'Check the visible sewn and surface-bound project garments in the current Body Dynamic routine. Open Body or Clothing and stop playback first. Returns three decoded poses, solver and pin counts. With wizard, publish front then left as review evidence and read the resulting images using wizard_image. Requires control and viewport capture.',
    inputSchema:z.strictObject({
      version:z.uuidv4(),angle:z.enum(['front','left','right','back','threeQuarter']).default('front'),
      wizard:z.strictObject({wizardId:z.uuid(),revision:z.int().nonnegative(),nodeId:z.string().regex(/^(clothing|apparel-\d+)$/)}).optional()
    }).refine(a=>!a.wizard||['front','left'].includes(a.angle),'Use front or left for wizard motion evidence.'),
    outputSchema:z.strictObject({
      id:z.uuid().optional(),revision:z.int().nonnegative().optional(),
      version:z.uuidv4(),routine:z.string(),backend:z.enum(['metal','cpu','cuda','surface']),cached:z.boolean(),
      times:z.array(z.number()).length(3),angle:z.string(),
      layers:z.array(z.strictObject({id,binding:z.literal('surface').optional(),edges:int,pinnedEdges:int,pointPins:int})),
      image:z.strictObject({mimeType:z.literal('image/png'),data:z.string().max(24*1024*1024)}).optional()
    })
  },
  humanoit_capture:{
    description:'Render a PNG at the requested angle, focus and size, then restore the editor view. Use angle triptych for front, threeQuarter and left across one image (try 1536x512). Use handPair for both hands. Angle current skips auto-framing, ignores focus and side and uses the requested aspect. Pause playback and spin. Compare cameraKey across captures to detect camera drift. With Face fidelity enabled, current and single head, eyes or mouth captures return faceBrush for humanoit_paint_face_hair. Requires control and viewport capture permission.',
    inputSchema:z.strictObject({
      angle:capture.angle.default('front'),focus:capture.focus.default('full'),side:capture.side.default('both'),
      width:size.default(1024),height:size.default(1024)
    }),
    outputSchema:z.strictObject({...capture,faceBrush:z.uuidv4().optional(),cameraKey:z.string().max(1024).optional(),image:z.strictObject({mimeType:z.literal('image/png'),data:z.string().max(24*1024*1024)})}),
    readOnly:true
  }
}

const variationId=z.string().max(80).regex(/^(body\.\d+|face\.[A-Za-z0-9_]+)$/)
const seed=z.int().min(0).max(0xffffffff)
const proposed=z.array(change.extend({expected:z.number()})).max(128)
export const variations={
  humanoit_vary:{
    description:'Preview a reproducible body and face variation of an editable Creator character. Returns a body and head PNG, changes and any new pins for kept measurements. Existing body pins stay fixed unless ranged. Use body.* and face.* IDs and limits from humanoit_list_controls. No project edits. Requires control and capture.',
    inputSchema:z.strictObject({
      seed,strength:z.number().positive().max(1).default(.65),scope:z.enum(['both','body','face']).default('both'),
      keep:z.array(variationId).max(128).default([]),
      ranges:z.record(variationId,z.tuple([z.number(),z.number()])).default({})
    }),
    outputSchema:z.strictObject({proposal:z.uuidv4(),seed,changes:proposed,anchors:proposed,
      image:z.strictObject({mimeType:z.literal('image/png'),data:z.string().max(24*1024*1024)})}),readOnly:true
  },
  humanoit_apply_variation:{
    description:'Apply the latest humanoit_vary proposal and its measurement pins in one undoable edit. Single use, on the unchanged character only. Requires control.',
    inputSchema:z.strictObject({proposal:z.uuidv4()}),
    outputSchema:z.strictObject({applied:z.array(change).max(128)})
  }
}
