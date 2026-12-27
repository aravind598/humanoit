import {clearance, prepareSurface} from './surface-clearance.js'
import {Vector3} from 'three'
import {diagnose} from './diagnostics.js'
import {profile, compareProfiles} from './quality-profile.js'
import {penetration, spatial} from './spatial-quality.js'

/**
 * @typedef {import('zod').infer<typeof import('../automation/quality-protocol.js').qualityQuery>} QualityQuery
 * @typedef {{names:(string|null)[],origins:number[][],parents?:ArrayLike<number>,
 *   visit:(vertex:number,fn:(joint:number,weight:number)=>void)=>void}} Rig
 * @typedef {{metallic:number|null,roughness:number|null,opacity:number|null,
 *   mode:'MASK'|'BLEND'|'OPAQUE',doubleSided:boolean,channels:string[],color:number[]|null}} Finish
 * @typedef {{world:Float32Array|Float64Array,index?:Uint32Array|Uint16Array|null,rig?:Rig|null,finishes?:Finish[],
 *   morphCount?:number,materialCount?:number,missingUV?:boolean[],
 *   materialAt?:((face:number)=>number|undefined)|null}} Surface
 * @typedef {{vertices:number,triangles:number,invalidVertices:number,worldBounds:number[][],
 *   normal:boolean,tangent:boolean,uv:string[],maxEdgeLengthChange:number|null,skin?:{joints:number}|null,
 *   morphCount?:number,topology:{boundaryEdges:number,nonManifoldEdges:number,degenerate:number,
 *   skipped:number,trailingCorners:number}}} SurfaceRow
 * @typedef {{id:string,parent?:string,partId?:string|null,role?:string|null,name?:string|null,
 *   localMatrix?:number[],worldMatrix?:number[],vertices?:number,
 *   read?:(detail:boolean,collect:(s:Surface)=>void)=>SurfaceRow|{unavailable:string}}} Entry
 */

// Cache only within one snapshot. The next animation frame can reuse IDs with new buffers.
function snapshotReader(items) {
  const cache = new Map()
  return id => {
    if (!cache.has(id)) cache.set(id, read(items, id))
    return cache.get(id)
  }
}

function read(items, id) {
  const item = items.find(r => r.id === id)
  if (!item?.read || item.vertices > 250000) return null
  let surface
  const row = item.read(true, data => {
    surface = data
  })
  if (
    !surface ||
    !('topology' in row) ||
    !row.topology ||
    !row.worldBounds ||
    row.triangles > 200000 ||
    row.invalidVertices ||
    row.topology.skipped ||
    row.topology.trailingCorners
  )
    return null
  const topology = row.topology
  const node = item.localMatrix ? item : items.find(n => n.id === item.parent)
  return {
    row,
    surface,
    item,
    node,
    closed: !topology.boundaryEdges && !topology.nonManifoldEdges && !topology.degenerate
  }
}

function anchor(surface, rig, spec) {
  const j = rig?.names.indexOf(spec.joint) ?? -1
  if (
    j < 0 ||
    j !== rig.names.lastIndexOf(spec.joint) ||
    !rig.origins[j] ||
    spec.vertex >= surface.world.length / 3
  )
    return {unavailable: 'Unknown or ambiguous joint or vertex.'}
  const point = new Vector3().fromArray(surface.world, spec.vertex * 3)
  const distance = point.distanceTo(new Vector3(...rig.origins[j]))
  return {vertex: spec.vertex, joint: spec.joint, distance, limit: spec.maxDistance}
}

// Compare only checks with matching context. No report is stored in the editor.
function scope(source, options, reference) {
  const key = JSON.stringify([source, {...options, history: undefined, reference: undefined}, reference])
  let h = 2166136261
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619)
  return source + '-' + (h >>> 0)
}

function issueFaces(code, evidence, geometry) {
  if (code === 'uvOverlap') return evidence.flat()
  if (code === 'contact') return evidence.map(pair => pair[0])
  if (code === 'thinShell' || code === 'penetration') return [evidence.face]
  return geometry?.[code] ?? []
}

function issueVertices(code, evidence, faces, surface) {
  if (code === 'invalidWeights') return evidence
  if (code === 'attachment') return [evidence.vertex]
  const vertices = new Set()
  for (const face of faces) {
    for (let corner = 3 * face; corner < 3 * face + 3; corner++)
      vertices.add(surface.index?.[corner] ?? corner)
  }
  return [...vertices].slice(0, 8)
}

function nextAction(code, faces) {
  if (faces.length)
    return 'Preview the marked faces from both sides. Confirm the seam before adjusting this patch.'
  if (code === 'attachment')
    return 'Check the named joint and move only this anchor if the offset is unintended.'
  if (code === 'invalidWeights') return 'Check weights at the listed vertices against the original rig.'
  if (code.endsWith('Change')) return 'Compare this part with the prior version at matching pose and scale.'
  if (code === 'proportion' || code === 'shoulderAsymmetry')
    return 'Confirm the intended style in a frontal view of the torso.'
  return 'Review the indicated material or component against its original before editing.'
}

function checkSurface(row, surface, audit, frameOnly, issue, unknown) {
  const topology = row.topology
  if (topology.nonManifoldEdges) issue('nonManifold', topology.nonManifoldEdges)
  if (topology.degenerate) issue('degenerate', topology.degenerate)
  if (audit.rig?.invalid) issue('invalidWeights', audit.rig.suspects, 'measured', 'error')
  if (audit.uv0?.overlap.pairs) issue('uvOverlap', audit.uv0.overlap.examples)
  if (!frameOnly && !audit.rig) unknown.push('invalidWeights')
  if (
    !frameOnly &&
    (topology.degenerate ||
      !audit.uv0 ||
      audit.uv0.invalidUV ||
      audit.uv0.collapsedUV ||
      !audit.uv0.overlap.complete)
  )
    unknown.push('uvOverlap')
  if (audit.cost?.unresolvedMaps) issue('unresolvedMaps', audit.cost.unresolvedMaps)
  const finishes = surface.finishes ?? []
  if (surface.materialCount > finishes.length) unknown.push('invalidPbr', 'ignoredAlpha', 'textureWithoutUV')
  if (audit.cost?.materialScanTruncated) unknown.push('unresolvedMaps')
  for (const [slot, m] of finishes.entries()) {
    for (const key of ['metallic', 'roughness', 'opacity'])
      if (m[key] != null && (!Number.isFinite(m[key]) || m[key] < 0 || m[key] > 1))
        issue('invalidPbr', {slot, key})
    if (m.color?.some(v => !Number.isFinite(v) || v < 0 || v > 1)) issue('invalidPbr', {slot, key: 'color'})
    if (m.mode === 'OPAQUE' && m.opacity < 1 && m.opacity != null) issue('ignoredAlpha', {slot})
    if (surface.missingUV?.[slot]) issue('textureWithoutUV', {slot})
  }
}

function checkPlacement(options, row, surface, geometry, anatomy, frameOnly, issue, unknown) {
  const span = geometry?.normalSpan.minSpan
  if (!frameOnly && options.minThickness != null) {
    if (!span) unknown.push('thinShell')
    else if (span.metres < options.minThickness) issue('thinShell', span, 'sampled')
  }
  if (options.jointMargin != null) {
    if (!surface.rig) unknown.push('jointOutsideBounds')
    else {
      const outside = []
      for (const [i, p] of surface.rig.origins.entries()) {
        if (
          p?.some(
            (x, k) =>
              x < row.worldBounds[0][k] - options.jointMargin ||
              x > row.worldBounds[1][k] + options.jointMargin
          )
        )
          outside.push({joint: surface.rig.names[i], position: p})
      }
      if (outside.length) issue('jointOutsideBounds', outside.slice(0, 6), 'envelope heuristic')
    }
  }
  if (!frameOnly && options.shoulderTolerance != null) {
    if (!Number.isFinite(anatomy?.shoulderHeightDelta)) unknown.push('shoulderAsymmetry')
    else if (Math.abs(anatomy.shoulderHeightDelta) > options.shoulderTolerance)
      issue('shoulderAsymmetry', anatomy.shoulderHeightDelta, 'pose dependent')
  }
  if (!frameOnly && options.waistHipRange) {
    const [min, max] = options.waistHipRange
    if (min > max || !Number.isFinite(anatomy?.waistHipRatio)) unknown.push('proportion')
    else if (anatomy.waistHipRatio < min || anatomy.waistHipRatio > max)
      issue('proportion', anatomy.waistHipRatio, 'user range')
  }
}

function compareSurfaces(surface, topology, against, target, frameOnly, issue, unknown) {
  let area = null,
    contact = null
  if (against) {
    if (target && !target.row.topology.degenerate && !topology.degenerate) {
      const tree = (target.tree ??= prepareSurface(target.surface))
      area = penetration(surface, tree, target.closed, frameOnly ? 128 : 512)
      contact = clearance(surface, tree, target.closed)
      if (contact?.triangleContact) issue('contact', contact.contactExamples)
      if (area.deepest) issue('penetration', area.deepest, 'sampled')
    }
    if (contact?.triangleContact == null) unknown.push('contact')
    if (!area || area.unavailable) unknown.push('penetration')
  }
  return {area, contact}
}

function compareHistory(history, key, codes, unknown) {
  const prior = history.filter(h => h.scope === key),
    last = prior.at(-1)
  // A check skipped this time cannot clear an earlier finding.
  const active = [...new Set([...codes, ...(last?.codes ?? []).filter(c => unknown.includes(c))])]
  const added = last ? codes.filter(c => !last.codes.includes(c)) : []
  const returned = added.filter(c => prior.some(h => h.codes.includes(c)))
  const cleared = last ? last.codes.filter(c => !codes.includes(c) && !unknown.includes(c)) : []
  return {
    changes: {comparable: !!last, added, returned, cleared},
    history: [...prior, {scope: key, codes: active}].slice(-8)
  }
}

// Keep the finding, but never send NaN or Infinity through the MCP result schema.
/** @param {Finish} finish */
function safeFinish(finish) {
  const {metallic, roughness, opacity, color} = finish
  return {
    ...finish,
    metallic: Number.isFinite(metallic) ? metallic : null,
    roughness: Number.isFinite(roughness) ? roughness : null,
    opacity: Number.isFinite(opacity) ? opacity : null,
    color: color?.every(value => Number.isFinite(value) && Math.abs(value) <= 1e6) ? color : null
  }
}

function review(source, get, options, other, frameOnly, paired) {
  const {id, against, select, attachment, history = []} = options
  const current = get(id)
  if (!current) return {id, unavailable: 'Select a valid CPU triangle mesh within the audit limits.'}
  const {row, surface, closed, item} = current
  if (options.expectedPartId && item.partId !== options.expectedPartId)
    return {id, unavailable: 'Source binding changed. Reconfirm the primitive and its mask.'}
  if (select?.material != null && !surface.materialAt)
    return {id, unavailable: 'Material group limit exceeded.'}
  const audit = frameOnly ? {} : diagnose(source, row, surface, {}, [])
  const geometry = frameOnly ? null : spatial(surface, select, closed)
  const findings = [],
    unknown = []
  const expectations = {
    penetration: 'No unintended inside area',
    contact: 'No unintended face contact',
    thinShell: 'Normal chord >= ' + options.minThickness + ' m',
    attachment: 'Distance <= ' + attachment?.maxDistance + ' m',
    proportion: 'Approved waist/hip interval ' + options.waistHipRange,
    shoulderAsymmetry: 'Absolute difference <= ' + options.shoulderTolerance + ' m',
    jointOutsideBounds: 'Inside component bounds plus ' + options.jointMargin + ' m',
    invalidPbr: 'Finite factor between 0 and 1',
    ignoredAlpha: 'Opaque alpha of 1 or explicit blending',
    textureWithoutUV: 'Texture coordinates available',
    uvOverlap: 'No unintended chart overlap'
  }
  function issue(code, evidence, confidence = 'measured', severity = 'review') {
    const faces = [...new Set(issueFaces(code, evidence, geometry))]
    const vertices = issueVertices(code, evidence, faces, surface)
    const expected =
      expectations[code] ??
      (code.endsWith('Change') ? 'Match approved reference at the same pose' : 'Zero reported defects')
    const action = nextAction(code, faces)
    findings.push({code, id, severity, confidence, evidence, faces, vertices, expected, action})
  }
  const {topology} = row
  checkSurface(row, surface, audit, frameOnly, issue, unknown)
  const finishes = surface.finishes?.map(safeFinish) ?? []
  const signature = frameOnly ? null : profile(row, {...surface, finishes})
  const anatomy = audit.anatomy
  checkPlacement(options, row, surface, geometry, anatomy, frameOnly, issue, unknown)
  const target = against && against !== id ? get(against) : null
  const {area, contact} = compareSurfaces(surface, topology, against, target, frameOnly, issue, unknown)
  const mount = attachment ? anchor(surface, against ? target?.surface.rig : surface.rig, attachment) : null
  if (mount?.unavailable) unknown.push('attachment')
  else if (mount && mount.distance > mount.limit) issue('attachment', mount, 'joint distance')
  let ref = null
  if (!frameOnly) ref = other ? profile(other.row, other.surface) : options.reference
  const comparison = ref ? compareProfiles(signature, ref, surface, other?.surface) : null
  if (comparison && Object.keys(comparison.changed).length) issue('attributeChange', comparison.changed)
  if (comparison && Object.values(comparison.silhouettes).some(x => x != null && x < 1))
    issue('outlineChange', comparison.silhouettes, '32 pixel masks')
  if (comparison && comparison.boundsDelta.flat().some(d => Math.abs(d) > 1e-5))
    issue('boundsChange', comparison.boundsDelta)
  if (comparison && Object.values(comparison.silhouettes).includes(null)) unknown.push('outlineChange')
  const key = scope(source, options, ref)
  const codes = [...new Set(findings.map(f => f.code))]
  if (frameOnly) {
    unknown.push('invalidWeights', 'uvOverlap', 'unresolvedMaps')
    if (options.minThickness != null) unknown.push('thinShell')
    if (options.shoulderTolerance != null) unknown.push('shoulderAsymmetry')
    if (options.waistHipRange) unknown.push('proportion')
    if (options.reference || paired) unknown.push('attributeChange', 'outlineChange', 'boundsChange')
  }
  const frame = {
    id,
    codes,
    unknown,
    bounds: row.worldBounds,
    contact: contact?.triangleContact ?? null,
    depth: area?.deepest?.depth ?? null,
    edgeChange: row.maxEdgeLengthChange,
    degenerate: topology.degenerate,
    attachment: mount?.distance ?? null
  }
  if (frameOnly) return {id, frame}
  const recommendations = []
  if (contact?.triangleContact || area?.deepest)
    recommendations.push(
      'Inspect the listed face pairs and the deepest inside sample at the corresponding pose.'
    )
  if (mount?.distance > mount?.limit)
    recommendations.push('Check the selected anchor vertex and joint across the sampled frames.')
  if (comparison && findings.some(f => f.code.endsWith('Change')))
    recommendations.push(
      'Match coordinate frames, pose and component identity before investigating export loss.'
    )
  if (geometry.peakCrease)
    recommendations.push('Review the peak crease against intended seams and hard edges.')
  const {node} = current
  findings.sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'))
  const regions = audit.rig?.regions ?? [],
    region = regions.length === 1 ? regions[0] : null
  let side = null
  if (region?.startsWith('left')) side = 'left'
  else if (region?.startsWith('right')) side = 'right'
  const size = row.worldBounds[1].map((v, k) => v - row.worldBounds[0][k])
  return {
    id,
    size,
    region,
    side,
    role: item.role ?? null,
    partId: item.partId ?? null,
    label: node.name ?? '',
    parent: item.parent ?? null,
    localMatrix: node.localMatrix,
    worldMatrix: node.worldMatrix,
    against: against ?? null,
    findings: findings.slice(0, 8),
    omitted: Math.max(0, findings.length - 8),
    unknown,
    frame,
    recommendations,
    geometry,
    profile: signature,
    comparison,
    contact,
    area,
    mount,
    finishes,
    anatomy: anatomy ?? null,
    rig: audit.rig,
    cost: audit.cost,
    connectivity: audit.connectivity,
    ...compareHistory(history, key, codes, unknown)
  }
}

/**
 * @param {'glb'|'editor'} source
 * @param {Entry[]} items
 * @param {QualityQuery} query
 * @param {{items:Entry[],ids:string[]}|null} [references]
 * @param {boolean} [frameOnly] Skip UV and expensive silhouette scans on playback.
 */
export function quality(source, items, query, references, frameOnly = false) {
  const get = snapshotReader(items),
    getRef = references && snapshotReader(references.items)
  const reports = query.components.map((options, i) => {
    try {
      const other = references && getRef(references.ids[i])
      if (references && !other) return {id: options.id, unavailable: 'Reference component unavailable.'}
      return review(source, get, options, other, frameOnly, 'referenceIds' in query)
    } catch {
      return {id: options.id, unavailable: 'Unsupported or malformed geometry.'}
    }
  })
  return {version: 1, source, units: 'm', reports, playback: []}
}
