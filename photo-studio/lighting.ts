import {DirectionalLight, RectAreaLight, Scene, Vector3} from 'three/webgpu'
import {lamps} from './contract.js'

// Soft portrait dimensions and offsets in metres at reference height.
const soft = [
  {color: '#fff1e5', depth: 1.19, height: 1.06, left: -0.78, power: 6.5, up: 0.85, width: 0.93},
  {color: '#c6ddff', depth: 1.18, height: 2.2, left: 1.13, power: 1.65, up: -0.16, width: 0.78},
  {color: '#ffe1c4', depth: -0.48, height: 1.6, left: 0.73, power: 7, up: 0.31, width: 0.31}
] as const
const neon = [
  {color: '#41deff', depth: 0.55, height: 2, left: -0.58, power: 13, up: 0.32, width: 0.23},
  {color: '#ff738b', depth: 0.88, height: 2, left: 0.89, power: 9, up: 0.16, width: 0.32},
  {color: '#ff2365', depth: -0.43, height: 2, left: 0.58, power: 19, up: 0.12, width: 0.18}
] as const
const rigs = {neon, soft}
const maxAngle = 45
const minPercent = 50
const maxPercent = 250
const full = 100
const straight = 180
const key = 0
const unit = 1
const upAxis = new Vector3().setY(unit)
const reference = 1.7
const focusOffset = 0.23
const minimumHeight = 0.05
const maximumHeight = 5

function isScene(value: unknown): value is Scene {
  return value instanceof Scene
}

// The classic preview's three lamps, shared with the local still.
function addClassicLamps(scene: unknown): void {
  if (!isScene(scene)) {
    throw new TypeError('Expected the preview scene')
  }
  for (const [color, power, position] of lamps) {
    const light = new DirectionalLight(color, power)
    light.position.fromArray(position)
    scene.add(light)
  }
}

class PortraitLights {
  readonly #scene: Scene
  readonly #classic: readonly DirectionalLight[]
  readonly #panels = soft.map(() => new RectAreaLight())
  readonly #focus: Vector3
  readonly #scale: number
  #release?: () => void

  public constructor(scene: unknown, center: unknown, size: unknown) {
    if (!isScene(scene) || !(center instanceof Vector3) || !(size instanceof Vector3)) {
      throw new TypeError('Expected snapshot bounds')
    }
    if (!Number.isFinite(size.y) || size.y < minimumHeight || size.y > maximumHeight) {
      throw new RangeError('Invalid subject height')
    }
    this.#scene = scene
    this.#classic = scene.children.filter(
      (child: unknown): child is DirectionalLight => child instanceof DirectionalLight
    )
    this.#scale = size.y / reference
    this.#focus = center.clone().setY(center.y + size.y * focusOffset)
    this.adjust('soft', key, full)
  }

  public adjust(mode: string, rotation: number, source: number): void {
    if (mode !== 'soft' && mode !== 'neon') {
      throw new RangeError('Unknown light rig')
    }
    if (
      !Number.isFinite(rotation) ||
      Math.abs(rotation) > maxAngle ||
      !Number.isFinite(source) ||
      source < minPercent ||
      source > maxPercent
    ) {
      throw new RangeError('Invalid lighting controls')
    }
    const radians = (rotation * Math.PI) / straight
    for (const [index, panel] of rigs[mode].entries()) {
      let scale = unit
      if (index === key) {
        scale = source / full
      }
      this.#place(index, panel, {radians, scale})
    }
  }

  #panel(index: number): RectAreaLight {
    const light = this.#panels.at(index)
    if (!light) {
      throw new Error('Missing panel')
    }
    return light
  }

  #place(
    index: number,
    panel: (typeof soft)[number] | (typeof neon)[number],
    options: Readonly<{radians: number; scale: number}>
  ): void {
    const light = this.#panel(index)
    const {scale, radians} = options
    // Preserve key flux as source area changes.
    light.color.set(panel.color)
    light.intensity = panel.power / (scale * scale)
    light.width = panel.width * this.#scale * scale
    light.height = panel.height * this.#scale * scale
    light.position
      .set(panel.left, panel.up, panel.depth)
      .multiplyScalar(this.#scale)
      .applyAxisAngle(upAxis, radians)
      .add(this.#focus)
    light.lookAt(this.#focus)
    light.updateMatrixWorld()
  }

  public bind(
    form: Readonly<
      Pick<HTMLElement, 'addEventListener' | 'removeEventListener' | 'querySelector' | 'querySelectorAll'>
    >,
    refresh: () => void
  ): this {
    const reset = form.querySelector('button')
    if (!reset) {
      throw new Error('Expected reset button')
    }
    const defaults = (): void => {
      for (const input of form.querySelectorAll('input')) {
        input.value = input.defaultValue
      }
      const preset = form.querySelector('select')
      if (preset) {
        preset.value = 'soft'
      }
      refresh()
    }
    form.addEventListener('change', refresh)
    reset.addEventListener('click', defaults)
    this.#release = (): void => {
      form.removeEventListener('change', refresh)
      reset.removeEventListener('click', defaults)
    }
    return this
  }

  public dispose(): void {
    if (this.#release) {
      this.#release()
    }
    for (const light of this.#panels) {
      light.dispose()
    }
  }

  // The tracer snapshots its light table synchronously. Keep area lights out of raster passes.
  public upload(sync: () => void): void {
    this.#scene.remove(...this.#classic)
    try {
      this.#scene.add(...this.#panels)
      sync()
    } finally {
      this.#scene.remove(...this.#panels)
      this.#scene.add(...this.#classic)
    }
  }
}

export {addClassicLamps, isScene, PortraitLights}
