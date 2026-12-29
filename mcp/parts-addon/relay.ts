import {
  isJSONRPCRequest,
  isJSONRPCNotification,
  isJSONRPCResultResponse,
  isJSONRPCErrorResponse,
  ListToolsResultSchema,
  JSONRPCMessageSchema,
  CancelledNotificationSchema,
  ProgressNotificationSchema
} from '@modelcontextprotocol/sdk/types.js'
import type {RequestId} from '@modelcontextprotocol/sdk/types.js'
import type {Transport} from '@modelcontextprotocol/sdk/shared/transport.js'
import {z} from 'zod'
import {inspect, inspectTool} from './inspect.ts'
import type {Grant} from './inspect.ts'

type Port = Readonly<Pick<Transport, 'send' | 'close'>>
type Kind = 'native' | 'list' | 'local' | 'initialize'
interface Pending {
  readonly kind: Kind
  readonly token: RequestId | undefined
}
const pendingLimit = 64
// The negotiated native SDK uses session-unique request IDs. Remember them without retaining request data.
const sessionLimit = 16384
const idLengthLimit = 256
function boundedId(id: RequestId): boolean {
  return typeof id !== 'string' || id.length <= idLengthLimit
}
const refusal = {
  content: [{type: 'text', text: 'Could not inspect an authorized local GLB. Inspect the source again.'}],
  isError: true
}

// Preserve the caller's original JSON-RPC handshake and IDs; no second SDK client identity.
class PartRelay {
  private readonly grant: Grant
  private readonly upstream: Port
  private readonly downstream: Port
  private readonly pending = new Map<RequestId, Pending>()
  private readonly seen = new Set<RequestId>()
  private readonly cancelledProgress = new Set<RequestId>()
  private latestList: RequestId | undefined
  private active: Readonly<{id: RequestId; abort: AbortController}> | undefined
  private available = false
  private closing = false

  public constructor(grant: Grant, upstream: Port, downstream: Port) {
    this.grant = grant
    this.upstream = upstream
    this.downstream = downstream
  }

  public async close(): Promise<void> {
    if (this.closing) {
      return
    }
    this.closing = true
    this.active?.abort.abort()
    this.pending.clear()
    this.seen.clear()
    this.cancelledProgress.clear()
    // Even a synchronous transport failure must not skip closing the other port.
    const settle = async (port: Port): Promise<void> => {
      await port.close()
    }
    await Promise.allSettled([settle(this.upstream), settle(this.downstream)])
  }

  private async inspectLocal(id: RequestId, input: unknown): Promise<void> {
    if (this.active !== undefined) {
      this.pending.delete(id)
      await this.downstream.send({jsonrpc: '2.0', id, result: refusal})
      return
    }
    const abort = new globalThis.AbortController()
    this.active = {id, abort}
    let result: Readonly<Record<string, unknown>> = refusal
    try {
      const report = await inspect(this.grant, input, abort.signal)
      result = {content: [{type: 'text', text: JSON.stringify(report)}], structuredContent: report}
    } catch {
      // Filesystem and decoder diagnostics can contain local paths or source strings.
    }
    try {
      if (!abort.signal.aborted && !this.closing) {
        await this.downstream.send({jsonrpc: '2.0', id, result})
      }
    } finally {
      this.active = undefined
      this.pending.delete(id)
    }
  }

  private begin(id: RequestId, kind: Kind, token: RequestId | undefined): void {
    if (
      !boundedId(id) ||
      this.seen.has(id) ||
      this.seen.size >= sessionLimit ||
      this.pending.size >= pendingLimit
    ) {
      throw new Error('Relay request limit or repeated ID. Restart the relay.')
    }
    if (
      token !== undefined &&
      (!boundedId(token) ||
        this.cancelledProgress.has(token) ||
        [...this.pending.values()].some(waiting => waiting.token === token))
    ) {
      throw new Error('Relay progress token is unavailable. Use a fresh token.')
    }
    this.seen.add(id)
    this.pending.set(id, {kind, token})
  }

  // Cancellation normally has no native reply. Retire the ID immediately; keep a
  // lifetime tombstone so a delayed response cannot be delivered against reused IDs.
  private cancel(id: RequestId): boolean {
    const waiting = this.pending.get(id)
    if (waiting === undefined || waiting.kind === 'initialize') {
      return false
    }
    if (waiting.token !== undefined) {
      this.cancelledProgress.add(waiting.token)
    }
    if (this.latestList === id) {
      this.latestList = undefined
    }
    if (waiting.kind === 'local') {
      this.active?.abort.abort()
      return true
    }
    this.pending.delete(id)
    return false
  }

  public async clientMessage(input: unknown): Promise<void> {
    if (this.closing) {
      return
    }
    const message = JSONRPCMessageSchema.parse(input)
    if (isJSONRPCRequest(message)) {
      const local =
        this.available && message.method === 'tools/call' && message.params?.name === inspectTool.name
      const kind = local
        ? 'local'
        : message.method === 'tools/list'
          ? 'list'
          : message.method === 'initialize'
            ? 'initialize'
            : 'native'
      const {_meta: metadata} = message.params ?? {}
      this.begin(message.id, kind, metadata?.progressToken)
      if (local) {
        await this.inspectLocal(message.id, message.params?.arguments)
        return
      }
      if (kind === 'list') {
        this.available = false
        this.latestList = message.params?.cursor === undefined ? message.id : undefined
      }
    } else {
      const cancelled = CancelledNotificationSchema.safeParse(message)
      if (
        cancelled.success &&
        cancelled.data.params.requestId !== undefined &&
        this.cancel(cancelled.data.params.requestId)
      ) {
        return
      }
    }
    await this.upstream.send(message)
  }

  public async childMessage(input: unknown): Promise<void> {
    if (this.closing) {
      return
    }
    const message = JSONRPCMessageSchema.parse(input)
    if (isJSONRPCNotification(message) && message.method === 'notifications/tools/list_changed') {
      this.available = false
      this.latestList = undefined
    }
    const progress = ProgressNotificationSchema.safeParse(message)
    if (progress.success && this.cancelledProgress.has(progress.data.params.progressToken)) {
      return
    }
    if ((isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) && message.id !== undefined) {
      const waiting = this.pending.get(message.id)
      if (waiting === undefined) {
        if (this.seen.has(message.id)) {
          return
        }
        throw new Error('Unexpected native response.')
      }
      this.pending.delete(message.id)
      if (waiting.kind === 'local') {
        throw new Error('Unexpected native reply.')
      }
      if (waiting.kind === 'list' && this.latestList === message.id) {
        this.latestList = undefined
        if (!isJSONRPCResultResponse(message)) {
          await this.downstream.send(message)
          return
        }
        const parsed = ListToolsResultSchema.parse(message.result),
          names = new Set(parsed.tools.map(({name}: Readonly<{name: string}>) => name))
        // A new native tool must never be shadowed by the extension.
        this.available =
          parsed.nextCursor === undefined &&
          names.size === parsed.tools.length &&
          !names.has(inspectTool.name)
        if (this.available) {
          const tools = z.array(z.unknown()).parse(message.result.tools)
          await this.downstream.send({
            ...message,
            result: {...message.result, tools: [...tools, inspectTool]}
          })
          return
        }
      }
    }
    await this.downstream.send(message)
  }
}

export {PartRelay}
