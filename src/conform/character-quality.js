import {diagnosticResult, materialAudit, requestedLimits} from './diagnostic-schema.js'
import table from './character-quality-wording.json' with {type: 'json'}
import {z} from 'zod'

/**
 * @typedef {Readonly<{clip: number, time: number}>} Instant - Zero-based clip and seconds of a sampled report.
 * @typedef {Readonly<{exceeded?: boolean | null, faces?: readonly number[] | undefined, joints?: readonly object[], limit?: number | readonly number[], lowerBound?: boolean, materials?: readonly object[], observed?: number, pairs?: ReadonlyArray<readonly number[]>, vertices?: readonly number[]}>} Result - No `observed` means unknown.
 * @typedef {Extract<NonNullable<z.infer<typeof Component.row>['audit']>, {layout: string}>} Audit
 * @typedef {z.infer<typeof Component.code>} Code
 * @typedef {Readonly<(typeof table)[Code] & {code: Code, component: string, faces: readonly number[], lowerBound: boolean, materials: readonly object[], observed: number, pairs: ReadonlyArray<readonly number[]>, request: number, vertices: readonly number[], limit?: number | readonly number[], joints?: readonly object[]}>} Finding
 * @typedef {Readonly<{codes: readonly Code[], id: string, partId?: string, revision?: string, scope?: Readonly<{against: string | null, zone: string | null, animation?: Instant | undefined, limits?: Readonly<object> | undefined}> | undefined, source: 'glb' | 'editor', unknown: readonly Code[]}>} Measured
 * @typedef {Readonly<{component: Measured | Readonly<{id?: string, unavailable: string}>, findings: readonly Finding[]}>} Summary
 */

class Component {
  static limits = {components: 4, corners: 3, findings: 8, none: 0, one: 1, text: 256, version: 1}
  static own = z.enum([
    'invalidWeights',
    'nonManifold',
    'degenerate',
    'uvOverlap',
    'unresolvedMaps',
    'contact',
    'penetration'
  ]).options
  static code = z.enum([...Component.own, ...materialAudit.codes, ...requestedLimits.codes])
  static count = z.int().nonnegative()
  // Strings are copied into the output, so each has the component ID bound.
  static text = z.string().max(Component.limits.text)
  static requests = z.array(z.unknown()).min(Component.limits.one).max(Component.limits.components)
  static request = z.strictObject({expectedPartId: z.string().optional(), report: z.unknown()})
  // Loose picks of the v1 row. The audit keeps its published strict schema.
  static row = z.object({
    audit: diagnosticResult.optional(),
    finishes: materialAudit.schema.optional(),
    id: Component.text,
    partId: Component.text.nullish(),
    skin: z.object({invalidWeights: Component.count.optional()}).nullish(),
    topology: z
      .object({
        boundaryEdges: Component.count,
        degenerate: Component.count,
        nonManifoldEdges: Component.count
      })
      .optional(),
    unavailable: Component.text.min(Component.limits.one).optional()
  })
  static report = z.object({
    animation: z.strictObject({clip: z.number(), time: z.number()}).optional(),
    fingerprint: Component.text.optional(),
    rows: z.array(Component.row).max(Component.limits.one),
    source: z.enum(['glb', 'editor']),
    unavailable: Component.text.default('Unknown component ID.'),
    version: z.literal(Component.limits.version)
  })
  /** @type {Partial<Audit>} - Empty when nothing was audited. */
  audit = {}
  /** @type {z.infer<typeof Component.row>} */
  row = {id: ''}
  /** @type {{animation?: Instant, fingerprint?: string, source: Measured['source']}} - Read only once a report has parsed. */
  report = {source: 'editor'}
  /** Why nothing could be measured, or empty. */
  unavailable = 'Malformed request, or not a report for one component.'
  /**
   * @param {unknown} value - One component request.
   * @param {number} index - Its position in the request list.
   */
  constructor(value, index) {
    this.index = index
    const asked = Component.request.safeParse(value),
      source = Component.report.safeParse(asked.success && asked.data.report)
    if (asked.success && source.success) {
      const found = source.data.rows.at(Component.limits.none)
      Object.assign(this, {report: source.data, unavailable: source.data.unavailable})
      if (found) {
        this.row = found
        this.unavailable = this.reason()
        if ((asked.data.expectedPartId ?? found.partId) !== found.partId) {
          this.unavailable = 'The part ID does not match.'
        }
      }
    }
  }
  /** @returns {string} Empty, or why the audit cannot be reported as this row. */
  refusal() {
    const {cost, snapshot} = this.audit
    if (snapshot && (snapshot.id !== this.row.id || snapshot.source !== this.report.source)) {
      return 'The audit belongs to a different component.'
    }
    if (cost && cost.triangles === Component.limits.none) {
      return 'No triangles to check.'
    }
    return ''
  }
  /** @returns {string} Why this row is unusable, or empty. */
  reason() {
    const {audit, unavailable} = this.row,
      {observed = Component.limits.none} = this.invalidWeights()
    if (audit && 'layout' in audit && typeof unavailable !== 'string') {
      this.audit = audit
      return this.refusal()
    }
    // A GLB row with invalid weights has a count but no audit.
    if (!audit && observed > Component.limits.none) {
      return ''
    }
    if (audit && 'unavailable' in audit) {
      return audit.unavailable.slice(Component.limits.none, Component.limits.text)
    }
    return unavailable ?? 'No audit for this component.'
  }
  /** @returns {Result} Vertices with unnormalized weights or unknown joints. */
  invalidWeights() {
    const {rig} = this.audit,
      {invalidWeights = Component.limits.none} = this.row.skin ?? {invalidWeights: Component.limits.none}
    if (rig) {
      return {observed: rig.invalid, vertices: rig.suspects}
    }
    if (invalidWeights > Component.limits.none) {
      return {observed: invalidWeights}
    }
    return {}
  }
  /** @returns {Result} Edges shared by more than two faces. */
  nonManifold() {
    const {topology} = this.row,
      {cost, defects: {nonManifold: faces} = {}} = this.audit
    // Edges of collapsed faces are not scanned, so zero proves nothing while one exists.
    if (topology && cost) {
      const {boundaryEdges, degenerate, nonManifoldEdges} = topology,
        // Edges are keyed by vertex index, so triangles that share none hide every junction.
        soup =
          cost.triangles > Component.limits.one && boundaryEdges === Component.limits.corners * cost.triangles
      if (nonManifoldEdges > Component.limits.none || (degenerate === Component.limits.none && !soup)) {
        return {faces, lowerBound: degenerate > Component.limits.none, observed: nonManifoldEdges}
      }
    }
    return {}
  }
  /** @returns {Result} Triangles with near-zero area. */
  degenerate() {
    const {topology} = this.row,
      {defects: {degenerate: faces} = {}} = this.audit
    if (topology) {
      return {faces, observed: topology.degenerate}
    }
    return {}
  }
  /** @returns {Result} Positive-area overlap in the first UV set. */
  uvOverlap() {
    const {uv0} = this.audit
    if (uv0) {
      const {collapsedUV, invalidUV, outside, overlap} = uv0,
        // Faces with bad UVs or no area were never compared, and wrapped ones not where they sample.
        complete =
          overlap.complete &&
          collapsedUV + invalidUV + outside === Component.limits.none &&
          this.degenerate().observed === Component.limits.none
      if ('pairs' in overlap && overlap.pairs > Component.limits.none) {
        const {examples: pairs} = overlap
        return {faces: pairs.flat(), lowerBound: !complete, observed: overlap.pairs, pairs}
      }
      if (complete) {
        return {observed: Component.limits.none}
      }
    }
    return {}
  }
  /** @returns {Result} Material maps that could not be read. */
  unresolvedMaps() {
    const {cost} = this.audit
    if (cost) {
      const {materialScanTruncated, unresolvedBaseColor, unresolvedMaps} = cost,
        observed = Math.max(unresolvedMaps, Number(unresolvedBaseColor))
      if (observed > Component.limits.none || !materialScanTruncated) {
        // Only GLB counts a missing base color apart from the maps, so it can be a second problem.
        const another = unresolvedBaseColor && this.report.source === 'glb',
          capped = unresolvedMaps > Component.limits.none && (another || materialScanTruncated)
        return {lowerBound: capped, observed}
      }
    }
    return {}
  }
  /** @returns {Result} Triangle contact with the compared neighbor, counted in example pairs. */
  contact() {
    const {clearance} = this.audit
    // A null answer means the search ran out. It can also stop early after a hit, so more pairs may exist.
    if (clearance && 'triangleContact' in clearance && clearance.triangleContact !== null) {
      /** @type {ReadonlyArray<Readonly<[number, number]>>} - Own and neighbor face IDs. */
      const adjacent = clearance.contactExamples,
        faces = adjacent.map(([face]) => face)
      return {faces, lowerBound: true, observed: adjacent.length, pairs: adjacent}
    }
    return {}
  }
  /** @returns {Result} Deepest sampled vertex inside the neighbor. */
  penetration() {
    const {clearance} = this.audit
    if (clearance && 'insideSamples' in clearance) {
      const {deepest, insideSamples} = clearance
      // Surfaces can cross between samples, so no inside sample is clear only without triangle contact.
      if (insideSamples === Component.limits.none && clearance.triangleContact === false) {
        return {observed: Component.limits.none}
      }
      if (deepest) {
        // Only some vertices are sampled, so the true depth can be larger.
        return {lowerBound: true, observed: deepest.distance, vertices: [deepest.vertex]}
      }
    }
    return {}
  }
  /**
   * @param {Code} code - Found code.
   * @param {number} observed - Its count or depth, above zero.
   * @param {Readonly<Omit<Result, 'observed'> & {observed?: number | null}>} result - Its examples. The audit schema keeps each list within eight.
   * @returns {Finding} Reportable finding, without repeated face IDs.
   */
  finding(code, observed, result) {
    const {faces = [], joints, limit, lowerBound = false, materials = [], pairs = [], vertices = []} = result,
      finding = {
        code,
        component: this.row.id,
        faces: [...new Set(faces)],
        lowerBound,
        materials,
        observed,
        pairs,
        request: this.index,
        vertices
      }
    return Object.assign(finding, table[code], materialAudit.normalise({joints, limit}))
  }
  /**
   * @param {Code} code - A check.
   * @returns {Result | Readonly<Omit<Result, 'observed'> & {observed?: number | null}> | undefined} Its reading.
   */
  check(code) {
    const own = Component.own.find(name => name === code),
      material = materialAudit.codes.find(name => name === code)
    if (own) {
      return this[own]()
    }
    if (material) {
      return materialAudit.check(material, this.row.finishes)
    }
    return requestedLimits.result(code, this.audit)
  }
  /** @returns {{findings: Finding[], unknown: Code[]}} Every applicable check. */
  measure() {
    /** @type {Finding[]} */
    const findings = [],
      {snapshot} = this.audit,
      /** @type {Code[]} */
      unknown = []
    for (const code of Component.code.options) {
      // Without a requested neighbor, contact and penetration do not apply.
      if (!snapshot || typeof snapshot.against === 'string' || !['contact', 'penetration'].includes(code)) {
        const result = this.check(code)
        if (result) {
          if (typeof result.observed !== 'number') {
            unknown.push(code)
          } else if (result.exceeded ?? result.observed > Component.limits.none) {
            findings.push(this.finding(code, result.observed, result))
          }
        }
      }
    }
    return {findings, unknown}
  }
  /** @returns {Summary} Component summary and its findings. */
  summary() {
    if (this.unavailable) {
      const {id} = this.row,
        refused = {unavailable: this.unavailable}
      return {component: Object.assign(refused, id !== '' && {id}), findings: []}
    }
    const {findings, unknown} = this.measure(),
      {animation, fingerprint, source} = this.report,
      {snapshot} = this.audit,
      {id, partId} = this.row,
      component = {codes: findings.map(finding => finding.code), id, source, unknown}
    return {
      component: Object.assign(
        component,
        snapshot && {
          scope: Object.assign(requestedLimits.scope(snapshot, this.audit.limits), animation && {animation})
        },
        typeof partId === 'string' && {partId},
        typeof fingerprint === 'string' && {revision: fingerprint}
      ),
      findings
    }
  }
}

/**
 * Turn audited single-component reports into bounded findings, without opening files or changing input.
 * @param {unknown} requests - One to four `{report, expectedPartId?}` requests.
 * @returns {{components: Summary['component'][], findings: Finding[], omitted: number, version: 1}} Listed and counted findings.
 * @throws {z.ZodError} Unless given one to four requests.
 */
export const componentFindings = requests => {
    const parts = Component.requests
        .parse(requests)
        .map((value, index) => new Component(value, index).summary()),
      raised = parts.flatMap(part => part.findings),
      sorted = [
        ...raised.filter(finding => finding.severity === 'error'),
        ...raised.filter(finding => finding.severity !== 'error')
      ]
    return {
      components: parts.map(part => part.component),
      findings: sorted.slice(Component.limits.none, Component.limits.findings),
      omitted: Math.max(Component.limits.none, sorted.length - Component.limits.findings),
      version: 1
    }
  },
  findingCode = Component.code
