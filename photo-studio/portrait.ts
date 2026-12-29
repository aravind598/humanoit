// The real-time portrait look of the raster preview. Turning it off puts everything back.
import {
  DirectionalLight,
  HemisphereLight,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PassNode,
  PerspectiveCamera,
  RendererUtils,
  RenderPipeline,
  type Scene,
  Vector3,
  WebGPURenderer
} from 'three/webgpu'
import {element} from './controls.ts'
import {dressEyes} from './eye.ts'
import {fittedHair} from './hair.ts'
import {isScene} from './lighting.ts'
import {dressLongHair} from './long-hair.ts'
import {shade} from './shade.ts'
import {dressSkin} from './skin.ts'
import {widenStrands} from './strands.ts'

// Colours and powers of the editor's Portrait study rig in src/studio/rig-light.js. Offsets in metres
// from the lit target, before the rig's turn about the vertical axis.
const key = {color: '#fff5ee', power: 3.18, x: -2.45, y: 3.2, z: 3.25, elevation: 34, turn: 6}
const others = [
  {color: '#d3e3ff', power: 0.57, x: 3.4, y: 0.9, z: 2.85},
  {color: '#ffebdc', power: 2.42, x: 2.2, y: 1.4, z: -3.3},
  {color: '#dbe5ff', power: 1.23, x: -2, y: 2, z: -2.9}
] as const
const turn = 12
const ambient = {sky: '#f3f6ff', ground: '#ffdfd6', power: 0.91}
// Half a stop under the editor's powers.
const exposure = Math.SQRT1_2
const lensDegrees = 20
const samples = 4
const largest = 1536
const half = 2
const straight = 180
const none = 0
// The editor's exported lashes: their highlight as in src/portrait/head-material.js, and the share of
// their colour kept, as these lamps turn their thin blended cards pale grey.
const lash = {name: 'Lashes', shine: 0.04, shade: 0.4}
const upAxis = new Vector3(none, 1, none)

function radians(degrees: number): number {
  return (degrees * Math.PI) / straight
}

function spread(degrees: number): number {
  return Math.tan(radians(degrees) / half)
}

// The key keeps its distance and is raised to the portrait elevation.
function keyOffset(): Vector3 {
  const radius = Math.hypot(key.x, key.y, key.z)
  return new Vector3(key.x, none, key.z)
    .setLength(radius * Math.cos(radians(key.elevation)))
    .setY(radius * Math.sin(radians(key.elevation)))
    .applyAxisAngle(upAxis, radians(key.turn))
}

function directional(color: string, power: number, offset: Readonly<Vector3>): DirectionalLight {
  const light = new DirectionalLight(color, power * exposure)
  light.position.copy(offset)
  return light
}

// The key comes first. It and the lamps behind the subject cast shadows.
function studioLamps(): readonly [DirectionalLight, ...(DirectionalLight | HemisphereLight)[]] {
  const rest = others.map(({color, power, x, y, z}) =>
    directional(color, power, new Vector3(x, y, z).applyAxisAngle(upAxis, radians(turn)))
  )
  const sky = new HemisphereLight(ambient.sky, ambient.ground, ambient.power * exposure)
  return [directional(key.color, key.power, keyOffset()), ...rest, sky]
}

function isMesh(node: unknown): node is Mesh {
  return node instanceof Mesh
}

// Other fitted hair keeps its own material, but these lamps turn its anisotropic highlight into white
// holes and grey patches, so it is drawn with that highlight off.
function calmHair(material: unknown): MeshPhysicalMaterial | undefined {
  if (!(material instanceof MeshPhysicalMaterial) || material.anisotropy <= none) {
    return undefined
  }
  const calm = material.clone()
  calm.anisotropy = none
  calm.specularIntensity = none
  return calm
}

// A darker copy of the lashes with little highlight, physical so that the highlight can be turned down.
function calmLashes(material: unknown): MeshPhysicalMaterial | undefined {
  if (!(material instanceof MeshStandardMaterial) || material.name !== lash.name) {
    return undefined
  }
  const calm = new MeshPhysicalMaterial()
  if (material instanceof MeshPhysicalMaterial) {
    calm.copy(material)
  } else {
    // Standard fields only: the physical copy reads fields that a standard material lacks.
    Reflect.apply(Reflect.get(MeshStandardMaterial.prototype, 'copy'), calm, [material])
  }
  calm.specularIntensity = lash.shine
  calm.color.multiplyScalar(lash.shade)
  return calm
}

// Gives hair and lashes their calmer copies. Hands `keep` what puts each original back as soon as it
// is changed, so that a failure part way can still be undone.
function calmStrands(scene: Readonly<Pick<Scene, 'traverse'>>, keep: (restore: () => void) => void): void {
  scene.traverse((node: unknown) => {
    if (!isMesh(node)) {
      return
    }
    const long = dressLongHair(node)
    if (long) {
      keep(long)
      return
    }
    const original = node.material
    const calm = calmLashes(original) ?? fittedHair(node) ?? calmHair(original)
    if (!calm) {
      return
    }
    node.material = calm
    keep(() => {
      node.material = original
      calm.dispose()
    })
  })
}

interface Applied {
  readonly restoreStrands: () => void
  readonly shading: ReturnType<typeof shade>
  readonly classic: readonly DirectionalLight[]
  readonly lamps: ReturnType<typeof studioLamps>
  readonly pipeline: RenderPipeline
  // Owns the 4x render target, which disposing the pipeline leaves allocated.
  readonly smoothed: PassNode
}

// The path tracer's side of the preview, which the look stands in for while it is on.
interface Classic {
  readonly present: (live: boolean, move: () => void) => void
  readonly renderSample: () => void
  readonly resize: (px: number) => void
}

class PortraitLook {
  readonly #renderer: WebGPURenderer
  readonly #scene: Scene
  readonly #camera: PerspectiveCamera
  readonly #fov: number
  readonly #classic: Classic
  #applied: Applied | undefined
  #restoreEyes: (() => void) | undefined
  #restoreSkin: (() => void) | undefined

  public constructor(renderer: unknown, scene: unknown, camera: unknown, classic: Readonly<Classic>) {
    if (!(renderer instanceof WebGPURenderer) || !isScene(scene) || !(camera instanceof PerspectiveCamera)) {
      throw new TypeError('Expected the preview renderer, scene and camera')
    }
    this.#renderer = renderer
    this.#scene = scene
    this.#camera = camera
    this.#fov = camera.fov
    this.#classic = classic
  }

  public get active(): boolean {
    return this.#applied !== undefined
  }

  public on(): void {
    if (this.#applied) {
      return
    }
    const classic = this.#scene.children.filter(
      (child: unknown): child is DirectionalLight => child instanceof DirectionalLight
    )
    const lamps = studioLamps()
    const smoothed = new PassNode(PassNode.COLOR, this.#scene, this.#camera, {samples})
    const pipeline = Object.assign(new RenderPipeline(this.#renderer), {outputNode: smoothed})
    const shading = shade({
      renderer: this.#renderer,
      scene: this.#scene,
      camera: this.#camera,
      beauty: smoothed,
      key: lamps[0],
      rear: lamps.filter((lamp: unknown) => lamp instanceof DirectionalLight && lamp.position.z < none)
    })
    const undo: (() => void)[] = []
    const restoreStrands = (): void => {
      for (let restore = undo.pop(); restore; restore = undo.pop()) {
        restore()
      }
    }
    this.#scene.remove(...classic)
    this.#scene.add(...lamps)
    this.#applied = {restoreStrands, shading, classic, lamps, pipeline, smoothed}
    // Last, as the eyes read the lamps from the scene. A failure from here on is undone by `off`.
    calmStrands(this.#scene, restore => {
      undo.push(restore)
    })
    // After calming, so the widened lashes keep their darker colour.
    undo.push(widenStrands(this.#scene))
    this.#restoreSkin = dressSkin(this.#scene)
    this.#restoreEyes = dressEyes(this.#scene)
  }

  public off(): void {
    const applied = this.#applied
    if (!applied) {
      return
    }
    this.#applied = undefined
    this.#scene.remove(...applied.lamps)
    this.#scene.add(...applied.classic)
    this.#restoreEyes?.()
    this.#restoreEyes = undefined
    // Before the shading is released, which frees what each mesh's own material holds.
    this.#restoreSkin?.()
    this.#restoreSkin = undefined
    applied.restoreStrands()
    applied.shading.release()
    for (const lamp of applied.lamps) {
      lamp.dispose()
    }
    applied.pipeline.dispose()
    applied.smoothed.dispose()
  }

  // Sets the lens, and stands the camera further back from the target for the same framing.
  public lens(target: Readonly<Vector3>): void {
    let fov = this.#fov
    if (this.active) {
      fov = lensDegrees
    }
    this.#camera.fov = fov
    this.#camera.updateProjectionMatrix()
    this.#camera.position
      .sub(target)
      .multiplyScalar(spread(this.#fov) / spread(fov))
      .add(target)
    const framed = this.#camera.position.distanceTo(target) * spread(fov)
    this.#applied?.shading.aim(keyOffset(), target, framed)
  }

  public draw(side: number): void {
    if (!this.#applied) {
      return
    }
    const renderer = this.#renderer
    const scene = this.#scene
    const {contextNode} = renderer
    const {matrixWorldAutoUpdate} = scene
    renderer.setSize(side, side)
    const rendererState = RendererUtils.saveRendererState(renderer)
    const sceneState = RendererUtils.saveSceneState(scene)
    try {
      this.#applied.pipeline.render()
    } finally {
      // Three's output, scene, shadow and occlusion passes put these back only when a draw succeeds.
      RendererUtils.restoreRendererState(renderer, rendererState)
      RendererUtils.restoreSceneState(scene, sceneState)
      renderer.contextNode = contextNode
      scene.matrixWorldAutoUpdate = matrixWorldAutoUpdate
    }
  }

  // At rest the picture is drawn at screen density, never below the chosen size.
  public show(px: number): void {
    const shown = Math.round(this.#renderer.domElement.clientWidth * globalThis.devicePixelRatio)
    this.draw(Math.min(largest, Math.max(px, shown)))
  }

  // The viewer's classic raster pass, skipped while the look draws the picture itself.
  public present(live: boolean, move: () => void): void {
    if (!this.active) {
      this.#classic.present(live, move)
    }
  }

  // Real time at rest: one raster frame per change. Returns whether the tracer still has to refine.
  public rest(dirty: boolean, px: number): boolean {
    if (!this.active) {
      return dirty
    }
    if (dirty) {
      this.show(px)
      element('#save').disabled = false
      element('output').textContent = 'Ready · portrait look'
    }
    return false
  }

  // What Save and Size drive. A save draws at the chosen size, then returns to screen density.
  public tracer(px: () => number): Pick<Classic, 'renderSample' | 'resize'> {
    return {
      renderSample: (): void => {
        if (!this.active) {
          this.#classic.renderSample()
          return
        }
        this.draw(px())
        globalThis.requestAnimationFrame(() => {
          this.show(px())
        })
      },
      resize: (side: number): void => {
        this.#classic.resize(side)
      }
    }
  }
}

interface Panel {
  // Runs the release when the preview closes.
  readonly resources: {readonly own: (release: () => void) => unknown}
  // Refreshes the controls that depend on the box.
  readonly refresh: () => void
  // The classic output is resized back to the chosen size.
  readonly tracer: Pick<Classic, 'resize'>
  readonly px: () => number
  readonly change: () => void
}

function bindPortrait(look: Readonly<Pick<PortraitLook, 'on' | 'off' | 'show'>>, panel: Panel): void {
  const box = element('#portrait')
  const note = element('#job')
  panel.resources.own(() => {
    look.off()
  })
  const apply = (): void => {
    if (box.checked) {
      look.on()
      panel.change()
      // The first frame builds the shaders, so it is drawn here, where a failure unticks the box.
      look.show(panel.px())
      panel.refresh()
      return
    }
    look.off()
    panel.tracer.resize(panel.px())
    panel.refresh()
    panel.change()
  }
  // Advanced RT and live reflections need the classic scene, so either one unticks the box before it starts.
  const yieldTo = (): void => {
    if (box.checked) {
      box.checked = false
      apply()
    }
  }
  element('#advancedRT').addEventListener('click', yieldTo, {capture: true})
  element('#live').addEventListener('change', yieldTo, {capture: true})
  box.addEventListener('change', () => {
    note.textContent = ''
    try {
      apply()
    } catch (error) {
      globalThis.console.warn(error)
      box.checked = false
      apply()
      note.textContent = 'Portrait look unavailable.'
    }
  })
}

export {bindPortrait, PortraitLook}
