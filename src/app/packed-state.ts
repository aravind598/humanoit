import {packWardrobe} from '../clothing/wardrobe.js'

/**
 * A live wardrobe says version 1 even when it holds a link. A stored snapshot that the project reader
 * opens must carry the version the writer picks.
 * @param {unknown} state - Editor state, or nothing.
 * @returns {unknown} The same state, with its wardrobe packed if it has one.
 */
const packedState = (state: unknown): unknown => {
  if (typeof state !== 'object' || state === null || !('wardrobe' in state) || state.wardrobe === undefined) {
    return state
  }
  return {...state, wardrobe: packWardrobe(state.wardrobe)}
}

/**
 * Pack both snapshots of one browser recovery row before it is stored.
 * @param {{state: unknown, base?: unknown}} row - Row about to be written. It is changed in place.
 */
const packRecoveryRow = (row: Readonly<{state: unknown; base?: unknown}>): void => {
  Object.assign(row, {state: packedState(row.state)})
  if (row.base !== undefined) {
    Object.assign(row, {base: packedState(row.base)})
  }
}

/**
 * Run the project reader on a live snapshot without changing it.
 * @param {(input: unknown, library: unknown) => Project} read - Project reader.
 * @param {unknown} state - Live snapshot.
 * @param {unknown} editor - Owner of the preset library.
 * @returns {Project} The reopened copy.
 */
const readSnapshot = <Project>(
  read: (input: unknown, library: unknown) => Project,
  state: unknown,
  editor: unknown
): Project => {
  const library =
    typeof editor === 'object' && editor !== null && 'library' in editor ? editor.library : undefined
  return read(packedState(state), library)
}

export {packRecoveryRow, readSnapshot}
