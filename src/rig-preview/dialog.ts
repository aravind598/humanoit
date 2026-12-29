import {
  Box3,
  DirectionalLight,
  HemisphereLight,
  OrthographicCamera,
  Scene,
  Vector3,
  WebGLRenderer
} from 'three'
import {preparePreview} from './session.ts'
import type {Preview} from './session.ts'

const layout = `
<div class="modal-top"><h2>Mapped motion preview</h2><button type="button" class="link">Close</button></div>
<div class="modal-main">
 <p class="hint">Use self-contained GLBs up to 16 MiB each. Your open project stays unchanged.</p>
 <label class="line">Source clip <input name="source" type="file" accept=".glb"></label>
 <label class="line">Receiver <input name="target" type="file" accept=".glb"></label>
 <label class="line">Joint map <input name="map" type="file" accept=".json"></label>
 <label class="line">Clip index <input name="index" type="number" min="0" max="7" value="0"></label>
 <output role="status"></output>
 <div class="modal-bottom"><button class="secondary">Reset</button><button class="secondary">Play</button><button class="primary">Load preview</button></div>
 <input name="time" aria-label="Preview time in seconds" type="range" min="0" step="any" value="0">
</div>`

// The main stage owns the native pose, reference board and orbit camera. Keep both GLBs in this modal.
class RigDialog {
  private readonly dialog = globalThis.document.createElement('dialog')
  private readonly scene = new Scene()
  private readonly camera = new OrthographicCamera(-1, 1, 0.55, -0.55, 0.01, 100)
  private readonly seek: HTMLInputElement
  private readonly play: HTMLButtonElement
  private readonly reset: HTMLButtonElement
  private readonly load: HTMLButtonElement
  private readonly status: HTMLOutputElement
  private owner = new globalThis.AbortController()
  private renderer: WebGLRenderer | undefined
  private view: Preview | undefined
  private frame = 0

  public constructor() {
    const box = this.dialog
    box.className = 'window'
    box.style.width = 'min(720px,94vw)'
    box.setAttribute('aria-label', 'Mapped motion preview')
    box.innerHTML = layout
    const actions = Array.from(box.querySelectorAll('button'))
    const close = actions.at(0),
      reset = actions.at(1),
      play = actions.at(2),
      load = actions.at(3)
    const status = box.querySelector('output')
    if (!close || !reset || !play || !load || !status) {
      throw new Error('Incomplete preview controls')
    }
    this.seek = this.field('time')
    this.play = play
    this.reset = reset
    this.load = load
    this.status = status
    this.clear()
    close.addEventListener('click', () => {
      box.close()
    })
    box.addEventListener('close', () => {
      this.clear()
      box.remove()
    })
    for (const field of ['source', 'target', 'index', 'map']) {
      this.field(field).addEventListener('change', () => {
        this.clear()
      })
    }
    load.addEventListener('click', () => {
      this.open().catch((error: unknown) => {
        this.fail(error)
      })
    })
    this.seek.addEventListener('input', () => {
      this.pause()
      this.draw(this.seek.valueAsNumber)
    })
    reset.addEventListener('click', () => {
      this.pause()
      this.draw(0)
    })
    play.addEventListener('click', () => {
      this.toggle()
    })
  }
  public show(): void {
    globalThis.document.body.append(this.dialog)
    this.dialog.showModal()
  }
  private field(name: string): HTMLInputElement {
    const field = this.dialog.querySelector(`input[name="${name}"]`)
    if (!(field instanceof globalThis.HTMLInputElement)) {
      throw new TypeError('Missing input')
    }
    return field
  }
  private file(name: string, cap: number): File {
    const file = this.field(name).files?.item(0)
    if (!file || file.size > cap) {
      throw new RangeError(`Choose a ${name} file no larger than ${String(cap)} bytes.`)
    }
    return file
  }
  private pause(): void {
    globalThis.cancelAnimationFrame(this.frame)
    this.frame = 0
    this.play.textContent = 'Play'
  }
  private clear(): void {
    this.pause()
    this.owner.abort()
    this.view = undefined
    this.renderer?.domElement.remove()
    this.renderer?.dispose()
    this.renderer?.forceContextLoss()
    this.renderer = undefined
    this.scene.clear()
    this.status.textContent = ''
    this.load.disabled = false
    for (const action of [this.seek, this.play, this.reset]) {
      action.disabled = true
    }
  }
  private fail(error: unknown): void {
    this.clear()
    this.status.textContent = error instanceof Error ? error.message : 'Preview unavailable.'
  }
  private async open(): Promise<void> {
    this.clear()
    this.owner = new globalThis.AbortController()
    const {signal} = this.owner
    this.load.disabled = true
    this.status.textContent = 'Checking both rigs…'
    try {
      const a = this.file('source', 16777216),
        b = this.file('target', 16777216),
        m = this.file('map', 65536)
      const [source, target, text] = await Promise.all([a.arrayBuffer(), b.arrayBuffer(), m.text()])
      signal.throwIfAborted()
      const input: unknown = JSON.parse(text)
      const view = await preparePreview(
        new Uint8Array(source),
        new Uint8Array(target),
        this.field('index').valueAsNumber,
        input,
        signal
      )
      signal.throwIfAborted()
      this.view = view
      this.seek.max = String(view.duration)
      for (const action of [this.seek, this.play, this.reset]) {
        action.disabled = false
      }
      this.mount()
    } catch (error) {
      if (!signal.aborted) {
        this.fail(error)
      }
    }
  }
  private mount(): void {
    if (!this.view) {
      return
    }
    // A saved root may start far from its neutral position. Frame the first displayed pose.
    this.view.seek(0)
    const renderer = new WebGLRenderer({alpha: true, antialias: true})
    this.renderer = renderer
    renderer.setSize(1000, 550, false)
    const canvas = renderer.domElement
    canvas.style.width = '100%'
    canvas.setAttribute('aria-label', 'Source on the left, receiver on the right')
    this.seek.before(canvas)
    this.scene.add(new HemisphereLight(0xffffff, 0x999999, 2.4))
    // glTF defaults to metallic surfaces. Ambient light alone leaves those surfaces black.
    const light = new DirectionalLight(0xffffff, 9)
    light.position.set(0.3, 0.5, 2)
    this.scene.add(light)
    const figures = []
    let span = 0.01
    for (const figure of [this.view.source, this.view.receiver]) {
      const bounds = new Box3().setFromObject(figure)
      span = Math.max(span, ...bounds.getSize(new Vector3()))
      figures.push({figure, bounds})
    }
    const scale = 0.84 / span
    for (const [index, {figure, bounds}] of figures.entries()) {
      figure.scale.setScalar(scale)
      figure.position.copy(bounds.getCenter(new Vector3())).multiplyScalar(-scale)
      figure.position.y = -0.42 - bounds.min.y * scale
      figure.position.x += index - 0.5
      this.scene.add(figure)
    }
    this.camera.position.z = 3
    this.seek.value = '0'
    renderer.render(this.scene, this.camera)
    this.status.textContent = 'Source on the left · Receiver on the right · Same scale'
  }
  private draw(time: number): void {
    try {
      this.view?.seek(time)
      this.seek.value = String(time)
      this.renderer?.render(this.scene, this.camera)
    } catch (error) {
      this.fail(error)
    }
  }
  private toggle(): void {
    if (this.frame !== 0) {
      this.pause()
      return
    }
    const duration = this.view?.duration
    if (duration === undefined) {
      return
    }
    const start = globalThis.performance.now()
    const offset = this.seek.valueAsNumber >= duration ? 0 : this.seek.valueAsNumber
    this.play.textContent = 'Pause'
    const tick = (now: number): void => {
      const time = Math.min(duration, offset + Math.max(0, now - start) / 1000)
      this.draw(time)
      if (time >= duration || !this.view) {
        this.pause()
        return
      }
      this.frame = globalThis.requestAnimationFrame(tick)
    }
    this.frame = globalThis.requestAnimationFrame(tick)
  }
}
/** Create an opt-in modal. No editor or project references are retained. */
export function openRigPreview(): void {
  if (!globalThis.document.querySelector('dialog[aria-label="Mapped motion preview"]')) {
    new RigDialog().show()
  }
}
