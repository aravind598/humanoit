import {z} from 'zod'

const loopback = z.object({address: z.literal('127.0.0.1'), port: z.int().positive().max(65_535)})

function hasAddressMethod(value: unknown): value is Readonly<{address: () => unknown}> {
  return (
    typeof value === 'object' && value !== null && 'address' in value && typeof value.address === 'function'
  )
}

/**
 * The parent still checks the exact origin selected for this pairing attempt.
 * @param {unknown} message - Node's successful listen event.
 * @returns {string | undefined} A confirmation line for IPv4 loopback, or undefined for an unusable event.
 */
function bindMessage(message: unknown): string | undefined {
  // A diagnostics subscriber must not interrupt the server if an event is unreadable.
  try {
    if (typeof message !== 'object' || message === null || !('server' in message)) {
      return undefined
    }
    const {server} = message
    if (!hasAddressMethod(server)) {
      return undefined
    }
    const bound = loopback.safeParse(server.address())
    if (bound.success) {
      return `\naudit-bound ws://127.0.0.1:${String(bound.data.port)}\n`
    }
  } catch {
    return undefined
  }
  return undefined
}

export {bindMessage}
