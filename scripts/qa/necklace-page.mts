// Page side of the necklace check: scripts evaluated in the editor, and the guard against outside requests.
import type {Page, Route, WebSocket} from 'playwright-core'
import {necklaceCamera} from '../../tests/fixtures/necklace.mjs'

type View = Parameters<typeof necklaceCamera>[0]

// The fixtures sit this far in front of neck_01, clear of the skin. Images are square.
const forwardMm = 120,
  pixels = 512

const find = (id: string): string =>
  `humanoit.stage.figure.group.children.find(g => g.userData.ultrahumanGarment?.id === ${JSON.stringify(id)})`

// The worn layer, its joint, and the group turn and stature scale that lead back to authored millimetres.
const frame = (id: string): string => `
  const {stage, runtime, model} = humanoit, figure = stage.figure.group, layer = ${find(id)}
  figure.updateWorldMatrix(true, true)
  const joint = figure.position.clone()
      .fromArray(model.joints, runtime.root.jointNames.indexOf('neck_01') * 3).applyMatrix4(figure.matrixWorld),
    turn = figure.getWorldQuaternion(figure.quaternion.clone()), size = (model.stature || 169) / 169`

// A rigid layer on a standing wearer keeps world axes, so only the group turn is undone.
const pointsScript = (id: string): string => `(() => {${frame(id)}
  const points = [], back = turn.clone().invert()
  layer.traverse(mesh => {
    if (!mesh.isMesh) return
    for (let at = 0; at < mesh.geometry.getAttribute('position').count; at++)
      points.push(mesh.getVertexPosition(at, joint.clone()).applyMatrix4(mesh.matrixWorld)
        .sub(joint).applyQuaternion(back).divideScalar(size).toArray())
  })
  return points
})()`

/*
 * Draws only the worn layer, with the editor's renderer, materials and lights, on a transparent canvas.
 * The fixture camera is moved into the joint frame. Everything borrowed from the stage is put back.
 */
const renderScript = (id: string, view: View): string => {
  const {matrixWorld, projectionMatrix} = necklaceCamera(view),
    side = String(pixels)
  return `(() => {${frame(id)}
    const {renderer, scene} = stage, gl = renderer.getContext(), canvas = renderer.domElement,
      ratio = renderer.getPixelRatio(), width = canvas.width / ratio, height = canvas.height / ratio,
      alpha = renderer.getClearAlpha(), background = scene.background, camera = stage.camera.clone(),
      own = new Set(), hidden = [], out = new Uint8Array(${side} * ${side} * 4)
    layer.traverse(node => own.add(node))
    scene.traverse(node => {
      if (own.has(node) || !node.visible || !(node.isMesh || node.isLine || node.isPoints || node.isSprite)) return
      hidden.push(node)
      node.visible = false
    })
    camera.userData = {}
    camera.matrixAutoUpdate = camera.matrixWorldAutoUpdate = false
    camera.isPerspectiveCamera = false
    camera.isOrthographicCamera = true
    const world = camera.matrixWorld
    world.compose(joint, turn, joint.clone().setScalar(size))
    world.multiply(world.clone().makeTranslation(0, 0, ${String(forwardMm / 1000)}))
      .multiply(world.clone().fromArray(${JSON.stringify(matrixWorld.elements)}))
    camera.matrixWorldInverse.copy(world).invert()
    camera.projectionMatrix.fromArray(${JSON.stringify(projectionMatrix.elements)})
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
    try {
      scene.background = null
      renderer.setPixelRatio(1)
      renderer.setSize(${side}, ${side}, false)
      renderer.setRenderTarget(null)
      renderer.setClearAlpha(0)
      renderer.shadowMap.needsUpdate = true
      renderer.clear()
      renderer.render(scene, camera)
      gl.readPixels(0, 0, ${side}, ${side}, gl.RGBA, gl.UNSIGNED_BYTE, out)
    } finally {
      for (const node of hidden) node.visible = true
      scene.background = background
      renderer.setClearAlpha(alpha)
      renderer.setPixelRatio(ratio)
      renderer.setSize(width, height, false)
      renderer.shadowMap.needsUpdate = true
      stage.render()
    }
    let text = ''
    for (let at = 0; at < out.length; at += 32768) text += String.fromCharCode(...out.subarray(at, at + 32768))
    return btoa(text)
  })()`
}

// Anything that is not this computer is blocked and fails the run.
const guard = async (page: Readonly<Pick<Page, 'on' | 'route'>>): Promise<readonly string[]> => {
  const outside: string[] = [],
    local = (url: string): boolean =>
      ['127.0.0.1', 'localhost', '[::1]'].includes(new globalThis.URL(url).hostname)
  await page.route('**/*', async (route: Readonly<Pick<Route, 'abort' | 'continue' | 'request'>>) => {
    const url = route.request().url()
    if (local(url)) {
      await route.continue()
      return
    }
    outside.push(new globalThis.URL(url).host)
    await route.abort()
  })
  page.on('websocket', (socket: Readonly<Pick<WebSocket, 'url'>>) => {
    if (!local(socket.url())) {
      outside.push(new globalThis.URL(socket.url()).host)
    }
  })
  return outside
}

export {find, forwardMm, guard, pixels, pointsScript, renderScript}
