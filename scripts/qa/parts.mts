// Part workflow check. scripts/qa/parts.sh runs it: once per fixture, then once with the converted packets.
import {BufferGeometry, Float32BufferAttribute, SphereGeometry} from 'three'
import type {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {connectClient, driftScript, editorSession, need, pairingCode} from './editor-mcp.mts'
import {type Browser, chromium} from 'playwright-core'
import {createServer} from 'vite'
import {projects} from '../../services/projects.mjs'
import {writeGlb} from '../../src/rig/sparse.js'
import {z} from 'zod'

const port = 15_893,
  mcpPort = 25_867,
  origin = `http://127.0.0.1:${String(port)}`

type Numbers = readonly number[]
interface Shape {
  readonly indices: Numbers
  readonly name: string
  readonly points: Numbers
}

const quads = (width: number): Numbers => {
  const corners = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 0],
    [1, 1],
    [0, 1]
  ]
  return corners.flatMap(([across = 0, up = 0]: Numbers) => [(across - 0.5) * width, 0.08 + up * 0.016, 0.2])
}

/** A seamless ball in front of the head joint, in metres. */
const ball = (): BufferGeometry => {
  const source = new SphereGeometry(0.05, 24, 16)
  return new BufferGeometry()
    .setAttribute('position', new Float32BufferAttribute(source.getAttribute('position').array, 3))
    .setIndex(source.getIndex())
    .translate(0, 0.1, 0.25)
}

const glb = (meshes: readonly Readonly<Shape>[]): Uint8Array => {
  const chunks: Uint8Array[] = [],
    accessors: object[] = [],
    bufferViews: object[] = []
  let byteOffset = 0
  for (const {indices, points} of meshes) {
    for (const [values, type] of [
      [Float32Array.from(points), 'VEC3'],
      [Uint32Array.from(indices), 'SCALAR']
    ] as const) {
      bufferViews.push({buffer: 0, byteLength: values.byteLength, byteOffset})
      accessors.push({
        bufferView: accessors.length,
        componentType: type === 'VEC3' ? 5126 : 5125,
        count: type === 'VEC3' ? values.length / 3 : values.length,
        type
      })
      chunks.push(new Uint8Array(values.buffer))
      byteOffset += values.byteLength
    }
  }
  return writeGlb(
    {
      accessors,
      asset: {version: '2.0'},
      bufferViews,
      buffers: [{byteLength: byteOffset}],
      materials: [{pbrMetallicRoughness: {baseColorFactor: [0.8, 0.1, 0.1, 1], metallicFactor: 0}}],
      meshes: Array.from(meshes, (_mesh, at) => {
        const POSITION = at * 2
        return {primitives: [{attributes: {POSITION}, indices: POSITION + 1, material: 0}]}
      }),
      nodes: meshes.map(({name}, mesh) => ({mesh, name})),
      scene: 0,
      scenes: [{nodes: meshes.map((_mesh, at) => at)}]
    },
    globalThis.Buffer.concat(chunks)
  )
}

const fixture = (name: string): Uint8Array => {
  if (name === 'seamless') {
    const shape = ball()
    return glb([
      {
        indices: Array.from(shape.getIndex()?.array ?? []),
        name,
        // The poles repeat with rounding noise, and the join compares exact positions.
        points: Array.from(shape.getAttribute('position').array, value => Number(value.toFixed(6)))
      }
    ])
  }
  const flat = [0, 1, 2, 3, 4, 5]
  return glb([
    {indices: flat, name: 'Headpiece', points: quads(0.16)},
    {indices: flat, name: 'Cross', points: quads(name === 'reference' ? 0.076 : 0.056)}
  ])
}

// Lift every point that is off the cut. The open rim must stay where it was.
const rebuild = (text: string): string => {
  const piece = z.looseObject({indices: z.array(z.number()), positions: z.array(z.number())}),
    item = z.looseObject({geometry: z.looseObject({parts: z.tuple([piece])})}),
    packet = z.looseObject({items: z.tuple([item])}).parse(JSON.parse(text)),
    [{geometry}] = packet.items,
    [{indices, positions}] = geometry.parts,
    point = (corner: number): string => String(positions.slice(corner * 3, corner * 3 + 3)),
    uses = new Map<string, number>()
  for (const [at, corner] of indices.entries()) {
    const next = indices[at % 3 === 2 ? at - 2 : at + 1] ?? corner,
      key = [point(corner), point(next)].toSorted().join('|')
    uses.set(key, (uses.get(key) ?? 0) + 1)
  }
  const rim = new Set([...uses.keys()].filter(key => uses.get(key) === 1).flatMap(key => key.split('|')))
  geometry.parts[0].positions = positions.map((value, at) =>
    at % 3 === 1 && !rim.has(point(Math.floor(at / 3))) ? value + 4 : value
  )
  return JSON.stringify(packet)
}

// The part preview: save one face mask assembled, then exploded. parts.sh converts and compares the two.
const preview = async (browser: Readonly<Pick<Browser, 'newPage'>>, home: string): Promise<void> => {
  const server = await createServer({
    configFile: 'scripts/fit/part-review.config.ts',
    root: 'scripts/fit'
  })
  try {
    await server.listen()
    const page = await browser.newPage({reducedMotion: 'reduce'}),
      status = page.locator('#mask'),
      link = page.getByRole('link', {name: 'Save mask'}),
      canvas = page.locator('canvas')
    await page.goto('http://127.0.0.1:5851/part-review.html')
    await page.getByLabel('Local GLB').setInputFiles(`${home}/authored.glb`)
    await page.getByText(/^2 parts/u).waitFor()
    await page.locator('select').selectOption('node:0/primitive:0')
    await page.getByLabel('Face numbers').fill('0')
    const save = async (view: string): Promise<void> => {
      await page.getByRole('button', {name: 'Check mask'}).click()
      await status.filter({hasText: /^Checked/u}).waitFor()
      const [download] = await Promise.all([page.waitForEvent('download'), link.click()])
      await download.saveAs(`${home}/${view}.mask.json`)
    }
    const still = await canvas.screenshot()
    await save('assembled')
    await page.getByRole('button', {name: 'Explode'}).click()
    need(!still.equals(await canvas.screenshot()), 'Explode moved the parts')
    await save('exploded')
    await page.close()
  } finally {
    await server.close()
  }
}

const run = async (packets: readonly string[], home: string): Promise<void> => {
  // Without it the projects plugin would save into your own Projects folder.
  if ((globalThis.process.env['HUMANOIT_PROJECTS'] ?? '') === '') {
    throw new Error('Set HUMANOIT_PROJECTS to a temporary folder. scripts/qa/parts.sh does.')
  }
  const [headpiece = '', short = '', long = '', whole = '', joined = ''] = packets,
    server = await createServer({
      // Its own cache, so a running editor keeps its prebundled chunks.
      cacheDir: `node_modules/.vite-humanoit-${String(port)}`,
      mode: 'petite',
      plugins: [
        // Petite mode has no project files. HUMANOIT_PROJECTS names the temporary folder.
        Object.assign({enforce: 'pre' as const}, projects)
      ],
      server: {port, strictPort: true}
    })
  let client: Client | undefined, browser: Browser | undefined
  try {
    browser = await chromium.launch({args: ['--enable-unsafe-swiftshader'], channel: 'msedge'})
    await preview(browser, home)
    await server.listen()
    const page = await browser.newPage({reducedMotion: 'reduce', serviceWorkers: 'block'})
    await page.goto(`${origin}/editor?qa=1&preset=asian&motion=off`, {timeout: 120_000})
    await page.waitForFunction('window.humanoit && !humanoit.loading', null, {timeout: 120_000})
    client = await connectClient(origin, home)
    const {call, send, worn} = editorSession(page, client)
    await call('pair', {code: await pairingCode(page, mcpPort), port: mcpPort})
    await send(headpiece)
    const {added} = await send(short),
      bar = z.string().parse(added),
      before = await worn(),
      digests = async (): Promise<string> => JSON.stringify((await call('digest_outfit'))['layers']),
      first = await digests(),
      swapped = await send(long, bar),
      after = await worn()
    need(
      JSON.stringify(after.items.filter(item => item.id !== bar)) ===
        JSON.stringify(before.items.filter(item => item.id !== bar)),
      'replacing the bar leaves its neighbors unchanged'
    )
    need(JSON.stringify(after) !== JSON.stringify(before), 'the 76 mm bar replaced the 56 mm bar')
    need((await digests()) !== first, 'the digests show the replacement')
    await call('restore_layer', {id: bar, version: swapped.version})
    need(JSON.stringify(await worn()) === JSON.stringify(before), 'restore is exact')
    need((await digests()) === first, 'restore brings every digest back')
    let refusal = ''
    try {
      await call('adjust_garment', {id: bar, version: swapped.version, visible: false})
    } catch (error) {
      refusal = String(error)
    }
    need(refusal.includes('Outfit changed'), 'a stale version is refused')
    need(JSON.stringify(await worn()) === JSON.stringify(before), 'the refused edit changed nothing')
    await send(long, bar)
    await page.evaluate('humanoit.travel(-1)')
    need(JSON.stringify(await worn()) === JSON.stringify(before), 'one Undo reverts the replacement')
    const shell = z.string().parse((await send(whole)).added),
      masked = await worn()
    await send(joined, shell)
    const rejoined = await worn()
    need(
      JSON.stringify(rejoined.items.filter(item => item.id !== shell)) ===
        JSON.stringify(masked.items.filter(item => item.id !== shell)),
      'joining the shell leaves its neighbors unchanged'
    )
    const moved = z
      .object({drift: z.number(), layers: z.number(), samples: z.number(), travel: z.number()})
      .parse(await page.evaluate(driftScript))
    globalThis.process.stdout.write(`Motion ${JSON.stringify(moved)} (mm)\n`)
    // A still joint would prove nothing.
    need(moved.samples === 3 && moved.layers === 3 && moved.travel > 0.1, 'the joint moved in three samples')
    need(moved.drift < 0.01, 'rigid parts drift less than 0.01 mm from their joint')
    const saved = JSON.stringify(await worn()),
      {file} = await call('save_project', {name: 'Parts QA'}),
      copy = await call('save_project', {expectedFile: file, mode: 'checkpoint', name: 'Parts copy'})
    await call('adjust_garment', {id: shell, version: (await call('list_outfit')).version, visible: false})
    await call('open_project', {name: copy.file})
    need(JSON.stringify(await worn()) === saved, 'the copy reopens from disk with the joined layer')
  } finally {
    await client?.close()
    await browser?.close()
    await server.close()
  }
}

const main = async (): Promise<void> => {
  const [, , name = '', home = ''] = globalThis.process.argv
  if (name !== 'run' && name !== 'rebuild') {
    globalThis.process.stdout.write(fixture(name))
    return
  }
  let text = ''
  for await (const chunk of globalThis.process.stdin) {
    text += String(chunk)
  }
  if (name === 'rebuild') {
    globalThis.process.stdout.write(rebuild(text))
    return
  }
  await run(text.trim().split('\n'), home)
}

main().catch((error: unknown) => {
  globalThis.process.stderr.write(`${String(error)}\n`)
  globalThis.process.exitCode = 1
})
