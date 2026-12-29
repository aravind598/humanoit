import {Mesh, MeshStandardMaterial, Scene, SphereGeometry} from 'three'
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js'

// Plain geometry exercises both diffuse and metallic shading without reading a project.
const ball = new SphereGeometry(),
  duration = 15_000,
  fail = (error: unknown): never => {
    throw new Error('Fixture export failed', {cause: error})
  },
  frame = globalThis.document.createElement('iframe'),
  head = new Mesh(ball, new MeshStandardMaterial()),
  height = 0.2,
  mask = new Mesh(ball, new MeshStandardMaterial({metalness: 1, roughness: 0.25})),
  maskDepth = 0.14,
  maskWidth = 0.12,
  offset = -0.5,
  one = 1,
  rim = 0.04,
  scene = new Scene(),
  shoulderDepth = 0.18,
  shoulderHeight = 0.35,
  shoulderWidth = 0.32,
  shoulders = mask.clone(),
  warm = 7000,
  width = 0.16,
  zero = 0

// The viewer updates its status only after the submitted WebGPU work completes.
class Orbit {
  readonly #frame: HTMLIFrameElement
  readonly #doc: Document
  readonly #status: HTMLOutputElement
  readonly #levels = new Map<string, number>()
  readonly #observer = new globalThis.MutationObserver(() => {
    this.#read()
  })
  #phase: 'classic' | 'advanced' | 'prepared' | 'max' | 'fast' | 'moving' | 'settling' | 'restoring' =
    'classic'
  #start = zero
  #cold = zero
  #released = zero
  public constructor(host: unknown) {
    if (!(host instanceof globalThis.HTMLIFrameElement) || !host.contentDocument) {
      throw new Error('Missing viewer')
    }
    this.#frame = host
    this.#doc = host.contentDocument
    const output = this.#doc.querySelector('output')
    if (!output) {
      throw new Error('Missing motion status')
    }
    this.#status = output
  }
  public watch(): void {
    this.#observer.observe(this.#status, {childList: true})
  }
  #button(): HTMLElement {
    const button = this.#doc.querySelector<HTMLButtonElement>('#advancedRT')
    if (!button) {
      throw new Error('Missing RT control')
    }
    return button
  }
  #read(): void {
    const text = this.#status.value
    if (text.startsWith('Ready')) {
      this.#ready()
    } else if (text.startsWith('Tracing')) {
      this.#sample(text)
    }
  }
  #ready(): void {
    const active = this.#button().getAttribute('aria-pressed') === 'true'
    if (this.#phase === 'classic' && !active) {
      this.#cold = globalThis.performance.now()
      this.#phase = 'advanced'
      this.#button().click()
    } else if (this.#phase === 'advanced' && active) {
      this.#prepare()
    } else if (this.#phase === 'settling' && active) {
      this.#report()
    } else if (this.#phase === 'restoring' && !active) {
      this.#observer.disconnect()
      this.#frame.id = 'finished'
    }
  }
  #prepare(): void {
    const canvas = this.#doc.querySelector('canvas')
    if (
      !canvas ||
      !this.#doc.querySelector('#smooth:checked') ||
      !this.#doc.querySelector('#targetRate option:checked[value="30"]')
    ) {
      throw new Error('Expected Advanced RT defaults')
    }
    this.#phase = 'prepared'
    canvas.addEventListener(
      'pointerdown',
      () => {
        this.#phase = 'max'
        this.#frame.width = '390'
        this.#select('max')
        this.#move()
      },
      {once: true}
    )
    this.#frame.id = 'prepared'
  }
  #select(mode: '30' | '60' | 'max'): void {
    const control = this.#doc.querySelector<HTMLSelectElement>('#targetRate')
    if (!control) {
      throw new Error('Missing target')
    }
    control.value = mode
    control.dispatchEvent(new globalThis.Event('change'))
  }
  #timed(): '30' | 'max' {
    if (this.#frame.dataset.timed === 'max') {
      return 'max'
    }
    return '30'
  }
  // Exercise compact and desktop resets before starting the timed orbit.
  #sample(level: string): void {
    if (this.#phase === 'max' && level.includes('256 px') && level.includes('8×')) {
      this.#phase = 'fast'
      this.#select('60')
    } else if (this.#phase === 'fast' && level.includes('128 px')) {
      this.#frame.width = '100%'
      this.#select(this.#timed())
      this.#phase = 'moving'
      this.#start = globalThis.performance.now()
    } else if (this.#phase === 'moving') {
      this.#record(level)
    }
  }
  #record(level: string): void {
    const elapsed = globalThis.performance.now() - this.#start - warm
    if (elapsed >= zero && elapsed < duration) {
      globalThis.performance.mark(level, {startTime: elapsed})
      this.#levels.set(level, (this.#levels.get(level) ?? zero) + one)
    }
  }

  #move(): void {
    const amplitude = 3,
      canvas = this.#doc.querySelector('canvas'),
      elapsed = globalThis.performance.now() - this.#start,
      period = 1100
    if (!canvas || this.#doc.hidden) {
      throw new Error('Hidden or missing viewport')
    }
    if (this.#phase === 'moving' && elapsed >= warm + duration) {
      this.#phase = 'settling'
      this.#released = globalThis.performance.now()
      this.#frame.id = 'release'
      return
    }
    canvas.dispatchEvent(
      new globalThis.PointerEvent('pointermove', {
        buttons: 1,
        movementX: amplitude * Math.cos((elapsed * Math.PI) / period)
      })
    )
    globalThis.requestAnimationFrame(() => {
      this.#move()
    })
  }
  #report(): void {
    const device = this.#doc.querySelector('#device')
    if (!device || !this.#doc.querySelector('#smooth:checked:enabled')) {
      throw new Error('Missing adapter or disabled grain reduction')
    }
    globalThis.document.title = JSON.stringify({
      adapter: device.textContent,
      coldMs: this.#cold,
      denoise: true,
      floorReached: [...this.#levels.keys()].some(level => level.includes(' 80 px')),
      levels: Object.fromEntries(this.#levels),
      output: this.#status.value,
      settleMs: globalThis.performance.now() - this.#released,
      viewport: [this.#doc.documentElement.clientWidth, this.#doc.documentElement.clientHeight]
    })
    this.#phase = 'restoring'
    this.#button().click()
  }
}

head.scale.set(width, height, width)
mask.name = 'eyes'
mask.scale.set(maskWidth, rim, rim)
mask.position.setZ(maskDepth)
shoulders.scale.set(shoulderWidth, shoulderHeight, shoulderDepth)
shoulders.position.setY(offset)
scene.add(head, mask, shoulders)

frame.width = '100%'
frame.height = '760'

globalThis.addEventListener(
  'message',
  (event: {readonly origin: string; readonly source: unknown; readonly data: unknown}) => {
    if (
      event.origin === globalThis.location.origin &&
      event.source === frame.contentWindow &&
      event.data === 'photo-ready'
    ) {
      const start = (payload: unknown): void => {
        const destination = frame.contentWindow
        if (!(payload instanceof ArrayBuffer) || !destination) {
          throw new TypeError('Expected an attached viewer and GLB')
        }
        new Orbit(frame).watch()
        destination.postMessage({kind: 'active', snapshot: payload}, globalThis.location.origin, [payload])
      }
      new GLTFExporter().parse(scene, start, fail, {binary: true})
    }
  }
)
frame.src = '/__photo/'
globalThis.document.body.append(frame)
