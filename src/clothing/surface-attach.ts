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
  key?: unknown
  repeat?: unknown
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
  // A plain primary press. Other buttons and modified drags belong to the camera.
  off = z.literal(false).optional(),
  press = point.extend({button: z.literal(0), altKey: off, ctrlKey: off, metaKey: off, shiftKey: off}),
  isEditor = (value: unknown): value is Editor => isFields(value) && isCallable(value.edit),
  call = (target: unknown, name: string, ...args: readonly unknown[]): unknown => {
    const method: unknown = isFields(target) ? target[name] : undefined
    return isCallable(method) ? Reflect.apply(method, target, args) : undefined
  },
  // A held Enter must not pick, or press the button that takes focus.
  heldEnter = (event: Input): boolean => {
    const held = event.key === 'Enter' && event.repeat === true
    if (held) {
      event.preventDefault()
    }
    return held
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
  // Only project garments publish a face. The decoration often covers it, so is not a target.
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
  return {at, move, remove: layer.remove.bind(layer)}
}

// Attach and Detach, through the same connector as the assistant tool. While armed, a viewport click
// or Enter under the keyboard marker picks a face. Cancel also revokes a binding still being hashed.
class AttachPanel {
  readonly #editor: Editor
  // The decoration waiting for its face, if Attach is armed.
  public child: string | undefined
  // Settles when the last click has attached or been refused.
  public settled = Promise.resolve()
  // Set when the button with focus is replaced, so the rebuilt panel takes focus back.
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
      this.#dismiss()
    } else {
      this.#arm(child)
    }
  }

  public async detach(child: string): Promise<void> {
    this.cancel()
    try {
      const {unbindDecoration} = await import('./surface-review.ts')
      // No outfit version: reading it packs the link, and a broken one could never be detached.
      const grant = new globalThis.AbortController().signal
      this.refocus = child
      const guard = grant.throwIfAborted.bind(grant)
      unbindDecoration(this.#editor, {child, expected: 'panel', version: () => 'panel', grant, guard})
      call(this.#editor, 'notify', 'Decoration detached.')
    } catch (error) {
      this.refocus = undefined
      call(this.#editor, 'error', error)
    }
  }

  #dismiss(): void {
    this.refocus = this.child
    this.cancel()
  }

  #disarm(): void {
    if (this.#marker) {
      call(canvasOf(this.#editor), 'removeAttribute', 'tabindex')
    }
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
    call(canvas, 'setAttribute', 'tabindex', '0')
    call(canvas, 'focus')
  }

  async #bind(child: string, picked: unknown, session: Session): Promise<void> {
    const grant = session.signal,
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
      this.refocus = child
      call(this.#editor, 'panel', true)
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
      this.refocus = child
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
    const name = typeof event.key === 'string' ? event.key : '',
      arrow = arrows[name],
      canvas = canvasOf(this.#editor),
      marker = this.#marker
    if (name === 'Escape') {
      this.#dismiss()
    } else if (event.target !== canvas || !marker || (!arrow && name !== 'Enter')) {
      return
    } else if (arrow) {
      const speed = 'shiftKey' in event && event.shiftKey === true ? 5 : 1
      marker.move([arrow[0] * speed, arrow[1] * speed])
    } else if (!heldEnter(event)) {
      const rect = boundsOf(canvas),
        [x, y] = marker.at
      this.#choose(rect && {clientX: rect.left + x * rect.width, clientY: rect.top + y * rect.height})
    }
    event.preventDefault()
    event.stopImmediatePropagation()
  }
}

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
  const {id} = item,
    armed = panel.child === id,
    linked = item.surfaceAttachment !== undefined,
    attachLabel = armed ? 'Cancel attach' : 'Attach to surface',
    control: unknown = button(
      linked ? 'Detach from surface' : attachLabel,
      async () => {
        if (linked) {
          await panel.detach(id)
        } else {
          panel.toggle(id)
        }
      },
      armed || linked ? 'X' : 'Pin',
      'secondary small'
    )
  call(control, 'addEventListener', 'keydown', heldEnter)
  if (panel.refocus === id) {
    globalThis.queueMicrotask(() => {
      panel.refocus = undefined
      call(control, 'focus')
    })
  }
  if (linked || !isFields(control)) {
    return control
  }
  pressed(control, armed)
  Reflect.set(control, 'disabled', item.visible === false)
  return div('stack', control, armed && attr(info(hint), {role: 'status'}))
}

export {picking, surfaceAttach, surfaceControls}
