import {
  Box3,
  Box3Helper,
  BufferAttribute,
  BufferGeometry,
  DirectionalLight,
  DoubleSide,
  HemisphereLight,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer
} from 'three'
import {explodeOffsets, fitDistance, frameAll} from './part-layout.ts'
import {budget} from './part-budget.ts'
import {OrbitControls} from 'three/addons/controls/OrbitControls.js'
import {glbScene} from '../../src/conform/geometry.js'
import {referencedVertices} from '../../src/conform/vertex-use.js'
import {z} from 'zod'

type Pointer = Readonly<{clientX: number; clientY: number}>
type Keys = Readonly<{ctrlKey: boolean; key: string; metaKey: boolean}>
interface Part {
  readonly box: Box3
  readonly mesh: Mesh<BufferGeometry, MeshLambertMaterial>
  readonly partId: string
}

// The page policy forbids eval, which zod otherwise probes for.
z.config({jitless: true})

const clickSlop = 5,
  colors = {face: 0x00_c8_b4, picked: 0xff_b0_30, rest: 0x8c_9a_ab},
  digits = 4,
  duration = 450,
  // Rounding must not put the farthest vertex on a clip plane.
  slack = 1.01,
  step = 1.2,
  triangle = 3,
  triangles = 4,
  address = z
    .string()
    .regex(/^node:\d+\/primitive:\d+$/u)
    .transform(id => id.split(/\D+/u).slice(1).map(Number))
    .pipe(z.tuple([z.number(), z.number()])),
  corner = z
    .looseObject({
      attributes: z.looseObject({POSITION: z.int()}).readonly(),
      indices: z.int().optional(),
      mode: z.int().optional()
    })
    .readonly(),
  document = z.object({
    meshes: z.array(z.object({primitives: z.array(corner).readonly()}).readonly()).readonly(),
    nodes: z.array(z.looseObject({mesh: z.int().optional()}).readonly()).readonly()
  }),
  row = z.object({
    id: z.string(),
    name: z.string().nullish(),
    parent: z.string().nullish(),
    partId: z.string().nullish()
  }),
  reply = z.object({
    error: z.string().optional(),
    fingerprint: z.string().default(''),
    rows: z.array(row).default([])
  }),
  // A reply with neither a reason nor all three counts is no success.
  checked = z.union([
    z.object({error: z.string()}),
    z.object({
      rest: z.number(),
      selected: z.number(),
      sharedVertices: z.number(),
      faces: z.array(z.int().nonnegative()).optional()
    })
  ]),
  need = <Item extends Element>(selector: string, kind: abstract new () => Item): Item => {
    const found = globalThis.document.querySelector(selector)
    if (!(found instanceof kind)) {
      throw new TypeError(`Missing ${selector}`)
    }
    return found
  },
  // World-space base shape in metres, in source vertex and face order.
  surface = (
    scene: Readonly<Pick<ReturnType<typeof glbScene>, 'pose' | 'values'>>,
    {meshes, nodes}: Readonly<z.infer<typeof document>>,
    id: string
  ): BufferGeometry => {
    const [node, slot] = address.parse(id),
      geometry = new BufferGeometry(),
      primitive = meshes.at(nodes.at(node)?.mesh ?? meshes.length)?.primitives.at(slot)
    if (!primitive || (primitive.mode ?? triangles) !== triangles) {
      throw new Error(`${id} is not an ordinary triangle part.`)
    }
    const positions = scene.values(primitive.attributes.POSITION, 3)
    scene.pose(node, primitive, positions)
    // One NaN bound would poison the camera until the page is reloaded.
    if (!positions.every(value => Number.isFinite(value))) {
      throw new Error(`${id} has invalid coordinates.`)
    }
    geometry.setAttribute('position', new BufferAttribute(positions, 3))
    if (typeof primitive.indices === 'number') {
      const index = scene.values(primitive.indices, 1, 'index'),
        {ids, valid} = referencedVertices(index, positions.length / 3)
      if (!valid || ids === null || ids.length === 0) {
        throw new Error(`${id} has invalid triangle indices.`)
      }
      geometry.setIndex(new BufferAttribute(index, 1))
      /*
       * An indexed primitive can share position storage with another part.
       * Bound only drawn vertices, without remapping the source face indices.
       */
      const box = new Box3(),
        point = new Vector3()
      for (const vertex of ids) {
        box.expandByPoint(point.fromArray(positions, vertex * 3))
      }
      geometry.boundingBox = box
    } else {
      geometry.computeBoundingBox()
    }
    return geometry
  }

/** Read bounded UTF-8 without normalizing away bytes that the packet validator would reject. */
async function readProposal(
  proposal: Readonly<Pick<Blob, 'size' | 'arrayBuffer'>>,
  signal: Readonly<AbortSignal>
): Promise<Readonly<{mask: string; original: ArrayBuffer}> | null> {
  if (proposal.size > budget.maskBytes) {
    throw new Error('Use a mask up to 2 MB. The file was not read.')
  }
  const original = await proposal.arrayBuffer()
  if (signal.aborted) {
    return null
  }
  if (original.byteLength > budget.maskBytes) {
    throw new Error('Use a mask up to 2 MB.')
  }
  const mask = new globalThis.TextDecoder('utf8', {fatal: true, ignoreBOM: true}).decode(original)
  return {mask, original}
}
/** One page holds at most one open source. It never writes a file or changes the source bytes. */
class PartReview {
  readonly #canvas = need('canvas', globalThis.HTMLCanvasElement)
  readonly #file = need('input', globalThis.HTMLInputElement)
  readonly #list = need('select', globalThis.HTMLSelectElement)
  readonly #status = need('output', globalThis.HTMLOutputElement)
  readonly #actions = need('fieldset', globalThis.HTMLFieldSetElement)
  readonly #pickFaces = need('#pick', globalThis.HTMLInputElement)
  readonly #faces = need('textarea', globalThis.HTMLTextAreaElement)
  readonly #proposal = need('#proposal', globalThis.HTMLInputElement)
  readonly #mask = need('#mask', globalThis.HTMLOutputElement)
  readonly #save = need('a', globalThis.HTMLAnchorElement)
  readonly #painted = new Mesh(
    new BufferGeometry(),
    // Drawn just in front of the same triangles of the part.
    new MeshLambertMaterial({
      color: colors.face,
      flatShading: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      side: DoubleSide
    })
  )
  readonly #renderer = new WebGLRenderer({antialias: true, canvas: this.#canvas})
  readonly #camera = new PerspectiveCamera(38)
  readonly #controls = new OrbitControls(this.#camera, this.#canvas)
  readonly #scene = new Scene()
  readonly #outline = new Box3Helper(new Box3(), colors.picked)
  readonly #pressed = new Vector2()
  readonly #parts = new Map<string, Part>()
  readonly #boxes: Box3[] = []
  #opening = new globalThis.AbortController()
  #checking = new globalThis.AbortController()
  #radius = 1
  #spread = 0
  #frame = 0

  public constructor() {
    const lamp = new DirectionalLight()
    lamp.position.set(1, 2, 3)
    this.#outline.visible = false
    // Drawn last, or later parts paint over an outline that ignores depth.
    this.#outline.renderOrder = 1
    Object.assign(this.#outline.material, {depthTest: false})
    this.#scene.add(new HemisphereLight(), lamp, this.#outline)
    this.#camera.position.setZ(1)
    // Orbiting always turns around the framed centre, so the clip planes in #draw stay exact.
    this.#controls.enablePan = false
    this.#controls.listenToKeyEvents(this.#canvas)
    this.#proposal.addEventListener('change', () => {
      const file = this.#proposal.files?.item(0)
      this.#proposal.value = ''
      if (file) {
        this.#check(file)
      }
    })
  }

  public start(): void {
    this.#controls.addEventListener('change', () => {
      this.#draw()
    })
    new globalThis.ResizeObserver(() => {
      this.#fit()
    }).observe(this.#canvas)
    this.#file.addEventListener('change', () => {
      const file = this.#file.files?.item(0)
      if (file) {
        this.#open(file)
      } else {
        this.#close('Closed.')
      }
    })
    this.#list.addEventListener('change', () => {
      this.#select(this.#list.value)
    })
    need('#explode', globalThis.HTMLButtonElement).addEventListener('click', () => {
      this.#move(1)
    })
    need('#reset', globalThis.HTMLButtonElement).addEventListener('click', () => {
      this.#move(0)
    })
    // OrbitControls has no public keyboard zoom in this release.
    this.#canvas.addEventListener('keydown', ({ctrlKey, key, metaKey}: Keys) => {
      // With Ctrl or Command these keys zoom the browser.
      if (!ctrlKey && !metaKey && (key === '+' || key === '=' || key === '-')) {
        const {target} = this.#controls
        this.#camera.position
          .sub(target)
          .multiplyScalar(key === '-' ? step : 1 / step)
          .add(target)
        this.#controls.update()
        // OrbitControls reports no change below a millimetre.
        this.#draw()
      }
    })
    need('#close', globalThis.HTMLButtonElement).addEventListener('click', () => {
      this.#file.value = ''
      this.#close('Closed.')
    })
    this.#faces.addEventListener('input', () => {
      this.#paint()
    })
    need('#clear', globalThis.HTMLButtonElement).addEventListener('click', () => {
      this.#faces.value = ''
      this.#paint()
    })
    need('#check', globalThis.HTMLButtonElement).addEventListener('click', () => {
      this.#check()
    })
    this.#canvas.addEventListener('pointerdown', ({clientX, clientY}: Pointer) => {
      this.#pressed.set(clientX, clientY)
    })
    this.#canvas.addEventListener('click', (event: Pointer) => {
      if (this.#pressed.distanceTo(new Vector2(event.clientX, event.clientY)) <= clickSlop) {
        this.#pick(event)
      }
    })
  }

  #close(message: string): void {
    this.#opening.abort()
    globalThis.cancelAnimationFrame(this.#frame)
    for (const {mesh} of this.#parts.values()) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      mesh.material.dispose()
    }
    this.#parts.clear()
    this.#boxes.length = 0
    this.#spread = 0
    this.#list.replaceChildren()
    this.#actions.disabled = true
    this.#select('')
    this.#status.value = message
  }

  // A newer file or Close aborts this one, so a late reply can never replace the current source.
  #open(file: Readonly<Pick<Blob, 'arrayBuffer'>>): void {
    this.#close('Reading…')
    this.#opening = new globalThis.AbortController()
    const {signal} = this.#opening
    this.#load(file, signal).catch((error: unknown) => {
      if (!signal.aborted) {
        this.#file.value = ''
        // Schema errors are long JSON lists, so only plain messages reach the page.
        this.#close(
          error instanceof Error && !(error instanceof z.ZodError) ? error.message : 'Unsupported GLB.'
        )
      }
    })
  }

  async #load(file: Readonly<Pick<Blob, 'arrayBuffer'>>, signal: Readonly<AbortSignal>): Promise<void> {
    const body = new Uint8Array(await file.arrayBuffer()),
      response = await globalThis.fetch('/inventory', {
        body,
        headers: {'Content-Type': 'model/gltf-binary'},
        method: 'POST',
        signal
      }),
      {error, fingerprint, rows} = reply.parse(await response.json())
    if (signal.aborted) {
      return
    }
    if (typeof error === 'string') {
      throw new TypeError(error)
    }
    const names = new Map(rows.map(({id, name}) => [id, name ?? id])),
      scene = glbScene(body),
      source = document.parse(scene.raw)
    for (const {id, parent, partId} of rows) {
      if (address.safeParse(id).success) {
        const geometry = surface(scene, source, id),
          material = new MeshLambertMaterial({flatShading: true, side: DoubleSide}),
          mesh = new Mesh(geometry, material)
        this.#scene.add(mesh)
        this.#boxes.push(geometry.boundingBox ?? new Box3())
        this.#parts.set(id, {box: this.#boxes.at(-1) ?? new Box3(), mesh, partId: partId ?? ''})
        this.#list.add(new globalThis.Option(`${names.get(parent ?? '') ?? ''} · ${id}`, id))
      }
    }
    this.#actions.disabled = false
    this.#arrange(0)
    this.#status.value = `${String(this.#parts.size)} parts. Source ${fingerprint}.`
  }

  // Previews only move meshes. Geometry, IDs and source bytes stay as loaded.
  #arrange(spread: number): void {
    const offsets = explodeOffsets(this.#boxes, spread).values()
    this.#spread = spread
    for (const [id, {box, mesh}] of this.#parts) {
      mesh.position.copy(offsets.next().value ?? mesh.position)
      // Only the outline follows. The status text stays, so the live region is quiet during a move.
      if (id === this.#list.value) {
        this.#outline.box.copy(box).translate(mesh.position)
      }
    }
    this.#fit()
  }

  // A new command continues from the current spread, also in the middle of a move.
  #move(target: number): void {
    const from = this.#spread,
      start = globalThis.performance.now(),
      tick = (): void => {
        const done = Math.min(1, (globalThis.performance.now() - start) / duration)
        this.#arrange(done < 1 ? from + (target - from) * done : target)
        if (done < 1) {
          this.#frame = globalThis.requestAnimationFrame(tick)
        }
      }
    globalThis.cancelAnimationFrame(this.#frame)
    if (globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.#arrange(target)
    } else {
      tick()
    }
  }

  #select(id: string): void {
    this.#list.value = id
    this.#outline.visible = false
    for (const [key, {box, mesh, partId}] of this.#parts) {
      mesh.material.color.set(key === id ? colors.picked : colors.rest)
      if (key === id) {
        this.#outline.box.copy(box).translate(mesh.position)
        this.#outline.visible = true
        this.#status.value = [
          id,
          partId || 'No part ID. This source cannot be converted.',
          `Assembled bounds in metres: ${[...box.min, ...box.max].map(value => value.toFixed(digits)).join(', ')}`
        ].join('\n')
      }
    }
    this.#faces.value = ''
    this.#paint()
  }

  // Validate the spelling before converting: Number can round a fraction to a different face.
  #numbers(): number[] | string {
    const tokens = this.#faces.value.split(/[\s,]+/u).filter(Boolean)
    if (tokens.some(token => !/^(?:0|[1-9]\d*)$/u.test(token))) {
      return 'Write each face as a plain whole number.'
    }
    const geometry = this.#parts.get(this.#list.value)?.mesh.geometry,
      count = geometry ? (geometry.index?.count ?? geometry.getAttribute('position').count) / triangle : 0,
      faces = tokens.map(Number)
    if (
      new Set(faces).size !== faces.length ||
      faces.some(face => !Number.isSafeInteger(face) || face >= count)
    ) {
      return 'A mask face is repeated, out of range or not a whole number.'
    }
    return faces
  }

  // Every change of file, part or faces comes here, so no older check or saved mask outlives it.
  #paint(): void {
    this.#checking.abort()
    globalThis.URL.revokeObjectURL(this.#save.href)
    this.#save.hidden = true
    this.#mask.value = ''
    this.#painted.removeFromParent()
    this.#painted.geometry.dispose()
    const mesh = this.#parts.get(this.#list.value)?.mesh
    if (mesh) {
      const faces = this.#numbers()
      if (typeof faces === 'string') {
        this.#mask.value = faces
        this.#draw()
        return
      }
      const {index} = mesh.geometry,
        count = (index?.count ?? mesh.geometry.getAttribute('position').count) / triangle,
        // Copied points, so the part itself never changes.
        points = faces.flatMap(face =>
          [0, 1, 2].map(lane => {
            const slot = face * triangle + lane
            return mesh.getVertexPosition(index?.getX(slot) ?? slot, new Vector3())
          })
        )
      this.#painted.geometry = new BufferGeometry().setFromPoints(points)
      mesh.add(this.#painted)
      this.#mask.value = `${String(faces.length)} of ${String(count)} faces picked.`
    }
    this.#draw()
  }

  #check(proposal?: Readonly<Pick<Blob, 'size' | 'arrayBuffer'>>): void {
    if (proposal === undefined) {
      this.#paint()
    } else {
      this.#checking.abort()
    }
    this.#checking = new globalThis.AbortController()
    const {signal} = this.#checking
    this.#mask.value = 'Checking…'
    this.#review(signal, proposal).catch((error: unknown) => {
      if (!signal.aborted) {
        // The browser refuses to send a file that changed on disk, with a TypeError.
        this.#mask.value =
          error instanceof Error && error.name === 'Error'
            ? error.message
            : 'The check failed. If the file changed, close it and open it again.'
      }
    })
  }

  // The server reads the file again and applies the rules of the packet command to it.
  async #review(
    signal: Readonly<AbortSignal>,
    proposal?: Readonly<Pick<Blob, 'size' | 'arrayBuffer'>>
  ): Promise<void> {
    const id = this.#list.value,
      partId = this.#parts.get(id)?.partId ?? ''
    let mask: string, original: ArrayBuffer | undefined
    if (proposal === undefined) {
      const faces = this.#numbers()
      if (typeof faces === 'string') {
        this.#mask.value = faces
        return
      }
      mask = JSON.stringify({faces, id: partId})
    } else {
      const read = await readProposal(proposal, signal)
      if (read === null || signal.aborted) {
        return
      }
      ;({mask, original} = read)
    }
    const response = await globalThis.fetch('/mask', {
        body: new globalThis.Blob([
          this.#file.files?.item(0) ?? '',
          JSON.stringify({id, mask, ...(proposal !== undefined && {proposal: true})})
        ]),
        headers: {'Content-Type': 'model/gltf-binary'},
        method: 'POST',
        signal
      }),
      result = checked.parse(await response.json())
    if (signal.aborted) {
      return
    }
    if ('error' in result) {
      throw new Error(result.error)
    }
    if (proposal !== undefined) {
      this.#applyProposal(result.faces)
    }
    const {rest, selected, sharedVertices} = result
    this.#save.href = globalThis.URL.createObjectURL(new globalThis.Blob([original ?? mask]))
    this.#save.download = `${partId}.faces.json`
    this.#save.hidden = false
    this.#mask.value = `Checked: ${String(selected)} faces selected, ${String(rest)} left, ${String(sharedVertices)} shared vertices. Look at both sides, then save.`
  }

  // Commit only a successful, still-current review. Refused imports never replace an active selection.
  #applyProposal(faces: readonly number[] | undefined): void {
    if (faces === undefined) {
      throw new Error('The proposal could not be checked.')
    }
    this.#faces.value = faces.join(', ')
    this.#paint()
  }
  #pick({clientX, clientY}: Pointer): void {
    const {height, left, top, width} = this.#canvas.getBoundingClientRect(),
      ray = new Raycaster()
    ray.setFromCamera(
      new Vector2((2 * (clientX - left)) / width - 1, 1 - (2 * (clientY - top)) / height),
      this.#camera
    )
    // Perspective clip planes bound camera-space depth, not distance along an off-axis ray.
    const depthPerDistance = ray.ray.direction.dot(this.#camera.getWorldDirection(new Vector3()))
    ray.near = this.#camera.near / depthPerDistance
    ray.far = this.#camera.far / depthPerDistance
    // The nearest hit wins. Selection happens once, so the live region speaks once.
    let face: number | undefined,
      found = '',
      nearest = Infinity
    for (const [id, {mesh}] of this.#parts) {
      // The painted copy is a child and must not be hit.
      const hit = ray.intersectObject(mesh, false).at(0)
      if (hit && hit.distance < nearest) {
        ;[found, nearest, face] = [id, hit.distance, hit.faceIndex ?? undefined]
      }
    }
    if (this.#pickFaces.checked) {
      if (found === this.#list.value && typeof face === 'number') {
        this.#toggle(face)
      }
    } else if (found && found !== this.#list.value) {
      this.#select(found)
    }
  }

  #toggle(face: number): void {
    const numbers = this.#numbers()
    if (typeof numbers === 'string') {
      return
    }
    const faces = new Set(numbers)
    if (!faces.delete(face)) {
      faces.add(face)
    }
    this.#faces.value = [...faces].join(', ')
    this.#paint()
  }

  // Frame every part, never just the selection, and keep the viewing direction.
  #fit(): void {
    const {clientHeight, clientWidth} = this.#canvas
    this.#renderer.setPixelRatio(Math.min(2, globalThis.devicePixelRatio))
    this.#renderer.setSize(clientWidth, clientHeight, false)
    // A collapsed canvas must not give a zero aspect and an infinite camera distance.
    this.#camera.aspect = Math.max(1, clientWidth) / Math.max(1, clientHeight)
    if (this.#parts.size > 0) {
      const {center, radius} = frameAll(this.#boxes, explodeOffsets(this.#boxes, this.#spread)),
        direction = this.#camera.position.clone().sub(this.#controls.target).normalize()
      this.#radius = radius
      // Zooming to the centre itself would lose the viewing direction.
      this.#controls.minDistance = radius / 1000
      this.#controls.target.copy(center)
      this.#camera.position.copy(center).addScaledVector(direction, fitDistance(radius, this.#camera))
      this.#controls.update()
    }
    this.#draw()
  }

  // The clip planes always enclose the framed sphere, until the camera zooms inside it.
  #draw(): void {
    const distance = this.#camera.position.distanceTo(this.#controls.target),
      reach = slack * this.#radius
    this.#camera.near = Math.max(distance - reach, reach / 1000)
    this.#camera.far = distance + reach
    this.#camera.updateProjectionMatrix()
    this.#renderer.render(this.#scene, this.#camera)
  }
}

new PartReview().start()
