import {Camera, Scene, WebGPURenderer} from 'three/webgpu'
import {MotionBudget} from './motion-budget.ts'
import {PortraitLights} from './lighting.ts'
import {PreviewFilter} from './preview-filter.ts'
import {SurfaceFilter} from './surface-filter.ts'
import {WebGPUPathTracer} from 'three-gpu-pathtracer/webgpu'

interface Subject {
  readonly camera: unknown
  readonly scene: unknown
  readonly center: unknown
  readonly size: unknown
}

interface Frame {
  readonly moving: boolean
  readonly px: number
  readonly revision: number
}

function checkedRenderer(value: unknown): WebGPURenderer {
  if (!(value instanceof WebGPURenderer)) {
    throw new TypeError('A WebGPU renderer is required')
  }
  return value
}

function element(id: string): HTMLElement {
  const result = document.querySelector<HTMLElement>(`#${id}`)
  if (!result) {
    throw new Error('Missing Photo Studio control')
  }
  return result
}

function selected(id: string): string {
  const control = element(id)
  if (!('value' in control) || typeof control.value !== 'string') {
    throw new Error('Expected a select')
  }
  return control.value
}

const initialSize = 512
const travelDepth = 2
const stillDepth = 4
const stillWork = 262_144
const fullScale = 1
const immediate = 0
const noFrame = -1

export class StudioTracer extends WebGPUPathTracer {
  readonly #renderer: WebGPURenderer
  readonly #smooth = element('smooth')
  #effects: {lights?: PortraitLights; surface?: SurfaceFilter; preview?: PreviewFilter} = {}
  readonly #read: () => Frame
  readonly #subject: Subject
  #change?: () => void
  readonly #minimum: number
  readonly #compact = matchMedia('(pointer:coarse), (max-width:740px)')
  readonly #button = element('advancedRT')
  readonly #target = element('targetRate')
  #budget = new MotionBudget('30', initialSize, this.#compact.matches)
  #closed = false
  #active = false
  #moving = false
  #guided?: boolean
  #revision = noFrame

  public constructor(renderer: unknown, read: () => Frame, subject: Subject) {
    const gpu = checkedRenderer(renderer)
    super(gpu)
    this.#renderer = gpu
    this.#read = read
    this.#subject = subject
    this.#minimum = this.minSamples
    const {px} = read()
    gpu.setSize(px, px)
  }

  public attach(change: () => void): this {
    this.#change = change
    this.#smooth.addEventListener('change', this.#refresh)
    element('size').addEventListener('change', this.#restart)
    this.#compact.addEventListener('change', this.#restart)
    document.addEventListener('visibilitychange', this.#restart)
    this.#button.addEventListener('click', this.#toggle)
    this.#target.addEventListener('change', this.#restart)
    element('lightOption').hidden = false
    return this
  }

  public override dispose(): void {
    this.#closed = true
    this.#smooth.removeEventListener('change', this.#refresh)
    this.#releaseEffects()
    element('size').removeEventListener('change', this.#restart)
    this.#compact.removeEventListener('change', this.#restart)
    document.removeEventListener('visibilitychange', this.#restart)
    this.#button.removeEventListener('click', this.#toggle)
    this.#target.removeEventListener('change', this.#restart)
    super.dispose()
  }

  #releaseEffects(): void {
    for (const effect of Object.values(this.#effects)) {
      effect.dispose()
    }
    this.#effects = {}
  }

  readonly #refresh = (): void => {
    if (this.#effects.preview) {
      this.#effects.preview.reset()
    }
    if (this.#active && this.complete) {
      this.renderSample()
    }
  }

  public override renderSample(): void {
    super.renderSample()
    if (this.#active && this.complete && !this.#moving && this.#smooth.matches(':checked:enabled')) {
      try {
        this.#effects.surface ??= new SurfaceFilter()
        this.#effects.surface.draw(this.#renderer, this.#read().px, this)
      } catch {
        this.#smooth.setAttribute('disabled', '')
        element('job').textContent = 'Showing unfiltered preview.'
        this.renderTo()
      }
    }
  }

  readonly #restart = (): void => {
    if (this.#effects.preview) {
      this.#effects.preview.reset()
    }
    this.#budget = new MotionBudget(selected('targetRate'), Number(selected('size')), this.#compact.matches)
    this.#showLimit()
  }

  // Write only on change so the live region announces each state once.
  #showLimit(): void {
    const note = element('motionLimit')
    const text = this.#budget.warning
    if (note.textContent !== text) {
      note.textContent = text
    }
  }

  public resize(px: number): void {
    this.#renderer.setSize(px, px)
  }

  /** @returns {Promise<void>} Resolves once the submitted GPU work is done. */
  public async idle(): Promise<void> {
    await MotionBudget.queue(this.#renderer.backend).onSubmittedWorkDone()
  }

  public showLiveStatus(): void {
    this.#button.hidden = true
    element('motionStatus').textContent = 'Live reflections'
  }
  public present(live: boolean, move: () => void): void {
    this.#button.hidden = false
    if (live) {
      move()
      return
    }
    const {scene, camera} = this.#subject
    if (!this.#active && scene instanceof Scene && camera instanceof Camera) {
      this.#renderer.render(scene, camera)
    }
  }

  #apply(active: boolean): void {
    this.#effects.lights ??= new PortraitLights(
      this.#subject.scene,
      this.#subject.center,
      this.#subject.size
    ).bind(element('rig'), () => {
      this.#select(true)
    })
    if (active) {
      this.#effects.lights.adjust(
        selected('lighting'),
        Number(selected('rotation')),
        Number(selected('softness'))
      )
      this.#effects.lights.upload(() => {
        this.updateLights()
      })
    } else {
      this.#releaseEffects()
      this.updateLights()
    }
    this.#active = active
    this.#updateControls()
    if (this.#change) {
      this.#change()
    }
  }

  #fallback(): void {
    if (this.#closed) {
      return
    }
    if (this.#effects.lights) {
      this.#apply(false)
    }
    element('motionLimit').textContent = ''
    element('lightOption').hidden = true
    element('job').textContent = 'Advanced RT unavailable. Classic restored.'
  }

  readonly #toggle = (): void => {
    this.#select(!this.#active)
  }
  #select(enabled: boolean): void {
    if (element('live').matches(':checked')) {
      return
    }
    try {
      this.#restart()
      this.#apply(enabled)
    } catch {
      this.#fallback()
    }
  }
  #updateControls(): void {
    this.#restore()
    let state = 'Off'
    if (this.#active) {
      state = 'On'
    }
    element('rtState').textContent = state
    this.#button.setAttribute('aria-pressed', String(this.#active))
    element('panels').hidden = !this.#active
    element('controls').classList.toggle('advanced', this.#active)
  }

  #restore(): void {
    this.#moving = false
    if (this.#effects.preview) {
      this.#effects.preview.reset()
    }
    this.renderToCanvas = true
    this.maxBounces = stillDepth
    this.renderScale = fullScale
    this.minSamples = this.#minimum
    this.frameBudget = stillWork
  }

  #trace(px: number): void {
    const {side, units} = this.#budget
    this.#moving = true
    this.maxBounces = travelDepth
    this.renderScale = side / px
    this.minSamples = immediate
    this.frameBudget = side * side * units
    this.#sampleMotion(side)
  }

  #sampleMotion(side: number): void {
    this.#guided ??= SurfaceFilter.canGuide(this.#subject.scene)
    const smooth = this.#guided && this.#smooth.matches(':checked:enabled')
    this.renderToCanvas = !smooth
    this.updateCamera()
    this.reset()
    super.renderSample()
    if (smooth) {
      this.#effects.preview ??= new PreviewFilter(this.#subject, this.#renderer)
      this.#effects.preview.draw(side, this)
    }
  }

  async #motion(px: number): Promise<void> {
    const budget = this.#budget
    const start = performance.now()
    this.#trace(px)
    await MotionBudget.queue(this.#renderer.backend).onSubmittedWorkDone()
    if (this.#closed || !this.#active || budget !== this.#budget) {
      return
    }
    element('motionStatus').textContent =
      `Tracing · ${String(budget.side)} px · ${String(budget.units)}× work`
    budget.observe(performance.now() - start, !document.hidden)
    this.#showLimit()
  }

  async #submit(px: number): Promise<void> {
    try {
      await this.#motion(px)
    } catch {
      this.#fallback()
    }
  }
  #endMotion(): void {
    if (!this.#closed && this.#moving && !this.#read().moving) {
      this.#restore()
    }
  }

  public async frame(schedule: () => Promise<unknown>): Promise<void> {
    if (!this.#active || !this.#read().moving || this.#read().revision === this.#revision) {
      await schedule()
    }
    if (this.#closed || !this.#active) {
      return
    }
    const {moving, px, revision} = this.#read()
    if (moving && this.#revision !== revision) {
      this.#revision = revision
      await this.#submit(px)
    }
    this.#endMotion()
  }
}
