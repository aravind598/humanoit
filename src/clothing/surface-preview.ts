import {Group} from 'three'
import {isFields} from './rigid-seat.ts'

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

interface PreviewGuard {
  readonly update: (editor: unknown, preview: unknown) => void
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
    hidden = new Set<{visible: boolean}>(),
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
      for (const mesh of hidden) {
        mesh.visible = true
      }
      hidden.clear()
      blocked.clear()
    },
    unavailable = (id: unknown): boolean => typeof id === 'string' && blocked.has(id),
    update = (editor: unknown, preview: unknown): void => {
      clear()
      if (isFields(editor) && isFields(editor.s)) {
        inspect(editor.s.wardrobe)
      }
      inspect(preview)
      if (blocked.size > 0 && isFields(preview) && preview.group instanceof Group) {
        for (const mesh of preview.group.children) {
          if (mesh.visible && unavailable(mesh.userData.previewGarmentId)) {
            mesh.visible = false
            hidden.add(mesh)
          }
        }
      }
    }
  return {clear, unavailable, update}
}

export {cacheableLayers, surfacePreview}
