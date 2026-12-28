// The preview panel's handlers. The viewer keeps the scene and the render loop.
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

interface Running {
  readonly abort: () => void
}

/** The one still job the panel can run. */
interface Job {
  readonly current: () => Running | null
  readonly set: (controller: Running | null) => void
}

/** The viewer's values the other handlers read. */
interface PreviewState {
  readonly yaw: number
  readonly moving: boolean
  readonly px: number
  readonly revision: number
  readonly building: boolean
  readonly disposed: boolean
}

interface PreviewPatch extends Partial<PreviewState> {
  readonly full?: boolean
  readonly dirty?: boolean
  readonly request?: Running | null
  readonly result?: string
}

interface Preview {
  readonly state: () => PreviewState
  readonly update: (patch: Readonly<PreviewPatch>) => void
  readonly releaseImage: () => void
  readonly change: () => void
  /** Refreshes the live switch after the output size changes. */
  readonly refresh: () => void
  readonly live: Readonly<Pick<Session, 'active' | 'reset'>>
  readonly tracer: {readonly renderSample: () => void; readonly resize: (px: number) => void}
  /** World-space camera position and target for a local still. */
  readonly camera: () => {readonly position: readonly number[]; readonly target: readonly number[]}
  readonly snapshot: unknown
  /** Empty when no local renderer is configured. */
  readonly key: unknown
}

interface Adapter {
  readonly buildEffect: (renderer: unknown, scene: unknown) => Promise<Effect>
}

const initialYaw = 0.28
const radiansPerPixel = 0.009
const liveSize = 512

function stillJob(): Job {
  let running: Running | null = null
  return {
    current: () => running,
    set: (controller: Running | null): void => {
      running = controller
    }
  }
}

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
    // A still uses the classic lamps and lens, so it waits until the portrait look is off.
    const {checked} = element('#portrait')
    const state = liveControlState(this.#allowed, px, building)
    element('#liveOption').hidden = state.hidden
    element('#liveHint').hidden = !state.hint
    element('#live').disabled = state.disabled
    element('#portrait').disabled = building || active
    const {key} = this.#panel
    const still = typeof key === 'string' && key !== '' ? ' or a Cycles OptiX still.' : '.'
    element('#guide').textContent = active
      ? `Turn off live reflections for progressive preview, PNG save${still}`
      : this.#guide
    for (const id of ['#face', '#body']) {
      element(id).disabled = building
    }
    element('#render').disabled = building || active || checked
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

function orbit(panel: Preview, job: Job): void {
  const canvas = element('canvas')
  canvas.addEventListener('pointerdown', (event: Readonly<Pick<PointerEvent, 'pointerId'>>) => {
    if (job.current() !== null || panel.state().building) {
      return
    }
    canvas.setPointerCapture(event.pointerId)
    panel.update({moving: true})
    panel.change()
  })
  canvas.addEventListener('pointermove', (event: Readonly<Pick<PointerEvent, 'movementX'>>) => {
    const {moving, yaw} = panel.state()
    if (moving) {
      panel.update({yaw: yaw + event.movementX * radiansPerPixel})
      panel.change()
    }
  })
  canvas.addEventListener('lostpointercapture', () => {
    panel.update({moving: false})
    panel.change()
  })
}

function framingButtons(panel: Preview): void {
  for (const [id, full] of [
    ['#face', false],
    ['#body', true]
  ] as const) {
    element(id).addEventListener('click', () => {
      panel.update({full, yaw: initialYaw})
      panel.live.reset()
      panel.change()
    })
  }
}

function outputButtons(panel: Preview): void {
  element('#size').addEventListener('change', () => {
    const px = Number(element('#size').value)
    panel.update({px})
    panel.refresh()
    panel.tracer.resize(px)
    panel.change()
  })
  element('#save').addEventListener('click', () => {
    panel.tracer.renderSample()
    const canvas = globalThis.document.querySelector('canvas')
    const link = globalThis.document.createElement('a')
    link.download = 'preview.png'
    link.href = canvas?.toDataURL() ?? ''
    link.click()
  })
  element('#back').addEventListener('click', () => {
    globalThis.document.querySelector('dialog')?.close()
  })
  element('dialog').addEventListener('close', panel.releaseImage)
}

async function fetchStill(panel: Preview, signal: Readonly<AbortSignal>): Promise<Blob> {
  const {px} = panel.state()
  const {position, target} = panel.camera()
  const {snapshot, key} = panel
  if (!(snapshot instanceof ArrayBuffer) || typeof key !== 'string') {
    throw new TypeError('Missing snapshot')
  }
  const response = await globalThis.fetch('/__photo/render', {
    method: 'POST',
    signal,
    redirect: 'error',
    body: snapshot,
    headers: {
      'Content-Type': 'model/gltf-binary',
      'X-Photo': key,
      'X-View': JSON.stringify({size: px, position, target})
    }
  })
  if (!response.ok || response.headers.get('Content-Type') !== 'image/png') {
    throw new Error('Render unavailable')
  }
  const blob = await response.blob()
  return blob
}

// A still that arrives after the view changed or the job was cancelled is dropped.
async function showStill(panel: Preview, stamp: number, signal: Readonly<AbortSignal>): Promise<void> {
  const current = (): boolean => stamp === panel.state().revision && !signal.aborted
  const blob = await fetchStill(panel, signal)
  if (!current()) {
    return
  }
  const result = globalThis.URL.createObjectURL(blob)
  panel.update({result})
  const image = globalThis.document.querySelector<HTMLImageElement>('dialog img')
  const link = globalThis.document.querySelector<HTMLAnchorElement>('dialog a')
  if (!image || !link) {
    throw new Error('Missing Photo Studio control')
  }
  image.src = result
  link.href = result
  await image.decode()
  if (current()) {
    globalThis.document.querySelector('dialog')?.showModal()
  }
  element('#job').textContent = ''
}

function finishStill(panel: Preview, job: Job): void {
  if (!element('dialog').matches('[open]')) {
    panel.releaseImage()
  }
  element('#cancel').hidden = true
  element('#controls').hidden = panel.state().disposed
  job.set(null)
  panel.update({request: null, dirty: true})
}

async function renderStill(panel: Preview, job: Job): Promise<void> {
  const {moving, disposed, building, revision} = panel.state()
  if (job.current() !== null || moving || disposed || building || panel.live.active) {
    return
  }
  const stamp = revision + 1
  const controller = new globalThis.AbortController()
  const {signal} = controller
  job.set(controller)
  panel.update({revision: stamp, request: controller})
  element('#controls').hidden = true
  element('#cancel').hidden = false
  element('#job').textContent = 'Rendering in local Blender…'
  try {
    await showStill(panel, stamp, signal)
  } catch {
    element('#job').textContent = signal.aborted
      ? 'Render cancelled.'
      : 'Still unavailable. Check local Blender and OptiX. Preview remains available.'
  } finally {
    finishStill(panel, job)
  }
}

/** Show the still button and attach the orbit, framing, output and still handlers. */
function bindControls(panel: Preview): void {
  element('#render').hidden = typeof panel.key !== 'string' || panel.key === ''
  const job = stillJob()
  orbit(panel, job)
  framingButtons(panel)
  outputButtons(panel)
  element('#cancel').addEventListener('click', () => {
    job.current()?.abort()
  })
  element('#render').addEventListener('click', () => {
    renderStill(panel, job).catch(globalThis.reportError)
  })
}

export {bindControls, bindLive, element}
