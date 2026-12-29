import {bindMessage} from './audit-mcp-address.mts'
import {subscribe} from 'node:diagnostics_channel'

// Node 24 reports asyncEnd only after a successful listen. Keep stdout exclusively for MCP.
subscribe('tracing:net.server.listen:asyncEnd', message => {
  const line = bindMessage(message)
  if (line !== undefined) {
    globalThis.process.stderr.write(line)
  }
})
