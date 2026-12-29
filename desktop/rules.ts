/** Decisions the desktop window makes, kept apart from Electron so they can be tested. */

/** Companion opens this address in a popup while it pairs. */
const companion = 'http://127.0.0.1:5868'
/** Browser permissions the editor itself asks for. */
const granted = new Set(['clipboard-sanitized-write', 'fileSystem', 'media'])
/** A saved skin links in well under this; compiling it takes many times longer. */
const reusedBelow = 2000
const second = 1000

const originOf = (url: string): string => globalThis.URL.parse(url)?.origin ?? ''

/** Whether a window showing the editor may move to `url`. */
const mayNavigate = (url: string, editor: string): boolean => originOf(url) === originOf(editor)

/** Where a popup asking for `url` goes: its own window, the system browser, or nowhere. */
const popupTarget = (url: string, editor: string): 'window' | 'browser' | 'deny' => {
  if (url === 'about:blank' || [originOf(editor), companion].includes(originOf(url))) {
    return 'window'
  }
  if (url.startsWith('https://')) {
    return 'browser'
  }
  return 'deny'
}

/** A popup follows the popup rule after it opens too. The editor's own window never leaves the editor. */
const moveTarget = (url: string, editor: string, popup: boolean): 'window' | 'browser' | 'deny' => {
  const target = popupTarget(url, editor)
  if (popup || mayNavigate(url, editor)) {
    return target
  }
  return target === 'browser' ? 'browser' : 'deny'
}

/** Whether the page at `url` gets `permission`. */
const mayUse = (permission: string, url: string, editor: string): boolean =>
  granted.has(permission) && originOf(url) === originOf(editor)

/** Milliseconds from app start to each step, and how long the slowest skin link took. */
type Times = Readonly<{steps: Readonly<Record<string, number>>; skinLink: number | null}>

/** One line for the window title and the log. */
const timingLine = ({steps, skinLink}: Times): string => {
  const parts = Object.entries(steps).map(
    ([name, at]: readonly [string, number]) => `${name} ${(at / second).toFixed(1)} s`
  )
  if (skinLink === null) {
    return `${parts.join(', ')} | no skin`
  }
  if (skinLink < reusedBelow) {
    return `${parts.join(', ')} | saved skin reused`
  }
  return `${parts.join(', ')} | skin prepared again`
}

/** The lowest copy number not in use, so a closed copy's profile is used again. */
const freeSlot = (open: Readonly<{has: (slot: number) => boolean}>, slot = 1): number =>
  open.has(slot) ? freeSlot(open, slot + 1) : slot

/** The storage a copy uses: null is the default profile, and a name without `persist:` stays in memory. */
const partitionFor = (copy: number, memory: boolean, at: number): string | null => {
  if (memory) {
    return `memory-${String(at)}-${String(copy)}`
  }
  return copy === 1 ? null : `persist:copy-${String(copy)}`
}

export {freeSlot, mayUse, moveTarget, partitionFor, popupTarget, timingLine}
export type {Times}
