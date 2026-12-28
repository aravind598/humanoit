/*
 * Which Undo steps the connected assistant made. The editor has one history for the person,
 * the assistant, bakes and New Human, and its steps carry no author.
 */
interface History {
  readonly undo: readonly unknown[]
  readonly redo: readonly unknown[]
  readonly checkpoint: () => Readonly<{s: unknown}>
}
interface Credit {
  readonly state: unknown
  readonly entry: unknown
  readonly tool: string
}

interface RedoCredit extends Credit {
  readonly undoEntry: unknown
}

let owner: unknown = undefined,
  credits: readonly Credit[] = [],
  undone: readonly RedoCredit[] = []

type Run = (editor: unknown, name: unknown, ...rest: readonly unknown[]) => unknown
type Loader = () => Promise<unknown>

const isFields = (value: unknown): value is Readonly<Record<string, unknown>> =>
    typeof value === 'object' && value !== null,
  isHistory = (editor: unknown): editor is History =>
    isFields(editor) &&
    Array.isArray(editor['undo']) &&
    Array.isArray(editor['redo']) &&
    typeof editor['checkpoint'] === 'function',
  isRunnable = (module: unknown): module is Readonly<{run: Run}> =>
    isFields(module) && typeof module['run'] === 'function',
  isLoader = (load: unknown): load is Loader => typeof load === 'function',
  // The newest step this connection made, or nothing.
  latestCredit = (): Credit | undefined => credits.at(-1),
  latestRedoCredit = (): RedoCredit | undefined => undone.at(-1),
  // Drop every record. Lost control and a new connection start from nothing.
  forgetCredits = (): void => {
    owner = undefined
    credits = []
    undone = []
  },
  // Called for each command of a paired session, before it runs.
  recordFor = (connection: unknown): void => {
    if (owner !== connection) {
      forgetCredits()
      owner = connection
    }
  },
  rememberUndo = (editor: History, step: Credit): void => {
    // Native travel yields; do not transfer an old connection's credit to a new one.
    if (latestCredit() !== step) {
      return
    }
    credits = credits.slice(0, -1)
    undone = [
      ...undone,
      {
        entry: editor.redo.at(-1),
        state: editor.checkpoint().s,
        tool: step.tool,
        undoEntry: editor.undo.at(-1)
      }
    ]
  },
  rememberRedo = (editor: History, step: Credit): void => {
    if (latestRedoCredit() !== step) {
      return
    }
    const kept = credits.filter(step => editor.undo.includes(step.entry))
    credits = [...kept, {entry: editor.undo.at(-1), state: editor.checkpoint().s, tool: step.tool}]
    undone = undone.slice(0, -1)
    const next = latestRedoCredit()
    if (next !== undefined) {
      // Native Redo creates a fresh Undo checkpoint, so the next owned step must bind to it.
      undone = [...undone.slice(0, -1), {...next, undoEntry: editor.undo.at(-1)}]
    }
  },
  /*
   * Run one command and remember the step it added. Only what `run` does before it first
   * yields is the command's for certain, because the person can act during any wait. So
   * there is no await here: a step added later stays unrecorded and undo refuses it.
   */
  credit = (editor: unknown, tool: unknown, run: () => unknown): unknown => {
    if (owner === undefined || !isHistory(editor) || typeof tool !== 'string') {
      const unrecorded: unknown = run()
      return unrecorded
    }
    const pending = latestRedoCredit()
    if (
      pending !== undefined &&
      (pending.entry !== editor.redo.at(-1) || pending.undoEntry !== editor.undo.at(-1))
    ) {
      undone = []
    }
    const before = editor.undo.at(-1),
      result: unknown = run(),
      entry = editor.undo.at(-1)
    if (entry !== before) {
      undone = []
    }
    if (entry !== before && editor.undo.at(-2) === before) {
      const kept = credits.filter(step => editor.undo.includes(step.entry))
      credits = [...kept, {state: editor.checkpoint().s, entry, tool}]
    }
    return result
  },
  recorded = (module: unknown): unknown => {
    if (!isRunnable(module)) {
      return module
    }
    const run: Run = (editor, name, ...rest) => credit(editor, name, () => module.run(editor, name, ...rest))
    return Object.assign({}, module, {run})
  },
  // The editor's tool loaders, each recording its module's steps, plus the undo tool's own.
  recordedLoaders = (loaders: unknown): Readonly<Record<string, Loader>> => {
    const undoTool = async (): Promise<unknown> => {
        const module: unknown = await import('./undo.ts')
        return module
      },
      entries: [string, Loader][] = [['undo', undoTool]]
    for (const [name, load] of Object.entries(isFields(loaders) ? loaders : {})) {
      if (isLoader(load)) {
        entries.push([
          name,
          async (): Promise<unknown> => {
            const module: unknown = await load()
            return recorded(module)
          }
        ])
      }
    }
    return Object.fromEntries(entries)
  }

export type {Credit}
export {
  credit,
  forgetCredits,
  latestCredit,
  latestRedoCredit,
  recordFor,
  recordedLoaders,
  rememberRedo,
  rememberUndo
}
