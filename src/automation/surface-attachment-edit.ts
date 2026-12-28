import {CommandError} from './errors.js'
import OutfitEdit from './outfit-edit.ts'

type Layer = Readonly<ReturnType<OutfitEdit['worn']>>
type Request = Readonly<{owner: string; child: string; version: string}>
type Access = Readonly<{connection: Readonly<object>; grant: Readonly<Pick<AbortSignal, 'aborted'>>}>
type Live = Readonly<{
  parent: Layer
  child: Layer
  // Position and index buffer identities from the reviewed native meshes.
  parentBuffers: readonly [Readonly<object>, Readonly<object>]
  childBuffers: readonly [Readonly<object>, Readonly<object>]
  // Canonical authored source text from the shared codec, not the entire layer.
  parentSource: string
  childSource: string
  // Current parent delta and child displayed rigid transform, in model metres.
  parentTransform: readonly number[]
  childTransform: readonly number[]
}>
type Sources = Pick<Live, 'parentSource' | 'childSource' | 'parentTransform' | 'childTransform'>
// The shared codec owns the full persistent record. Only its owner's identity is used here.
type Link = Readonly<{owner: string; version: 1}>
type ReviewPort = Readonly<{
  // Return undefined for any revoked, disconnected or unavailable review. The caller must
  // check native selection/ownership and the reader's final sample, never take caller buffers.
  access: () => Access | undefined
  version: () => string
  observe: (parent: Layer, child: Layer) => Live | undefined
  build: (source: Readonly<Sources>) => Promise<Link>
}>
type Snapshot = Readonly<{
  live: Live
  access: Access
  state: Readonly<object>
  wardrobe: Readonly<object>
  origin: unknown
}>
type Prepared = Readonly<{
  request: Request
  port: ReviewPort
  snapshot: Snapshot
  link: Link
}>

const same = (left: readonly unknown[], right: readonly unknown[]): boolean =>
    left.length === right.length && left.every((entry, index) => Object.is(entry, right.at(index))),
  rigidSample = (matrix: readonly number[]): boolean =>
    matrix.length === 16 && matrix.every(value => Number.isFinite(value)),
  unchanged = (before: Snapshot, after: Snapshot): boolean => {
    const {live: a, access: first} = before,
      {live: b, access: second} = after
    return (
      before.state === after.state &&
      before.wardrobe === after.wardrobe &&
      before.origin === after.origin &&
      first.connection === second.connection &&
      first.grant === second.grant &&
      a.parent === b.parent &&
      a.child === b.child &&
      same(a.parentBuffers, b.parentBuffers) &&
      same(a.childBuffers, b.childBuffers) &&
      a.parentSource === b.parentSource &&
      a.childSource === b.childSource &&
      same(a.parentTransform, b.parentTransform) &&
      same(a.childTransform, b.childTransform)
    )
  }

/**
 * Disabled authoring seam. One transaction owns one read-only preparation. The native
 * mutation is deliberately synchronous: the existing recorded tool loader credits only
 * writes before the first await. Do not register a command until codec and evaluator land.
 */
export class SurfaceAttachmentEdit extends OutfitEdit {
  #started = false
  #cancelled = false
  #prepared: Prepared | undefined

  #unique(id: string, type: string): Layer {
    const matching = this.items.filter((item: Layer) => item.id === id),
      item = matching.at(0)
    if (matching.length !== 1 || item?.type !== type) {
      throw new CommandError('Choose unique worn garment and decoration IDs.')
    }
    return item
  }

  // The native editor reuses a pending gesture checkpoint; never coalesce a user's edit.
  #idle(): void {
    if (Boolean(this.context.pending) || Boolean(this.context.loading)) {
      throw new CommandError('Finish the active edit or wait for the project to load.')
    }
  }

  #capture(request: Request, port: ReviewPort): Snapshot {
    this.#idle()
    this.check(port.version(), request.version)
    const {state} = this,
      {wardrobe} = state,
      parent = this.#unique(request.owner, 'projectGarment'),
      child = this.#unique(request.child, 'projectProp'),
      access = port.access()
    if (this.#cancelled || access === undefined || access.grant.aborted) {
      throw new CommandError('Editor control or attachment review ended.')
    }
    if (Object.hasOwn(child, 'surfaceAttachment') || !SurfaceAttachmentEdit.isWardrobe(wardrobe)) {
      throw new CommandError('Unbind the existing decoration before preparing another attachment.')
    }
    const live = port.observe(parent, child)
    if (
      live === undefined ||
      live.parent !== parent ||
      live.child !== child ||
      !rigidSample(live.parentTransform) ||
      !rigidSample(live.childTransform)
    ) {
      throw new CommandError('The reviewed attachment surface or placement is unavailable.')
    }
    // Retain immutable values, not borrowed arrays that a subsequent solver tick can overwrite.
    const snapshot: Live = {
      ...live,
      parentBuffers: [...live.parentBuffers],
      childBuffers: [...live.childBuffers],
      parentTransform: [...live.parentTransform],
      childTransform: [...live.childTransform]
    }
    return {live: snapshot, access: {...access}, state, wardrobe, origin: this.context.origin}
  }

  public async prepare(request: Request, port: ReviewPort): Promise<void> {
    if (this.#started || this.#cancelled) {
      throw new CommandError('Prepare a new attachment review.')
    }
    this.#started = true
    const expected = {...request},
      snapshot = this.#capture(expected, port),
      {parentSource, childSource, parentTransform, childTransform} = snapshot.live,
      // The async builder receives only the captured source/placement values. It validates
      // the canonical link with the shared codec; it must not edit the live project.
      link = await port.build({
        parentSource,
        childSource,
        parentTransform: [...parentTransform],
        childTransform: [...childTransform]
      })
    if (link.owner !== expected.owner || !unchanged(snapshot, this.#capture(expected, port))) {
      throw new CommandError('The attachment review changed. Review it again.')
    }
    this.#prepared = {request: expected, port, snapshot, link: globalThis.structuredClone(link)}
  }

  public cancel(): void {
    this.#cancelled = true
    this.#prepared = undefined
  }

  // Consume before attempting the native write: a failed or stale proposal cannot retry.
  public bind(): void {
    const prepared = this.#prepared
    this.#prepared = undefined
    if (prepared === undefined || this.#cancelled) {
      throw new CommandError('Prepare a current attachment review first.')
    }
    const {request, port, snapshot, link} = prepared,
      current = this.#capture(request, port)
    if (!unchanged(snapshot, current)) {
      throw new CommandError('The attachment review changed. Review it again.')
    }
    this.#replace(current.live.child, {...current.live.child, surfaceAttachment: link})
  }

  #replace(child: Layer, replacement: Readonly<Layer & {surfaceAttachment?: unknown}>): void {
    this.#idle()
    const {state} = this,
      {wardrobe} = state
    if (!SurfaceAttachmentEdit.isWardrobe(wardrobe)) {
      throw new CommandError('Choose a current worn decoration.')
    }
    const proposal = {
      ...wardrobe,
      items: wardrobe.items.map((item: Layer) => (item === child ? replacement : item))
    }
    this.commit(() => {
      state.wardrobe = proposal
    }, proposal)
  }

  // Explicit unbind is also a recovery path for an invalid parent. It only removes the link;
  // the original joint anchor, authored geometry, placement controls and materials remain.
  public unbind(childId: string, expected: string, port: Pick<ReviewPort, 'access' | 'version'>): void {
    if (this.#started || this.#cancelled) {
      throw new CommandError('Use a new attachment transaction.')
    }
    this.#started = true
    this.#idle()
    this.check(port.version(), expected)
    const access = port.access(),
      child = this.#unique(childId, 'projectProp')
    if (
      access === undefined ||
      access.grant.aborted ||
      !('surfaceAttachment' in child) ||
      !Object.hasOwn(child, 'surfaceAttachment')
    ) {
      throw new CommandError('Choose a bound decoration with editor control.')
    }
    const replacement: Layer & {surfaceAttachment?: unknown} = {...child}
    delete replacement.surfaceAttachment
    this.#replace(child, replacement)
  }
}
