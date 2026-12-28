// Browser check of the part preview: node --test tests/clothing/part-review.test.mjs (needs Chrome).
import {fitDistance, frameAll} from '../../scripts/fit/part-layout.ts'
import {chromium} from 'playwright-core'
import {createServer} from 'vite'
import {readStaticPart, splitFaces} from '../../scripts/fit/part-source.ts'
import {writeGlb} from '../../src/rig/sparse.js'

/** @import {ConsoleMessage, Route} from 'playwright-core' */
/** @type {(label: string, passed: boolean) => void} */
const verify = (label, passed) => {
  if (!passed) {
    throw new Error(label)
  }
}
// A fused pendant: a flat 2 m plate of 8 triangles on 9 shared vertices. A second copy stands beside it.
const size = {height: 700, width: 1100}
const steps = [0, 1, 2]
const points = steps.flatMap(row => steps.flatMap(column => [column - 1, row - 1, 0]))
const corners = [0, 1, 3, 4].flatMap(at => [at, at + 1, at + 4, at, at + 4, at + 3])
const vertexBytes = new Uint8Array(new Float32Array(points).buffer)
const body = new Uint8Array([...vertexBytes, ...new Uint8Array(new Uint32Array(corners).buffer)])
const first = 'node:0/primitive:0'
const second = 'node:1/primitive:0'

const squareCorners = [0, 1, 2, 0, 2, 3]
// The same two drawn squares with shared, separate or sequential position storage.
/**
 * @param {'shared' | 'separate' | 'sequential'} layout
 * @param {boolean} [invalid] - A neighboring triangle references a missing vertex.
 */
const squares = (layout, invalid = false) => {
  const shared = layout === 'shared'
  const indexed = layout !== 'sequential'
  const side = 1 / 32
  const secondX = 10 * side
  /** @type {readonly (readonly [number, number, number])[]} */
  const square = [
    [0, 0, 0],
    [side, 0, 0],
    [side, side, 0],
    [0, side, 0]
  ]
  const vertexCount = indexed ? square.length : squareCorners.length
  const positions = new Uint8Array(
    new Float32Array(
      [0, secondX].flatMap(origin =>
        (indexed ? square : squareCorners.flatMap(index => square.slice(index, index + 1))).flatMap(
          ([x, y, z]) => [origin + x, y, z]
        )
      )
    ).buffer
  )
  const neighborCorners = squareCorners.map(index => index + (shared ? vertexCount : 0))
  if (invalid) {
    neighborCorners[0] = vertexCount * 2
  }
  const indices = new Uint8Array(
    new Uint32Array(indexed ? [...squareCorners, ...neighborCorners] : []).buffer
  )
  const data = new Uint8Array([...positions, ...indices])
  const glb = writeGlb(
    {
      accessors: [
        {bufferView: 0, componentType: 5126, count: shared ? vertexCount * 2 : vertexCount, type: 'VEC3'},
        {
          bufferView: 0,
          byteOffset: positions.length / 2,
          componentType: 5126,
          count: vertexCount,
          type: 'VEC3'
        },
        ...(indexed
          ? [
              {bufferView: 1, componentType: 5125, count: squareCorners.length, type: 'SCALAR'},
              {
                bufferView: 1,
                byteOffset: indices.length / 2,
                componentType: 5125,
                count: squareCorners.length,
                type: 'SCALAR'
              }
            ]
          : [])
      ],
      asset: {version: '2.0'},
      bufferViews: [
        {buffer: 0, byteLength: positions.length},
        ...(indexed ? [{buffer: 0, byteLength: indices.length, byteOffset: positions.length}] : [])
      ],
      buffers: [{byteLength: data.length}],
      meshes: [
        {
          primitives: [
            {attributes: {POSITION: 0}, ...(indexed ? {indices: 2} : {})},
            {attributes: {POSITION: shared ? 0 : 1}, ...(indexed ? {indices: 3} : {})}
          ]
        }
      ],
      nodes: [{mesh: 0}],
      scene: 0,
      scenes: [{nodes: [0]}]
    },
    data
  )
  return {buffer: globalThis.Buffer.from(glb), mimeType: 'model/gltf-binary', name: 'squares.glb'}
}
/** @param {string} name - Node name, which changes the bytes and so every part ID. */
const pendant = name => ({
  buffer: globalThis.Buffer.from(
    writeGlb(
      {
        accessors: [
          {bufferView: 0, componentType: 5126, count: 9, type: 'VEC3'},
          {bufferView: 1, componentType: 5125, count: corners.length, type: 'SCALAR'}
        ],
        asset: {version: '2.0'},
        bufferViews: [
          {buffer: 0, byteLength: vertexBytes.length},
          {buffer: 0, byteLength: corners.length * 4, byteOffset: vertexBytes.length}
        ],
        buffers: [{byteLength: body.length}],
        meshes: [{primitives: [{attributes: {POSITION: 0}, indices: 1}]}],
        nodes: [
          {mesh: 0, name},
          {mesh: 0, translation: [3, 0, 0]}
        ],
        scene: 0,
        scenes: [{nodes: [0, 1]}]
      },
      body
    )
  ),
  mimeType: 'model/gltf-binary',
  name: 'pendant.glb'
})

// Three small planes share the same projection. Extreme zoom moves the camera inside the framed sphere.
const stackDepths = [0, -1 / 128, 1 / 128]
const halfSize = 1 / 32
const square = [-halfSize, -halfSize, halfSize, -halfSize, halfSize, halfSize, -halfSize, halfSize]

/**
 * @param {boolean} separate - Use one primitive per square instead of one fused primitive.
 * @param {readonly number[]} [depths] - Source Z planes in metres.
 */
const stacked = (separate, depths = stackDepths) => {
  const positions = depths.flatMap(depth =>
    [0, 2, 4, 6].flatMap(at => [square.at(at) ?? 0, square.at(at + 1) ?? 0, depth])
  )
  const triangles = depths.flatMap((_, plane) =>
    squareCorners.map(corner => corner + (separate ? 0 : plane * 4))
  )
  const vertexData = new Uint8Array(new Float32Array(positions).buffer)
  const indexData = new Uint8Array(new Uint32Array(triangles).buffer)
  const data = new Uint8Array([...vertexData, ...indexData])
  const primitiveCount = separate ? depths.length : 1
  const planes = Array.from({length: primitiveCount}, (_, i) => i)
  const verticesPerPrimitive = separate ? 4 : depths.length * 4
  const indicesPerPrimitive = separate ? 6 : depths.length * 6
  return {
    buffer: globalThis.Buffer.from(
      writeGlb(
        {
          asset: {version: '2.0'},
          buffers: [{byteLength: data.length}],
          bufferViews: planes.flatMap(plane => [
            {buffer: 0, byteOffset: plane * verticesPerPrimitive * 12, byteLength: verticesPerPrimitive * 12},
            {
              buffer: 0,
              byteOffset: vertexData.length + plane * indicesPerPrimitive * 4,
              byteLength: indicesPerPrimitive * 4
            }
          ]),
          accessors: planes.flatMap(plane => [
            {bufferView: plane * 2, componentType: 5126, count: verticesPerPrimitive, type: 'VEC3'},
            {bufferView: plane * 2 + 1, componentType: 5125, count: indicesPerPrimitive, type: 'SCALAR'}
          ]),
          meshes: [
            {primitives: planes.map(plane => ({attributes: {POSITION: plane * 2}, indices: plane * 2 + 1}))}
          ],
          nodes: [{mesh: 0}],
          scene: 0,
          scenes: [{nodes: [0]}]
        },
        data
      )
    ),
    mimeType: 'model/gltf-binary',
    name: 'stacked.glb'
  }
}
/** @type {(target: Readonly<Pick<EventTarget, 'addEventListener'>>, name: string) => Promise<void>} */
const once = async (target, name) => {
  await new Promise(resolve => {
    target.addEventListener(name, resolve, {once: true})
  })
}

// Two identical-looking panels with opposite source face ordering, as in the CLI proposal.
const panel = (reordered = false, twins = false) => {
  const points = new Uint8Array(
    new Float32Array([-0.12, 1.16, 0, 0, 1.16, 0, 0.12, 1.16, 0, -0.12, 1.28, 0, 0, 1.28, 0, 0.12, 1.28, 0])
      .buffer
  )
  const source = [0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4]
  const indices = new Uint8Array(reordered ? [...source.slice(6), ...source.slice(0, 6)] : source)
  const body = new Uint8Array([...points, ...indices])
  return {
    buffer: globalThis.Buffer.from(
      writeGlb(
        {
          asset: {version: '2.0'},
          accessors: [
            {bufferView: 0, componentType: 5126, count: 6, type: 'VEC3'},
            {bufferView: 1, componentType: 5121, count: indices.length, type: 'SCALAR'}
          ],
          bufferViews: [
            {buffer: 0, byteLength: points.length},
            {buffer: 0, byteOffset: points.length, byteLength: indices.length}
          ],
          buffers: [{byteLength: body.length}],
          meshes: [{primitives: [{attributes: {POSITION: 0}, indices: 1}]}],
          nodes: twins ? [{mesh: 0}, {mesh: 0, translation: [0.4, 0, 0]}] : [{mesh: 0}],
          scene: 0,
          scenes: [{nodes: twins ? [0, 1] : [0]}]
        },
        body
      )
    ),
    mimeType: 'model/gltf-binary',
    name: 'panel.glb'
  }
}

/**
 * @template {Readonly<{close: () => Promise<void>}>} Browser
 * @param {Readonly<{listen: () => Promise<unknown>, close: () => Promise<void>}>} server - Owned preview server.
 * @param {() => Promise<Browser>} launch - Acquires the browser only after listen.
 * @param {(browser: Readonly<Browser>) => Promise<void>} check - Checks the acquired browser.
 */
const withPreview = async (server, launch, check) => {
  // Register each acquired resource before the next fallible step. Stack disposal
  // closes in reverse order and preserves the check failure if cleanup also fails.
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(async () => {
    await server.close()
  })
  await server.listen()
  const browser = await launch()
  cleanup.defer(async () => {
    await browser.close()
  })
  await check(browser)
}

/** @param {'launch' | 'page' | 'both' | 'close'} mode - One synthetic failure path. */
const checkCleanup = async mode => {
  /** @type {string[]} */
  const calls = []
  const primary = new Error('Preview check failed.')
  const shutdown = new Error('Browser shutdown failed.')
  const server = {
    listen: async () => {
      await Promise.resolve()
      calls.push('listen')
    },
    close: async () => {
      await Promise.resolve()
      calls.push('server close')
    }
  }
  const launch = async () => {
    await Promise.resolve()
    if (mode === 'launch') {
      throw primary
    }
    return {
      close: async () => {
        await Promise.resolve()
        calls.push('browser close')
        if (mode === 'both' || mode === 'close') {
          throw shutdown
        }
      }
    }
  }
  const check = async () => {
    await Promise.resolve()
    if (mode !== 'close') {
      throw primary
    }
  }
  const [outcome] = await Promise.allSettled([withPreview(server, launch, check)])
  if (outcome.status !== 'rejected') {
    throw new Error(`${mode}: expected rejection.`)
  }
  /** @type {unknown} */
  const failure = outcome.reason
  const expected =
    mode === 'launch' ? ['listen', 'server close'] : ['listen', 'browser close', 'server close']
  verify(`${mode}: exactly-once cleanup in reverse order`, calls.join('|') === expected.join('|'))
  verify(
    `${mode}: primary and cleanup errors are diagnosable`,
    mode === 'both'
      ? failure instanceof SuppressedError && failure.suppressed === primary && failure.error === shutdown
      : failure === (mode === 'close' ? shutdown : primary)
  )
}

const run = async () => {
  await Promise.all([
    checkCleanup('launch'),
    checkCleanup('page'),
    checkCleanup('both'),
    checkCleanup('close')
  ])
  const server = await createServer({
    configFile: 'scripts/fit/part-review.config.ts',
    logLevel: 'error',
    root: 'scripts/fit',
    server: {port: 0}
  })
  const launch = async () => {
    const browser = await chromium.launch({args: ['--enable-unsafe-swiftshader'], channel: 'chrome'})
    return browser
  }
  await withPreview(server, launch, async browser => {
    const page = await browser.newPage({viewport: size})
    /** @type {string[]} */
    const problems = []
    page.on('pageerror', (/** @type {unknown} */ error) => {
      problems.push(String(error))
    })
    page.on('console', (/** @type {Readonly<Pick<ConsoleMessage, 'text' | 'type'>>} */ message) => {
      // The refused checks answer 400, which the browser logs.
      if (message.type() === 'error' && !message.text().includes('400')) {
        problems.push(message.text())
      }
    })
    await page.goto(`${String(server.resolvedUrls?.local[0])}part-review.html`)
    const canvas = page.locator('canvas')
    const check = page.getByRole('button', {name: 'Check mask'})
    const faces = page.getByLabel('Face numbers')
    const link = page.getByRole('link', {name: 'Save mask'})
    const list = page.locator('select')
    const mask = page.locator('#mask')
    /** @type {(text: Readonly<RegExp>) => Promise<void>} */
    const says = async text => {
      await mask.filter({hasText: text}).waitFor()
    }
    /** @type {(name: string) => Promise<void>} */
    const open = async name => {
      await page.getByLabel('Local GLB').setInputFiles(pendant(name))
      await page.getByText(/^2 parts/u).waitFor()
    }
    // The shared accessor is a storage detail, not the bounds of either drawn part.
    await page.emulateMedia({reducedMotion: 'reduce'})
    const other = 'node:0/primitive:1'
    const readout = page.locator('output').first()
    /** @param {'shared' | 'separate' | 'sequential'} layout */
    const bounds = async layout => {
      const file = squares(layout)
      const before = globalThis.Buffer.from(file.buffer)
      await page.getByLabel('Local GLB').setInputFiles(file)
      await page.getByText(/^2 parts/u).waitFor()
      await list.selectOption(first)
      const firstReadout = String(await readout.textContent())
      verify(
        `${layout}: A has drawn bounds: ${firstReadout}`,
        firstReadout.includes('Assembled bounds in metres: 0.0000, 0.0000, 0.0000, 0.0313, 0.0313, 0.0000')
      )
      const assembled = await canvas.screenshot()
      // The first B index is four in the shared layout.
      await list.selectOption(other)
      const otherReadout = String(await readout.textContent())
      verify(
        `${layout}: B has drawn bounds: ${otherReadout}`,
        otherReadout.includes('Assembled bounds in metres: 0.3125, 0.0000, 0.0000, 0.3438, 0.0313, 0.0000')
      )
      const neighbor = await canvas.screenshot()
      // Keyboard selection and reduced motion preserve the normal view controls.
      await list.focus()
      await page.keyboard.press('ArrowUp')
      verify('keyboard selects A', (await list.inputValue()) === first)
      await page.getByRole('button', {name: 'Explode'}).click()
      const exploded = await canvas.screenshot()
      verify('exploding changes the layout', !assembled.equals(exploded))
      const frame = await canvas.boundingBox()
      if (frame === null) {
        throw new Error('The preview canvas is not visible.')
      }
      await canvas.click({position: {x: frame.width * 0.73, y: frame.height / 2}})
      verify('right exploded square is in frame', (await list.inputValue()) === other)
      await canvas.click({position: {x: frame.width * 0.27, y: frame.height / 2}})
      verify('left exploded square is in frame', (await list.inputValue()) === first)
      await page.getByLabel('Pick faces').check()
      await canvas.click({position: {x: frame.width * 0.3, y: frame.height * 0.53}})
      verify('pointer still picks original face zero', (await faces.inputValue()) === '0')
      await check.click()
      await says(/^Checked: 1 faces selected, 1 left/u)
      verify('mask can be saved', await link.isVisible())
      await page.getByRole('button', {name: 'Reset'}).click()
      verify('reset preserves the checked mask', await link.isVisible())
      await page.getByRole('button', {name: 'Clear faces'}).click()
      verify('reset restores assembled picture', assembled.equals(await canvas.screenshot()))
      verify('source bytes remain unchanged', file.buffer.equals(before))
      await page.getByLabel('Pick faces').uncheck()
      return {assembled, exploded, neighbor}
    }
    const separate = await bounds('separate')
    const shared = await bounds('shared')
    verify(
      'assembled outline and fill match both indexed layouts',
      separate.assembled.equals(shared.assembled)
    )
    verify('nonzero-index neighbor outline matches', separate.neighbor.equals(shared.neighbor))
    verify(
      'exploded spacing and outline match both indexed layouts',
      separate.exploded.equals(shared.exploded)
    )
    await bounds('sequential')
    await page.getByLabel('Local GLB').setInputFiles(squares('shared', true))
    await page.getByText(/invalid triangle indices/u).waitFor()
    verify(
      'invalid indexed part cannot leave a partial preview',
      (await list.locator('option').count()) === 0
    )
    await page.emulateMedia({reducedMotion: 'no-preference'})
    await open('first')

    // Tap triangles 0 and 1, the lower left square, then 0 again.
    await list.selectOption(first)
    const partId =
      /p[\da-f]{16}-0/u.exec(String(await page.locator('output').first().textContent()))?.[0] ?? ''
    await page.getByLabel('Pick faces').check()
    const frame = await canvas.boundingBox()
    const {height, width, x, y} = frame ?? {height: 0, width: 0, x: 0, y: 0}
    const {center, radius} = frameAll([{max: {x: 4, y: 1, z: 0}, min: {x: -1, y: -1, z: 0}}])
    const scale =
      height / 2 / Math.tan((19 * Math.PI) / 180) / fitDistance(radius, {aspect: width / height, fov: 38})
    /** @type {(atX: number, atY: number) => Promise<void>} */
    const tap = async (atX, atY) => {
      await page.mouse.click(
        x + width / 2 + (atX - center.x) * scale,
        y + height / 2 - (atY - center.y) * scale
      )
    }
    const plain = await canvas.screenshot()
    await tap(-0.3, -0.7)
    await says(/^1 of 8 faces/u)
    await tap(-0.7, -0.3)
    await says(/^2 of 8 faces/u)
    verify('taps give source face numbers', (await faces.inputValue()) === '0, 1')
    await tap(3.3, 0.3)
    verify('a tap on another part changes nothing', (await faces.inputValue()) === '0, 1')
    await tap(-0.3, -0.7)
    await says(/^1 of 8 faces/u)
    verify('a second tap removes the face', (await faces.inputValue()) === '1')
    verify('picked faces are visible', !plain.equals(await canvas.screenshot()))
    await page.getByRole('button', {name: 'Clear faces'}).click()
    await says(/^0 of 8 faces/u)
    verify('clearing restores the picture', plain.equals(await canvas.screenshot()))

    // Keyboard only: type, check and save. The saved mask is the one a person would write.
    await faces.focus()
    await page.keyboard.type('0 1')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await says(/^Checked: 2 faces selected, 6 left, 3 shared/u)
    await page.keyboard.press('Tab')
    const saved = page.waitForEvent('download')
    await page.keyboard.press('Enter')
    const download = await saved
    const stream = await download.createReadStream()
    const text = String(globalThis.Buffer.concat(await stream.toArray()))
    verify('the file is a plain mask', text === JSON.stringify({faces: [0, 1], id: partId}))
    verify('the file is named after the part', download.suggestedFilename() === `${partId}.faces.json`)
    const split = splitFaces({partId, triangles: corners}, text)
    verify('the packet command accepts it', String(split.selected) === String(corners.slice(0, 6)))

    // Moving parts keeps the mask, editing it takes the link away.
    await page.getByRole('button', {name: 'Reset'}).click()
    verify('a view reset keeps the checked mask', await link.isVisible())
    /** @type {(typed: string, reason: Readonly<RegExp>) => Promise<void>} */
    const refuse = async (typed, reason) => {
      await faces.fill(typed)
      verify(`editing to "${typed}" hides the link`, await link.isHidden())
      await check.click()
      await says(reason)
      verify(`"${typed}" cannot be saved`, await link.isHidden())
    }
    // Keep the exact spelling until the input is valid, including after a pointer pick.
    await faces.fill('0.99999999999999999')
    verify('an ambiguous fraction hides the previously checked link', await link.isHidden())
    verify('a rounded fraction is not painted', plain.equals(await canvas.screenshot()))
    await check.click()
    await says(/whole number/u)
    verify('a rounded fraction cannot be saved', await link.isHidden())
    /** @param {string} typed */
    const verifyInvalidTap = async typed => {
      await faces.fill(typed)
      await tap(-0.3, -0.7)
      verify(`a tap preserves invalid input "${typed}"`, (await faces.inputValue()) === typed)
      verify(`a tap cannot save invalid input "${typed}"`, await link.isHidden())
    }
    await verifyInvalidTap('0.99999999999999999')
    await verifyInvalidTap('1e-999')
    await verifyInvalidTap('0x1')
    await verifyInvalidTap('0.5')
    await verifyInvalidTap('01')
    await verifyInvalidTap('9007199254740992')
    await verifyInvalidTap('0 0')
    await verifyInvalidTap('8')
    await refuse('1e-999', /whole number/u)
    await refuse('0x1', /whole number/u)
    await faces.fill('0, 1')
    await check.click()
    await says(/^Checked: 2 faces selected/u)
    verify('plain comma-separated faces can be saved after correcting input', await link.isVisible())
    await refuse('', /each side/u)
    await refuse('0 1 2 3 4 5 6 7', /each side/u)
    await refuse('0 0', /repeated/u)
    await refuse('0 x', /whole number/u)
    await refuse('8', /out of range/u)

    // A source-bound proposal must not become bare numbers on a reordered or other part.
    {
      const sourceA = panel()
      const sourceB = panel(true)
      const beforeA = globalThis.Buffer.from(sourceA.buffer)
      const beforeB = globalThis.Buffer.from(sourceB.buffer)
      const sourceId = async () =>
        /p[\da-f]{16}-\d+/u.exec(String(await page.locator('output').first().textContent()))?.[0] ?? ''
      const load = async (reordered = false, twins = false) => {
        await page
          .getByLabel('Local GLB')
          .setInputFiles(twins ? panel(false, true) : reordered ? sourceB : sourceA)
        await page.getByText(twins ? /^2 parts/u : /^1 part/u).waitFor()
        await list.selectOption(first)
      }
      /** @param {string} text */
      const manual = async text => {
        await faces.fill(text)
        await check.click()
        await says(/^Checked: 2 faces selected, 2 left, 2 shared/u)
        const picture = await canvas.screenshot()
        return picture
      }
      await load()
      const idA = await sourceId()
      verify('proposal source has an ID', idA.length > 0)
      const expected = await manual('2, 3')
      const original = `${JSON.stringify({faces: [2, 3], id: idA}, null, 2)}\n`
      await load(true)
      verify('reordered source has a different ID', (await sourceId()) !== idA)
      verify(
        'same-looking source begins with no checked claim',
        (await faces.inputValue()) === '' && (await link.isHidden())
      )
      verify('copying bare face numbers changes sides', !expected.equals(await manual('2, 3')))
      verify('opposite face order restores same side', expected.equals(await manual('0, 1')))

      const proposal = page.getByLabel('Open proposed mask')
      verify('the preview accepts the original proposal file', (await proposal.count()) === 1)
      /** @param {string} text */
      const upload = async text => {
        await proposal.setInputFiles({
          buffer: globalThis.Buffer.from(text),
          mimeType: 'application/json',
          name: 'proposal.faces.json'
        })
      }
      /** @param {string} text @param {Readonly<RegExp>} reason */
      const refuseProposal = async (text, reason) => {
        const before = await canvas.screenshot()
        const priorFaces = await faces.inputValue()
        const savedHref = page.locator('a[download]')
        const priorLink = await savedHref.getAttribute('href')
        const priorVisible = await link.isVisible()
        await upload(text)
        await says(reason)
        verify('refused proposal preserves the current numbers', (await faces.inputValue()) === priorFaces)
        verify('refused proposal preserves prior paint', before.equals(await canvas.screenshot()))
        verify(
          'refused proposal does not replace the save link',
          priorLink === (await savedHref.getAttribute('href'))
        )
        verify(
          'refused proposal does not change save availability',
          priorVisible === (await link.isVisible())
        )
      }
      await refuseProposal(original, /stale/iu)
      await load(true)
      await refuseProposal(original, /stale/iu)
      verify('stale import on a fresh file creates no save link', await link.isHidden())

      await load()
      await upload(original)
      await says(/^Checked: 2 faces selected, 2 left, 2 shared/u)
      verify('original proposal paints the correct faces', expected.equals(await canvas.screenshot()))
      verify('proposal restores face numbers', (await faces.inputValue()) === '2, 3')
      const savedProposal = page.waitForEvent('download')
      await link.click()
      const downloaded = await savedProposal
      const originalStream = await downloaded.createReadStream()
      verify(
        'save preserves the original proposal bytes',
        String(globalThis.Buffer.concat(await originalStream.toArray())) === original
      )
      await refuseProposal(`{"faces":[2,3],"id":"${idA}","id":"${idA}"}`, /Ambiguous mask/u)
      await refuseProposal(JSON.stringify({faces: [], id: idA}), /each side/u)
      await refuseProposal(JSON.stringify({faces: [2, 3], id: 'p0000000000000000-99'}), /stale/iu)
      await refuseProposal('{', /Select a part/u)
      await refuseProposal(' '.repeat(2_000_001), /up to 2 MB/u)
      await faces.fill('0')
      verify('editing an imported mask revokes its save link', await link.isHidden())

      await load(false, true)
      const siblingProposal = JSON.stringify({faces: [2, 3], id: await sourceId()})
      await list.selectOption(second)
      await refuseProposal(siblingProposal, /stale/iu)
      verify('another primitive cannot gain a save link', await link.isHidden())

      await load()
      const gate = new globalThis.EventTarget()
      const held = once(gate, 'release')
      await page.route('**/mask', async (/** @type {Readonly<Pick<Route, 'fetch' | 'fulfill'>>} */ route) => {
        const response = await route.fetch()
        verify('held proposal is valid', response.status() === 200)
        gate.dispatchEvent(new globalThis.Event('ready'))
        await held
        await route.fulfill({response}).catch(() => false)
      })
      const ready = once(gate, 'ready')
      await upload(original)
      await ready
      await load(true)
      gate.dispatchEvent(new globalThis.Event('release'))
      await page.unrouteAll({behavior: 'wait'})
      verify('late proposal cannot select faces on a new source', (await faces.inputValue()) === '')
      verify('late proposal cannot create a save link', await link.isHidden())
      verify('source A unchanged', sourceA.buffer.equals(beforeA))
      verify('source B unchanged', sourceB.buffer.equals(beforeB))
      await open('first')
    }
    // Hold a good reply, change something, then let it through.
    /** @type {(label: string, change: () => Promise<void>) => Promise<void>} */
    const race = async (label, change) => {
      await list.selectOption(first)
      await faces.fill('2')
      const gate = new globalThis.EventTarget()
      const held = once(gate, 'release')
      await page.route('**/mask', async (/** @type {Readonly<Pick<Route, 'fetch' | 'fulfill'>>} */ route) => {
        const response = await route.fetch()
        verify('the held reply is a success', response.status() === 200)
        gate.dispatchEvent(new globalThis.Event('ready'))
        await held
        // The page has aborted the request by now, so there may be nothing left to answer.
        await route.fulfill({response}).catch(() => false)
      })
      const ready = once(gate, 'ready')
      await check.click()
      await ready
      await change()
      const settled = await mask.textContent()
      gate.dispatchEvent(new globalThis.Event('release'))
      await page.unrouteAll({behavior: 'wait'})
      await page.waitForTimeout(100)
      verify(`a late reply after a new ${label} is dropped`, (await mask.textContent()) === settled)
      verify(`no link after a new ${label}`, await link.isHidden())
    }
    await race('part', async () => {
      await list.selectOption(second)
    })
    await race('faces', async () => {
      await faces.fill('3')
    })
    await race('file', async () => {
      await open('second')
    })
    verify('a changed source starts with no faces', (await faces.inputValue()) === '')
    await page.getByLabel('Local GLB').setInputFiles([])
    await page.getByText('Closed.').waitFor()
    verify('an emptied file input closes the source', (await list.locator('option').count()) === 0)
    verify('nothing is left to check', await check.isDisabled())
    // The clipped foreground must never intercept a visible triangle behind it.
    await page.setViewportSize({height: 700, width: 1080})
    await page.emulateMedia({reducedMotion: 'reduce'})
    const stackedFile = stacked(false)
    await page.getByLabel('Local GLB').setInputFiles(stackedFile)
    await page.getByText(/^1 part/u).waitFor()
    await list.selectOption(first)
    const stackedPartId =
      /p[\da-f]{16}-0/u.exec(String(await page.locator('output').first().textContent()))?.[0] ?? ''
    const surface = readStaticPart(stackedFile.buffer, {id: first, partId: stackedPartId})
    await page.getByLabel('Pick faces').check()
    const clear = page.getByRole('button', {name: 'Clear faces'})
    const pointer = {position: {x: 448, y: 420}}
    /** @param {number} times - Number of keyboard zoom steps. */
    const zoom = async times => {
      await canvas.focus()
      await page.keyboard.type('='.repeat(times))
    }
    /**
     * @param {string} expected - Native face ID of the visible surface.
     * @param {number} depth - Expected source depth in metres.
     * @param {Readonly<{position: Readonly<{x: number, y: number}>}>} [at] - Canvas point to pick.
     */
    const picked = async (expected, depth, at = pointer) => {
      await clear.click()
      const before = await canvas.screenshot()
      await canvas.click(at)
      const actualFace = await faces.inputValue()
      verify(`visible face picked: expected ${expected}, received ${actualFace}`, actualFace === expected)
      verify('visible face is painted', !before.equals(await canvas.screenshot()))
      await check.click()
      await says(/^Checked: 1 faces selected/u)
      const savedMask = page.waitForEvent('download')
      await link.click()
      const downloaded = await savedMask
      const savedStream = await downloaded.createReadStream()
      const maskText = String(globalThis.Buffer.concat(await savedStream.toArray()))
      verify(
        'download contains visible face',
        maskText === JSON.stringify({faces: [Number(expected)], id: stackedPartId})
      )
      const extracted = splitFaces({partId: stackedPartId, triangles: [...surface.triangles]}, maskText)
      verify(
        'packet extraction resolves the visible surface depth',
        extracted.selected.every(vertex => surface.positions.at(vertex * 3 + 2) === depth)
      )
    }
    await picked('4', 1 / 128)
    await zoom(25)
    await picked('0', 0)
    await zoom(26)
    await picked('2', -1 / 128)
    await picked('2', -1 / 128, {position: {x: 381, y: 351}})
    // At this angle the ray distance exceeds near even for the clipped middle plane.
    await picked('2', -1 / 128, {position: {x: 650, y: 550}})
    await canvas.focus()
    await page.keyboard.press('-')
    await picked('0', 0)

    // Separate primitives must follow exactly the same rendered depth ordering.
    await page.getByLabel('Local GLB').setInputFiles(stacked(true))
    await page.getByText(/^3 parts/u).waitFor()
    await list.selectOption(first)
    await page.getByLabel('Pick faces').uncheck()
    await canvas.click(pointer)
    verify('front primitive at fit', (await list.inputValue()) === 'node:0/primitive:2')
    await zoom(51)
    await canvas.click(pointer)
    verify('back primitive at the clip limit', (await list.inputValue()) === 'node:0/primitive:1')
    await canvas.focus()
    await page.keyboard.press('-')
    await canvas.click(pointer)
    verify('middle primitive one zoom step out', (await list.inputValue()) === first)

    // When every surface is clipped, the click must leave the prior selection intact.
    await page.getByLabel('Local GLB').setInputFiles(stacked(false, [0]))
    await page.getByText(/^1 part/u).waitFor()
    await list.selectOption(first)
    await page.getByLabel('Pick faces').check()
    await faces.fill('0')
    await zoom(51)
    await canvas.click(pointer)
    verify('no visible face preserves the selection', (await faces.inputValue()) === '0')

    // Rotation and exploded offsets still use the same native ray hit ordering.
    await page.getByLabel('Local GLB').setInputFiles(stacked(true))
    await page.getByText(/^3 parts/u).waitFor()
    await page.getByLabel('Pick faces').uncheck()
    await list.selectOption(first)
    const beforeRotate = await canvas.screenshot()
    const rotatedFrame = await canvas.boundingBox()
    if (rotatedFrame === null) {
      throw new Error('The preview canvas is not visible.')
    }
    const middleX = rotatedFrame.x + rotatedFrame.width / 2
    const middleY = rotatedFrame.y + rotatedFrame.height / 2
    await page.mouse.move(middleX, middleY)
    await page.mouse.down()
    await page.mouse.move(middleX + 20, middleY, {steps: 5})
    await page.mouse.up()
    verify('rotation changes the picture', !beforeRotate.equals(await canvas.screenshot()))
    await canvas.click(pointer)
    verify('front primitive after a small rotation', (await list.inputValue()) === 'node:0/primitive:2')
    await page.getByRole('button', {name: 'Explode'}).click()
    await list.selectOption(first)
    await canvas.click({position: {x: 248, y: 483}})
    verify('front primitive in exploded view', (await list.inputValue()) === 'node:0/primitive:2')
    verify(problems.join('\n'), problems.length === 0)
  })
}
run().catch((/** @type {unknown} */ error) => {
  // Node's default console output hides the nested errors of SuppressedError.
  let failure = error
  while (failure instanceof SuppressedError) {
    globalThis.console.error(failure.error)
    failure = failure.suppressed
  }
  globalThis.console.error(failure)
  globalThis.process.exitCode = 1
})
