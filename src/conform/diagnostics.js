import {Box3, Vector3} from 'three'
import {inside, clearance as measure, prepareSurface} from './surface-clearance.js'
import {surfaceAudit,layout} from './surface-audit.js'
import {rigAudit,stress} from './rig-audit.js'
import {MeshBVH} from 'three-mesh-bvh'
import {materialAudit, requestedLimits} from './diagnostic-schema.js'
import {z} from 'zod'

/**
 * @typedef {Readonly<{attachment?: Readonly<{joint: string, maxDistance: number, vertex: number}> | undefined, jointMargin?: number | undefined, minThickness?: number | undefined, shoulderTolerance?: number | undefined, waistHipRange?: readonly [number, number] | undefined}>} Limits
 * @typedef {Readonly<{shoulderHeightDelta?: number, waistHipRatio?: number | null}>} Body - Empty when unmeasured.
 * @typedef {Readonly<{index?: unknown, rig?: unknown, world: Readonly<ArrayLike<number>>}>} Collected
 * @typedef {Readonly<{id: string, read?: unknown, vertices?: unknown}>} Item
 * @typedef {Readonly<{against?: string | undefined, items: readonly Item[], requested: Limits, surface: Collected, body: Body, bounds: readonly (readonly number[])[], wall?: unknown}>} Context
 * @typedef {Readonly<{observed?: number, range: readonly [number, number], report: object}>} Found - No `observed` means unknown.
 */
const anatomy = z.object({shoulderHeightDelta: z.number(), waistHipRatio: z.number().nullable()}),
  axes = z.array(z.number()),
  boxed = z.object({worldBounds: z.tuple([axes, axes])}),
  chord = z.object({face: z.number(), metres: z.number(), opposite: z.number()}),
  chorded = z.object({wall: z.object({minSpan: chord})}),
  collected = z.object({
    index: z.unknown().optional(),
    rig: z.unknown().optional(),
    world: z.union([z.instanceof(Float32Array), z.instanceof(Float64Array)])
  }),
  heard = z.object({
    against: z.string().optional(),
    limits: requestedLimits.input,
    wall: z.unknown().optional()
  }),
  inventory = z.array(
    z.object({id: z.string(), read: z.unknown().optional(), vertices: z.unknown().optional()})
  ),
  /** @type {import('zod').ZodType<readonly number[]>} - A joint origin. Its numbers may not be finite. */
  jointOrigin = z.custom(Array.isArray),
  joints = z.object({names: z.array(z.string().nullable()), origins: z.array(jointOrigin)}),
  /** Compares measurements with the caller's own limits. Each check is unknown unless fully measured. */
  limitAudit = {
    /**
     * @param {Readonly<object>} result - Surface diagnostics. Gets `limits` only when the query has them.
     * @param {readonly unknown[]} source - Inventory items, query, component row and collected surface.
     * @returns {object} The same result.
     */
    attach(result, [items, query, row, surface]) {
      const {against, limits: requested, wall} = heard.parse(query)
      if (requested) {
        const asked = {
            against,
            body: anatomy.safeParse(Reflect.get(result, 'anatomy')).data ?? {},
            bounds: boxed.parse(row).worldBounds,
            items: inventory.parse(items),
            requested,
            surface: collected.parse(surface),
            wall
          },
          checks = requestedLimits.codes.flatMap(code =>
            limitAudit[code](asked).map(found => limitAudit.judge(code, found))
          )
        // JSON writes an unknown (NaN) measurement as null.
        Object.assign(result, {limits: materialAudit.normalise({checks, requested})})
      }
      return result
    },
    /** @type {(context: Context) => readonly Found[]} - Distance from one vertex to one joint origin, or nothing when not asked. */
    attachment({against, items, requested: {attachment}, surface: {rig, world}}) {
      if (!attachment) {
        return []
      }
      const {joint, maxDistance: limit, vertex} = attachment,
        {names, origins} = joints.safeParse(limitAudit.rig(against, items, rig)).data ?? limitAudit.boneless,
        candidates = origins.filter((_origin, id) => names[id] === joint),
        [anchor = []] = candidates,
        // A vertex past the end or a missing joint reads as NaN, so the distance stays unknown.
        distance = new Vector3()
          .fromArray(world, vertex * limitAudit.sizes.axes)
          .distanceTo(new Vector3().fromArray(anchor)),
        /** @type {Found} */
        found = {range: [limitAudit.sizes.zero, limit], report: {limit}}
      // Two joints of one name leave it unclear which one was meant.
      if (candidates.length <= limitAudit.sizes.one && Number.isFinite(distance)) {
        Object.assign(found, {observed: distance})
        Object.assign(found.report, {joints: [{distance, name: joint}], vertices: [vertex]})
      }
      return [found]
    },
    // Stands in for a missing rig, so its joints stay unknown.
    boneless: {names: [], origins: []},
    /** @type {(context: Context) => readonly Found[]} - How far the component's joints lie outside its bounds, when asked. */
    jointOutsideBounds({bounds: [low = [], high = []], requested: {jointMargin: limit}, surface: {rig}}) {
      if (typeof limit !== 'number') {
        return []
      }
      const {names, origins} = joints.safeParse(rig).data ?? limitAudit.boneless,
        // Largest distance past the box on any axis, negative inside, not a number for an unplaced joint.
        /** @type {readonly Readonly<{distance: number, name: string | null}>[]} */
        every = names.map((name, id) => {
          const past = low.map((minimum, axis) => {
            const value = Number((origins[id] ?? []).at(axis))
            return Math.max(minimum - value, value - Number(high.at(axis)))
          })
          return {distance: Math.max(...past), name}
        }),
        placed = every.filter(joint => Number.isFinite(joint.distance)),
        remote = placed.filter(joint => joint.distance > limit + limitAudit.tolerance),
        short = placed.length < every.length,
        /** @type {Found} */
        verdict = {range: [limitAudit.sizes.zero, limit], report: {limit}}
      remote.sort((first, second) => second.distance - first.distance)
      // Without a breach, an unplaced joint leaves the whole check unknown.
      if (every.length > limitAudit.sizes.zero && (!short || remote.length > limitAudit.sizes.zero)) {
        Object.assign(verdict, {
          observed: Math.max(limitAudit.sizes.zero, ...placed.map(joint => joint.distance))
        })
        Object.assign(
          verdict.report,
          remote.length > limitAudit.sizes.zero && {
            joints: remote.slice(limitAudit.sizes.zero, limitAudit.sizes.listed)
          },
          short && {lowerBound: true}
        )
      }
      return [verdict]
    },
    /**
     * @param {string} code - Limit check.
     * @param {Found} found - One measurement.
     * @returns {object} The report form. Unknown has a null `exceeded`, never a pass.
     */
    judge(code, {observed = Number.NaN, range: [low, high], report}) {
      const {tolerance} = limitAudit,
        exceeded = observed < low - tolerance || observed > high + tolerance,
        judged = {code, exceeded, observed}
      if (Number.isNaN(observed)) {
        Object.assign(judged, {exceeded: observed})
      }
      return Object.assign(judged, report)
    },
    /** @type {(context: Context) => readonly Found[]} - The waist to hip ratio against the caller's range, when asked. */
    proportion({body: {waistHipRatio}, requested: {waistHipRange: limit}}) {
      if (!limit) {
        return []
      }
      const [low, high] = limit,
        /** @type {Found} */
        found = {range: limit, report: {limit}}
      // A reversed range judges nothing.
      if (low <= high) {
        Object.assign(found, {observed: waistHipRatio ?? Number.NaN})
      }
      return [found]
    },
    /**
     * @param {string | undefined} against - Paired component, if the query names one.
     * @param {readonly Item[]} items - Inventory.
     * @param {unknown} own - The component's rig.
     * @returns {unknown} The rig to measure on, or false when the neighbor cannot be read.
     */
    rig(against, items, own) {
      if (typeof against !== 'string') {
        return own
      }
      const neighbors = items.filter(
          item => item.id === against && Number(item.vertices) <= limitAudit.sizes.vertices
        ),
        /** @type {unknown[]} */
        seen = [],
        /** @type {(data: unknown) => number} */
        store = data => seen.push(data)
      try {
        for (const item of neighbors) {
          Reflect.apply(z.instanceof(Function).parse(item.read), item, [true, store])
        }
        return collected.parse(seen[limitAudit.sizes.zero]).rig
      } catch {
        return false
      }
    },
    /** @type {(context: Context) => readonly Found[]} - Shoulder height difference in metres, when asked. */
    shoulderAsymmetry({body: {shoulderHeightDelta}, requested: {shoulderTolerance: limit}}) {
      if (typeof limit !== 'number') {
        return []
      }
      const observed = Math.abs(Number(shoulderHeightDelta))
      return [{observed, range: [limitAudit.sizes.zero, limit], report: {limit}}]
    },
    sizes: {axes: 3, listed: 6, one: 1, vertices: 250_000, zero: 0},
    /** @type {(context: Context) => readonly Found[]} - The shortest sampled chord through the solid, when asked. */
    thinShell({requested: {minThickness: limit}, surface: {index, world}, wall}) {
      if (typeof limit !== 'number') {
        return []
      }
      const cast = z.instanceof(Function).parse(wall),
        {data} = chorded.safeParse(Reflect.apply(cast, cast, [{index, world}])),
        /** @type {Found} */
        found = {range: [limit, Number.POSITIVE_INFINITY], report: {limit}}
      if (data) {
        const {face, metres, opposite} = data.wall.minSpan
        Object.assign(found, {observed: metres})
        Object.assign(found.report, {faces: [face, opposite]})
      }
      return [found]
    },
    // Float32 rarely holds a decimal exactly, so this far (m or ratio) past a limit is still on it.
    tolerance: 1e-6
  }

/** @typedef {Readonly<ArrayLike<number> & Iterable<number>>} Numbers */
/** @typedef {Readonly<{full?: Numbers | null, index: Numbers | null | undefined, topology?: Readonly<Record<string, number>>, world: Numbers}>} Surface */
const buried = {
    /**
     * Whether a shell of the target may lie inside the audited surface, which its own corners cannot
     * show. An open surface has no inside, so only its bounds can rule a shell out.
     * @type {(audited: Surface, target: Surface) => boolean}
     */
    holds({full: index, topology = {}, world}, target) {
      const {none, tests} = buried.limits,
        {boundaryEdges, degenerate, nonManifoldEdges} = topology,
        box = new Box3().setFromArray(world),
        budget = {remaining: tests},
        closed = [boundaryEdges, degenerate, nonManifoldEdges].every(total => total === none),
        tree = prepareSurface({index, world})
      return buried.shells(target).some(shell =>
        // One corner outside clears a shell. An undecided corner may be inside.
        shell.every(
          point =>
            box.containsPoint(point) &&
            (!closed || !tree || budget.remaining < none || inside(tree, point, budget) !== false)
        )
      )
    },
    /** @type {(value: unknown) => value is Surface} */
    isSurface: value => value instanceof Object && 'world' in value,
    limits: {lanes: 3, none: 0, tests: 500_000},
    /** @type {(surface: unknown, row: unknown) => unknown} - Zone subsets and posed copies keep these. */
    mark(surface, row) {
      if (buried.isSurface(surface)) {
        Object.assign(surface, {full: surface.index, topology: buried.row.parse(row).topology})
      }
      return surface
    },
    row: z.object({topology: z.record(z.string(), z.number())}),
    /** @type {(surface: Surface) => ReadonlyArray<readonly Readonly<Vector3>[]>} - Corners grouped by shared vertices. */
    shells({index, world}) {
      const {lanes} = buried.limits,
        /** @type {Map<number, number>} */
        parents = new Map(),
        /** @type {(at: number) => number} */
        root = at => {
          let top = at
          for (let up = parents.get(top) ?? top; up !== top; up = parents.get(top) ?? top) {
            parents.set(top, parents.get(up) ?? up)
            top = up
          }
          return top
        },
        /** @type {Map<number, Vector3[]>} */
        shells = new Map(),
        used = [...(index ?? [])]
      // Union-find: each corner joins its triangle's first, so shared vertices merge shells.
      for (const [corner, at] of used.entries()) {
        parents.set(root(at), root(used[corner - (corner % lanes)] ?? at))
      }
      for (const at of new Set(used)) {
        const shell = shells.get(root(at)) ?? []
        shell.push(new Vector3().fromArray(world, lanes * at))
        shells.set(root(at), shell)
      }
      return [...shells.values()]
    }
  },
  /** @type {(source: unknown, tree: unknown, ...rest: readonly unknown[]) => object} */
  clearance = (source, tree, ...[closed, region]) => {
    const result = measure(source, tree, closed, region)
    // Zero sampled corners inside reads as clear, which is wrong for a part this surface may enclose.
    if (
      result.triangleContact === false &&
      result.insideSamples === buried.limits.none &&
      buried.isSurface(source) &&
      tree instanceof MeshBVH &&
      tree.geometry.index &&
      buried.holds(source, {
        index: tree.geometry.index.array,
        world: tree.geometry.getAttribute('position').array
      })
    ) {
      // With no sample inside, `deepest` is null, which also means unknown for the count.
      Object.assign(result, {
        insideSamples: result.deepest,
        method: 'The other part may lie inside this surface. Check from its side.'
      })
    }
    return result
  },
  metricNames = ['islands', 'maxEdgeLengthChange', 'sampledGap', 'insideSamples', 'height', 'waist', 'hips']

function difference(previous,current){
  if(['id','source','layout','against','targetLayout','zone'].some(key=>previous[key]!==current[key]))
    return {unavailable:'Source, selection or index layout changed. Re-establish correspondence.'}
  const subtract=(a,b)=>a.map((v,i)=>v-b[i])
  const metrics=Object.fromEntries(metricNames.map((name,i)=>{
    const a=current.metrics[i],b=previous.metrics[i]
    return [name,a==null||b==null?null:a-b]
  }))
  const landmarks=current.vertices.map((i,k)=>{
    const a=current.landmarks[k],b=previous.landmarks[previous.vertices.indexOf(i)]
    return a&&b?subtract(a,b):null
  })
  const before=new Map(previous.regions),after=new Map(current.regions)
  const changedRegions=[...new Set([...before.keys(),...after.keys()])].filter(k=>before.get(k)!==after.get(k))
  return {metrics,landmarks,changedRegions,bounds:current.bounds.map((v,k)=>subtract(v,previous.bounds[k]))}
}

const zoneCornerCount = 3,
  zoneExampleLimit = 8,
  /** @type {import('zod').ZodType<Readonly<ArrayLike<number>>>} */
  cornerIndices = z.custom(value => Array.isArray(value) || ArrayBuffer.isView(value)),
  zoneSurface = z.object({index: cornerIndices.nullish(), world: collected.shape.world}),
  zoneRig = z
    .object({
      dominant: z.instanceof(Int32Array),
      tags: z.array(z.string().nullable()),
      summary: z.object({selected: z.unknown(), invalid: z.number()})
    })
    .nullable(),
  zoneQuery = z.object({zone: z.string().optional(), against: z.string().optional()})

/**
 * @param {number} completeFaces - All-corners matches.
 * @param {number} mixedFaces - Partial-corner matches.
 * @param {readonly number[]} examples - Bounded source face IDs.
 * @param {number} invalid - Count of vertices with invalid skin weights.
 */
function zoneFaceReport(completeFaces, mixedFaces, examples, invalid) {
  if (invalid > 0) {
    return {unavailable: 'Invalid skin weights.'}
  }
  return {
    method: 'dominant-weight',
    completeFaces,
    mixedFaces,
    examples,
    partial: completeFaces > examples.length
  }
}

/**
 * Scan source triangles once for the explicit zone. All three dominant-weight corners must match.
 * Only clearance needs the full index list; the highlight diagnostic retains at most eight examples.
 * @param {unknown} surface - Validated inspection surface, not an exported/rendered face map.
 * @param {unknown} rig - Existing dominant joint classification.
 * @param {unknown} query - Inspection request.
 */
function zoneTriangles(surface, rig, query) {
  const {zone, against} = zoneQuery.parse(query)
  if (zone === undefined) {
    return undefined
  }
  const weights = zoneRig.parse(rig)
  if (weights === null) {
    return {report: {unavailable: 'No available skin rig.'}}
  }
  if (weights.summary.selected === undefined || weights.summary.selected === null) {
    return {
      report: {unavailable: weights.summary.invalid > 0 ? 'Invalid skin weights.' : 'Unknown rig zone.'}
    }
  }
  const {index, world} = zoneSurface.parse(surface),
    {dominant, tags} = weights,
    at = (/** @type {number} */ corner) => index?.[corner] ?? corner,
    matches = (/** @type {number} */ vertex) => tags[dominant[vertex] ?? -1] === zone,
    corners = index?.length ?? world.length / zoneCornerCount,
    examples = [],
    indices = [],
    faceIds = []
  let completeFaces = 0,
    mixedFaces = 0
  for (let corner = 0; corner < corners; corner += zoneCornerCount) {
    const first = at(corner),
      second = at(corner + 1),
      third = at(corner + 2),
      count = Number(matches(first)) + Number(matches(second)) + Number(matches(third))
    if (count === zoneCornerCount) {
      completeFaces += 1
      const face = corner / zoneCornerCount
      if (examples.length < zoneExampleLimit) {
        examples.push(face)
      }
      if (against !== undefined) {
        indices.push(first, second, third)
        faceIds.push(face)
      }
    } else if (count > 0) {
      mixedFaces += 1
    }
  }
  return {
    report: zoneFaceReport(completeFaces, mixedFaces, examples, weights.summary.invalid),
    index: new Uint32Array(indices),
    faceIds
  }
}

/**
 * Attach the optional diagnostic without changing the existing inspection row or snapshot contract.
 * @param {Readonly<object>} result - Diagnostics from surfaceAudit.
 * @param {unknown} source - Editor or GLB identity space.
 * @param {unknown} row - Current component row.
 * @param {unknown} surface - Collected surface.
 * @param {unknown} rig - Dominant weights.
 * @param {unknown} query - Inspection request.
 */
function attachZoneFaces(result, source, row, surface, rig, query) {
  const selection = zoneTriangles(surface, rig, query)
  if (selection !== undefined) {
    const {zone} = zoneQuery.parse(query),
      {id} = z.object({id: z.string()}).parse(row),
      {layout: currentLayout} = z.object({layout: z.string()}).parse(result)
    Object.assign(result, {zoneFaces: {...selection.report, source, id, layout: currentLayout, zone}})
  }
  return selection
}

function comparator(items,query,selected,rig){
  let index,faceIds
  if(query.zone){
    if(!rig?.summary.selected)return ()=>({unavailable:'No matching region on this surface.'})
    const complete = z
      .object({index: z.instanceof(Uint32Array), faceIds: z.array(z.number())})
      .parse(selected)
    if (complete.index.length === 0) {
      return () => ({unavailable: 'No complete triangles in this region.'})
    }
    index = complete.index
    faceIds = complete.faceIds
  }
  const other=items.find(r=>r.id===query.against)
  if(!other?.read||other.id===query.id||other.vertices>250000)
    return ()=>({unavailable:'Choose a different mesh with at most 250k vertices.'})
  let target
  const row=other.read(true,data=>{target=data})
  if(!target||!row.topology||row.invalidVertices||row.topology.skipped||row.topology.degenerate)
    return ()=>({unavailable:'Target unavailable or has invalid or degenerate faces.'})
  const closed=row.topology.boundaryEdges===0&&row.topology.nonManifoldEdges===0
  const tree=prepareSurface(target),targetRig=rigAudit(target,{}),targetLayout=layout(target)
  const region=targetRig?face=>targetRig.tags[targetRig.dominant[target.index?.[3*face]??3*face]]:null
  return surface=>({targetLayout,scope:query.zone??'whole',
    ...clearance(index?{...surface,index,faceIds}:surface,tree,closed,region)})
}

export function diagnose(source,row,surface,query,items){
  if(row.vertices>250000||row.triangles>200000||!row.worldBounds||row.invalidVertices||
    !row.topology||row.topology.skipped||row.topology.trailingCorners)
    return {unavailable:'Need a valid surface up to 250k vertices and 200k triangles.'}
  const result=surfaceAudit(surface),rig=rigAudit(surface,query)
  if(query.budget)result.cost.exceeded=Object.keys(query.budget).filter(k=>result.cost[k]>query.budget[k])
  result.rig=rig?.summary??null
  const zoneFaces = attachZoneFaces(result, source, row, surface, rig, query)
  if(surface.anatomy){
    try{result.anatomy=surface.anatomy()}
    catch{result.anatomy={unavailable:'No matching survey landmarks.'}}
  }
  let compare
  if(query.against){
    try{
      buried.mark(surface, row)
      compare = comparator(items, query, zoneFaces, rig)
      result.clearance=compare(surface)
    }catch{result.clearance={unavailable:'Cannot evaluate the second surface.'}}
  }
  if(query.poses){
    result.poseMethod='Independent world-axis linear skin probes from current coordinates. Target held fixed.'
    result.poses=query.poses.map(p=>!rig||rig.summary.invalid?{unavailable:'Need valid skin weights.'}:stress(surface,p,compare))
  }
  const {height,waist,hips}=result.anatomy??{}
  result.metricNames=metricNames
  result.snapshot={source,id:row.id,layout:result.layout,against:query.against??null,zone:query.zone??null,
    regions:rig?.signatures??[],targetLayout:result.clearance?.targetLayout??null,
    bounds:row.worldBounds,vertices:query.vertices??[],landmarks:row.landmarks,
    metrics:[result.connectivity.islands,row.maxEdgeLengthChange,result.clearance?.nearest?.distance,
      result.clearance?.insideSamples,height,waist,hips].map(x=>Number.isFinite(x)?x:null)}
  if(query.baseline)result.change=difference(query.baseline,result.snapshot)
  return limitAudit.attach(result, [items, query, row, surface])
}
