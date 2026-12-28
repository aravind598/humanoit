import {Group, Mesh, PerspectiveCamera, Raycaster, Vector2} from 'three'
import {z} from 'zod'
import {isCallable, isFields} from './rigid-seat.ts'
import {pickedFace} from './garment-frame.ts'
import {CommandError} from '../automation/errors.js'
import type {bindDecoration} from './surface-review.ts'
import {attr, button, div, info, pressed} from '../app/ui.js'

type Editor = Parameters<typeof bindDecoration>[0]
type Session = Readonly<{signal: Readonly<AbortSignal>; abort: () => void}>
type Move = (by: readonly [number, number]) => void
type Point = Readonly<{clientX: number; clientY: number}>
type Input = Readonly<{
  type: string
  target: unknown
  preventDefault: () => void
  stopImmediatePropagation: () => void
}>
const panels = new WeakMap<object, AttachPanel>(),
  hint =
    'Click a face on a project garment, or move the marker with the arrow keys and press Enter. Escape cancels.',
  step = 0.01,
  arrows: Readonly<Partial<Record<string, readonly [number, number]>>> = {
    ArrowDown: [0, step],
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, -step]
  },
  // Hits this far behind the skin are on the far side of the body, as in the garment tools.
  skinSlack = 0.003,
  // A pointer that travels further than this, in CSS pixels, is an orbit or pan drag.
  dragSlack = 4,
  point = z.object({clientX: z.number(), clientY: z.number()}),
  // A primary-button press. Other buttons keep the camera controls.
  press = point.extend({button: z.literal(0)}),
  isEditor = (value: unknown): value is Editor => isFields(value) && isCallable(value.edit),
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
  bounds = z.object({left: z.number(), top: z.number(), width: z.number(), height: z.number()}),
  boundsOf = (canvas: unknown): z.infer<typeof bounds> | undefined =>
    bounds.safeParse(call(canvas, 'getBoundingClientRect')).data,
  // The face under the pointer on the closest worn layer; only project garments publish one. The
  // decoration being attached is not a target, because it often covers the face it goes on.
  faceAt = (editor: Editor, child: string, point: Point): Readonly<{face?: unknown}> | undefined => {
    const camera = isFields(editor.stage) ? editor.stage.camera : undefined,
      rect = boundsOf(canvasOf(editor)),
      figure = isFields(editor.stage) ? editor.stage.figure : undefined,
      skin: unknown = isFields(figure) ? figure.mesh : undefined,
      records = call(editor.clothing, 'instances')
    if (!(camera instanceof PerspectiveCamera) || !rect || !Array.isArray(records)) {
      return undefined
    }
    const ray = new Raycaster()
    ray.setFromCamera(
      new Vector2(
        (2 * (point.clientX - rect.left)) / rect.width - 1,
        1 - (2 * (point.clientY - rect.top)) / rect.height
      ),
      camera
    )
    const layers: readonly unknown[] = records,
      groups = layers.flatMap(layer => {
        const worn = isFields(layer) && isFields(layer.item) && layer.item.id !== child,
          group = worn && isFields(layer.instance) ? layer.instance.group : undefined
        return group instanceof Group ? [group] : []
      }),
      hit = ray.intersectObjects(groups, true).at(0),
      body = skin instanceof Mesh ? ray.intersectObject(skin, false).at(0) : undefined
    return hit && !(body && body.distance + skinSlack < hit.distance)
      ? {face: call(hit.object.parent?.userData, 'faceAt', hit.faceIndex)}
      : undefined
  }

// The keyboard path: a marker over the view that the arrow keys move.
function reticle(editor: Editor): Readonly<{at: [number, number]; move: Move; remove: () => void}> {
  const at: [number, number] = [0.5, 0.5],
    marker = globalThis.document.createElement('span'),
    layer = globalThis.document.createElement('div'),
    move: Move = ([x, y]) => {
      at[0] = Math.max(0, Math.min(1, at[0] + x))
      at[1] = Math.max(0, Math.min(1, at[1] + y))
      marker.style.left = `${String(at[0] * 100)}%`
      marker.style.top = `${String(at[1] * 100)}%`
    }
  marker.className = 'cloth-pin selected'
  layer.className = 'cloth-pins'
  layer.setAttribute('aria-hidden', 'true')
  layer.append(marker)
  call(isFields(editor.dom) ? editor.dom.host : undefined, 'append', layer)
  move([0, 0])
  return {
    at,
    move,
    remove: (): void => {
      layer.remove()
    }
  }
}

// Attach and Detach, through the same connector as the assistant tool. While armed, a viewport click
// or Enter under the keyboard marker picks a face. Cancel also revokes a binding still being hashed.
class AttachPanel {
  readonly #editor: Editor
  // The decoration waiting for its face, if Attach is armed.
  public child: string | undefined
  // Settles when the last click has attached or been refused.
  public settled = Promise.resolve()
  // Set by Detach, so the rebuilt panel takes focus back.
  public refocus: string | undefined
  // Ends the listeners and revokes the grant: cancel, or the end of one binding.
  #session = new globalThis.AbortController()
  #from: z.infer<typeof press> | undefined
  #marker: ReturnType<typeof reticle> | undefined

  public constructor(editor: Editor) {
    this.#editor = editor
  }

  public cancel(): void {
    this.#session.abort()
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
      this.refocus = child
      const guard = (): void => {
        grant.throwIfAborted()
      }
      unbindDecoration(this.#editor, {child, expected: 'panel', version: () => 'panel', grant, guard})
      call(this.#editor, 'notify', 'Decoration detached.')
    } catch (error) {
      call(this.#editor, 'error', error)
    }
  }

  #disarm(): void {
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
    this.#session = new globalThis.AbortController()
    this.child = child
    this.#marker = reticle(this.#editor)
    const options = {capture: true, signal: this.#session.signal}
    // The parent's capture listener runs before the garment tools on the canvas.
    for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
      parent.addEventListener(type, this.#pointer, options)
    }
    globalThis.addEventListener('keydown', this.#key, options)
    call(this.#editor, 'panel', true)
    Reflect.set(canvas, 'tabIndex', 0)
    call(canvas, 'focus')
  }

  // The connector and the version token load on first use, like the assistant's outfit tools.
  async #bind(child: string, picked: unknown, session: Session): Promise<void> {
    const grant = session.signal,
      // Throws once cancelled, or once the person has moved on while the sources were hashed.
      guard = (): void => {
        grant.throwIfAborted()
        if (this.#editor.tab !== 'Clothing' || this.#editor.comparing === true) {
          throw new CommandError('Finish the active edit first.')
        }
      }
    try {
      const [{versionOf}, {bindDecoration}] = await Promise.all([
          import('../automation/outfit.js'),
          import('./surface-review.ts')
        ]),
        version = (): string => String(versionOf(this.#editor))
      guard()
      const command = {child, expected: version(), version, grant, guard, face: pickedFace.parse(picked)}
      await bindDecoration(this.#editor, command)
      call(this.#editor, 'notify', 'Decoration attached.')
    } catch (error) {
      if (!grant.aborted) {
        call(this.#editor, 'error', error)
      }
    }
    session.abort()
  }

  // Whether the point was on a worn layer. Empty space keeps orbit and pan.
  #choose(point: Point | undefined): boolean {
    const {child} = this,
      hit = child === undefined || !point ? undefined : faceAt(this.#editor, child, point)
    if (child === undefined || !hit) {
      return false
    }
    if (hit.face === undefined) {
      call(this.#editor, 'notify', hint)
    } else {
      this.#disarm()
      this.settled = this.#bind(child, hit.face, this.#session)
    }
    return true
  }

  // Pick on release, so a drag from a garment still orbits and pans.
  readonly #pointer = (event: Input): void => {
    const to = point.safeParse(event).data,
      from = this.#from
    if (event.type === 'pointerdown') {
      this.#from = press.safeParse(event).data
    } else if (from && to && Math.hypot(to.clientX - from.clientX, to.clientY - from.clientY) > dragSlack) {
      this.#from = undefined
    } else if (from && event.type === 'pointerup') {
      this.#from = undefined
      this.#choose(to)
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

// The garment tools stand aside while a face is picked, so a drag moves the camera.
const picking = (editor: unknown): boolean => isFields(editor) && panels.get(editor)?.child !== undefined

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
  if (panel.refocus === id) {
    // After the panel is in the document.
    globalThis.queueMicrotask(() => {
      panel.refocus = undefined
      call(toggle, 'focus')
    })
  }
  if (isFields(toggle)) {
    Reflect.set(toggle, 'disabled', item.visible === false)
  }
  return div('stack', toggle, armed && attr(info(hint), {role: 'status'}))
}

export {picking, surfaceAttach, surfaceControls}
