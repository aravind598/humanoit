import {Group} from 'three'
import {isFields} from './rigid-seat.ts'

type Records = Readonly<{get: (id: string) => unknown; values: () => Iterable<unknown>}>
interface Hold {
  readonly begin: (items: unknown, records: Records) => void
  readonly withhold: (item: unknown, instance: unknown) => boolean
  readonly preview: (records: Records) => void
  readonly frame: (look: unknown, records: Records) => void
  readonly previewing: () => boolean
  readonly unavailable: (id: unknown) => boolean
  readonly clear: () => void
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

/**
 * Hold explicit child IDs until their final live surface pose is available. An unresolved child
 * must neither display its joint pose nor become a collider for the layer it follows. The authored
 * visible flag stays untouched. Only a fresh native solve can show the layer again after unbind.
 * @param {unknown} editor - Read the current wardrobe during direct body previews.
 * @returns {Hold} Per-workspace visibility, preview and clear hooks.
 */
function surfaceHold(editor: unknown): Hold {
  let temporary = false
  const held = new Set<string>(),
    unavailable = (id: unknown): boolean => typeof id === 'string' && held.has(id),
    withhold = hide(unavailable),
    mark = (item: unknown, records: Records): void => {
      if (isFields(item) && typeof item.id === 'string' && linked(item)) {
        held.add(item.id)
        const record = records.get(item.id)
        if (isFields(record)) {
          withhold(item, record.instance)
        }
      }
    },
    begin: Hold['begin'] = (items, records) => {
      held.clear()
      const layers: readonly unknown[] = Array.isArray(items) ? items : []
      for (const item of layers) {
        mark(item, records)
      }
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
    begin,
    withhold,
    preview,
    frame: (look, records): void => {
      temporary = false
      if (isFields(look) && look.bodyEditing === true) {
        preview(records)
      }
    },
    previewing: (): boolean => temporary && held.size > 0,
    unavailable,
    clear: (): void => {
      temporary = false
      held.clear()
    }
  }
}

export {checkStandalone, surfaceHold}
