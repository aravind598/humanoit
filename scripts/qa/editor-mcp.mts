// Shared by the editor checks that drive one Humanoit tab through its own MCP server.
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import type {Page} from 'playwright-core'
import {z} from 'zod'

const layer = z.looseObject({geometry: z.unknown().optional(), id: z.string()}),
  sentPacket = z.object({items: z.tuple([z.object({geometry: z.unknown()})])}),
  wardrobe = z.object({items: z.array(layer.readonly()).readonly()}).readonly(),
  reply = z.object({
    content: z.array(z.looseObject({text: z.string().optional()})),
    isError: z.boolean().optional(),
    structuredContent: z.record(z.string(), z.unknown()).optional()
  }),
  chunkSize = 49_152

type Wardrobe = z.infer<typeof wardrobe>
type Result = Record<string, unknown>
type Call = (name: string, args?: Readonly<Record<string, unknown>>) => Promise<Result>

const need = (ok: boolean, what: string): void => {
  if (!ok) {
    throw new Error(what)
  }
  globalThis.process.stdout.write(`PASS ${what}\n`)
}

// Runs in the editor. Each rigid layer is read in its joint's frame at three moments of the idle routine.
// The routine draws its own meshes and hides the standing layers, so the frame's preview meshes are read.
const driftScript = `(async () => {
  const {motion, runtime, stage, s} = humanoit, update = stage.update, samples = []
  let frame
  stage.update = (model, ...rest) => update((frame = model), ...rest)
  const worn = id => s.wardrobe.items.find(item => item.id === id && item.type === 'projectProp')
  const read = () => frame.preview.group.children.filter(mesh => worn(mesh.userData.previewGarmentId)).map(mesh => {
    const item = worn(mesh.userData.previewGarmentId), id = runtime.root.jointNames.indexOf(item.geometry.anchor),
      spare = () => mesh.position.clone(),
      joint = spare().fromArray(frame.joints, id * 3).applyMatrix4(stage.figure.group.matrixWorld),
      turn = stage.figure.group.getWorldQuaternion(mesh.quaternion.clone())
        .multiply(mesh.quaternion.clone().fromArray(frame.rotations, id * 4)).invert()
    mesh.updateWorldMatrix(true, false)
    const points = Array.from({length: mesh.geometry.getAttribute('position').count}, (_, at) =>
      mesh.getVertexPosition(at, spare()).applyMatrix4(mesh.matrixWorld).sub(joint).applyQuaternion(turn))
    return {id: item.id, joint, points}
  })
  try {
    await motion.reviewGarments([0, 1.4, 3.6], () => {}, () => samples.push(read()))
  } finally {
    stage.update = update
  }
  const [first = [], ...later] = samples
  let drift = 0, travel = 0
  for (const sample of later) for (const [slot, {joint, points}] of sample.entries()) {
    travel = Math.max(travel, joint.distanceTo(first[slot].joint))
    for (const [at, point] of points.entries()) drift = Math.max(drift, point.distanceTo(first[slot].points[at]))
  }
  return {drift: drift * 1000, layers: first.length, samples: samples.length, travel: travel * 1000}
})()`

// One stdio MCP server process whose saved state stays in `home`.
const connectClient = async (origin: string, home: string): Promise<Client> => {
  const client = new Client({name: 'editor-qa', version: '1.0.0'})
  await client.connect(
    new StdioClientTransport({
      args: ['mcp/server.mjs', origin],
      command: globalThis.process.execPath,
      env: {HOME: home, LOCALAPPDATA: home, USERPROFILE: home, XDG_CONFIG_HOME: home}
    })
  )
  return client
}

// Lets the editor in `page` accept one MCP client with these grants, and returns the code that client pairs with.
// Any earlier pairing is dropped first: `enable` does nothing while one is active.
const pairingCode = async (
  page: Readonly<Pick<Page, 'evaluate'>>,
  mcpPort: number,
  {
    control = true,
    capture = false,
    files = true
  }: Readonly<{capture?: boolean; control?: boolean; files?: boolean}> = {}
): Promise<string> => {
  const line = String(
      await page.evaluate(
        `humanoit.assistant.disable(),humanoit.assistant.enable(${String(control)},{port:${String(mcpPort)}},${JSON.stringify({capture, files})}),humanoit.assistant.pairingLine()`
      )
    ),
    code = /with code (?<code>[a-f0-9-]+)/u.exec(line)?.groups?.code
  need(typeof code === 'string', 'the editor offers a pairing code')
  return code ?? ''
}

const callFor =
  (client: Readonly<Pick<Client, 'callTool'>>): Call =>
  async (name, args = {}) => {
    const {content, isError, structuredContent} = reply.parse(
      await client.callTool({arguments: args, name: `humanoit_${name}`})
    )
    if (isError === true) {
      throw new Error(`${name}: ${content[0]?.text ?? ''}`)
    }
    return structuredContent ?? {}
  }

// Chunks must arrive in order, so each one follows the reply to the last.
const upload = async (
  call: Call,
  data: string,
  args: Readonly<Record<string, unknown>>,
  offset = 0
): Promise<Result> => {
  const final = offset + chunkSize >= data.length,
    chunk = {data: data.slice(offset, offset + chunkSize), final, offset},
    result = await call('import_garment', {...args, chunk})
  return final ? result : upload(call, data, args, offset + chunkSize)
}

const editorSession = (
  page: Readonly<Pick<Page, 'evaluate'>>,
  client: Readonly<Pick<Client, 'callTool'>>
): Readonly<{
  call: Call
  send: (packet: string, replace?: string) => Promise<Result>
  worn: () => Promise<Wardrobe>
}> => {
  const call = callFor(client),
    worn = async (): Promise<Wardrobe> =>
      wardrobe.parse(JSON.parse(String(await page.evaluate('JSON.stringify(humanoit.s.wardrobe)')))),
    // The worn layer must hold exactly the mesh that was sent.
    wears = async (packet: string, id: string): Promise<void> => {
      const {
          items: [sent]
        } = sentPacket.parse(JSON.parse(packet)),
        layers = await worn(),
        held = layers.items.find(item => item.id === id)
      need(JSON.stringify(held?.geometry) === JSON.stringify(sent.geometry), 'the layer wears the sent mesh')
    },
    send = async (packet: string, replace?: string): Promise<Result> => {
      const data = globalThis.Buffer.from(packet).toString('base64'),
        {version} = await call('list_outfit'),
        result = await upload(call, data, {
          format: 'garment.json',
          version,
          ...(typeof replace === 'string' && {replace})
        })
      await wears(packet, replace ?? z.string().parse(result['added']))
      return result
    }
  return {call, send, worn}
}

export {connectClient, driftScript, editorSession, need, pairingCode}
