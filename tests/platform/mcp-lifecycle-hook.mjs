import {registerHooks} from 'node:module'
import {writeSync} from 'node:fs'

const before = globalThis.process.listenerCount('uncaughtException'),
  fault = new globalThis.URL(import.meta.url).searchParams.get('fault'),
  marker = 'SYNTHETIC_MARKER',
  target = new Map([
    ['server', '@modelcontextprotocol/sdk/server/index.js'],
    ['transport', '@modelcontextprotocol/sdk/server/stdio.js']
  ]).get(fault ?? '')

// The child can exit immediately during startup. A queued stderr write may never flush.
globalThis.process.on('exit', code => {
  const restored = globalThis.process.listenerCount('uncaughtException') === before
  writeSync(2, `report=${String(code)} listeners=${restored ? 'restored' : 'changed'}\n`)
})

// Redirect just the chosen SDK import to the already loaded exports below.
if (target !== undefined) {
  registerHooks({
    /** @type {(specifier: string, context: object, next: Parameters<import('node:module').ResolveHookSync>[2]) =>
     *   ReturnType<import('node:module').ResolveHookSync>} */
    resolve: (specifier, context, nextResolve) => {
      if (specifier === target) {
        return {shortCircuit: true, url: import.meta.url}
      }
      return nextResolve(specifier, context)
    }
  })
}

if (fault === 'pipe') {
  const failure = new Error(marker),
    {stdout} = globalThis.process
  // A closed client can cause another write failure on the next turn.
  stdout.write = () => {
    stdout.emit('error', failure)
    globalThis.setImmediate(() => {
      stdout.emit('error', failure)
    })
    return false
  }
}

// The SDK creates the server synchronously and awaits transport startup separately.
function Server() {
  throw new Error(marker)
}

class StdioServerTransport {
  /** @returns {Promise<never>} The transport rejects during initialization. */
  async start() {
    await Promise.resolve()
    throw new Error(marker)
  }
}

export {Server, StdioServerTransport}
