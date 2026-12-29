import {Object3D} from 'three'
import {PartReplacementError, replacementLayer, requireReplaceable} from '../clothing/project-parts.ts'
import {CommandError} from './errors.js'
import OutfitEdit from './outfit-edit.ts'
import {commands} from './garment-import-protocol.js'
import {commands as maps} from './garment-maps-protocol.js'

type Layer = Readonly<ReturnType<OutfitEdit['worn']>>
type Editor = ConstructorParameters<typeof OutfitEdit> extends [infer Session] ? Session : never
type Upload = Readonly<{
  chunk: Readonly<{data: string; final: boolean; offset: number}>
  format: string
  id: string | undefined
  region: string | undefined
  version: string
}>
type MapUpload = Omit<Upload, 'chunk'> & Readonly<{chunk: Upload['chunk'] | undefined}>
type Source = Readonly<Record<'origin' | 's', unknown>>
type Held = Readonly<{abort: (() => void) | undefined; grant: unknown; previous: Layer; version: unknown}>
type Receipt = Readonly<{added?: unknown; id?: unknown; previous?: Layer}>
type Imported = Readonly<{added?: Layer; receipt: Receipt; wardrobe: unknown}>
type SceneNode = Readonly<{
  children: readonly SceneNode[]
  isMesh?: boolean
  userData: Readonly<Record<string, unknown>>
  visible: boolean
}>

// Reopening a project can rebuild a layer with its fields in another order. That is not a change.
const byKey = (_key: string, value: unknown): unknown => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return value
  }
  const keys = Object.keys(value)
  keys.sort()
  return Object.fromEntries(keys.map((key: string) => [key, Reflect.get(value, key) as unknown]))
}

// Match inspect_geometry's numeric child paths, without reading any mesh buffers.
function visibleComponentPaths(root: SceneNode, id: string): readonly string[] | undefined {
  const components: string[] = []
  const bounded = 256
  const collect = (node: SceneNode, path: string): boolean => {
    if (!node.visible) {
      return true
    }
    if (path.length > bounded) {
      return false
    }
    if (node.isMesh === true) {
      if (components.length >= bounded) {
        return false
      }
      components.push(path)
    }
    return node.children.every((child, index) => collect(child, `${path}/${String(index)}`))
  }
  const complete = root.children.every((layer, index) => {
    const owner: unknown = layer.userData.ultrahumanGarment
    return (
      typeof owner !== 'object' ||
      owner === null ||
      !('id' in owner) ||
      owner.id !== id ||
      collect(layer, `figure/${String(index)}`)
    )
  })
  return complete ? components : undefined
}

// Identity and selection of one worn project mesh, on top of the guarded outfit transaction.
export default class OutfitMesh extends OutfitEdit {
  // One replaced layer for each editor. Loss of control aborts the grant that made it.
  static readonly #held = new WeakMap<object, Held>()

  // One empty token for each live object.
  static readonly #tokens = new WeakMap<object, object>()

  static #isEditor(value: unknown): value is Editor {
    return typeof value === 'object' && value !== null && 'edit' in value
  }

  static #isSource(value: unknown): value is Source {
    return typeof value === 'object' && value !== null && 's' in value
  }

  static #replacing(args: unknown): args is Readonly<{replace: string}> {
    return typeof args === 'object' && args !== null && 'replace' in args && typeof args.replace === 'string'
  }

  static #token(value: unknown): unknown {
    if (typeof value !== 'object' || value === null) {
      return value
    }
    const token = OutfitMesh.#tokens.get(value) ?? {}
    OutfitMesh.#tokens.set(value, token)
    return token
  }

  static #open(editor: unknown): OutfitMesh {
    if (!OutfitMesh.#isEditor(editor)) {
      throw new CommandError('Choose a MetaHuman character to edit the outfit.')
    }
    return new OutfitMesh(editor)
  }

  // Upload keys include `id`, so naming the slot there keeps its chunks apart from any other upload.
  public static target(editor: unknown, args: unknown): Upload {
    const {chunk, format, id, region, replace, version} =
      commands.humanoit_import_garment.inputSchema.parse(args)
    if (typeof replace !== 'string') {
      return {chunk, format, id, region, version}
    }
    if (format !== 'garment.json') {
      throw new CommandError('Replace a worn layer only with a .garment.json.')
    }
    OutfitMesh.#open(editor).#replacementTarget(replace)
    return {chunk, format, id: replace, region, version}
  }

  // The same upload fields for one worn map. The schema leaves `chunk` out only on the clear path.
  public static mapTarget(args: unknown): MapUpload {
    const {chunk, id, region, version} = maps.humanoit_set_garment_map.inputSchema.parse(args)
    return {chunk, format: 'map', id, region, version}
  }

  // `collect` compares this pair to notice a project switch during an upload.
  // Tokens stand in for the live objects, so an unfinished upload cannot keep a replaced project alive.
  public static source(editor: unknown): Source {
    if (!OutfitMesh.#isSource(editor)) {
      throw new CommandError('Choose a MetaHuman character to edit the outfit.')
    }
    return {origin: OutfitMesh.#token(editor.origin), s: OutfitMesh.#token(editor.s)}
  }

  // A replacement imports into an empty outfit: no layer limit, and no worn layer gets hidden.
  public static vacated(args: unknown, state: unknown): unknown {
    if (OutfitMesh.#replacing(args)) {
      return {}
    }
    return state
  }

  // Move the imported layer into the worn slot of the live outfit.
  public static place(editor: unknown, args: unknown, staged: Imported): Imported {
    if (!OutfitMesh.#replacing(args)) {
      return staged
    }
    const mesh = OutfitMesh.#open(editor),
      previous = mesh.#replacementTarget(args.replace)
    try {
      const wardrobe = mesh.#swapped(replacementLayer(previous, staged.added))
      return {receipt: {previous}, wardrobe}
    } catch (error) {
      if (error instanceof PartReplacementError) {
        throw new CommandError(error.message)
      }
      throw error
    }
  }

  // Delete the copy and detach its grant callback on every terminal path.
  static #release(context: Readonly<object>): void {
    const held = OutfitMesh.#held.get(context)
    OutfitMesh.#held.delete(context)
    if (held?.grant instanceof globalThis.AbortSignal && held.abort !== undefined) {
      held.grant.removeEventListener('abort', held.abort)
    }
  }

  /*
   * A live grant must not hold the editor itself alive. The callback identifies only
   * this receipt; a late callback from an older replacement cannot clear its successor.
   */
  static #watch(context: Readonly<object>, grant: unknown): (() => void) | undefined {
    if (!(grant instanceof globalThis.AbortSignal)) {
      return undefined
    }
    const editor = new WeakRef(context),
      abort = (): void => {
        const live = editor.deref()
        if (live !== undefined && OutfitMesh.#held.get(live)?.abort === abort) {
          OutfitMesh.#release(live)
        }
      }
    grant.addEventListener('abort', abort, {once: true})
    return abort
  }
  // After the commit, keep a private copy of a replaced layer. It never goes to the client.
  public static record(
    session: Readonly<{editor: unknown; grant: unknown}>,
    version: unknown,
    receipt: Receipt
  ): object {
    const {previous} = receipt
    if (!previous) {
      return Object.assign(receipt, {version})
    }
    const {grant} = session,
      {context} = OutfitMesh.#open(session.editor)
    if (grant instanceof globalThis.AbortSignal && grant.aborted) {
      return {id: previous.id, version}
    }
    OutfitMesh.#release(context)
    const copy = globalThis.structuredClone(previous)
    OutfitMesh.#held.set(context, {
      abort: OutfitMesh.#watch(context, grant),
      grant,
      previous: copy,
      version
    })
    if (grant instanceof globalThis.AbortSignal && grant.aborted) {
      OutfitMesh.#release(context)
    }
    return {id: previous.id, version}
  }

  #swapped(layer: Readonly<{id: string}>): Readonly<{items: unknown; selected?: unknown; version?: unknown}> {
    const {wardrobe} = this.state
    if (!OutfitEdit.isWardrobe(wardrobe)) {
      throw new CommandError('Unknown worn layer. Read humanoit_list_outfit again.')
    }
    // The native saved-document comparator preserves object key order. Replace only the items.
    return {
      ...wardrobe,
      items: wardrobe.items.map((item: Layer) => {
        if (item.id === layer.id) {
          return layer
        }
        return item
      })
    }
  }

  #restorable(id: string, version: string): Layer {
    const held = OutfitMesh.#held.get(this.context)
    if (
      !held ||
      held.previous.id !== id ||
      held.version !== version ||
      (held.grant instanceof globalThis.AbortSignal && held.grant.aborted)
    ) {
      throw new CommandError('No replaced layer to restore for this ID and version.')
    }
    return held.previous
  }

  // Put back the layer from the last replacement, once, while nothing else has changed.
  public restore(args: Readonly<{id: string; version: string}>, live: unknown): void {
    this.check(live, args.version)
    const {state} = this,
      previous = this.#restorable(args.id, args.version)
    this.#replacementTarget(args.id)
    this.#requireReplaceable({items: [previous]}, args.id)
    const proposal = this.#swapped(previous)
    this.commit(() => {
      state.wardrobe = proposal
      if (proposal.selected === args.id) {
        this.reveal()
      }
    }, proposal)
    OutfitMesh.#release(this.context)
  }

  #requireReplaceable(wardrobe: unknown, id: string): void {
    try {
      requireReplaceable(wardrobe, id)
    } catch (error) {
      if (error instanceof PartReplacementError) {
        throw new CommandError(error.message)
      }
      throw error
    }
  }

  #replacementTarget(id: string): Layer {
    const layer = this.mesh(id)
    this.#requireReplaceable(this.state.wardrobe, id)
    return layer
  }

  // Only a worn project mesh can be identified, selected, renamed or replaced.
  protected mesh(id: string): ReturnType<OutfitEdit['worn']> {
    const layer = this.worn(id)
    if (layer.type !== 'projectProp' && layer.type !== 'projectGarment') {
      throw new CommandError('Choose a worn project mesh.')
    }
    return layer
  }

  // The exact selection, never the native first-layer fallback.
  private selected(id: string): boolean {
    const {wardrobe} = this.state
    return wardrobe instanceof Object && 'selected' in wardrobe && wardrobe.selected === id
  }

  // A read, so it stays allowed during motion. The name is private project data.
  public identify(
    args: Readonly<{id: string; includeName?: true; version: string}>,
    live: unknown
  ): Readonly<Record<string, unknown>> {
    if (args.version !== live) {
      throw new CommandError('Outfit changed. Read humanoit_list_outfit again.')
    }
    const {geometry, id, name, type} = this.mesh(args.id),
      result: Record<string, unknown> = {id, selected: this.selected(id), version: args.version}
    if (type === 'projectProp' && geometry) {
      result.joint = geometry.anchor
    }
    if (args.includeName === true) {
      result.name = name
    }
    return result
  }

  /**
   * Resolve the worn ID to inspect_geometry's transient scene paths. The native layer root,
   * not its name or its order in the wardrobe, owns the displayed meshes.
   * The caller supplies the last outfit version. An empty list carries an unavailable reason.
   */
  public resolveComponents(
    args: Readonly<{id: string; version: string}>,
    live: unknown
  ): Readonly<{id: string; version: string; components: readonly string[]; unavailable?: string}> {
    if (args.version !== live) {
      throw new CommandError('Outfit changed. Read humanoit_list_outfit again.')
    }
    const {id, visible} = this.mesh(args.id),
      {stage} = this.context,
      figure = typeof stage === 'object' && stage !== null && 'figure' in stage ? stage.figure : undefined,
      root = typeof figure === 'object' && figure !== null && 'group' in figure ? figure.group : undefined,
      result = {id, version: args.version, components: []}
    // Hidden layers can keep their last fitted group even after the saved geometry changes.
    // Do not report that cached representation as the current worn layer.
    if (!visible || this.state.look.clothing === false) {
      return {...result, unavailable: 'The worn layer is hidden. Show it and wait for the live geometry.'}
    }
    if (this.busy || !(root instanceof Object3D) || !root.visible) {
      return {...result, unavailable: 'Stop motion and wait for the live outfit.'}
    }
    const paths = visibleComponentPaths(root, id)
    if (paths === undefined) {
      return {...result, components: [], unavailable: 'Live component list exceeds the inspection limit.'}
    }
    if (paths.length === 0) {
      return {...result, unavailable: 'No live geometry for this worn layer.'}
    }
    return {...result, components: paths}
  }

  // One SHA-256 for each layer, outermost first, to show which layers an edit changed.
  // Every layer is serialized before the first await, so every hash belongs to `version`.
  public async digest(version: unknown): Promise<object> {
    const layers = await Promise.all(
      this.items.map(async (layer: Layer) => {
        // The name is private, and the region only says which part the inspector shows.
        const design = JSON.stringify({...layer, name: '', region: ''}, byKey),
          hash = await globalThis.crypto.subtle.digest('SHA-256', new globalThis.TextEncoder().encode(design))
        return {
          digest: Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join(''),
          id: layer.id
        }
      })
    )
    return {layers, version}
  }

  // Native UI state, so no Undo step. The active region stays.
  public select(
    args: Readonly<{changes: readonly unknown[]; id: string; version: string}>,
    live: unknown
  ): void {
    this.check(live, args.version)
    const {id, region} = this.mesh(args.id),
      {clothing} = this
    if (
      args.changes.some(Boolean) ||
      ['index', 'name', 'shader', 'visible', 'baseCoverage'].some(key => key in args)
    ) {
      throw new CommandError('Send select alone, without other adjustments.')
    }
    if (this.context.tab !== 'Clothing' && this.context.switchTab) {
      this.context.switchTab('Clothing', true, 'Outfit')
    }
    if (this.context.tab === 'Clothing' && clothing && typeof clothing.select === 'function') {
      clothing.select(id, region)
    }
    if (this.context.tab !== 'Clothing' || !this.selected(id)) {
      throw new CommandError('The editor rejected the project layer selection.')
    }
  }
}
