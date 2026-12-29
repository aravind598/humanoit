/**
 * @typedef {Readonly<{id: string, against?: string, expectedLayout?: string, extra?: boolean, path?: string}>} Request
 * @typedef {Readonly<{after: (cleanup: () => void) => void}>} Context
 * @typedef {Readonly<object>} Editor
 * @typedef {Readonly<Pick<NonNullable<StdioClientTransport['stderr']>, 'off' | 'on'>>} Pipe
 * @typedef {Readonly<{add: unknown, outlines: () => unknown[], tick: () => void}>} Display
 * @typedef {Readonly<{
 *   append: unknown,
 *   parts: readonly Part[],
 *   points: () => unknown,
 *   remove: () => unknown,
 *   setAttribute: unknown,
 *   style: Readonly<object>
 * }>} Part
 */

import {BoxGeometry, BufferGeometry, Group, Mesh, MeshBasicMaterial, OrthographicCamera, Vector3} from 'three'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import assert from 'node:assert/strict'
import {bindMessage} from './audit-mcp-address.mts'
import {chooseBridgePort} from '../../companion/main.mjs'
import {editorSession} from '../../src/automation/session.js'
import {fiberState, lightFibers} from '../../src/portrait/fiber-light.js'
import {highlightFaces, locateFaces} from '../../src/automation/quality-highlight.js'
import {mcpPorts} from '../../companion/ports.mjs'
import {mergeVertices} from 'three/addons/utils/BufferGeometryUtils.js'
import {runEditorCommand} from '../../src/automation/editor.js'
import test, {mock} from 'node:test'
import {z} from 'zod'
import {settings, style} from '../../src/hair-studio/curves.js'
import {usePageReader} from '../../src/platform/pack-reader.js'

const anEntry = z.looseObject({layout: z.string().optional()}),
  answer = z.looseObject({components: z.array(anEntry), findings: z.array(z.unknown())}),
  /** @type {(ctx: Editor, components: readonly Request[], access?: string) => Promise<unknown>} */
  audit = async (ctx, components, access = 'control') => {
    /** @type {unknown} */
    const result = await runEditorCommand(ctx, access, 'humanoit_audit_character', {components})
    return result
  },
  /** @type {(port: number, result: unknown) => boolean} */
  busyPort = (port, result) => {
    const message = z.object({
        text: z.string().startsWith(`MCP port ${String(port)} is already in use.`),
        type: z.literal('text')
      }),
      response = z.object({content: z.tuple([message]), isError: z.literal(true)})
    return response.safeParse(result).success
  },
  /** @type {(low: number, high: number) => number[][]} */
  cube = (low, high) => [
    [low, low, low],
    [high, high, high]
  ],
  // A closed body, and a box with one corner inside it.
  editor = () => {
    const body = mergeVertices(new BoxGeometry().deleteAttribute('normal').deleteAttribute('uv')),
      group = new Group(),
      half = 0.5,
      material = new MeshBasicMaterial(),
      mesh = new Mesh(body, material),
      state = {
        body: {},
        files: {folderId: 'audit'},
        origin: {id: 'audit'},
        pending: false,
        redo: [{engine: 'epic'}],
        stage: {figure: {geometry: body, group, mesh}},
        undo: [{engine: 'epic'}]
      }
    group.add(mesh, new Mesh(new BoxGeometry().translate(half, half, half), material))
    group.updateMatrixWorld()
    // `s` is the editor's own field name.
    Reflect.set(state, 's', {engine: 'epic', look: {}})
    return state
  },
  // Stands in for a browser global until the test ends.
  /** @type {(context: Context, name: string, value: unknown) => void} */
  fake = (context, name, value) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, {configurable: true, value, writable: true})
    context.after(() => {
      Reflect.deleteProperty(globalThis, name)
      if (typeof original === 'object') {
        Object.defineProperty(globalThis, name, original)
      }
    })
  },
  // Unpublished origin of the fake tab. Nothing listens there.
  host = 'http://127.0.0.1:5850',
  nativeSocket = globalThis.WebSocket,
  /**
   * A port check cannot reserve a port. Wait for the child to confirm its own bind before opening a socket.
   * @type {(context: Context, pipe: Pipe | null, open: (url: string) => unknown) => (url: string) => unknown}
   */
  nodeTab = (context, pipe, open) => {
    // A short confirmation may span chunks. Retain only enough text to match its complete line.
    const limit = 64,
      signal = {tail: ''},
      receive = (/** @type {unknown} */ chunk) => {
        signal.tail = (signal.tail + String(chunk)).slice(-limit)
      }
    assert.ok(pipe)
    pipe.on('data', receive)
    context.after(() => {
      pipe.off('data', receive)
    })
    return function connect(url) {
      if (signal.tail.endsWith(`\naudit-bound ${new globalThis.URL(url).origin}\n`)) {
        signal.tail = ''
        return open(url)
      }
      // Signal a closed socket so the editor can retry a slow bind without sending a request.
      const waiting = {onclose: () => undefined, readyState: nativeSocket.CLOSED}
      globalThis.queueMicrotask(() => {
        waiting.onclose()
      })
      return waiting
    }
  },
  /** @type {(context: Context, pipe: Pipe | null) => void} */
  openTab = (context, pipe) => {
    // Node sends no Origin header by itself, and the bridge accepts only the editor's.
    const prefs = new Map(),
      socket = nodeTab(context, pipe, url =>
        Reflect.construct(nativeSocket, [url, {headers: {origin: host}}])
      )
    // The editor also reads the socket state constants from the constructor.
    Object.setPrototypeOf(socket, nativeSocket)
    fake(context, 'document', {querySelector: () => false})
    fake(context, 'localStorage', {getItem: prefs.get.bind(prefs), setItem: prefs.set.bind(prefs)})
    fake(context, 'location', {origin: host})
    fake(context, 'window', new globalThis.EventTarget())
    fake(context, 'WebSocket', socket)
  },
  /**
   * @type {(
   *   client: Readonly<{callTool: Client['callTool']}>,
   *   assistant: Readonly<Pick<ReturnType<typeof editorSession>, 'disable' | 'enable' | 'pairingLine'>>,
   *   ports?: readonly number[]
   * ) => Promise<unknown>}
   */
  pair = async (client, assistant, ports = mcpPorts.slice(1).toReversed()) => {
    // Check by binding locally before enabling the tab. Skip the first port, the standalone assistant's default.
    const port = await chooseBridgePort([...ports])
    if (port === undefined) {
      assert.fail('No spare MCP port for the audit test.')
    }
    assistant.enable(true, {port})
    const ask = await assistant.pairingLine(),
      code = String(/(?<=with code )[a-f0-9-]+/u.exec(ask)),
      result = await client.callTool({arguments: {code, port}, name: 'humanoit_pair'})
    if (!busyPort(port, result)) {
      return result
    }
    // Another run bound the port after our check. Cancel the pending connection before switching ports.
    assistant.disable()
    const retry = await pair(client, assistant, ports.slice(ports.indexOf(port) + 1))
    return retry
  },
  sleeve = {against: 'body', id: 'figure/1'},
  // A document that keeps what is appended to it, and frames that run only when asked.
  /** @type {(context: Context) => Display} */
  display = context => {
    /** @type {Set<Part>} */
    const drawn = new Set(),
      /** @type {Map<number, () => void>} */
      frames = new Map(),
      numbers = {frame: 0},
      element = () => {
        const attributes = new Map(),
          /** @type {Part[]} */
          parts = [],
          /** @type {Part} */
          node = {
            append: parts.push.bind(parts),
            parts,
            points: attributes.get.bind(attributes, 'points'),
            remove: () => drawn.delete(node),
            setAttribute: attributes.set.bind(attributes),
            style: {}
          }
        return node
      }
    fake(context, 'document', {createElementNS: element, querySelector: () => false})
    fake(context, 'requestAnimationFrame', (/** @type {() => void} */ callback) => {
      numbers.frame += 1
      frames.set(numbers.frame, callback)
      return numbers.frame
    })
    fake(context, 'cancelAnimationFrame', frames.delete.bind(frames))
    mock.timers.enable({apis: ['setTimeout']})
    context.after(() => {
      mock.timers.reset()
    })
    return {
      add: drawn.add.bind(drawn),
      outlines: () => [...drawn].flatMap(svg => svg.parts.map(part => part.points())),
      tick: () => {
        const due = [...frames.values()]
        frames.clear()
        for (const frame of due) {
          frame()
        }
      }
    }
  },
  // One triangle in a holder at `figure/2/0`, seen head on: a metre is 100 pixels.
  stage = (/** @type {unknown} */ after) => {
    const ctx = editor(),
      camera = new OrthographicCamera(-2, 2, 2, -2),
      canvas = {after, clientHeight: 400, clientWidth: 400, isConnected: true},
      points = [new Vector3(), new Vector3(1, 0, 0), new Vector3(0, 1, 0)],
      holder = new Group(),
      mesh = new Mesh(new BufferGeometry().setFromPoints(points), new MeshBasicMaterial()),
      assistant = {control: true, enabled: true},
      motion = {playing: false}
    camera.position.z = 5
    camera.updateMatrixWorld()
    holder.add(mesh)
    ctx.stage.figure.group.add(holder)
    ctx.stage.figure.group.updateMatrixWorld()
    Object.assign(ctx.stage, {camera, renderer: {domElement: canvas}})
    Object.assign(ctx, {assistant, motion})
    return {assistant, camera, canvas, ctx, holder, mesh, motion}
  },
  /** @type {(ctx: Editor, query: object, access?: string) => Promise<unknown>} */
  highlight = async (ctx, query, access = 'control') => {
    /** @type {unknown} */
    const result = await runEditorCommand(ctx, access, 'humanoit_highlight_faces', query)
    return result
  },
  /** @type {(ctx: Editor) => Promise<{expectedLayout: string, faces: number[], id: string}>} */
  triangle = async ctx => {
    const {
      components: [{layout: expectedLayout = ''} = {}]
    } = answer.parse(await audit(ctx, [{id: 'figure/2/0'}]))
    return {expectedLayout, faces: [0], id: 'figure/2/0'}
  },
  /** @type {() => StdioClientTransport} */
  stdio = () => {
    // A file where the server's data folder would go, so no pairing record can be written.
    const nowhere = 'package.json'
    return new StdioClientTransport({
      args: ['--import', './tests/platform/audit-mcp-ready.mjs', 'mcp/server.mjs', host],
      command: globalThis.process.execPath,
      env: {HOME: nowhere, LOCALAPPDATA: nowhere, USERPROFILE: nowhere, XDG_CONFIG_HOME: nowhere},
      stderr: 'pipe'
    })
  }

await test(
  'a sleeve crossing the body is reported in request order with bounds and layouts',
  /** @param {Context} context - Restores globals. */
  async context => {
    fake(context, 'document', {querySelector: () => false})
    const ctx = editor(),
      first = await audit(ctx, [sleeve, {id: 'body'}]),
      half = 0.5,
      none = 0,
      one = 1,
      {
        components: [{layout: crossing = ''} = {}, {layout: whole = ''} = {}]
      } = answer.parse(first)
    assert.partialDeepStrictEqual(first, {
      components: [
        {
          bounds: cube(none, one),
          codes: ['uvOverlap', 'contact', 'penetration'],
          id: 'figure/1',
          unknown: ['invalidWeights']
        },
        {bounds: cube(-half, half), codes: [], id: 'body', unknown: ['invalidWeights', 'uvOverlap']}
      ],
      findings: [
        {code: 'uvOverlap', request: none},
        {code: 'contact', request: none},
        {code: 'penetration', request: none}
      ]
    })
    assert.ok(crossing)
    assert.ok(whole)
    assert.deepEqual(
      await audit(ctx, [
        {against: 'body', expectedLayout: crossing, id: 'figure/1'},
        {expectedLayout: whole, id: 'body'}
      ]),
      first
    )
  }
)

await test(
  'a finding gives the corners of its faces in world metres',
  /** @param {Context} context - Restores globals. */
  async context => {
    fake(context, 'document', {querySelector: () => false})
    const ctx = editor(),
      shift = 10,
      // Three triangles fanned around the edge between vertices 0 and 1.
      /** @type {ReadonlyArray<readonly number[]>} */
      corners = [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0],
        [0, -1, 0],
        [0, 0, 1]
      ],
      /** @type {ReadonlyArray<readonly number[]>} */
      indices = [
        [0, 1, 2],
        [0, 1, 3],
        [0, 1, 4]
      ],
      prop = new BufferGeometry().setFromPoints(corners.map(corner => new Vector3().fromArray(corner)))
    prop.setIndex(indices.flat())
    const mesh = new Mesh(prop, new MeshBasicMaterial())
    mesh.position.x = shift
    ctx.stage.figure.group.add(mesh)
    ctx.stage.figure.group.updateMatrixWorld()
    const result = z
        .looseObject({
          findings: z.array(z.looseObject({code: z.string(), positions: z.unknown()}).readonly())
        })
        .parse(await audit(ctx, [{id: 'figure/2'}])),
      found = result.findings.find(finding => finding.code === 'nonManifold')
    assert.deepEqual(
      found?.positions,
      indices.map((vertices, face) => ({
        face,
        vertices,
        world: vertices.map(id =>
          new Vector3()
            .fromArray(corners.at(id) ?? [])
            .add(mesh.position)
            .toArray()
        )
      }))
    )
    const stale = z
      .looseObject({findings: z.unknown()})
      .parse(await audit(ctx, [{expectedLayout: 'old', id: 'figure/2'}]))
    assert.deepEqual(stale.findings, [])
    const unreadable = {face: 3, vertices: null, world: null}
    assert.deepEqual(locateFaces(ctx, 'figure/2', [unreadable.face]), [unreadable])
    assert.deepEqual(locateFaces(ctx, 'figure/9', [unreadable.face]), [unreadable])
    // The fitted body is read through its own branch.
    assert.partialDeepStrictEqual(locateFaces(ctx, 'body', [0]), [
      {vertices: Array.from(ctx.stage.figure.geometry.index?.array.slice(0, 3) ?? [])}
    ])
  }
)

await test(
  'changed, unknown and unaudited components are refused beside a valid one',
  /** @param {Context} context - Restores globals. */
  async context => {
    fake(context, 'document', {querySelector: () => false})
    const ctx = editor(),
      refused = await audit(ctx, [
        {against: 'body', expectedLayout: 'stale', id: 'figure/1'},
        {id: 'body'},
        {id: 'figure/9'},
        {expectedLayout: 'stale', id: 'figure'}
      ]),
      solo = answer.parse(await audit(ctx, [{id: 'body'}]))
    assert.partialDeepStrictEqual(refused, {findings: []})
    assert.deepEqual(answer.parse(refused).components, [
      {id: 'figure/1', unavailable: 'The layout changed. Inspect this ID again.'},
      ...solo.components,
      {id: 'figure/9', unavailable: 'Unknown component ID.'},
      {id: 'figure', unavailable: 'No audit for this component.'}
    ])
  }
)

await test(
  'malformed arguments, inspect access and a busy editor are refused',
  /** @param {Context} context - Restores globals. */
  async context => {
    fake(context, 'document', {querySelector: () => false})
    const ctx = editor(),
      tooMany = 5
    await Promise.all(
      [
        [],
        Array.from({length: tooMany}, () => sleeve),
        [{extra: true, id: 'body'}],
        [{id: 'body', path: 'a.glb'}]
      ].map(
        /** @param {readonly Request[]} components - Arguments the tool refuses. */
        async components => {
          await assert.rejects(audit(ctx, components), /Invalid editor arguments/u)
        }
      )
    )
    await assert.rejects(audit(ctx, [sleeve], 'inspect'), /Inspect only/u)
    ctx.pending = true
    await assert.rejects(audit(ctx, [sleeve]), /Finish the active edit/u)
  }
)

await test(
  'an audit changes neither the scene nor the editor state',
  /** @param {Context} context - Restores globals. */
  async context => {
    fake(context, 'document', {querySelector: () => false})
    const ctx = editor(),
      unchanged = JSON.stringify([ctx.stage.figure.group.toJSON(), Reflect.get(ctx, 's'), ctx.undo, ctx.redo])
    await audit(ctx, [sleeve, {id: 'body'}])
    assert.equal(
      JSON.stringify([ctx.stage.figure.group.toJSON(), Reflect.get(ctx, 's'), ctx.undo, ctx.redo]),
      unchanged
    )
  }
)

/** @param {Readonly<Pick<Group, 'add' | 'updateMatrixWorld'>>} group - Synthetic figure group. */
function gpuLashes(group) {
  // Register the renderer's GPU-pose state, but reject any attempted lazy CPU refresh.
  const geometry = new BufferGeometry().setFromPoints([
      new Vector3(),
      new Vector3(1, 0, 0),
      new Vector3(0, 1, 0),
      new Vector3(2, 0, 0)
    ]),
    mesh = new Mesh(geometry, new MeshBasicMaterial())
  geometry.setIndex([0, 1, 2, 0, 1, 3])
  lightFibers(mesh, {}, 'lash')
  /** @type {unknown} */
  const lighting = fiberState(mesh)
  assert.ok(lighting instanceof Object)
  Reflect.set(lighting, 'pose', {sync: () => assert.fail('Inspection must not refresh the CPU pose.')})
  group.add(mesh)
  group.updateMatrixWorld()
  return {geometry, lighting}
}

await test(
  'static GPU lashes and their neighboring audits are unavailable without refreshing the CPU pose',
  /** @param {Context} context - Restores globals. */
  async context => {
    fake(context, 'document', {querySelector: () => false})
    const ctx = editor(),
      {geometry, lighting} = gpuLashes(ctx.stage.figure.group),
      position = geometry.getAttribute('position'),
      stale = Array.from(position.array),
      id = 'figure/2',
      parts = [{id}, {against: id, id: 'body'}],
      unavailable = 'GPU-posed facial fibers have no validated current CPU positions.',
      expected = parts.map((/** @type {Readonly<Request>} */ part) => ({id: part.id, unavailable})),
      unmeasured = async () => {
        const result = answer.parse(await audit(ctx, parts))
        assert.deepEqual(result.components, expected)
        assert.deepEqual(result.findings, [])
      },
      /** @type {(query: Readonly<{id: string, audit?: boolean, against?: string}>) => Promise<unknown>} */
      inspect = async query => {
        /** @type {unknown} */
        const result = await runEditorCommand(ctx, 'control', 'humanoit_inspect_geometry', query)
        return result
      }
    // Fresh GPU geometry starts with zeros; a previous CPU cache can survive later pose edits.
    position.array.fill(0)
    const before = JSON.stringify([
      Reflect.get(ctx, 's'),
      ctx.undo,
      ctx.redo,
      ctx.stage.figure.group.toJSON()
    ])
    await unmeasured()
    await unmeasured()
    assert.partialDeepStrictEqual(await inspect({id, audit: true}), {rows: [{id, unavailable}]})
    assert.partialDeepStrictEqual(await inspect({id: 'body', against: id}), {
      rows: [{id: 'body', unavailable}]
    })
    assert.partialDeepStrictEqual(await inspect({id}), {
      rows: [{id, surface: 'CPU buffer', topology: {degenerate: 2}}]
    })
    assert.equal(
      JSON.stringify([Reflect.get(ctx, 's'), ctx.undo, ctx.redo, ctx.stage.figure.group.toJSON()]),
      before
    )
    position.array.set(stale)
    const after = JSON.stringify([Reflect.get(ctx, 's'), ctx.undo, ctx.redo, ctx.stage.figure.group.toJSON()])
    await unmeasured()
    await unmeasured()
    assert.partialDeepStrictEqual(await inspect({id}), {
      rows: [{id, surface: 'CPU buffer', topology: {degenerate: 1}}]
    })
    assert.equal(
      JSON.stringify([Reflect.get(ctx, 's'), ctx.undo, ctx.redo, ctx.stage.figure.group.toJSON()]),
      after
    )
    // A real CPU mesh is still measured; an audit of an old layout must not return a finding.
    Reflect.set(lighting, 'pose', false)
    assert.partialDeepStrictEqual(await audit(ctx, [{id}]), {
      findings: [{code: 'degenerate', component: id, observed: 1}]
    })
    assert.partialDeepStrictEqual(await audit(ctx, [{id, expectedLayout: 'old'}]), {
      components: [{id, unavailable: 'The layout changed. Inspect this ID again.'}],
      findings: []
    })
  }
)
await test(
  'a highlighted triangle follows the camera until cleared or expired, and changes nothing',
  /** @param {Context} context - Restores globals and timers. */
  async context => {
    const view = display(context),
      {camera, ctx} = stage(view.add),
      query = await triangle(ctx),
      state = () =>
        JSON.stringify([ctx.stage.figure.group.toJSON(), Reflect.get(ctx, 's'), ctx.undo, ctx.redo]),
      before = state()
    assert.deepEqual(await highlight(ctx, query), {shown: 1})
    assert.deepEqual(view.outlines(), ['200,200 300,200 200,100'])
    camera.position.x = 1
    camera.updateMatrixWorld()
    view.tick()
    assert.deepEqual(view.outlines(), ['100,200 200,200 100,100'])
    assert.deepEqual(await highlight(ctx, {}), {shown: 0})
    assert.deepEqual(view.outlines(), [])
    for (const {shown, x} of [
      {shown: 1, x: 2.5},
      {shown: 0, x: 9}
    ]) {
      camera.position.x = x
      camera.updateMatrixWorld()
      assert.deepEqual(highlightFaces(ctx, query), {shown})
      assert.equal(view.outlines().length, 1)
    }
    mock.timers.tick(14_999)
    assert.equal(view.outlines().length, 1)
    mock.timers.tick(1)
    assert.deepEqual(view.outlines(), [])
    assert.equal(state(), before)
  }
)

await test(
  'bad, partial and stale highlight requests are refused and keep the earlier outline',
  /** @param {Context} context - Restores globals and timers. */
  async context => {
    const view = display(context),
      {ctx} = stage(view.add),
      query = await triangle(ctx),
      {expectedLayout, faces, id} = query
    await highlight(ctx, query)
    /** @type {[object, RegExp][]} */
    const refusals = [
      [{...query, faces: [0, 0]}, /once/u],
      [{...query, faces: [1]}, /Unknown triangle/u],
      [{expectedLayout, faces}, /together/u],
      [{faces, id}, /together/u],
      [{expectedLayout, id}, /together/u],
      [{...query, expectedLayout: 'stale'}, /layout changed/u],
      [{...query, id: 'figure/9'}, /Unknown or unavailable/u],
      [{...query, id: 'figure/0'}, /Unknown or unavailable/u]
    ]
    for (const [refused, message] of refusals) {
      assert.throws(() => highlightFaces(ctx, refused), message)
    }
    await assert.rejects(
      highlight(ctx, {...query, faces: [0, 1, 2, 3, 4, 5, 6, 7, 8]}),
      /Invalid editor arguments/u
    )
    await assert.rejects(highlight(ctx, query, 'inspect'), /Inspect only/u)
    assert.equal(view.outlines().length, 1)
    await highlight(ctx, {})
  }
)

await test(
  'a changed, hidden or moving target and revoked control remove the outline',
  /** @param {Context} context - Restores globals and timers. */
  async context => {
    const view = display(context),
      {assistant, canvas, ctx, holder, mesh, motion} = stage(view.add),
      query = await triangle(ctx)
    /** @type {[object, object, object][]} - What to change, how, and how to undo it. */
    const changes = [
      [mesh.geometry.getAttribute('position').array, {3: 2}, {3: 1}],
      [mesh.position, {x: 1}, {x: 0}],
      [mesh, {visible: false}, {visible: true}],
      [holder, {visible: false}, {visible: true}],
      [canvas, {isConnected: false}, {isConnected: true}],
      [motion, {playing: true}, {playing: false}],
      [assistant, {control: false}, {control: true}],
      [assistant, {enabled: false}, {enabled: true}],
      [holder.children, {0: new Mesh()}, {0: mesh}]
    ]
    for (const [part, change, undo] of changes) {
      assert.deepEqual(highlightFaces(ctx, query), {shown: 1})
      view.tick()
      assert.equal(view.outlines().length, 1)
      Object.assign(part, change)
      holder.updateMatrixWorld()
      view.tick()
      assert.deepEqual(view.outlines(), [], JSON.stringify(change))
      Object.assign(part, undo)
      holder.updateMatrixWorld()
    }
    holder.visible = false
    await assert.rejects(highlight(ctx, query), /hidden/u)
    holder.visible = true
    motion.playing = true
    await assert.rejects(highlight(ctx, query), /clip is playing/u)
  }
)

await test('only a bound loopback address can confirm readiness', () => {
  const address = '127.0.0.1',
    port = Math.max(...mcpPorts),
    server = {
      address() {
        return this.bound
      },
      bound: {address, port}
    }
  assert.equal(bindMessage({server}), `\naudit-bound ws://127.0.0.1:${String(port)}\n`)
  for (const message of [undefined, null, {}, {server: null}, {server: {address: port}}]) {
    assert.equal(bindMessage(message), undefined)
  }
  for (const bound of [
    null,
    'pipe',
    {address: '::1', port},
    {address: '0.0.0.0', port},
    {address, port: 0},
    {address, port: 0.5},
    {address, port: 65_536},
    {address, port: String(port)}
  ]) {
    assert.equal(bindMessage({server: {address: () => bound}}), undefined)
  }
  const unreadable = () => {
    throw new Error('Closed listener')
  }
  assert.equal(bindMessage({server: {address: unreadable}}), undefined)
})

await test(
  'the tab waits for its own bridge to bind and consumes the confirmation once',
  /** @param {Context} context - Removes the pipe listener. */
  async context => {
    const closed = mock.fn(),
      connected = {},
      open = mock.fn(() => connected),
      origin = `ws://127.0.0.1:${String(Math.max(...mcpPorts))}`,
      {stderr} = stdio(),
      socket = nodeTab(context, stderr, open),
      waiting = socket(origin)
    assert.ok(stderr)
    assert.ok(typeof waiting === 'object' && waiting !== null)
    assert.partialDeepStrictEqual(waiting, {readyState: nativeSocket.CLOSED})
    Object.assign(waiting, {onclose: closed})
    await Promise.resolve()
    assert.equal(closed.mock.callCount(), 1)
    stderr.emit('data', '\naudit-bound ws://127.0.0.1:1\n')
    assert.notEqual(socket(origin), connected)
    stderr.emit('data', '\naudit-bound ')
    assert.notEqual(socket(origin), connected)
    stderr.emit('data', `${origin}\n`)
    assert.equal(socket(origin), connected)
    assert.notEqual(socket(origin), connected)
    assert.equal(open.mock.callCount(), 1)
  }
)

await test('only a bind collision on the selected MCP port warrants another pairing attempt', () => {
  const port = Math.max(...mcpPorts),
    content = [{text: `MCP port ${String(port)} is already in use. Keep the saved pairing.`, type: 'text'}]
  assert.equal(busyPort(port, {content, isError: true}), true)
  assert.equal(busyPort(port, {content}), false)
  assert.equal(busyPort(port - 1, {content, isError: true}), false)
  assert.equal(busyPort(port, {content: [{text: 'Pairing cancelled.', type: 'text'}], isError: true}), false)
})

await test(
  'a paired client resumes a named saved strand design without replacing it',
  /** @param {Context} context */ async context => {
    const channel = stdio()
    openTab(context, channel.stderr)
    // Supply an empty synthetic solver table using the existing local package reader, not private assets.
    usePageReader({
      tables: {
        'posing/solver-data.js': {
          drivers: [],
          twists: {},
          count: 0,
          packed: 'H4sIAAAAAAAAAwMAAAAAAAAAAAA='
        }
      }
    })
    context.after(() => {
      usePageReader(undefined)
    })
    const ctx = editor(),
      client = new Client({name: 'hair-resume-test', version: '1'}),
      session = editorSession(ctx),
      // Two synthetic straight guides. Their roots are fixed; the selected tip falls below the scalp.
      src = Float32Array.from({length: 2 * 72}, (_, index) => {
        const guide = Math.floor(index / 72),
          station = Math.floor((index % 72) / 3)
        return [guide === 0 ? -0.02 : 0.02, 1.7 - station * 0.011, 0.03].at(index % 3) ?? 0
      }),
      base = {src, strandOnly: true},
      roots = new Float32Array([...src.subarray(0, 3), ...src.subarray(72, 75)]),
      groom = {
        ...settings('custom'),
        strandOnly: true,
        pending: false,
        source: 'authored',
        fit: {
          scale: 100,
          height: 100,
          depth: 100,
          x: 0,
          y: 0,
          z: 0,
          pitch: 0,
          yaw: 0,
          parting: 0,
          follow: false
        },
        lockGroups: [
          {name: 'Left lock', guides: [0]},
          {name: 'Right lock', guides: [1]}
        ]
      },
      studio = {base, root: {visible: true}, styled: style(base, groom, roots)},
      initial = {
        engine: 'epic',
        look: {hair: 'studio', groom},
        attachments: {groom: {id: 'synthetic'}},
        head: {},
        wardrobe: {items: []}
      }
    let state = globalThis.structuredClone(initial)
    Reflect.set(ctx, 's', state)
    Reflect.set(ctx, 'saveId', 'original')
    Reflect.set(ctx.stage.figure, 'studio', studio)
    Reflect.set(ctx, 'edit', (/** @type {unknown} */ write) => {
      ctx.undo.push(globalThis.structuredClone(state))
      if (typeof write !== 'function') {
        throw new TypeError('Missing edit callback.')
      }
      Reflect.apply(write, undefined, [state])
      studio.styled = style(base, state.look.groom, roots)
    })
    /** @param {string} name @param {Readonly<Record<string, unknown>>} args */
    const call = async (name, args = {}) => {
      const result = await client.callTool({name, arguments: args})
      return result
    }
    const revision = z.object({
        structuredContent: z.object({revision: z.uuidv4(), groups: z.array(z.string())})
      }),
      measured = z.object({
        structuredContent: z.object({
          locks: z.array(
            z.object({name: z.string(), points: z.array(z.tuple([z.number(), z.number(), z.number()]))})
          )
        })
      }),
      resume = async () => revision.parse(await call('humanoit_resume_hair_fit')).structuredContent,
      measure = async () => {
        const result = await call('humanoit_measure_hair_guides')
        assert.notEqual(result.isError, true, JSON.stringify(result))
        return measured.parse(result).structuredContent.locks
      }
    try {
      await client.connect(channel)
      assert.match(JSON.stringify(await pair(client, session)), /"connected":true/u)
      assert.ok(
        (await client.listTools()).tools.some(
          /** @param {Readonly<{name: string, annotations?: Readonly<{readOnlyHint?: boolean | undefined}> | undefined}>} tool */
          tool => tool.name === 'humanoit_resume_hair_fit' && tool.annotations?.readOnlyHint === true
        )
      )
      const denied = await call('humanoit_resume_hair_fit')
      assert.equal(denied.isError, true)
      assert.match(JSON.stringify(denied), /allow project files/u)
      session.setPermission('files', true)
      const before = await measure()
      // A read must not discard a pending replacement proposal for this document.
      const pending = await call('humanoit_design_hair', {design: {family: 'bob'}})
      assert.ok(z.object({proposal: z.uuidv4()}).parse(pending.structuredContent).proposal)
      const blocked = await call('humanoit_resume_hair_fit')
      assert.equal(blocked.isError, true)
      assert.match(JSON.stringify(blocked), /pending hair proposal/u)
      assert.equal((await call('humanoit_resume_hair_fit')).isError, true)
      assert.deepEqual(await measure(), before)
      assert.equal(ctx.undo.length, 1)
      // Reopen past the proposal, then isolate revision expiry across a second document switch.
      state = globalThis.structuredClone(initial)
      Reflect.set(ctx, 's', state)
      const original = await resume()
      assert.deepEqual(original.groups, ['Left lock', 'Right lock'])
      assert.equal(ctx.undo.length, 1)
      state = globalThis.structuredClone(initial)
      Reflect.set(ctx, 's', state)
      Reflect.set(ctx, 'saveId', 'reopened')
      const stale = await call('humanoit_fit_hair_groups', {
        revision: original.revision,
        groups: ['Left lock'],
        adjust: {forward: 2}
      })
      assert.equal(stale.isError, true)
      assert.match(JSON.stringify(stale), /Character or proposal changed/u)
      const reopened = await resume()
      assert.notEqual(reopened.revision, original.revision)
      assert.deepEqual(await measure(), before)
      assert.deepEqual(state, initial)
      assert.equal(ctx.undo.length, 1)
      const unknown = await call('humanoit_fit_hair_groups', {
        revision: reopened.revision,
        groups: ['Not a lock'],
        adjust: {forward: 2}
      })
      assert.equal(unknown.isError, true)
      assert.match(JSON.stringify(unknown), /Unknown hair group/u)
      assert.deepEqual(state, initial)
      const fitResult = await call('humanoit_fit_hair_groups', {
        revision: reopened.revision,
        groups: ['Left lock'],
        adjust: {forward: 2}
      })
      assert.notEqual(fitResult.isError, true, JSON.stringify(fitResult))
      const changed = revision.parse(fitResult).structuredContent
      assert.notEqual(changed.revision, reopened.revision)
      const after = await measure(),
        oldTarget = before.at(0),
        newTarget = after.at(0)
      assert.ok(oldTarget && newTarget)
      assert.deepEqual(newTarget.points.at(0), oldTarget.points.at(0))
      assert.equal((newTarget.points.at(-1)?.at(2) ?? 0) - (oldTarget.points.at(-1)?.at(2) ?? 0), 2)
      assert.deepEqual(after.at(1), before.at(1))
      assert.deepEqual(state.wardrobe, initial.wardrobe)
      assert.equal(ctx.undo.length, 2)
      assert.equal(
        (
          await call('humanoit_fit_hair_groups', {
            revision: reopened.revision,
            groups: ['Left lock'],
            adjust: {forward: 2}
          })
        ).isError,
        true
      )
      studio.root.visible = false
      assert.equal((await call('humanoit_resume_hair_fit')).isError, true)
      assert.equal(ctx.undo.length, 2)
    } finally {
      session.disable()
      await client.close()
    }
  }
)

await test(
  'a paired stdio server lists the tools with their hints and answers from the tab',
  /** @param {Context} context - Restores globals. */
  async context => {
    const channel = stdio()
    openTab(context, channel.stderr)
    const client = new Client({name: 'audit-test', version: '1'}),
      components = [sleeve, {id: 'body'}],
      ctx = editor(),
      session = editorSession(ctx)
    try {
      await client.connect(channel)
      assert.partialDeepStrictEqual(await client.listTools(), {
        tools: [
          {annotations: {readOnlyHint: true}, name: 'humanoit_audit_character'},
          {annotations: {readOnlyHint: true}, name: 'humanoit_observe_playback'},
          {annotations: {destructiveHint: false, readOnlyHint: false}, name: 'humanoit_highlight_faces'},
          {
            annotations: {destructiveHint: false, readOnlyHint: true},
            name: 'humanoit_resolve_layer_components'
          }
        ]
      })
      assert.match(JSON.stringify(await pair(client, session)), /"connected":true,"warning"/u)
      assert.partialDeepStrictEqual(
        await client.callTool({arguments: {components}, name: 'humanoit_audit_character'}),
        {structuredContent: await audit(ctx, components)}
      )
      const {geometry} = gpuLashes(ctx.stage.figure.group),
        posedId = 'figure/2',
        posed = [{id: posedId}, {against: posedId, id: 'body'}],
        unavailable = 'GPU-posed facial fibers have no validated current CPU positions.'
      geometry.getAttribute('position').array.fill(0)
      const read = await client.callTool({arguments: {components: posed}, name: 'humanoit_audit_character'}),
        compared = answer.parse(read.structuredContent)
      assert.deepEqual(compared.components, [
        {id: posedId, unavailable},
        {id: 'body', unavailable}
      ])
      assert.deepEqual(compared.findings, [])
      assert.match(
        JSON.stringify(await client.callTool({arguments: {components}, name: 'humanoit_observe_playback'})),
        /Playback is not running/u
      )
      const eyeControls = ['Right', 'Left', 'Up', 'Down'].flatMap(direction =>
          ['L', 'R'].map(side => `eyeLook${direction}${side}`)
        ),
        rawExpression = {},
        gazeState = {
          engine: 'epic',
          look: {},
          targets: {},
          digits: {left: {}, right: {}},
          detail: {},
          layers: [],
          head: {rawExpression, values: {}, expression: {}, teeth: {}}
        },
        query = {gazeProvenance: true, query: 'gazeOverride.', limit: 128},
        readProvenance = async () => {
          const result = await client.callTool({
            arguments: query,
            name: 'humanoit_list_controls'
          })
          return z
            .object({
              structuredContent: z.object({
                total: z.number(),
                controls: z.array(z.object({id: z.string(), value: z.number(), readOnly: z.boolean()}))
              })
            })
            .parse(result).structuredContent
        }
      Reflect.set(ctx, 's', gazeState)
      Object.assign(ctx.body, {
        controls: [],
        head: {controls: [], expressions: [], rawControls: [...eyeControls, 'eyeBlinkL'], teethControls: []}
      })
      Reflect.set(ctx, 'model', {head: {}})
      Reflect.set(ctx, 'bounds', [])
      const legacy = {ids: ['activation.eyeLookRightL', 'activation.eyeLookDownR']},
        beforeLegacy = await client.callTool({arguments: legacy, name: 'humanoit_list_controls'})
      assert.partialDeepStrictEqual(beforeLegacy, {
        structuredContent: {
          total: 2,
          controls: [
            {id: 'activation.eyeLookRightL', value: 0},
            {id: 'activation.eyeLookDownR', value: 0}
          ]
        }
      })
      const inherited = await readProvenance()
      assert.equal(inherited.total, 8)
      assert.ok(inherited.controls.every(row => row.value === 0 && row.readOnly))
      Object.assign(rawExpression, {eyeLookRightL: 0, 'CTRL_expressions.eyeLookDownR': 0})
      const checkFidelity = async (/** @type {boolean} */ fidelity) => {
        Reflect.set(gazeState.look, 'faceFidelity', fidelity)
        const saved = globalThis.structuredClone(gazeState),
          overridden = await readProvenance()
        assert.deepEqual(
          overridden.controls.filter(row => row.value === 1).map(row => row.id),
          ['gazeOverride.eyeLookRightL', 'gazeOverride.eyeLookDownR']
        )
        assert.deepEqual(await readProvenance(), overridden)
        assert.deepEqual(gazeState, saved)
      }
      assert.deepEqual(
        await client.callTool({arguments: legacy, name: 'humanoit_list_controls'}),
        beforeLegacy
      )
      const beforeWrite = globalThis.structuredClone(gazeState),
        rejected = await client.callTool({
          arguments: {changes: [{id: 'gazeOverride.eyeLookRightL', value: 1}]},
          name: 'humanoit_set_controls'
        })
      assert.equal(rejected.isError, true)
      assert.match(JSON.stringify(rejected), /Unknown slider/u)
      assert.deepEqual(gazeState, beforeWrite)
      await checkFidelity(false)
      await checkFidelity(true)
      assert.equal(ctx.undo.length, 1)
    } finally {
      session.disable()
      await client.close()
    }
  }
)
