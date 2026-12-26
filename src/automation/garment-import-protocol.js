import {z} from 'zod'

export const maxBytes=32_000_000
const version=z.uuidv4()
const id=z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
const region=z.string().min(1).max(80)
const offset=z.int().min(0).max(Math.ceil(maxBytes/3)*4)
export const chunk=z.strictObject({
  offset,data:z.string().min(1).max(49152).regex(/^[A-Za-z0-9+/]+={0,2}$/),final:z.boolean()
})

export const commands={
  humanoit_list_parts:{
    description:'List isolated projectProp and projectGarment layers, their worn ids, regions, selection and attachment. Labels only with project files access. Requires control.',
    readOnly:true,inputSchema:z.strictObject({}),
    outputSchema:z.strictObject({version,layers:z.array(z.strictObject({
      id,type:z.enum(['projectProp','projectGarment']),visible:z.boolean(),selected:z.boolean(),
      anchor:id.optional(),label:z.string().max(80).optional(),regions:z.array(region).max(256)
    })).max(32)})
  },
  humanoit_edit_part:{
    description:'Select or rename a project mesh by worn id and version from humanoit_list_parts. Use humanoit_adjust_garment for visibility, fit or material changes. Requires control. Undoable.',
    inputSchema:z.strictObject({id,version,select:z.literal(true).optional(),label:z.string().trim().min(1).max(80).optional()})
      .refine(a=>a.label||a.select),
    outputSchema:z.strictObject({id,version})
  },
  humanoit_replace_part:{
    description:'Replace one project mesh in place from authorized .garment.json bytes. Match type and rigid joint. Keep id, order, label, visibility, rigid fit and coverage. Send the worn id and version on every chunk. Base64 up to 49152 characters per chunk and 32 MB per file. Start at offset 0 and follow nextOffset until final. Only final commits. Requires control. Undoable.',
    inputSchema:z.strictObject({id,version,chunk}),
    outputSchema:z.strictObject({version,nextOffset:offset.optional(),id:id.optional()})
      .refine(r=>(r.id===undefined)!==(r.nextOffset===undefined))
  },
  humanoit_restore_part:{
    description:'Undo the most recent MCP mesh replacement once, before other outfit changes. Use its returned id and version in the same editor session. Requires control.',
    inputSchema:z.strictObject({id,version}),
    outputSchema:z.strictObject({id,version})
  },
  humanoit_import_garment:{
    description:'Import one authorized .garment.json or .zmod as an editable project layer, or apply .zfab physical properties to a sewn layer by id and optional region (default whole). Use projectGarment for flexible geometry (absolute mm in the spread-arm fitting pose, geometry version 1 parts without anchor). Reserve projectProp for rigid objects. No paths. Use the version from humanoit_list_outfit. Send base64 file bytes in consecutive chunks up to 49152 characters, starting at offset 0 and continuing at nextOffset until final. Limit 32 MB. Only final commits. Requires control. Undoable.',
    inputSchema:z.strictObject({
      version,format:z.enum(['garment.json','zmod','zfab']),chunk,id:id.optional(),region:region.optional()
    }).refine(a=>a.format==='zfab'?!!a.id:!a.id&&!a.region,'Specify a worn id and optional panel only for zfab.'),
    outputSchema:z.strictObject({
      version,nextOffset:offset.optional(),added:id.optional(),id:id.optional(),region:region.optional(),
      omittedJoins:z.int().nonnegative().optional(),skippedParts:z.int().nonnegative().optional()
    })
  }
}
