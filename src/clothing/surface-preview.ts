import {Group, Object3D} from 'three'
import {isFields} from './rigid-seat.ts'
import {surfaceFamily} from './definitions.js'

const linked = (item: unknown): boolean => isFields(item) && Object.hasOwn(item, 'surfaceAttachment')

/**
 * The cache interpolates vertex coordinates. It cannot preserve a surface child's rigid transform.
 * @param {unknown} items - Visible layers prepared for the worker by previewOutfit.
 * @returns {readonly unknown[]} The same list if unbound, otherwise the remaining layers in order.
 */
const cacheableLayers = (items: unknown): readonly unknown[] => {
  if (!Array.isArray(items)) {
    throw new TypeError('Expected the prepared motion layers.')
  }
  const prepared: readonly unknown[] = items
  if (prepared.some(item => linked(item))) {
    return prepared.filter(item => !linked(item))
  }
  return prepared
}

interface TestIds {
  readonly has: (id: string) => boolean
}

interface Visibility {
  readonly hide: (mesh: unknown) => void
  readonly restore: () => void
}

// Test meshes stay hidden for the lifetime of the preview. Blocked copies are rechecked every frame.
const visibility = (): Visibility => {
  const hidden = new Set<{visible: boolean}>(),
    hide = (mesh: unknown): void => {
      if (mesh instanceof Object3D && mesh.visible) {
        hidden.add(mesh)
        mesh.visible = false
      }
    },
    restore = (): void => {
      for (const mesh of hidden) {
        mesh.visible = true
      }
      hidden.clear()
    }
  return {hide, restore}
}

interface PreviewGuard {
  readonly update: (editor: unknown, preview: unknown) => void
  readonly skipLive: (item: unknown, tests: TestIds) => boolean
  readonly hideForTest: (mesh: unknown) => void
  readonly clear: () => void
  readonly unavailable: (id: unknown) => boolean
}

/**
 * A decoded group from a previous outfit may still contain the decoration. Keep the group layout
 * and its cache buffers intact. Only release visibility changes owned by this workspace.
 * @returns {PreviewGuard} Preview visibility and availability for one clothing workspace.
 */
const surfacePreview = (): PreviewGuard => {
  const blocked = new Set<string>(),
    cached = visibility(),
    tested = visibility(),
    inspect = (outfit: unknown): void => {
      if (isFields(outfit) && Array.isArray(outfit.items)) {
        const items: readonly unknown[] = outfit.items
        for (const item of items) {
          if (isFields(item) && typeof item.id === 'string' && linked(item)) {
            blocked.add(item.id)
          }
        }
      }
    },
    clear = (): void => {
      cached.restore()
      tested.restore()
      blocked.clear()
    },
    unavailable = (id: unknown): boolean => typeof id === 'string' && blocked.has(id),
    // The cache never holds a linked child. Its live cut follows the drawn parent instead. A stale
    // damage-test header may still share an ID with a layer whose cached copy is withheld.
    skipLive = (item: unknown, tests: TestIds): boolean =>
      !isFields(item) ||
      (!linked(item) &&
        (unavailable(item.id) ||
          (surfaceFamily(item) !== 'jewelry' && (typeof item.id !== 'string' || !tests.has(item.id))))),
    update = (editor: unknown, preview: unknown): void => {
      cached.restore()
      blocked.clear()
      if (isFields(editor) && isFields(editor.s)) {
        inspect(editor.s.wardrobe)
      }
      inspect(preview)
      if (blocked.size > 0 && isFields(preview) && preview.group instanceof Group) {
        for (const mesh of preview.group.children) {
          if (unavailable(mesh.userData.previewGarmentId)) {
            cached.hide(mesh)
          }
        }
      }
    }
  return {clear, hideForTest: tested.hide, skipLive, unavailable, update}
}

export {cacheableLayers, surfacePreview}
