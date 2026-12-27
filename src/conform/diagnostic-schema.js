import {z} from 'zod'
const componentId = z.string().min(1).max(256)
const metres = z.number().min(-1e6).max(1e6),
  xyz = z.tuple([metres, metres, metres])
const baseline = z.strictObject({
  id: componentId,
  source: z.enum(['editor', 'glb']),
  against: componentId.nullable(),
  zone: z.string().max(32).nullable(),
  regions: z.array(z.tuple([z.string().max(32), z.int()])).max(32),
  targetLayout: z.string().max(64).nullable(),
  layout: z.string().max(64),
  bounds: z.tuple([xyz, xyz]),
  vertices: z.array(z.int()).max(8),
  landmarks: z.array(xyz.nullable()).max(8),
  metrics: z.array(z.number().nullable()).length(7)
})

// Validate optional diagnostics without changing the published v1 row contract.
const n=z.int().nonnegative(),value=z.number(),point=z.tuple([value,value,value])
const name=z.string().max(64),box=z.tuple([point,point]),pair=z.tuple([n,n])
const unavailable=z.strictObject({unavailable:z.string()})
const island=z.strictObject({vertex:n,vertices:n})
const hit=z.strictObject({vertex:n,distance:value,world:point,targetWorld:point,nearRegion:name.nullable()})
const context={targetLayout:name.optional(),scope:name.optional()}
const clearance=z.union([unavailable.extend(context),z.strictObject({...context,
  triangleContact:z.boolean().nullable(),contactExamples:z.array(pair).max(4),samples:n.max(256),
  nearest:hit.nullable(),insideSamples:n.nullable(),deepest:hit.nullable(),method:z.string()})])
const pose=z.union([unavailable,z.strictObject({
  joint:name,axis:z.enum(['x','y','z']),degrees:value,affected:n,collapsed:n,
  worst:z.strictObject({ratio:value,triangle:n}).nullable(),clearance:clearance.optional()
})])
const overlap=z.union([z.strictObject({complete:z.literal(false),reason:name}),
  z.strictObject({complete:z.boolean(),pairs:n,examples:z.array(pair).max(4)})])
const rig=z.strictObject({
  invalid:n,unweighted:n,maxInfluences:n,weakDominance:n,suspects:z.array(n).max(6),
  bilateral:n,mixedSides:z.array(n).max(6),unusedJoints:n,regions:z.array(name).max(32),
  joints:z.array(z.strictObject({name,region:name.nullable(),world:point.nullable()})).max(32),
  selected:z.strictObject({vertices:n,example:n,bounds:box}).nullable().optional()
})
const anatomy=z.strictObject({height:value,chest:value,waist:value,hips:value,waistHipRatio:value.nullable(),
  shoulderHeightDelta:value,landmarks:z.record(name,point)})
const change=z.strictObject({metrics:z.record(name,value.nullable()),landmarks:z.array(point.nullable()).max(8),
  changedRegions:z.array(name).max(64),bounds:box})
const diagnosticResult = z.union([
  unavailable,
  z.strictObject({
  layout:name,connectivity:z.strictObject({islands:n,unused:n,skipped:n,largest:z.array(island).max(6),smallest:island.nullable()}),
  uv0:z.strictObject({invalidUV:n,collapsedUV:n,outside:n,maxAspect:value.nullable(),texelsPerMetre:value.nullable(),overlap}).nullable(),
  cost:z.strictObject({triangles:n,estimatedDraws:n,rgba8Bytes:n,unresolvedMaps:n,unresolvedBaseColor:z.boolean(),
    materialScanTruncated:z.boolean(),exceeded:z.array(name).max(3).optional()}),
  rig:rig.nullable(),anatomy:z.union([anatomy,unavailable]).optional(),clearance:clearance.optional(),
  poseMethod:z.string().optional(),poses:z.array(pose).max(4).optional(),metricNames:z.array(name).length(7),
    snapshot: baseline,
    change: z.union([change, unavailable]).optional()
})])
const fields = diagnosticResult.options[1].shape
const summaryFields = {
  contact: clearance.nullable(),
  cost: fields.cost,
  rig: fields.rig,
  anatomy: z.union([anatomy, unavailable]).nullable(),
  connectivity: fields.connectivity
}

export {baseline, diagnosticResult, summaryFields}
