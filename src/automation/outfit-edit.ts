import {CommandError} from './errors.js'
import {preparePattern} from './pattern.js'

interface Layer {
  readonly geometry?: {readonly anchor?: string}
  readonly id: string
  name: string
  readonly region: string
  readonly type: string
  visible: boolean
}
interface Wardrobe {
  readonly items: readonly Layer[]
  readonly selected?: string | null
  readonly version?: unknown
}
interface State {
  engine: string
  look: {clothing?: boolean; shade?: string; skirt?: boolean}
  wardrobe?: unknown
}
interface Clothing {
  readonly clearTests?: (id: string) => (() => void) | undefined
  draftSelection?: unknown
  readonly pattern?: unknown
  readonly select?: (id: string, region: string) => void
  readonly showOutfit?: () => void
}
// The editor passes its live state to write, so write callbacks take no parameter and close over it.
interface Session {
  readonly [field: string]: unknown
  readonly edit: (write: () => void, phase: 'commit', options: Readonly<{panel: true}>) => void
  readonly motion?: Readonly<{active?: boolean; dynamic?: boolean; baking?: boolean}>
  readonly switchTab?: (tab: string, preserve: boolean, sub: string) => void
  readonly tab?: string
}
interface Prepared {
  readonly meshBudget: Readonly<Record<string, unknown>>
  readonly proposal: Wardrobe
  readonly staged: Readonly<Pick<Layer, 'id' | 'type'>>
  readonly triangles: number
  readonly vertices: number
}
interface Receipt {
  readonly applied: boolean
  readonly id?: string | undefined
  readonly meshBudget: Readonly<Record<string, unknown>>
  readonly triangles: number
  readonly version?: string
  readonly vertices: number
}
const layerLimit = 32

/**
 * The guarded native transaction for outfit commands. A native edit can be refused or roll back to a
 * cloned state, so only the original live state and the exact staged proposal count as a commit.
 * One instance serves one command.
 */
export default class OutfitEdit {
  readonly #session: Session
  #undo: (() => void) | undefined

  public constructor(session: Session) {
    this.#session = session
  }

  static #record(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && Boolean(value)
  }

  static #isState(value: unknown): value is State {
    return OutfitEdit.#record(value) && typeof value.engine === 'string' && OutfitEdit.#record(value.look)
  }

  protected static isWardrobe(value: unknown): value is Wardrobe {
    return OutfitEdit.#record(value) && Array.isArray(value.items)
  }

  static #isClothing(value: unknown): value is Clothing {
    return OutfitEdit.#record(value)
  }

  static #isPrepared(value: unknown): value is Prepared {
    return (
      OutfitEdit.#record(value) &&
      OutfitEdit.#record(value.staged) &&
      typeof value.staged.id === 'string' &&
      typeof value.staged.type === 'string' &&
      OutfitEdit.isWardrobe(value.proposal) &&
      typeof value.vertices === 'number' &&
      typeof value.triangles === 'number' &&
      OutfitEdit.#record(value.meshBudget)
    )
  }

  // Native pattern results stay unknown until the fields used by the commit are checked.
  static #prepared(value: unknown): Prepared {
    if (!OutfitEdit.#isPrepared(value)) {
      throw new CommandError('Invalid pattern proposal.')
    }
    return value
  }

  // The native preset helper returns the new layer. Its ID is the only field the result needs.
  public static identified(value: unknown): string {
    if (!OutfitEdit.#record(value) || typeof value.id !== 'string') {
      throw new CommandError('The editor rejected the garment preset.')
    }
    return value.id
  }

  protected get context(): Session {
    return this.#session
  }

  protected get state(): State {
    const live = this.#session.s
    if (!OutfitEdit.#isState(live)) {
      throw new CommandError('Choose a MetaHuman character to edit the outfit.')
    }
    return live
  }

  protected get clothing(): Clothing | undefined {
    return [this.#session.clothing].find((value): value is Clothing => OutfitEdit.#isClothing(value))
  }

  protected get items(): readonly Layer[] {
    const wardrobe = [this.state.wardrobe].find((value): value is Wardrobe => OutfitEdit.isWardrobe(value))
    if (wardrobe) {
      return wardrobe.items
    }
    return []
  }

  // Motion in progress or an open Pattern editor blocks outfit edits.
  protected get busy(): boolean {
    const {motion} = this.#session,
      {clothing} = this
    return (
      Boolean(motion && (Boolean(motion.active) || Boolean(motion.dynamic) || Boolean(motion.baking))) ||
      Boolean(clothing && Boolean(clothing.pattern))
    )
  }

  public layer(id: string | undefined): Layer | undefined {
    const views: readonly Readonly<Layer>[] = this.items
    return this.items[views.findIndex(layer => layer.id === id)]
  }

  public worn(id: string): Layer {
    const layer = this.layer(id)
    if (!layer) {
      throw new CommandError('Unknown worn layer. Read humanoit_list_outfit again.')
    }
    return layer
  }

  protected check(expected: unknown, version: string): void {
    if (version !== expected) {
      throw new CommandError('Outfit changed. Read humanoit_list_outfit again.')
    }
    if (this.busy) {
      throw new CommandError('Stop motion and exit Pattern before editing the outfit.')
    }
  }

  protected checkCapacity(): void {
    if (this.items.length >= layerLimit) {
      throw new CommandError('The outfit already has 32 layers.')
    }
  }

  protected reveal(): void {
    const {clothing} = this
    if (this.#session.tab !== 'Clothing' || !clothing) {
      return
    }
    if (clothing.showOutfit) {
      clothing.showOutfit()
    }
  }

  // Release simulation tests held by the layer. A refused commit restores them.
  protected detach(id: string): void {
    const {clothing} = this
    if (clothing) {
      if (clothing.clearTests) {
        this.#undo = clothing.clearTests(id)
      }
      delete clothing.draftSelection
    }
  }

  // Refuse if the editor skipped the write, replaced the live state or staged another wardrobe.
  protected commit(write: () => void, proposal?: unknown): void {
    const receipt = {applied: false},
      {state} = this
    this.#session.edit(
      () => {
        write()
        receipt.applied = true
      },
      'commit',
      {panel: true}
    )
    if (!receipt.applied || this.#session.s !== state || (Boolean(proposal) && state.wardrobe !== proposal)) {
      if (this.#undo) {
        this.#undo()
      }
      throw new CommandError('The editor rejected the outfit edit. Check the active project.')
    }
  }

  // Showing a layer also switches the character back to Studio clothing. A rename shares the same commit.
  protected show(id: string, visible?: boolean, name?: string): void {
    const layer = this.worn(id)
    if (typeof name === 'string') {
      layer.name = name
    }
    if (typeof visible === 'boolean') {
      layer.visible = visible
    }
    if (visible === true) {
      Object.assign(this.state.look, {clothing: true, shade: 'studio'})
    }
  }

  // Preview validates only. A commit stages the exact proposal, and replacements reuse the staged object.
  public setPattern(
    args: Readonly<{id?: string; preview: boolean; version: string}>,
    expected: unknown
  ): Receipt {
    this.check(expected, args.version)
    if (typeof args.id !== 'string') {
      this.checkCapacity()
    }
    const {meshBudget, proposal, staged, triangles, vertices} = OutfitEdit.#prepared(
      preparePattern(this.state.wardrobe, this.layer(args.id), args)
    )
    if (args.preview) {
      return {applied: false, id: args.id, meshBudget, triangles, version: args.version, vertices}
    }
    this.commit(() => {
      const {state} = this
      state.wardrobe = proposal
      if (typeof args.id !== 'string') {
        Object.assign(state.look, {clothing: true, shade: 'studio'})
        if (staged.type === 'skirt' || staged.type === 'dress') {
          state.look.skirt = false
        }
      }
      if (proposal.selected === staged.id) {
        this.reveal()
      }
    }, proposal)
    return {applied: true, id: staged.id, meshBudget, triangles, vertices}
  }

  // Repeating a visible layer may still need to switch the character back to Clothing.
  public setVisibility(layers: readonly Readonly<{id: string; visible: boolean}>[]): void {
    const {items} = this,
      {look} = this.state,
      show = layers.some(layer => layer.visible),
      updates = new Map(layers.map(({id, visible}) => [id, visible])),
      views: readonly Readonly<Layer>[] = items
    if (updates.size !== layers.length || layers.some(({id}) => !views.some(layer => layer.id === id))) {
      throw new CommandError('Use unique worn layer IDs from humanoit_list_outfit.')
    }
    if (
      !views.some(layer => updates.has(layer.id) && layer.visible !== updates.get(layer.id)) &&
      (!show || (look.clothing !== false && look.shade === 'studio'))
    ) {
      return
    }
    this.commit(() => {
      for (const layer of items) {
        const visible = updates.get(layer.id)
        if (typeof visible === 'boolean') {
          layer.visible = visible
        }
      }
      if (show) {
        Object.assign(look, {clothing: true, shade: 'studio'})
      }
    })
  }
}
