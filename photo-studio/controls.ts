// The preview panel's live reflections switch. The viewer keeps the scene and the render loop.
import {fitsLiveBudget, liveControlState} from './reflection-session.js'
import type {reflectionSession} from './reflection-session.js'

type Session = ReturnType<typeof reflectionSession>
type Effect = Awaited<ReturnType<Parameters<Session['start']>[0]>>

/** The viewer's values the live switch reads. Its render loop reads them too. */
interface ViewState {
  readonly px: number
  readonly revision: number
  readonly building: boolean
  readonly disposed: boolean
}

interface Panel {
  readonly state: () => ViewState
  readonly update: (patch: Readonly<Partial<ViewState> & {dirty?: boolean}>) => void
  /** Registers a release for when the preview closes. */
  readonly own: (release: () => void) => unknown
  readonly change: () => void
  readonly live: Readonly<Session>
  /** The optional live reflections module, or null. */
  readonly adapter: unknown
  readonly renderer: unknown
  readonly scene: unknown
  /** The loaded snapshot, checked against the live reflections budget. */
  readonly root: unknown
  /** Its idle() resolves once the submitted GPU work is done. */
  readonly tracer: {readonly idle: () => Promise<unknown>}
  /** Empty when no local renderer is configured. */
  readonly key: unknown
}

interface Adapter {
  readonly buildEffect: (renderer: unknown, scene: unknown) => Promise<Effect>
}

const liveSize = 512

function element(selector: string): HTMLInputElement {
  const result = globalThis.document.querySelector<HTMLInputElement>(selector)
  if (!result) {
    throw new Error('Missing Photo Studio control')
  }
  return result
}

function isScene(value: unknown): value is Parameters<typeof fitsLiveBudget>[0] {
  return typeof value === 'object' && value !== null && 'traverseVisible' in value
}

function isAdapter(value: unknown): value is Adapter {
  return (
    typeof value === 'object' &&
    value !== null &&
    'buildEffect' in value &&
    typeof value.buildEffect === 'function'
  )
}

// Live reflections need the optional module and a scene inside their budget.
function fitsLive({adapter, root}: Panel): boolean {
  return isAdapter(adapter) && isScene(root) && fitsLiveBudget(root)
}

class LiveSwitch {
  readonly #panel: Panel
  readonly #guide = element('#guide').textContent
  #allowed: boolean

  public constructor(panel: Panel) {
    this.#panel = panel
    this.#allowed = fitsLive(panel)
    element('#live').addEventListener('change', () => {
      this.#toggle().catch(globalThis.reportError)
    })
  }

  public refresh(): void {
    const {px, building} = this.#panel.state()
    const {active} = this.#panel.live
    const state = liveControlState(this.#allowed, px, building)
    element('#liveOption').hidden = state.hidden
    element('#liveHint').hidden = !state.hint
    element('#live').disabled = state.disabled
    const {key} = this.#panel
    const still = typeof key === 'string' && key !== '' ? ' or a Cycles OptiX still.' : '.'
    element('#guide').textContent = active
      ? `Turn off live reflections for progressive preview, PNG save${still}`
      : this.#guide
    for (const id of ['#face', '#body']) {
      element(id).disabled = building
    }
    element('#render').disabled = building || active
    element('#size').disabled = building || active
  }

  public fallback(): void {
    this.#panel.live.stop()
    this.#allowed = false
    element('#live').checked = false
    element('#job').textContent = 'Live reflections unavailable. Progressive preview retained.'
    this.refresh()
    this.#panel.change()
  }

  async #start(): Promise<boolean> {
    const {adapter, renderer, scene, tracer, live} = this.#panel
    await tracer.idle()
    if (!isAdapter(adapter)) {
      throw new Error('Live reflections are not installed')
    }
    const started = await live.start(async () => {
      const effect = await adapter.buildEffect(renderer, scene)
      return effect
    })
    return started
  }

  async #build(): Promise<boolean> {
    this.#panel.update({building: true})
    this.refresh()
    element('#motionStatus').textContent = 'Preparing reflections…'
    try {
      const started = await this.#start()
      return started
    } catch {
      if (!this.#panel.state().disposed) {
        this.fallback()
      }
      return false
    } finally {
      this.#panel.update({building: false})
      if (!this.#panel.state().disposed) {
        this.refresh()
      }
    }
  }

  async #toggle(): Promise<void> {
    const {disposed, building, px, revision} = this.#panel.state()
    // The cancel button shows exactly while a still renders.
    const rendering = element('#cancel').hidden !== true
    if (disposed || building || rendering || !this.#allowed || px !== liveSize) {
      return
    }
    this.#panel.update({revision: revision + 1, dirty: false})
    element('#save').disabled = true
    if (element('#live').checked) {
      const started = await this.#build()
      if (!started) {
        return
      }
    } else {
      this.#panel.live.stop()
      this.refresh()
    }
    if (!this.#panel.state().disposed) {
      this.#panel.change()
    }
  }
}

/**
 * Own the live reflections session and attach its checkbox.
 * @returns {{controls: () => void, fallback: () => void}} Refresh the panel, or drop live
 * reflections after a failed frame.
 */
function bindLive(panel: Panel): {readonly controls: () => void; readonly fallback: () => void} {
  panel.own(() => {
    panel.live.close()
  })
  const live = new LiveSwitch(panel)
  return {
    controls: (): void => {
      live.refresh()
    },
    fallback: (): void => {
      live.fallback()
    }
  }
}

export {bindLive}
