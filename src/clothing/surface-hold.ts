import {Group} from 'three'
import {surfaceSolve} from './surface-solve.ts'
import {isFields} from './rigid-seat.ts'

type Records = Readonly<{get: (id: string) => unknown; values: () => Iterable<unknown>}>
interface Hold {
  readonly connect: (refresh: () => void) => void
  readonly finish: (records: Records, frame: unknown) => void
  readonly begin: (items: unknown, records: Records) => void
  readonly withhold: (item: unknown, instance: unknown) => boolean
  readonly restored: (item: unknown, instance: unknown) => boolean
  readonly preview: (records: Records) => void
  readonly frame: (look: unknown, records: Records, frame?: unknown) => void
  readonly previewing: () => boolean
  readonly unavailable: (id: unknown) => boolean
  readonly clear: () => void
  // Layers of the last ordinary solve, for an assistant attachment review.
  readonly live: (ids: readonly string[]) => Readonly<{frame: unknown; layers: unknown[]}> | undefined
}

const linked = (item: unknown): boolean => isFields(item) && Object.hasOwn(item, 'surfaceAttachment')

/** A standalone import assigns a new layer ID and has no parent wardrobe. */
const checkStandalone = (item: unknown): void => {
  if (linked(item)) {
    throw new Error('Unbind the decoration before saving it as a separate garment.')
  }
}

// A marker can be newly authored while the old draw still refers to the previous item.
const currentItems = (editor: unknown): unknown => {
    const wardrobe = isFields(editor) && isFields(editor.s) ? editor.s.wardrobe : undefined
    return isFields(wardrobe) ? wardrobe.items : undefined
  },
  hide =
    (unavailable: Hold['unavailable']): Hold['withhold'] =>
    (item, instance): boolean => {
      const blocked = isFields(item) && unavailable(item.id)
      if (blocked && isFields(instance) && instance.group instanceof Group) {
        instance.group.visible = false
      }
      return blocked
    }

// An ordinary update can throw after removing the link. Keep the old draw hidden through every
// retry. Only a successful native update of the now-unlinked layer may release it.
type State = 'linked' | 'unbinding'
interface Tracked {
  readonly mark: (item: unknown, records: Records) => void
  readonly begin: Hold['begin']
  readonly restored: Hold['restored']
  readonly withhold: Hold['withhold']
  readonly ids: Map<string, State>
}
function track(): Tracked {
  const ids = new Map<string, State>(),
    withhold = hide(id => typeof id === 'string' && ids.has(id)),
    mark = (item: unknown, records: Records): void => {
      if (isFields(item) && typeof item.id === 'string') {
        if (linked(item)) {
          ids.set(item.id, 'linked')
        }
        const record = ids.has(item.id) ? records.get(item.id) : undefined
        if (isFields(record)) {
          withhold(item, record.instance)
        }
      }
    }
  return {
    ids,
    mark,
    withhold,
    begin: (items, records): void => {
      const layers: readonly unknown[] = Array.isArray(items) ? items : []
      for (const id of ids.keys()) {
        if (layers.some(item => isFields(item) && item.id === id)) {
          ids.set(id, 'unbinding')
        } else {
          ids.delete(id)
        }
      }
      for (const item of layers) {
        mark(item, records)
      }
    },
    restored: (item, instance): boolean => {
      if (
        isFields(item) &&
        typeof item.id === 'string' &&
        ids.get(item.id) === 'unbinding' &&
        !linked(item) &&
        isFields(instance) &&
        instance.group instanceof Group
      ) {
        instance.group.visible = true
        ids.delete(item.id)
        return true
      }
      return false
    }
  }
}

type Solved = Readonly<{records: Records; frame: unknown}> | undefined
const viewOf = (solved: Solved, ids: readonly string[]): ReturnType<Hold['live']> =>
  solved && {frame: solved.frame, layers: ids.map(id => solved.records.get(id))}

/**
 * Hold explicit child IDs until their final live surface pose is available. An unresolved child
 * must neither display its joint pose nor become a collider for the layer it follows. The authored
 * visible flag stays untouched. Only a fresh native solve can show the layer again after unbind.
 * @param {unknown} editor - Read the current wardrobe during direct body previews.
 * @returns {Hold} Per-workspace visibility, preview and clear hooks.
 */
// Cached draws and their status belong to the preview group, not these hidden live instances.
function surfaceHold(editor: unknown): Hold {
  let temporary = false,
    cached = false,
    solved: Solved
  const {begin: hold, mark, withhold, restored, ids} = track(),
    poses = surfaceSolve(editor),
    begin: Hold['begin'] = (items, records) => {
      hold(items, records)
      poses.begin(items)
    },
    preview: Hold['preview'] = records => {
      temporary = true
      begin(currentItems(editor), records)
      for (const record of records.values()) {
        if (isFields(record)) {
          mark(record.item, records)
        }
      }
    }
  return {
    connect: poses.connect,
    finish: (records, frame): void => {
      if (!temporary && !cached) {
        solved = {records, frame}
        poses.finish(records, frame)
      }
    },
    begin,
    withhold,
    restored,
    preview,
    frame: (look, records, frame): void => {
      temporary = false
      cached = isFields(frame) && isFields(frame.preview)
      if (isFields(look) && look.bodyEditing === true) {
        preview(records)
      }
    },
    previewing: (): boolean => temporary && ids.size > 0,
    unavailable: (id): boolean => !cached && typeof id === 'string' && ids.has(id) && !poses.applied(id),
    clear: (): void => {
      temporary = false
      cached = false
      solved = undefined
      ids.clear()
      poses.clear()
    },
    live: (layers): ReturnType<Hold['live']> => viewOf(temporary || cached ? undefined : solved, layers)
  }
}

export {checkStandalone, surfaceHold}
