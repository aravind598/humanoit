import {Group, Mesh, PerspectiveCamera, Raycaster, Vector2} from 'three'
import {z} from 'zod'
import {isCallable, isFields} from './rigid-seat.ts'
import type {bindDecoration} from './surface-review.ts'
import {attr, button, div, info, pressed} from '../app/ui.js'

type Editor = Parameters<typeof bindDecoration>[0]
type Point = Readonly<{clientX: number; clientY: number}>
type Input = Readonly<{target: unknown; preventDefault: () => void; stopImmediatePropagation: () => void}>
const panels = new WeakMap<object, AttachPanel>(),
  step = 0.01,
  arrows: Readonly<Partial<Record<string, readonly [number, number]>>> = {
    ArrowDown: [0, step],
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, -step]
  },
  // Hits this far behind the skin are on the far side of the body, as in the garment tools.
  skinSlack = 0.003,
  bounds = z.object({left: z.number(), top: z.number(), width: z.number(), height: z.number()}),
  face = z.object({
    owner: z.string(),
    region: z.string(),
    part: z.number(),
    triangle: z.number(),
    sites: z.array(z.number()).readonly()
  }),
  // A primary-button press. Other buttons keep the camera controls.
  press = z.object({button: z.literal(0), clientX: z.number(), clientY: z.number()}),
  isEditor = (value: unknown): value is Editor =>
    isFields(value) && isCallable(value.edit) && isCallable(value.notify) && isCallable(value.error),
  call = (target: unknown, name: string, ...args: readonly unknown[]): unknown => {
    const method: unknown = isFields(target) ? target[name] : undefined
    return isCallable(method) ? Reflect.apply(method, target, args) : undefined
  },
  canvasOf = (editor: Editor): EventTarget | undefined => {
    const {stage} = editor,
      renderer = isFields(stage) ? stage.renderer : undefined,
      canvas = isFields(renderer) ? renderer.domElement : undefined
    return canvas instanceof globalThis.EventTarget ? canvas : undefined
  },
  boundsOf = (canvas: unknown): z.infer<typeof bounds> | undefined =>
    bounds.safeParse(call(canvas, 'getBoundingClientRect')).data,
  rayAt = (editor: Editor, {clientX, clientY}: Point): Raycaster | undefined => {
    const camera = isFields(editor.stage) ? editor.stage.camera : undefined,
      rect = boundsOf(canvasOf(editor))
    if (!(camera instanceof PerspectiveCamera) || !rect) {
      return undefined
    }
    const ray = new Raycaster()
    ray.setFromCamera(
      new Vector2((2 * (clientX - rect.left)) / rect.width - 1, 1 - (2 * (clientY - rect.top)) / rect.height),
      camera
    )
    return ray
  },
  // The face under the pointer on the closest worn layer. The decoration being attached is
  // not a target, because it often covers the face it goes on.
  faceAt = (editor: Editor, child: string, point: Point): Readonly<{face?: unknown}> | undefined => {
    const ray = rayAt(editor, point),
      figure = isFields(editor.stage) ? editor.stage.figure : undefined,
      skin: unknown = isFields(figure) ? figure.mesh : undefined,
      records = call(editor.clothing, 'instances')
    if (!ray || !Array.isArray(records)) {
      return undefined
    }
    const layers: readonly unknown[] = records
    let closest: Readonly<{distance: number; face?: unknown}> | undefined = undefined
    for (const layer of layers) {
      if (isFields(layer) && isFields(layer.item) && isFields(layer.instance) && layer.item.id !== child) {
        const {group} = layer.instance,
          hit = group instanceof Group ? ray.intersectObject(group, true).at(0) : undefined,
          solved: unknown = group instanceof Group ? group.userData : undefined
        if (hit && (!closest || hit.distance < closest.distance)) {
          closest = {
            distance: hit.distance,
            face: layer.item.type === 'projectGarment' ? call(solved, 'faceAt', hit.faceIndex) : undefined
          }
        }
      }
    }
    const body = skin instanceof Mesh ? ray.intersectObject(skin, false).at(0) : undefined
    return closest && !(body && body.distance + skinSlack < closest.distance) ? closest : undefined
  }

// The keyboard path: a marker over the view that the arrow keys move.
class Reticle {
  public readonly at: [number, number] = [0.5, 0.5]
  readonly #marker = globalThis.document.createElement('span')
  readonly #layer = globalThis.document.createElement('div')

  public constructor(host: unknown) {
    this.#marker.className = 'cloth-pin selected'
    this.#layer.className = 'cloth-pins'
    this.#layer.setAttribute('aria-hidden', 'true')
    this.#layer.append(this.#marker)
    call(host, 'append', this.#layer)
    this.move([0, 0])
  }

  public move([x, y]: readonly [number, number]): void {
    this.at[0] = Math.max(0, Math.min(1, this.at[0] + x))
    this.at[1] = Math.max(0, Math.min(1, this.at[1] + y))
    this.#marker.style.left = `${String(this.at[0] * 100)}%`
    this.#marker.style.top = `${String(this.at[1] * 100)}%`
  }

  public remove(): void {
    this.#layer.remove()
  }
}

/**
 * Attach and Detach for the Clothing panel, through the same connector as the assistant tool.
 * While armed, a viewport click or Enter under the keyboard marker picks a garment face, and
 * Escape cancels. Cancel also revokes a binding whose source check is still running.
 */
class AttachPanel {
  readonly #editor: Editor
  // The decoration waiting for its face, if Attach is armed.
  public child: string | undefined
  // Settles when the last click has attached or been refused.
  public settled = Promise.resolve()
  #grant = new globalThis.AbortController()
  #picking = new globalThis.AbortController()
  #marker: Reticle | undefined

  public constructor(editor: Editor) {
    this.#editor = editor
  }

  public cancel(): void {
    this.#grant.abort()
    this.#disarm()
  }

  public toggle(child: string): void {
    if (this.child === child) {
      this.cancel()
    } else {
      this.#arm(child)
    }
  }

  public async detach(child: string): Promise<void> {
    this.cancel()
    try {
      const {unbindDecoration} = await import('./surface-review.ts')
      // A click leaves no window for the outfit to go stale, and reading its version would
      // pack the link, so a broken garment could never be detached.
      const grant = new globalThis.AbortController().signal
      unbindDecoration(this.#editor, {child, expected: 'panel', version: () => 'panel', grant})
      call(this.#editor, 'notify', 'Decoration detached.')
    } catch (error) {
      call(this.#editor, 'error', error)
    }
  }

  #disarm(): void {
    this.#picking.abort()
    this.#marker?.remove()
    this.#marker = undefined
    if (this.child !== undefined) {
      this.child = undefined
      call(this.#editor, 'panel', true)
    }
  }

  #arm(child: string): void {
    this.cancel()
    const canvas = canvasOf(this.#editor),
      parent: unknown = canvas && 'parentElement' in canvas ? canvas.parentElement : undefined
    if (!canvas || !(parent instanceof globalThis.EventTarget)) {
      return
    }
    this.#grant = new globalThis.AbortController()
    this.#picking = new globalThis.AbortController()
    this.child = child
    this.#marker = new Reticle(isFields(this.#editor.dom) ? this.#editor.dom.host : undefined)
    const options = {capture: true, signal: this.#picking.signal}
    // The parent's capture listener runs before the garment tools on the canvas.
    parent.addEventListener('pointerdown', this.#click, options)
    globalThis.addEventListener('keydown', this.#key, options)
    call(this.#editor, 'panel', true)
    Reflect.set(canvas, 'tabIndex', 0)
    call(canvas, 'focus')
  }

  // The connector and the version token load on first use, like the assistant's outfit tools.
  async #bind(child: string, picked: unknown, grant: Readonly<AbortSignal>): Promise<void> {
    try {
      const [{versionOf}, {bindDecoration}] = await Promise.all([
          import('../automation/outfit.js'),
          import('./surface-review.ts')
        ]),
        version = (): string => String(versionOf(this.#editor))
      if (!grant.aborted) {
        const command = {child, expected: version(), version, grant, face: face.parse(picked)}
        await bindDecoration(this.#editor, command)
        call(this.#editor, 'notify', 'Decoration attached.')
      }
    } catch (error) {
      if (!grant.aborted) {
        call(this.#editor, 'error', error)
      }
    }
  }

  // Whether the point was on a worn layer. Empty space keeps orbit and pan.
  #choose(point: Point | undefined): boolean {
    const {child} = this,
      hit = child === undefined || !point ? undefined : faceAt(this.#editor, child, point)
    if (child === undefined || !hit) {
      return false
    }
    if (hit.face === undefined) {
      call(this.#editor, 'notify', 'Click a face on a project garment.')
    } else {
      this.#disarm()
      this.settled = this.#bind(child, hit.face, this.#grant.signal)
    }
    return true
  }

  readonly #click = (event: Input): void => {
    if (this.#choose(press.safeParse(event).data)) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }

  readonly #key = (event: Input): void => {
    const name = 'key' in event && typeof event.key === 'string' ? event.key : '',
      arrow = arrows[name],
      canvas = canvasOf(this.#editor),
      marker = this.#marker
    if (name === 'Escape') {
      this.cancel()
    } else if (event.target !== canvas || !marker || (!arrow && name !== 'Enter')) {
      return
    } else if (arrow) {
      const speed = 'shiftKey' in event && event.shiftKey === true ? 5 : 1
      marker.move([arrow[0] * speed, arrow[1] * speed])
    } else {
      const rect = boundsOf(canvas),
        [x, y] = marker.at
      this.#choose(rect && {clientX: rect.left + x * rect.width, clientY: rect.top + y * rect.height})
    }
    event.preventDefault()
    event.stopImmediatePropagation()
  }
}

// The panel actions of one editor, for `surfaceControls` to render.
function surfaceAttach(editor: unknown): AttachPanel | undefined {
  if (!isEditor(editor)) {
    return undefined
  }
  const panel = new AttachPanel(editor)
  panels.set(editor, panel)
  return panel
}

// Detach stays available when the link or its garment is broken.
function surfaceControls(editor: unknown, item: unknown): unknown {
  const panel = isFields(editor) ? panels.get(editor) : undefined
  if (!panel || !isFields(item) || item.type !== 'projectProp' || typeof item.id !== 'string') {
    return false
  }
  const {id} = item
  if (item.surfaceAttachment !== undefined) {
    return button(
      'Detach from surface',
      async () => {
        await panel.detach(id)
      },
      'X',
      'secondary small'
    )
  }
  const armed = panel.child === id,
    toggle: unknown = button(
      armed ? 'Cancel attach' : 'Attach to surface',
      () => {
        panel.toggle(id)
      },
      armed ? 'X' : 'Pin',
      'secondary small'
    )
  pressed(toggle, armed)
  if (isFields(toggle)) {
    Reflect.set(toggle, 'disabled', item.visible === false)
  }
  const hint: unknown = armed
    ? attr(
        info(
          'Click a face on a project garment, or move the marker with the arrow keys and press Enter. Escape cancels.'
        ),
        {role: 'status'}
      )
    : false
  return div('stack', toggle, hint)
}

export {surfaceAttach, surfaceControls}
