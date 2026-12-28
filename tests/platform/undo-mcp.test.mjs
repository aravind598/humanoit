import {revokeWork, runSessionCommand} from '../../src/automation/session-work.ts'
import {credit} from '../../src/automation/undo-credit.ts'

/** @typedef {Readonly<{s: Record<string, unknown>, origin: unknown}>} Step */

const stroke = {points: [{}], radius: 1, region: 'brows', strength: 1, tool: 'density'}
/** @type {Step[]} */
const redo = []
/** @type {Step[]} */
const undo = []
/** @type {unknown[]} */
const garments = []
const nothing = () => undefined
let openDialog = false
/** @type {(state: Readonly<Record<string, unknown>>) => void} */
const rename = state => {
  Reflect.set(state, 'name', 'Person')
}
/** @type {(value: unknown) => string} */
const text = value => JSON.stringify(value)
/*
 * The editor's history as `src/app/editor.js` keeps it: an edit pushes the state before it
 * and clears Redo, and Undo swaps the newest step with the current state.
 */
const editor = {
  body: {head: {}},
  checkpoint: () => ({origin: editor.origin, s: globalThis.structuredClone(editor.s)}),
  clothing: {baking: false, hasDraft: () => false, instances: () => garments},
  /** @type {(write: (state: Readonly<Record<string, unknown>>) => void) => void} */
  edit: write => {
    const before = editor.checkpoint()
    write(editor.s)
    if (text(before.s) !== text(editor.s)) {
      undo.push(before)
      redo.length = 0
    }
  },
  /** @type {unknown} */
  gazeGoal: null,
  model: {head: {}},
  motion: {active: false},
  /** @type {unknown} */
  origin: null,
  redo,
  /** @type {Record<string, unknown>} */
  s: {},
  tab: 'Hair',
  /** @type {(direction: number) => Promise<void>} */
  travel: async direction => {
    await Promise.resolve()
    const from = direction < 0 ? undo : redo,
      to = direction < 0 ? redo : undo,
      step = from.pop()
    if (step) {
      to.push(editor.checkpoint())
      editor.s = globalThis.structuredClone(step.s)
    }
  },
  undo
}
const {travel} = editor
const session = {
  access: 'control',
  capture: false,
  files: false,
  socket: {},
  wizard: new globalThis.AbortController()
}
/** @type {(label: string, passed: boolean) => void} */
const verify = (label, passed) => {
  if (!passed) {
    throw new Error(label)
  }
}
/** @type {(name: string, args: Readonly<Record<string, unknown>>) => Promise<Record<string, unknown>>} */
const call = async (name, args) => {
  const {signal} = new globalThis.AbortController()
  const result = await runSessionCommand(editor, session, {args, name, progress: nothing, signal})
  return result
}
// A fresh character and connection with one hair colour edit by the assistant.
const edited = async () => {
  undo.length = 0
  redo.length = 0
  garments.length = 0
  editor.gazeGoal = null
  editor.motion.active = false
  openDialog = false
  editor.origin = {id: 'first'}
  editor.travel = travel
  editor.s = {
    engine: 'epic',
    look: {faceFidelity: true, faceGroom: [stroke], hair: 'bun', hairColor: '#111111'},
    name: 'Synthetic'
  }
  session.access = 'control'
  session.socket = {}
  await call('humanoit_set_hair_color', {color: '#222222'})
}
const history = () => text([editor.s, undo, redo])
// Passes only when the refusal left the character and both lists as they were.
/** @type {(reason: string, tool?: string, name?: string) => Promise<void>} */
const refuses = async (reason, tool = 'humanoit_set_hair_color', name = 'humanoit_undo_edit') => {
  const before = history()
  let message = 'nothing was refused'
  try {
    await call(name, {tool})
  } catch (error) {
    message = String(error)
  }
  verify(`${reason}: got ${message}`, message.includes(reason))
  verify(`${reason}: history changed`, history() === before)
}
// One direct edit and one that a tool module makes.
const repeated = async () => {
  await edited()
  const start = text(undo.at(0)?.s)
  const listed = await call('humanoit_list_face_groom', {})
  await call('humanoit_clear_face_groom', {expected: listed['revision'], region: 'brows'})
  const first = await call('humanoit_undo_edit', {tool: 'humanoit_clear_face_groom'})
  const second = await call('humanoit_undo_edit', {tool: 'humanoit_set_hair_color'})
  verify('the next tool is named', first['next'] === 'humanoit_set_hair_color')
  verify('nothing is left', second['next'] === null)
  verify('the character is back', text(editor.s) === start)
  verify('Redo keeps both', redo.length === 2)
  await refuses('not one you can undo')
}
// The reason a step that is not the assistant's gets.
const foreign = 'not one you can undo'
/** @type {(change: () => void, reason: string, tool?: string) => Promise<void>} */
const after = async (change, reason, tool) => {
  await edited()
  change()
  await refuses(reason, tool)
}
const refusals = async () => {
  await after(nothing, 'came from humanoit_set_hair_color', 'humanoit_wear_garment')
  await after(() => {
    editor.edit(rename)
  }, foreign)
  // A rename that skips history, as Save As does.
  await after(() => {
    editor.s['name'] = 'Renamed'
  }, foreign)
  await after(() => {
    editor.origin = {id: 'second'}
  }, foreign)
  // The person undoes and redoes, which puts a new step on the list.
  await after(() => {
    const step = undo.pop()
    if (step) {
      undo.push({origin: step.origin, s: step.s})
    }
  }, foreign)
  await after(() => {
    session.socket = {}
  }, foreign)
  await after(() => {
    revokeWork(session, 'control')
  }, foreign)
  await after(() => {
    editor.motion.active = true
  }, 'Stop motion')
  await after(() => {
    editor.gazeGoal = [0, 0, 1]
  }, 'Stop motion')
  await after(() => {
    garments.push({instance: {pinIndices: () => [3]}})
  }, 'Stop motion')
  await after(() => {
    garments.push({instance: {pulling: true}})
  }, 'Stop motion')
  // One command that adds two steps cannot be taken back with one Undo.
  await after(() => {
    credit(editor, 'humanoit_set_hair_color', () => {
      editor.edit(rename)
      editor.edit(state => {
        Reflect.set(state, 'name', 'Twice')
      })
    })
  }, foreign)
  await after(() => {
    session.access = 'inspect'
  }, 'Inspect only')
  // The editor moves its lists and then restores the character, as after a late failure.
  await after(() => {
    editor.travel = async () => {
      await Promise.resolve()
      const step = undo.pop()
      if (step) {
        redo.push(step)
      }
    }
  }, 'Nothing changed')
}
// The person selects another layer, which is not an edit.
const regions = {whole: {material: {color: '#000000'}}}
const reselected = async () => {
  await edited()
  Object.assign(editor.s, {wardrobe: {items: [{id: 'a', region: '', regions}], selected: null}})
  await call('humanoit_set_hair_color', {color: '#333333'})
  Object.assign(editor.s, {wardrobe: {items: [{id: 'a', region: 'whole', regions}], selected: 'a'}})
  const {undone} = await call('humanoit_undo_edit', {tool: 'humanoit_set_hair_color'})
  verify('a selection does not block Undo', undone === 'humanoit_set_hair_color')
}
// A step that restores what is already there is still taken back.
const identical = async () => {
  await edited()
  const step = undo.at(-1)
  Reflect.set(step?.s ?? {}, 'look', globalThis.structuredClone(editor.s['look']))
  await call('humanoit_undo_edit', {tool: 'humanoit_set_hair_color'})
  verify('the step moved to Redo', undo.length === 0 && redo.length === 1)
}
// Undo that changes the character but keeps the step is reported, never guessed at.
const unfinished = async () => {
  await edited()
  editor.travel = async () => {
    await Promise.resolve()
    editor.s['name'] = 'Half'
  }
  let message = ''
  try {
    await call('humanoit_undo_edit', {tool: 'humanoit_set_hair_color'})
  } catch (error) {
    message = String(error)
  }
  verify(message, message.includes('did not finish') && undo.length === 1)
}
// A step added after a command yields is the person's as far as anyone can tell.
const interleaved = async () => {
  await edited()
  const pending = call('humanoit_list_face_groom', {})
  editor.edit(rename)
  await pending
  await refuses('not one you can undo')
}
// Redo must replay native history, not issue another edit command.
const redoOwned = async () => {
  await edited()
  const before = text(undo.at(0)?.s),
    firstEdit = text(editor.s)
  const listed = await call('humanoit_list_face_groom', {})
  await call('humanoit_clear_face_groom', {expected: listed['revision'], region: 'brows'})
  const secondEdit = text(editor.s)
  await call('humanoit_undo_edit', {tool: 'humanoit_clear_face_groom'})
  await call('humanoit_undo_edit', {tool: 'humanoit_set_hair_color'})
  verify('both edits undone', text(editor.s) === before && undo.length === 0 && redo.length === 2)
  const first = await call('humanoit_redo_edit', {tool: 'humanoit_set_hair_color'})
  verify('first edit replayed', text(editor.s) === firstEdit && undo.length === 1 && redo.length === 1)
  verify('next redo tool is named', first['next'] === 'humanoit_clear_face_groom')
  const second = await call('humanoit_redo_edit', {tool: 'humanoit_clear_face_groom'})
  verify('both edits replayed', text(editor.s) === secondEdit && undo.length === 2 && redo.length === 0)
  verify('last redo receipt', second['redone'] === 'humanoit_clear_face_groom' && second['next'] === null)
  await call('humanoit_undo_edit', {tool: 'humanoit_clear_face_groom'})
  verify('redo can be undone', text(editor.s) === firstEdit)
  await call('humanoit_redo_edit', {tool: 'humanoit_clear_face_groom'})
  verify('redo can be repeated after undo', text(editor.s) === secondEdit)
}

const redoName = 'humanoit_redo_edit',
  hairTool = 'humanoit_set_hair_color',
  noRedo = 'not one you can redo',
  undone = async () => {
    await edited()
    await call('humanoit_undo_edit', {tool: hairTool})
  }
/** @type {(change: () => void, reason?: string, tool?: string) => Promise<void>} */
const afterUndo = async (change, reason = noRedo, tool = hairTool) => {
  await undone()
  change()
  await refuses(reason, tool, redoName)
}
const redoRefusals = async () => {
  await edited()
  await refuses(noRedo, hairTool, redoName)
  await afterUndo(nothing, 'came from humanoit_set_hair_color', 'humanoit_wear_garment')
  await afterUndo(() => {
    editor.edit(rename)
  })
  await afterUndo(() => {
    editor.s['name'] = 'Renamed'
  })
  await afterUndo(() => {
    editor.origin = {id: 'second'}
  })
  await afterUndo(() => {
    session.socket = {}
  })
  await afterUndo(() => {
    revokeWork(session, 'control')
  })
  await afterUndo(() => {
    session.access = 'inspect'
  }, 'Inspect only')
  await afterUndo(() => {
    editor.motion.active = true
  }, 'Stop motion')
  await afterUndo(() => {
    editor.gazeGoal = [0, 0, 1]
  }, 'Stop motion')
  await afterUndo(() => {
    garments.push({instance: {pinIndices: () => [3]}})
  }, 'Stop motion')
  await afterUndo(() => {
    openDialog = true
  }, 'Finish the open dialog')
}
const redoDivergence = async () => {
  // Native history travel creates a new entry even when state and list lengths match.
  await undone()
  await editor.travel(1)
  await editor.travel(-1)
  await refuses(noRedo, hairTool, redoName)
  await undone()
  await call('humanoit_set_hair_color', {color: '#333333'})
  await refuses(noRedo, hairTool, redoName)
}
const redoFailed = async () => {
  await undone()
  editor.travel = async () => {
    await Promise.resolve()
    const step = redo.pop()
    if (step) {
      undo.push(step)
    }
  }
  await refuses('Nothing changed', hairTool, redoName)
  editor.travel = travel
  await call(redoName, {tool: hairTool})
  verify('failed redo can retry', undo.length === 1 && redo.length === 0)
}
const revokedDuringTravel = async () => {
  await undone()
  editor.travel = async direction => {
    await travel(direction)
    revokeWork(session, 'control')
  }
  await call(redoName, {tool: hairTool})
  await refuses(foreign)
  await edited()
  editor.travel = async direction => {
    await travel(direction)
    revokeWork(session, 'control')
  }
  await call('humanoit_undo_edit', {tool: hairTool})
  await refuses(noRedo, hairTool, redoName)
}

const checks = async () => {
  await repeated()
  await redoOwned()
  await redoRefusals()
  await redoDivergence()
  await redoFailed()
  await revokedDuringTravel()
  await refusals()
  await interleaved()
  await reselected()
  await identical()
  await unfinished()
}

Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: {querySelector: () => (openDialog ? {matches: () => false} : null)}
})

// A failed check leaves a rejection, which fails the test run.
export default checks()
