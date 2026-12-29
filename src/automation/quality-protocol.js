import {componentFindings, findingCode} from '../conform/character-quality.js'
import {CommandError} from './errors.js'
import {commands} from './controls-protocol.js'
import {inspectFigure} from './inspect-figure.js'
import {isHidden, locateFaces} from './quality-highlight.js'
import {waitForEditor} from '../clothing/rest-fit.js'
import {requestedLimits} from '../conform/diagnostic-schema.js'
import {z} from 'zod'

/**
 * @typedef {z.infer<typeof findingCode>} Code
 * @typedef {import('../conform/character-quality.js').Summary['component']} Component
 * @typedef {Extract<Component, {codes: readonly Code[]}>} Measured
 * @typedef {Readonly<{clear: readonly Code[], open: readonly Code[]}>} Run
 * @typedef {Readonly<{id: string, revision?: string | undefined, runs: readonly Run[], scope?: Measured['scope'], source: Measured['source'], version: number}>} History
 * @typedef {Readonly<Record<'added' | 'cleared' | 'firstMeasured' | 'returned', readonly Code[]>>} Changes
 * @typedef {Readonly<{history: History, status: 'first'}> | Readonly<{changes: Changes, history: History, status: 'compared'}> | Readonly<{reason: string, status: 'notComparable'}> | Readonly<{status: 'malformedHistory'}>} Result
 */

class Comparison {
  static limits = {latest: -1, one: 1, runs: 8, text: 256, version: 1}
  static codes = z.array(findingCode)
  static run = z.strictObject({clear: Comparison.codes, open: Comparison.codes}).refine(
    /**
     * @param {Run} stored - One stored run.
     * @returns {boolean} Whether each code has one state, listed once.
     */
    ({clear, open}) => new Set([...clear, ...open]).size === clear.length + open.length
  )
  static text = z.string().max(Comparison.limits.text)
  static history = z.strictObject({
    id: Comparison.text,
    revision: Comparison.text.optional(),
    runs: z.array(Comparison.run).min(Comparison.limits.one).max(Comparison.limits.runs),
    scope: z
      .strictObject({
        against: Comparison.text.nullable(),
        animation: z.strictObject({clip: z.number(), time: z.number()}).optional(),
        limits: requestedLimits.input,
        zone: Comparison.text.nullable()
      })
      .optional(),
    source: z.enum(['glb', 'editor']),
    version: z.literal(Comparison.limits.version)
  })
  /** @param {Measured} component - Current component. */
  constructor(component) {
    this.component = component
  }
  /**
   * @param {History} past - Valid history.
   * @param {boolean} stated - The caller says component and neighbor correspond.
   * @returns {string} Why the two cannot be compared, or empty.
   */
  refusal(past, stated) {
    const {id, revision, scope, source} = this.component
    if (past.source !== source || past.id !== id) {
      return 'Different source or component.'
    }
    // A GLB with invalid weights has no scope. All its neighbor checks are unknown, so any scope fits.
    if (past.scope && scope && (past.scope.against !== scope.against || past.scope.zone !== scope.zone)) {
      return 'Different neighbor or zone.'
    }
    // Two moments of one clip are not two states of one part.
    if (past.scope && scope && JSON.stringify(past.scope.animation) !== JSON.stringify(scope.animation)) {
      return 'Different clip or time.'
    }
    // Raising a limit must not read as a repair. Reordered limit keys are refused too, which is safe.
    if (past.scope && scope && JSON.stringify(past.scope.limits) !== JSON.stringify(scope.limits)) {
      return 'Different limits.'
    }
    if (!stated && (source !== 'glb' || typeof revision !== 'string' || past.revision !== revision)) {
      return 'Not the same GLB revision, and sameComponent is not set.'
    }
    return ''
  }
  /**
   * @param {Code} code - A check.
   * @param {Measured['scope']} scope - What the report compared and asked.
   * @returns {boolean} Whether the check applies to it.
   */
  static applies(code, scope) {
    // Without a scope nothing says which limits were asked, so all of them stay applicable.
    if (!scope) {
      return true
    }
    if (requestedLimits.fields.has(code)) {
      return requestedLimits.asks(code, scope.limits)
    }
    // Without a requested neighbor, contact and penetration do not apply.
    return scope.against !== null || !['contact', 'penetration'].includes(code)
  }
  /**
   * @param {readonly Run[]} runs - Earlier runs, possibly none.
   * @returns {{changes: Changes, now: Run}} What changed since the latest run, and the state to keep.
   */
  diff(runs) {
    const {codes: found, scope, unknown} = this.component,
      applicable = findingCode.options.filter(code => Comparison.applies(code, scope)),
      before = runs.at(Comparison.limits.latest) ?? {clear: [], open: []},
      measured = applicable.filter(code => !unknown.includes(code)),
      present = applicable.filter(code => found.includes(code)),
      regressed = present.filter(code => before.clear.includes(code)),
      returned = regressed.filter(code => runs.some(earlier => earlier.open.includes(code)))
    return {
      changes: {
        added: regressed.filter(code => !returned.includes(code)),
        cleared: measured.filter(code => before.open.includes(code) && !found.includes(code)),
        firstMeasured: present.filter(code => !before.open.includes(code) && !before.clear.includes(code)),
        returned
      },
      // An unknown check keeps its earlier state.
      now: {
        clear: applicable.filter(
          code => !found.includes(code) && (measured.includes(code) || before.clear.includes(code))
        ),
        open: applicable.filter(
          code => found.includes(code) || (unknown.includes(code) && before.open.includes(code))
        )
      }
    }
  }
  /**
   * @param {Partial<History>} past - Comparable history, or empty on the first run.
   * @returns {Extract<Result, {status: 'compared'}>} Changes and the history to keep next.
   */
  advance({runs = [], scope}) {
    const {id, revision, source} = this.component,
      {changes, now} = this.diff(runs),
      anchor = scope ?? this.component.scope,
      /** @type {History} */
      history = {
        id,
        runs: [...runs, now].slice(-Comparison.limits.runs),
        source,
        version: Comparison.limits.version
      }
    return {
      changes,
      history: Object.assign(history, anchor && {scope: anchor}, typeof revision === 'string' && {revision}),
      status: 'compared'
    }
  }
  /**
   * @param {unknown} kept - What the caller kept, or nothing on the first run.
   * @param {boolean} stated - The caller says component and neighbor correspond.
   * @returns {Result} Comparison with that history.
   */
  resolve(kept, stated) {
    const parsed = Comparison.history.optional().safeParse(kept)
    if (!parsed.success) {
      return {status: 'malformedHistory'}
    }
    if (parsed.data) {
      const reason = this.refusal(parsed.data, stated)
      if (reason) {
        return {reason, status: 'notComparable'}
      }
      return this.advance(parsed.data)
    }
    return {history: this.advance({}).history, status: 'first'}
  }
}

/**
 * @typedef {Readonly<{against?: string | undefined, expectedLayout?: string | undefined, id: string, limits?: Readonly<Record<string, unknown>> | undefined, zone?: string | undefined}>} AuditRequest
 * @typedef {Readonly<{edge?: number | null | undefined, found: Readonly<{attachmentDistance?: unknown, bounds?: unknown, layout?: string | undefined}>, id: string, report: unknown}>} AuditRead
 * @typedef {Readonly<{history?: unknown, sameComponent?: boolean | undefined}>} Earlier
 * @typedef {Readonly<{playing: boolean, time: number, id: string}>} Motion
 * @typedef {Readonly<{guard: () => unknown, signal: unknown, gpuMoved: (id: string) => boolean, why: (now: Motion, last: Motion) => string}>} Caller
 * @typedef {Readonly<{components: readonly Readonly<Record<string, unknown>>[], findings: unknown, omitted: number}>} Frame
 */

// Only the fields the audit result repeats. The whole report still goes to componentFindings.
const auditContract = 1,
  auditDetail = z.looseObject({
    layout: z.string().optional(),
    limits: z
      .looseObject({checks: z.array(z.looseObject({code: z.string(), observed: z.unknown()}))})
      .optional()
  }),
  auditEntry = z.looseObject({
    audit: auditDetail.optional(),
    maxEdgeLengthChange: z.number().nullable().optional(),
    worldBounds: z.unknown().optional()
  }),
  auditEnvelope = z.looseObject({rows: z.array(auditEntry)}),
  /**
   * @param {unknown} ctx - Editor state.
   * @param {AuditRequest} request - One component.
   * @param {Caller['gpuMoved']} [gpuMoved] - Set while a clip plays.
   * @returns {AuditRead} Its audit.
   * @type {(ctx: unknown, request: AuditRequest, gpuMoved?: Caller['gpuMoved']) => AuditRead}
   */
  auditFetch = (ctx, {against, expectedLayout, id, limits: chosen, zone}, gpuMoved) => {
    // Vertices moved on the GPU stay still where the audit reads them, so it is not run.
    if (gpuMoved && [id, against ?? []].flat().some(part => gpuMoved(part))) {
      const unavailable = 'A GPU shader moves it or its neighbor, so playback is not measured.'
      return {found: {}, id, report: {rows: [], source: 'editor', unavailable, version: auditContract}}
    }
    // A clip can draw a hidden original's copy instead, and leave the original still. The body stays current.
    if (gpuMoved && [id, against ?? []].flat().some(part => part !== 'body' && isHidden(ctx, part))) {
      const unavailable = 'It or its neighbor is hidden during playback. List the inventory again.'
      return {found: {}, id, report: {rows: [], source: 'editor', unavailable, version: auditContract}}
    }
    const audited = auditEnvelope.parse(inspectFigure(ctx, {against, audit: true, id, limits: chosen, zone})),
      [{audit: {layout, limits: compared} = {}, maxEdgeLengthChange: edge, worldBounds} = {}] = audited.rows,
      attachment = compared?.checks.find(
        (/** @type {Readonly<{code: string, observed?: unknown}>} */ check) => check.code === 'attachment'
      ),
      // The path may now hold another mesh, so nothing measured there is reported.
      changed = typeof expectedLayout === 'string' && typeof layout === 'string' && layout !== expectedLayout,
      message = 'The layout changed. Inspect this ID again.',
      found = {bounds: worldBounds, layout, ...(attachment && {attachmentDistance: attachment.observed})},
      read = {edge, found, id, report: audited}
    if (changed) {
      read.report = {rows: [], source: 'editor', unavailable: message, version: auditContract}
    }
    return read
  },
  /**
   * Audit one to four components of the open editor. Synchronous, so all are read at one moment.
   * @param {unknown} ctx - Editor state.
   * @param {unknown} query - Arguments of humanoit_audit_character.
   * @param {Caller['gpuMoved']} [gpuMoved] - Set while a clip plays.
   * @returns {object} Findings, and one summary per request in request order.
   * @type {(ctx: unknown, query: unknown, gpuMoved?: Caller['gpuMoved']) => Frame}
   */
  auditFigure = (ctx, query, gpuMoved) => {
    const {components, limits: chosen} = commands.humanoit_audit_character.inputSchema.parse(query),
      each = new Map(Object.entries(chosen ?? {})),
      reads = components.map((/** @type {AuditRequest} */ request) =>
        auditFetch(ctx, {...request, limits: each.get(request.id)}, gpuMoved)
      ),
      summary = componentFindings(reads.map(read => ({report: read.report}))),
      views = reads.map(({edge, found, id}, index) => {
        const part = summary.components.at(index) ?? {},
          // An unknown ID has no row to take the ID from, so the requested one stays.
          /** @type {[string, unknown][]} */
          shown = [['id', id], ...Object.entries(part)]
        if (!('unavailable' in part)) {
          shown.push(...Object.entries(found))
          if (gpuMoved) {
            shown.push(['maxEdgeLengthChange', edge])
          }
        }
        return Object.fromEntries(shown)
      })
    return {
      components: views,
      // Read in the same synchronous call as the audit, so both describe one moment.
      findings: summary.findings.map(finding =>
        Object.assign(finding, {positions: locateFaces(ctx, finding.component, finding.faces)})
      ),
      omitted: summary.omitted,
      source: 'editor',
      units: 'm',
      version: auditContract
    }
  },
  /**
   * Compare one `componentFindings` component with the caller's history. Neither input is changed.
   * @param {Component} component - Current component.
   * @param {Earlier} earlier - No history on the first run.
   * `sameComponent` states that component and neighbor correspond across two GLB files or editor reports.
   * @returns {Result} A new history only for `first` and `compared`. Otherwise keep the old one,
   * except after `malformedHistory`: leave out the history to start again.
   * @type {(component: Component, earlier: Earlier) => Result}
   */
  compareRun = (component, {history, sameComponent = false}) => {
    if ('unavailable' in component) {
      return {reason: 'The component is unavailable.', status: 'notComparable'}
    }
    return new Comparison(component).resolve(history, sameComponent)
  },
  /** What the caller holds between runs: the last known state of each check, oldest run first. */
  historySchema = Comparison.history,
  motionHost = z.object({
    motion: z
      .object({id: z.string(), playing: z.boolean(), time: z.number()})
      .default({id: '', playing: false, time: 0})
  }),
  motionStall = 2000,
  /** @type {(ctx: unknown, request: Readonly<{components: readonly AuditRequest[], limits?: unknown}>, sofar: Readonly<{ended: string, gpuMoved: Caller['gpuMoved'], taken: readonly Frame[]}>) => object} */
  observeFrame = (ctx, {components, limits: chosen}, {ended, gpuMoved, taken}) => {
    if (ended) {
      return {reason: ended}
    }
    const [first = {components: []}] = taken,
      already = first.components.map(part => auditDetail.parse(part).layout),
      {components: read, findings, omitted} = auditFigure(ctx, {components, limits: chosen}, gpuMoved),
      lost = components.find(
        (request, index) =>
          typeof already.at(index) === 'string' &&
          auditDetail.parse(read.at(index)).layout !== already.at(index)
      )
    if (lost) {
      return {reason: `Component ${lost.id} or its neighbor was replaced, hidden or removed.`}
    }
    return {
      frames: [...taken, {components: read, findings, omitted, time: motionHost.parse(ctx).motion.time}]
    }
  },
  /** @type {(ctx: unknown, query: unknown, caller: Caller) => object} */
  observePlayback = (ctx, query, {gpuMoved, guard, signal, why}) => {
    const {components, frames, limits: chosen} = commands.humanoit_observe_playback.inputSchema.parse(query),
      live = () => motionHost.parse(ctx).motion,
      opening = live(),
      /** @type {(busy: () => boolean, signal: unknown) => PromiseLike<void>} */
      pause = waitForEditor,
      /** @type {{clip: string, frames: readonly Frame[], source: string, units: string, version: number}} */
      report = {clip: opening.id, frames: [], source: 'editor', units: 'm', version: auditContract},
      seen = {deadline: 0, last: {id: opening.id, playing: true, time: Number.NaN}},
      // Each poll samples a later moment. No clip shows `NaN`, so the first poll samples.
      waiting = () => {
        guard()
        const clip = live(),
          ended = why(clip, seen.last),
          now = globalThis.performance.now()
        if (ended === 'Playback stalled.' && now < seen.deadline) {
          return true
        }
        Object.assign(seen, {deadline: now + motionStall, last: clip})
        Object.assign(
          report,
          observeFrame(ctx, {components, limits: chosen}, {ended, gpuMoved, taken: report.frames})
        )
        return !('reason' in report) && report.frames.length < frames
      }
    if (!opening.playing) {
      throw new CommandError('Playback is not running. Start a clip in the editor, then observe it.')
    }
    return pause(waiting, signal).then(() => {
      guard()
      return report
    })
  }

export {componentFindings} from '../conform/character-quality.js'
export {auditFigure, compareRun, historySchema, observePlayback}
