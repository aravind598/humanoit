// Necklace acceptance (#22), run by necklace.sh. Fixtures are millimetres around neck_01, moved `forwardMm` along
// +Z to clear the skin. Worn points and cameras remove that move and the stature scale before comparing.
import {type Browser, type Page, chromium} from 'playwright-core'
import type {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {Vector3} from 'three'
import {createServer} from 'vite'
import {z} from 'zod'
import {projects} from '../../services/projects.mjs'
import {projectionKey} from '../../src/automation/controls.js'
import {
  necklaceCamera,
  necklaceGlb,
  necklaceMeasurements,
  necklaceProvider,
  reviewNecklaceCaptures
} from '../../tests/fixtures/necklace.mjs'
import {connectClient, driftScript, editorSession, need, pairingCode} from './editor-mcp.mts'
import {find, forwardMm, guard, pixels, pointsScript, renderScript} from './necklace-page.mts'

const port = 15_894,
  mcpPort = 26_867,
  origin = `http://127.0.0.1:${String(port)}`,
  minimumIou = 0.97,
  // Mean RGB difference out of 255. Measured: an intact repeat is 0, a gold necklace dyed #2060c0 is 111 to 122.
  colorLimit = 3,
  wrongDye = '#2060c0',
  views = ['front', 'threeQuarter', 'left'] as const,
  // All that a repair sees. The three-quarter view and the landmarks only judge the outcome.
  seenViews = ['front', 'left'] as const,
  partId = 'necklace',
  sentShape = z.object({items: z.tuple([z.object({geometry: z.unknown()})])}),
  part = z.object({positions: z.array(z.number()).readonly()}).readonly(),
  geometryShape = z.object({parts: z.array(part)}),
  pointsShape = z.array(z.tuple([z.number(), z.number(), z.number()])),
  outfitShape = z.looseObject({
    layers: z.array(z.looseObject({color: z.string(), id: z.string()}).readonly())
  })

// All are closed at the end. Each home is empty, or a saved pairing takes the port before `pair` asks for it.
const clients: Readonly<Pick<Client, 'close'>>[] = [],
  connect = async (home: string): Promise<Client> => {
    const client = await connectClient(origin, `${home}/mcp-${String(clients.length)}`)
    clients.push(client)
    return client
  }

type Session = ReturnType<typeof editorSession>
type Packets = Readonly<
  Record<'corrected' | 'intact' | 'missing' | 'neighbor' | 'oversize' | 'shifted', string>
>
type Tab = Readonly<Pick<Page, 'evaluate' | 'reload' | 'waitForFunction'>>
type Mock = Readonly<Pick<ReturnType<typeof necklaceProvider>, 'generate'>>
type Measured = Readonly<{errorsMm: Readonly<Record<string, number>>; lengthMm: number; passed: boolean}>
type View = (typeof views)[number]
type Captures = readonly Readonly<{cameraKey: string; pixels: ArrayLike<number>; view: View}>[]
type Look = Readonly<{captures: Captures; measured: Measured}>

const fixture = (name: string): Uint8Array => {
  const scale = name === 'oversize' ? 1.25 : 1
  return necklaceGlb({
    deform: vertex =>
      new Vector3()
        .copy(vertex)
        .multiplyScalar(scale)
        .setZ(vertex.z * scale + forwardMm),
    missingTab: name === 'missing',
    offsetMm: name === 'shifted' ? 12 : 0
  })
}

const measure = (points: readonly (readonly number[])[]): Measured =>
  necklaceMeasurements(points.map(([x = 0, y = 0, z = 0]) => [x, y, z - forwardMm / 1000]))

const sent = (packet: string): unknown => sentShape.parse(JSON.parse(packet)).items[0].geometry

// The check that runs before anything is sent: packet points are millimetres from the joint.
const measurePacket = (packet: string): Measured => {
  const {parts} = geometryShape.parse(sent(packet))
  return measure(
    parts.flatMap(({positions}) =>
      Array.from({length: positions.length / 3}, (_value, at) =>
        positions.slice(at * 3, at * 3 + 3).map(value => value / 1000)
      )
    )
  )
}

const snap = async (page: Tab, id: string, wanted: readonly View[]): Promise<Captures> => {
  await page.waitForFunction(`!humanoit.loading && ${find(id)}`)
  return Promise.all(
    wanted.map(async view => ({
      cameraKey: projectionKey(necklaceCamera(view), pixels, pixels),
      pixels: globalThis.Buffer.from(String(await page.evaluate(renderScript(id, view))), 'base64'),
      view
    }))
  )
}

const look = async (page: Tab, id: string): Promise<Look> => ({
  captures: await snap(page, id, views),
  measured: measure(pointsShape.parse(await page.evaluate(pointsScript(id))))
})

type Reviews = readonly ReturnType<typeof reviewNecklaceCaptures>[]
const compare = (approved: Captures, observed: Captures): Reviews =>
  observed.map(other => {
    const reference = approved.find(({view}) => view === other.view)
    if (!reference) {
      throw new Error(`No ${other.view} reference.`)
    }
    return reviewNecklaceCaptures(reference, other)
  })

type Verdict = Readonly<Record<'color' | 'landmarks' | 'shape', boolean>>
const judge = (approved: Look, observed: Look): Verdict => {
  const reviews = compare(approved.captures, observed.captures)
  globalThis.process.stdout.write(`Measured ${JSON.stringify({...observed.measured, reviews})}\n`)
  return {
    color: reviews.every(({colorError}) => colorError <= colorLimit),
    landmarks: observed.measured.passed,
    shape: reviews.every(({iou}) => iou >= minimumIou)
  }
}

interface Bench extends Session {
  readonly approved: Look
  readonly color: string
  readonly id: string
  readonly packets: Packets
  readonly page: Tab
}

const passes = async ({approved, id, page}: Readonly<Bench>): Promise<boolean> =>
  Object.values(judge(approved, await look(page, id))).every(Boolean)

// The one repair path of every scenario. `source` is what converting the source gives now.
const repair = async (
  {approved, call, color, id, page, send, worn}: Readonly<Bench>,
  mock: Mock,
  source: string
): Promise<'color' | 'generate' | 'none' | 'reimport'> => {
  const seen = await snap(page, id, seenViews),
    reviews = compare(approved.captures, seen)
  if (reviews.every(({iou}) => iou >= minimumIou)) {
    if (reviews.every(({colorError}) => colorError <= colorLimit)) {
      return 'none'
    }
    await call('set_garment_color', {color, garment: id})
    return 'color'
  }
  // A worn mesh that differs from its source was converted badly. Otherwise the source itself is at fault.
  const {items} = await worn()
  if (JSON.stringify(items.find(item => item.id === id)?.geometry) !== JSON.stringify(sent(source))) {
    await send(source, id)
    return 'reimport'
  }
  const made = globalThis.Buffer.from(mock.generate({partId, views: seenViews})).toString(),
    {lengthMm, passed} = measurePacket(made)
  if (!passed) {
    throw new Error(`Refused ${lengthMm.toFixed(1)} mm`)
  }
  await send(made, id)
  return 'generate'
}

const state = async ({page, worn}: Readonly<Bench>): Promise<string> =>
  JSON.stringify([await worn(), await page.evaluate('humanoit.undo.length')])

const others = async ({id, worn}: Readonly<Bench>): Promise<string> =>
  JSON.stringify((await worn()).items.filter(item => item.id !== id))

const mockOf = (packet: string): ReturnType<typeof necklaceProvider> =>
  necklaceProvider(partId, () => globalThis.Buffer.from(packet))

// The message of an expected failure, or '' when there was none.
const failure = async (attempt: () => unknown): Promise<string> => {
  const [outcome] = await Promise.allSettled([Promise.resolve().then(attempt)])
  return outcome.status === 'rejected' ? String(outcome.reason) : ''
}

const noop = async (bench: Readonly<Bench>): Promise<void> => {
  const mock = mockOf(bench.packets.intact),
    before = await state(bench)
  need((await repair(bench, mock, bench.packets.intact)) === 'none', 'no-op: nothing to repair')
  need((await state(bench)) === before && mock.state.calls === 0, 'no-op: nothing changed or made')
  need(await passes(bench), 'no-op: the intact necklace passes')
}

const shift = async (bench: Readonly<Bench>): Promise<void> => {
  const {approved, id, packets, page, send} = bench,
    mock = mockOf(packets.intact)
  await send(packets.shifted, id)
  need(!judge(approved, await look(page, id)).shape, 'shift: 12 mm changes the shape seen')
  need((await repair(bench, mock, packets.corrected)) === 'reimport', 'shift: re-converting is chosen')
  need((await passes(bench)) && mock.state.calls === 0, 'shift: repaired without a generator')
}

const dye = async (bench: Readonly<Bench>): Promise<void> => {
  const {approved, call, id, packets, page} = bench,
    mock = mockOf(packets.intact)
  await call('set_garment_color', {color: wrongDye, garment: id})
  const wrong = judge(approved, await look(page, id))
  need(wrong.shape && !wrong.color, 'dye: the wrong color is detected on an unchanged shape')
  need((await repair(bench, mock, packets.intact)) === 'color', 'dye: the color control is chosen')
  need((await passes(bench)) && mock.state.calls === 0, 'dye: repaired without a generator')
}

const missingTab = async (bench: Readonly<Bench>, mock: Mock): Promise<void> => {
  const {approved, id, packets, page, send, worn} = bench
  await send(packets.missing, id)
  need(!judge(approved, await look(page, id)).shape, 'missing tab: the shape seen changes')
  const before = JSON.stringify(await worn())
  need((await repair(bench, mock, packets.missing)) === 'generate', 'missing tab: generating is chosen')
  need(await passes(bench), 'missing tab: repaired')
  const repaired = JSON.stringify(await worn())
  await page.evaluate('humanoit.travel(-1)')
  need(JSON.stringify(await worn()) === before, 'missing tab: Undo brings the defect back')
  await page.evaluate('humanoit.travel(1)')
  need(JSON.stringify(await worn()) === repaired, 'missing tab: Redo brings the repair back')
}

const oversize = async (bench: Readonly<Bench>): Promise<void> => {
  const {call, id, packets, send} = bench,
    mock = mockOf(packets.oversize)
  await send(packets.missing, id)
  const before = await state(bench),
    files = JSON.stringify(await call('list_projects'))
  const refusal = await failure(repair.bind(null, bench, mock, packets.missing))
  need(refusal === 'Error: Refused 50.0 mm', '125%: the 50 mm result is refused')
  need(mock.state.calls === 1, '125%: no retry')
  need((await state(bench)) === before, '125%: the outfit is unchanged')
  need(JSON.stringify(await call('list_projects')) === files, '125%: nothing was saved')
}

const open = async (page: Tab): Promise<void> => {
  await page.waitForFunction('window.humanoit && !humanoit.loading', null, {timeout: 120_000})
}

// Discovery works before pairing. Editing is refused until the editor grants control.
const refused = async (
  client: Readonly<Pick<Client, 'callTool' | 'listTools'>>,
  page: Tab
): Promise<void> => {
  const {tools} = await client.listTools(),
    {call} = editorSession(page, client),
    denied = call.bind(null, 'list_outfit', {})
  need(JSON.stringify(tools).includes('"humanoit_import_garment"'), 'stdio discovery lists the import tool')
  need((await failure(denied)) !== '', 'the outfit is refused before pairing')
  await call('pair', {code: await pairingCode(page, mcpPort, {control: false, files: false}), port: mcpPort})
  need((await failure(denied)) !== '', 'the outfit is refused without control')
}

const granted = async (page: Tab, home: string): Promise<Readonly<{client: Client; session: Session}>> => {
  const client = await connect(home),
    session = editorSession(page, client),
    code = await pairingCode(page, mcpPort, {capture: true, files: true})
  await session.call('pair', {code, port: mcpPort})
  return {client, session}
}

// Save, reload, reopen with a new MCP process, then compare and watch three motion samples.
const reopen = async (
  bench: Readonly<Bench>,
  client: Readonly<Pick<Client, 'close'>>,
  home: string
): Promise<Client> => {
  const {call, page, worn} = bench,
    saved = JSON.stringify(await worn()),
    {file} = await call('save_project', {name: 'Necklace QA'})
  await client.close()
  await page.reload({timeout: 120_000})
  await open(page)
  const next = await granted(page, home)
  await next.session.call('open_project', {name: file})
  const reopened = {...bench, ...next.session}
  need(JSON.stringify(await reopened.worn()) === saved, 'the saved project reopens with the repair')
  need(await passes(reopened), 'the reopened necklace passes the final comparison')
  const moved = z
    .object({drift: z.number(), layers: z.number(), samples: z.number(), travel: z.number()})
    .parse(await page.evaluate(driftScript))
  globalThis.process.stdout.write(`Motion ${JSON.stringify(moved)} (mm)\n`)
  need(moved.samples === 3 && moved.layers === 2 && moved.travel > 0.1, 'the joint moved in three samples')
  need(moved.drift < 0.01, 'rigid parts drift less than 0.01 mm from their joint')
  return next.client
}

const scenarios = async (page: Tab, packets: Packets, home: string): Promise<void> => {
  const first = await connect(home)
  await refused(first, page)
  await first.close()
  const {client, session} = await granted(page, home)
  await session.send(packets.neighbor)
  const id = z.string().parse((await session.send(packets.intact))['added'])
  // Frozen before any defect: the landmarks, all three reference views and the color.
  const approved = await look(page, id),
    {layers} = outfitShape.parse(await session.call('list_outfit')),
    color = z.string().parse(layers.find(layer => layer.id === id)?.color),
    bench = {...session, approved, color, id, packets, page}
  need(approved.measured.passed, 'the reference landmarks are within 1 mm')
  const neighbors = await others(bench)
  await noop(bench)
  await shift(bench)
  await dye(bench)
  const mock = mockOf(packets.intact)
  await missingTab(bench, mock)
  const current = {...bench, ...editorSession(page, await reopen(bench, client, home))}
  need((await repair(current, mock, packets.intact)) === 'none', 'reopened: nothing left to repair')
  need(mock.state.calls === 1, 'missing tab: exactly one generator call, counted after reopening')
  await oversize(current)
  need((await others(current)) === neighbors, 'the neighbor never changed')
}

const run = async (packets: Packets, home: string): Promise<void> => {
  // Without it the projects plugin would save into your own Projects folder.
  if ((globalThis.process.env['HUMANOIT_PROJECTS'] ?? '') === '') {
    throw new Error('Set HUMANOIT_PROJECTS to a temporary folder. scripts/qa/necklace.sh does.')
  }
  const server = await createServer({
    cacheDir: `node_modules/.vite-humanoit-${String(port)}`,
    mode: 'petite',
    plugins: [Object.assign({enforce: 'pre' as const}, projects)],
    server: {port, strictPort: true}
  })
  let browser: Browser | undefined
  try {
    browser = await chromium.launch({args: ['--enable-unsafe-swiftshader'], channel: 'msedge'})
    await server.listen()
    const page = await browser.newPage({reducedMotion: 'reduce', serviceWorkers: 'block'}),
      outside = await guard(page)
    await page.goto(`${origin}/editor?qa=1&preset=asian&motion=off`, {timeout: 120_000})
    await open(page)
    await scenarios(page, packets, home)
    need(
      outside.length === 0,
      `the browser page asked for nothing outside this computer ${outside.join(' ')}`
    )
  } finally {
    await Promise.all(
      clients.map(async client => {
        await client.close()
      })
    )
    await browser?.close()
    await server.close()
  }
}

const main = async (): Promise<void> => {
  const [, , mode = '', argument = ''] = globalThis.process.argv
  if (mode === 'fixture') {
    globalThis.process.stdout.write(fixture(argument))
    return
  }
  let text = ''
  for await (const chunk of globalThis.process.stdin) {
    text += String(chunk)
  }
  const [intact, neighbor, shifted, corrected, missing, oversized] = z
    .tuple([z.string(), z.string(), z.string(), z.string(), z.string(), z.string()])
    .parse(text.trim().split('\n'))
  await run({corrected, intact, missing, neighbor, oversize: oversized, shifted}, argument)
}

main().catch((error: unknown) => {
  globalThis.process.stderr.write(`${String(error)}\n`)
  globalThis.process.exitCode = 1
})
