import {Box3, Triangle, Vector3} from 'three'

const tokenLifetimeMs = 60_000
const overlayLifetimeMs = 15_000
const viewport = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1))

// Test projected coverage only. An occluder can still hide the actual surface.
/** @param {Vector3[]} projected */
function intersectsViewport(projected) {
  if (!projected.every(p => Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.z) <= 1)) return false
  return viewport.intersectsTriangle(new Triangle(projected[0], projected[1], projected[2]))
}

/**
 * @typedef {{stage:{camera:import('three').Camera,renderer:{domElement:HTMLCanvasElement}},
 *   motion?:{playing:boolean}}} Editor
 * @typedef {{node:import('three').Mesh,geometry:import('three').BufferGeometry,
 *   body:boolean,world:Float64Array,corners?:ArrayLike<number>,valid:()=>boolean}} Binding
 * @typedef {{targets:Map<string,Binding>,expiry?:ReturnType<typeof setTimeout>,clear?:()=>void}} Session
 */

/** @param {number | {unref(): void}} timer - Browser ID or Node handle. */
function releaseTimer(timer) {
  if (typeof timer !== 'number') {
    timer.unref()
  }
}

// Tokens live only for the latest audit. Never resolve a stale path against a replacement.
/** @type {WeakMap<Editor,Session>} */
const sessions = new WeakMap()

/**
 * @param {Editor} ctx
 * @param {readonly {id:string,binding?:Binding}[]} items
 * @param {readonly {id:string,profile?:unknown,highlight?:string}[]} reports
 */
function bindHighlights(ctx, items, reports) {
  /** @type {Session} */
  const session = sessions.get(ctx) ?? {targets: new Map()}
  session.targets.clear()
  globalThis.clearTimeout(session.expiry)
  session.expiry = globalThis.setTimeout(() => {
    session.targets.clear()
  }, tokenLifetimeMs)
  // Node timer handles can keep the CLI alive. Browser timer IDs are numeric.
  releaseTimer(session.expiry)
  sessions.set(ctx, session)
  for (const row of reports) {
    if (!row.profile) continue
    const entry = items.find(item => item.id === row.id)
    if (!entry?.binding) continue
    const token = globalThis.crypto.randomUUID()
    session.targets.set(token, entry.binding)
    row.highlight = token
  }
}

/**
 * @param {Editor} ctx Editor bound by the control bridge.
 * @returns {{shown:number}}
 * @param {{highlight?:string,faces?:number[]}} args Both fields absent clears the overlay.
 */
function highlight(ctx, {highlight: token, faces}) {
  const session = sessions.get(ctx)
  if (!token && !faces) {
    session?.clear?.()
    return {shown: 0}
  }
  if (!session || !token || !faces || new Set(faces).size !== faces.length) {
    throw new Error('Use unique faces and a fresh audit token.')
  }
  const target = session.targets.get(token)
  if (!target) throw new Error('Use a fresh audit token.')
  const {node, geometry, valid, body} = target
  if (!valid() || ctx.motion?.playing) throw new Error('Pause motion and audit the current selection again.')
  const positions = geometry.attributes.position
  if (!positions) throw new Error('Missing vertex positions. Repeat the audit.')
  const triangles = faces.map(face => {
    if (!Number.isInteger(face) || face < 0 || 3 * face + 2 >= (geometry.index?.count ?? positions.count))
      throw new Error('Unknown triangle.')
    return [0, 1, 2].map(offset => {
      const corner = 3 * face + offset
      const id = target.corners?.[corner] ?? corner
      return {corner, id, point: new Vector3().fromArray(target.world, id * 3)}
    })
  })
  const cornersChanged = () =>
    triangles.some(triangle =>
      triangle.some(({corner, id}) => id !== (geometry.index?.getX(corner) ?? corner))
    )
  const verticesChanged = () =>
    triangles.some(triangle =>
      triangle.some(({id, point}) => {
        const vertex = body
          ? new Vector3().fromBufferAttribute(positions, id)
          : node.getVertexPosition(id, new Vector3())
        return !point.equals(vertex.applyMatrix4(node.matrixWorld))
      })
    )
  if (cornersChanged()) throw new Error('Triangle changed. Repeat the audit.')
  if (verticesChanged()) throw new Error('Geometry changed. Repeat the audit.')
  const canvas = ctx.stage.renderer.domElement
  const svg = globalThis.document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('data-geometry-highlight', '')
  svg.style.cssText = 'position:fixed;pointer-events:none;overflow:hidden;z-index:30'
  const polygons = triangles.map(triangle => {
    const polygon = globalThis.document.createElementNS(svg.namespaceURI, 'polygon')
    polygon.setAttribute('fill', '#ffb30088')
    polygon.setAttribute('stroke', '#ff5200')
    polygon.setAttribute('stroke-width', '3')
    svg.append(polygon)
    return {polygon, triangle}
  })
  session.clear?.()
  globalThis.document.body.append(svg)
  let frame = 0
  const clear = () => {
    globalThis.cancelAnimationFrame(frame)
    globalThis.clearTimeout(timer)
    svg.remove()
    delete session.clear
  }
  const timer = globalThis.setTimeout(clear, overlayLifetimeMs)
  session.clear = clear
  // Project outside the scene so exports, captures and the saved project stay untouched.
  function draw() {
    if (!canvas.isConnected || !valid() || cornersChanged() || ctx.motion?.playing || verticesChanged()) {
      clear()
      return 0
    }
    const {left, top, width, height} = canvas.getBoundingClientRect()
    Object.assign(svg.style, {
      left: left + 'px',
      top: top + 'px',
      width: width + 'px',
      height: height + 'px'
    })
    let shown = 0
    for (const {polygon, triangle} of polygons) {
      const projected = triangle.map(({point}) => point.clone().project(ctx.stage.camera))
      const visible = width > 0 && height > 0 && intersectsViewport(projected)
      if (visible) shown++
      polygon.setAttribute(
        'points',
        visible
          ? projected.map(p => [((1 + p.x) * width) / 2, ((1 - p.y) * height) / 2].join(',')).join(' ')
          : ''
      )
    }
    frame = globalThis.requestAnimationFrame(() => {
      draw()
    })
    return shown
  }
  return {shown: draw()}
}

export {bindHighlights, highlight, intersectsViewport}
