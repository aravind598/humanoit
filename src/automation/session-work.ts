import {commands} from './protocol.js'
import {CommandError, clearPendingFit, runEditorCommand} from './editor.js'
import {credit, forgetCredits, recordFor} from './undo-credit.ts'

type Fields = Record<string, unknown>
interface Request {
  readonly args: unknown
  readonly name: unknown
  readonly progress: unknown
  readonly signal: unknown
}

/*
 * Runs every command of a paired session and ends its work. Wizard provider work ends when
 * captures or control are lost. Garment bakes and uploads end only when control is lost.
 * One editor has one paired session, so one garment controller is enough.
 */
let garments = new globalThis.AbortController()

const isCommand = (name: unknown): name is keyof typeof commands =>
    typeof name === 'string' && Object.hasOwn(commands, name),
  isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null,
  // The wizard keeps its own lifetime. Every other tool's jobs use the garment one.
  lifetime = (session: Readonly<Fields>, name: unknown): AbortSignal => {
    let owner: unknown = garments
    if (isCommand(name)) {
      const command = commands[name]
      if ('handler' in command && command.handler === 'wizard') {
        owner = session.wizard
      }
    }
    if (!(owner instanceof globalThis.AbortController)) {
      throw new TypeError('Missing job lifetime.')
    }
    return owner.signal
  },
  /*
   * Cancel the work a lost permission covered. Stopping a session passes 'control', which
   * ends everything. Renewing a pairing never calls this, so garment work carries over.
   */
  revokeWork = (session: unknown, revoked: unknown): void => {
    if (isFields(session) && session.wizard instanceof globalThis.AbortController) {
      session.wizard.abort()
    }
    if (revoked === 'control') {
      forgetCredits()
      garments.abort()
      garments = new globalThis.AbortController()
    }
  },
  // Run one command of a paired session, with its grants and the lifetime of its jobs.
  runSessionCommand = async (editor: unknown, session: unknown, request: Request): Promise<Fields> => {
    if (!isFields(session)) {
      throw new TypeError('Missing editor session.')
    }
    const {access, capture, files, socket} = session,
      {args, name, progress, signal} = request,
      options = {capture, files, progress, signal, transfer: lifetime(session, name)}
    recordFor(socket)
    // A tool without a module edits before this returns, so record around the call too.
    const result: unknown = await credit(editor, name, () =>
      runEditorCommand(editor, access, name, args, options)
    )
    if (!isFields(result)) {
      throw new TypeError('Invalid editor result.')
    }
    return result
  }

export {CommandError, clearPendingFit, revokeWork, runSessionCommand}
