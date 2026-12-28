/*
 * The assistant's own Undo and Redo. Travel one step through native history, and only
 * when that step is provably the assistant's latest and nothing else has changed since.
 * Anything doubtful is refused with both history lists as they were.
 */
import {CommandError} from './errors.js'
import type {Credit} from './undo-credit.ts'
import {latestCredit, latestRedoCredit, rememberRedo, rememberUndo} from './undo-credit.ts'
import {poseLocked} from './pose.js'
import {sameValue} from '../app/snapshots.js'

type Fields = Readonly<Record<string, unknown>>
interface Editor {
  readonly checkpoint: () => Readonly<{s: unknown}>
  readonly clothing?: Readonly<{instances?: () => readonly Fields[]}>
  readonly gazeGoal?: unknown
  readonly origin: unknown
  readonly redo: readonly unknown[]
  readonly travel: (direction: number) => unknown
  readonly undo: readonly unknown[]
}

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null,
  isEditor = (value: unknown): value is Editor =>
    isFields(value) &&
    Array.isArray(value['undo']) &&
    Array.isArray(value['redo']) &&
    typeof value['checkpoint'] === 'function' &&
    typeof value['travel'] === 'function',
  // A visible garment held by temporary pins would be rebuilt without them.
  pinned = (garment: unknown): boolean => {
    if (!isFields(garment) || !isFields(garment['instance'])) {
      return false
    }
    const {instance} = garment,
      {pinIndices, pulling} = instance,
      pins: unknown = typeof pinIndices === 'function' ? Reflect.apply(pinIndices, instance, []) : []
    return pulling === true || (Array.isArray(pins) && pins.length > 0)
  },
  held = (editor: Editor): boolean => {
    const posed: unknown = poseLocked(editor),
      garments = editor.clothing?.instances?.() ?? []
    return posed === true || Boolean(editor.gazeGoal) || garments.some(garment => pinned(garment))
  },
  // Drop what Undo may rebuild differently without the person having changed anything.
  comparable = (state: unknown): unknown => {
    if (!isFields(state)) {
      return state
    }
    const {solved, targets, wardrobe} = state,
      posedByTargets = isFields(targets) && Object.keys(targets).length > 0
    let outfit: unknown = wardrobe
    if (isFields(wardrobe) && Array.isArray(wardrobe['items'])) {
      const items: readonly unknown[] = wardrobe['items'],
        unselected = items.map(item => (isFields(item) ? Object.assign({}, item, {region: ''}) : item))
      outfit = {...wardrobe, items: unselected, selected: null}
    }
    return {...state, solved: posedByTargets ? null : solved, wardrobe: outfit}
  },
  same = (first: unknown, second: unknown): boolean => {
    const equal: unknown = sameValue(comparable(first), comparable(second))
    return equal === true
  },
  originOf = (entry: unknown): unknown => (isFields(entry) ? entry['origin'] : undefined),
  snapshotOf = (entry: unknown): unknown => (isFields(entry) ? entry['s'] : undefined),
  requireCredit = (editor: Editor, tool: string, redoing: boolean): Credit => {
    const redoStep = latestRedoCredit(),
      last = redoing ? redoStep : latestCredit(),
      history = redoing ? editor.redo : editor.undo,
      action = redoing ? 'redo' : 'undo'
    if (
      last === undefined ||
      last.entry !== history.at(-1) ||
      (redoing && redoStep?.undoEntry !== editor.undo.at(-1)) ||
      originOf(last.entry) !== editor.origin ||
      !same(last.state, editor.checkpoint().s)
    ) {
      throw new CommandError(
        `The latest change is not one you can ${action}. Ask the user to use ${redoing ? 'Redo' : 'Undo'} in the editor.`
      )
    }
    if (last.tool !== tool) {
      throw new CommandError(`Your latest ${redoing ? 'redoable' : 'undoable'} edit came from ${last.tool}.`)
    }
    if (held(editor)) {
      throw new CommandError(
        `Stop motion, exit Pattern and foot inspection, release support locks, pins and gaze. A rigged character needs the ${redoing ? 'Redo' : 'Undo'} button.`
      )
    }
    return last
  },
  // The editor owns these lists and keeps the same arrays, so refill them in place.
  restore = (list: readonly unknown[], saved: readonly unknown[]): void => {
    Reflect.apply(Array.prototype.splice, list, [0, list.length, ...saved])
  },
  nextTool = (editor: Editor): string | null => {
    const step = latestCredit()
    return step !== undefined && step.entry === editor.undo.at(-1) ? step.tool : null
  },
  nextRedoTool = (editor: Editor): string | null => {
    const step = latestRedoCredit()
    return step !== undefined && step.entry === editor.redo.at(-1) && step.undoEntry === editor.undo.at(-1)
      ? step.tool
      : null
  },
  run = async (
    editor: unknown,
    name: unknown,
    input: Readonly<{tool: string}>
  ): Promise<Readonly<{next: string | null; undone: string} | {next: string | null; redone: string}>> => {
    if (!isEditor(editor)) {
      throw new TypeError('Missing editor history.')
    }
    const redoing = name === 'humanoit_redo_edit',
      action = redoing ? 'Redo' : 'Undo',
      last = requireCredit(editor, input.tool, redoing),
      redo = [...editor.redo],
      undo = [...editor.undo],
      source = redoing ? editor.redo : editor.undo,
      destination = redoing ? editor.undo : editor.redo,
      previous = destination.at(-1)
    await editor.travel(redoing ? 1 : -1)
    // Native history reports its own failures on screen; check what it left behind.
    const now = editor.checkpoint().s,
      // A step with an identical target is not a failure if history moves.
      untouched = same(last.state, now) && !same(snapshotOf(last.entry), now)
    if (untouched) {
      restore(editor.undo, undo)
      restore(editor.redo, redo)
      throw new CommandError(`Could not ${action.toLowerCase()}. Nothing changed.`)
    }
    if (source.includes(last.entry) || destination.at(-1) === previous) {
      throw new CommandError(`${action} did not finish. Ask the user to check the editor.`)
    }
    if (redoing) {
      rememberRedo(editor, last)
      return {next: nextRedoTool(editor), redone: input.tool}
    }
    rememberUndo(editor, last)
    return {next: nextTool(editor), undone: input.tool}
  }

export {run}
