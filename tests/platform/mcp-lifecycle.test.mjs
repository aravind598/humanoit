import {ErrorCode, ResultSchema} from '@modelcontextprotocol/sdk/types.js'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import assert from 'node:assert/strict'
import {commands} from '../../src/automation/protocol.js'
import {destructiveTools} from '../../src/automation/tool-hints.js'
import test from 'node:test'

/** @typedef {'server' | 'transport' | 'pipe' | 'none'} Fault */
/** @typedef {Readonly<Record<string, unknown>>} Params */
/**
 * @typedef {Readonly<{
 *   connect: boolean,
 *   debug: string,
 *   fault: Fault,
 *   requests: readonly Readonly<{method: string, params: Params}>[]
 * }>} Options
 */
// One declaration keeps the default one-var rule.
// Names sort after everything they use, which also satisfies sort-vars and no-use-before-define.
const answered = 2,
  cleanReport = 'report=0 listeners=restored\n',
  deadlineMs = 20_000,
  debugLines = '[humanoit] unknown\n[humanoit] humanoit_pair\n',
  /** @type {readonly Readonly<{debug: string, lines: string}>[]} */
  debugModes = [
    {debug: '0', lines: ''},
    {debug: '1', lines: debugLines}
  ],
  exitMs = 10_000,
  failedReport = 'report=1 listeners=restored\n',
  guidance = 'Cannot start Humanoit MCP. Check the editor origin and bundled files.\n',
  marker = 'SYNTHETIC_MARKER',
  origin = 'http://127.0.0.1:6196',
  // A fixed path that does not exist. The server only reads a profile unless a pairing completes, and no input here pairs.
  profile = '/humanoit-test-profile-that-does-not-exist',
  /** @type {(debug: string) => Readonly<Record<string, string>>} */
  profileEnv = debug => ({
    APPDATA: profile,
    HOME: profile,
    HUMANOIT_MCP_DEBUG: debug,
    LOCALAPPDATA: profile,
    USERPROFILE: profile,
    XDG_CONFIG_HOME: profile
  }),
  rejected = 4,
  /**
   * Runs the stdio server through the SDK client. With connect false the server must exit by itself during the
   * handshake; otherwise closing the transport ends its input. Either way the child is gone before the result is
   * returned, so the stderr report is complete. Each request is reduced to one line, whether it succeeds or fails.
   * @type {(options: Options) => Promise<{outcomes: readonly string[], stderr: string}>}
   */
  runServer = async options => {
    const channel = new StdioClientTransport({
        args: [
          '--import',
          `./tests/platform/mcp-lifecycle-hook.mjs?fault=${options.fault}`,
          'mcp/server.mjs',
          origin
        ],
        command: 'node',
        env: profileEnv(options.debug),
        stderr: 'pipe'
      }),
      /** @type {string[]} */
      collected = [],
      drive = async () => {
        const client = new Client({name: 'lifecycle', version: '1'})
        // Among other transport faults, this catches a stdout line that is not a protocol message.
        Object.assign(client, {
          onerror: () => {
            collected.push('client transport error\n')
          }
        })
        if (!options.connect) {
          // The server must exit by itself while its input is still open. Otherwise this times out.
          await assert.rejects(client.connect(channel, {timeout: exitMs}), {code: ErrorCode.ConnectionClosed})
          return []
        }
        await client.connect(channel)
        return Promise.all(
          options.requests.map(async ({method, params}) => {
            try {
              return `result:${JSON.stringify(await client.request({method, params}, ResultSchema))}`
            } catch (error) {
              return `error:${String(error)}`
            }
          })
        )
      },
      settle = async () => {
        if (channel.stderr !== null) {
          channel.stderr.on('data', chunk => {
            collected.push(String(chunk))
          })
        }
        try {
          return await drive()
        } finally {
          await channel.close()
        }
      },
      tail = await settle()
    return {outcomes: tail, stderr: collected.join('')}
  },
  /** @type {readonly Readonly<{fault: Fault, name: string}>[]} */
  sdkFaults = [
    {fault: 'server', name: 'SDK construction'},
    {fault: 'transport', name: 'transport start'}
  ],
  // Caller-controlled text carries the marker; the last request has an ill-typed name instead.
  // Raw malformed JSON cannot be sent through the transport.
  /** @type {Options['requests']} */
  trapRequests = [
    {method: `${marker}-method`, params: {}},
    {method: 'prompts/get', params: {name: marker}},
    {method: 'resources/read', params: {uri: `humanoit://${marker}`}},
    {method: 'tools/call', params: {arguments: {[marker]: marker}, name: marker}},
    {method: 'tools/call', params: {arguments: {[marker]: marker}, name: 'humanoit_pair'}},
    {method: 'tools/call', params: {name: []}}
  ]
await Promise.all([
  ...sdkFaults.map(async ({fault, name}) => {
    await test(`${name} failure prints only the guidance line`, {timeout: deadlineMs}, async () => {
      const result = await runServer({
        connect: false,
        debug: '0',
        fault,
        requests: []
      })
      assert.equal(result.stderr, `${guidance}${failedReport}`)
    })
  }),
  test(
    'a closed output pipe ends silently however often the write fails',
    {timeout: deadlineMs},
    async () => {
      const result = await runServer({
        connect: false,
        debug: '0',
        fault: 'pipe',
        requests: []
      })
      assert.equal(result.stderr, failedReport)
    }
  ),
  test(
    'healthy startup and end of input exit quietly with the listeners restored',
    {timeout: deadlineMs},
    async () => {
      const result = await runServer({
        connect: true,
        debug: '0',
        fault: 'none',
        requests: []
      })
      assert.equal(result.stderr, cleanReport)
    }
  ),
  ...debugModes.map(async ({debug, lines}) => {
    await test(
      `hostile requests keep stderr to the debug-${debug} diagnostics only`,
      {timeout: deadlineMs},
      async () => {
        const result = await runServer({
            connect: true,
            debug,
            fault: 'none',
            requests: trapRequests
          }),
          {outcomes} = result
        assert.equal(result.stderr, `${lines}${cleanReport}`)
        assert.equal(outcomes.length, trapRequests.length)
        assert.equal(outcomes.filter(line => line.startsWith('error:')).length, rejected)
        assert.equal(outcomes.filter(line => line.includes('"isError":true')).length, answered)
        assert.ok(outcomes.some(line => line.includes('MCP error -32601: Method not found')))
        assert.ok(!outcomes.some(line => line.includes(marker)))
      }
    )
  })
])

await test('every tool that is not read-only has an explicit destructive choice', () => {
  const writers = Object.keys(commands).filter(
    name => Reflect.get(Reflect.get(commands, name), 'readOnly') !== true
  )
  assert.deepEqual(new Set(Object.keys(destructiveTools)), new Set(writers))
})
