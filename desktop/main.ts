/** Optional desktop window for the local editor. See docs/desktop.md. */
import {BrowserWindow, type Session, type WebContents, app, dialog, session, shell} from 'electron'
import {freeSlot, mayUse, moveTarget, partitionFor, popupTarget, timingLine} from './rules.ts'
import {appendFile} from 'node:fs/promises'
import {spawn} from 'node:child_process'

/** The editor's three ports, tried in this order. All copies share the one server. */
const ports = globalThis.process.env.HUMANOIT_DESKTOP_PORT?.split(',') ?? ['5872', '5850', '5848']
const editorAt = (port: string): string => `http://127.0.0.1:${port}/editor?engine=epic`
const root = `${import.meta.dirname}/..`
const preparing = globalThis.process.argv.includes('--prepare')
/** Asks for a copy whose browser storage is never written to disk. */
const inMemory = !preparing && globalThis.process.argv.includes('--memory')
const size = {height: 980, width: 1440}
const wait = 200
const limit = 600_000
/** Lets the graphics process write the saved skin before setup closes the app. */
const settle = 3000
const started = globalThis.process.getCreationTime() ?? Date.now()

/** Runs in the page before its own scripts: notes the first drawing and each skin shader link. */
const probe = `(() => {
  const times = {links: [], picture: 0}, gl = WebGL2RenderingContext.prototype, sources = new WeakMap(), skins = new WeakSet(), full = new WeakSet()
  globalThis.desktopTimes = times
  const now = () => performance.timeOrigin + performance.now()
  const wrap = (name, after) => { const real = gl[name]; gl[name] = function (...args) { after(this, ...args); return real.apply(this, args) } }
  wrap('shaderSource', (_, shader, text) => sources.set(shader, text))
  // Every skin program defines footSkin. Only the full one calls it, for feet and hands.
  wrap('attachShader', (_, program, shader) => {
    const source = sources.get(shader)
    if (source?.includes('void footSkin(')) skins.add(program)
    if (source?.includes('footSkin(tissue,p,paint.specular,footRecess);')) full.add(program)
  })
  wrap('drawElements', context => { if (!times.picture && context.canvas.closest?.('#view')) times.picture = now() })
  wrap('linkProgram', (context, program) => {
    if (!skins.has(program)) return
    const link = {from: now(), done: 0, full: full.has(program)}
    times.links.push(link)
    const poll = () => context.getProgramParameter(program, 0x91B1) ? link.done = now() : setTimeout(poll, 20)
    setTimeout(poll)
  })
})()`

/** True once the editor is ready, the full skin has linked and no skin link is still running. */
const finished = `(() => {
  const times = globalThis.desktopTimes
  if (document.documentElement.dataset.ready !== 'true' || !times.links.some(link => link.full) || !times.links.every(link => link.done)) return null
  const at = value => performance.timeOrigin + value
  const files = performance.getEntriesByType('resource').filter(entry => entry.name.includes('/character/'))
  return {
    page: at(performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd),
    assets: at(Math.max(0, ...files.map(entry => entry.responseEnd))),
    picture: times.picture,
    skin: Math.max(...times.links.map(link => link.done)),
    skinLink: Math.max(...times.links.map(link => link.done - link.from)),
  }
})()`

const sleep = async (milliseconds: number): Promise<void> => {
  await new Promise<void>(resolve => {
    globalThis.setTimeout(resolve, milliseconds)
  })
}

/** Starts the local editor server and resolves once it listens. It builds first when `build` is set. */
const serve = async (port: string, build: boolean): Promise<void> => {
  const flags = build ? [] : ['--preview']
  const server = spawn('node', ['scripts/start-editor.mjs', ...flags, '--port', port], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true
  })
  app.on('quit', () => {
    server.kill()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.once('exit', code => {
      reject(new Error(`The editor server stopped (${String(code)}). Check the messages above.`))
    })
    let seen = ''
    server.stdout.on('data', (chunk: Readonly<{toString: () => string}>) => {
      const text = chunk.toString()
      globalThis.process.stdout.write(text)
      seen += text
      if (seen.includes('Humanoit Editor at ')) {
        resolve()
      }
    })
  })
}

/** True when nothing answers on the port. A server that is already there is never borrowed. */
const unused = async (port: string): Promise<boolean> => {
  try {
    await globalThis.fetch(`http://127.0.0.1:${port}/`, {signal: globalThis.AbortSignal.timeout(settle)})
    return false
  } catch (error) {
    return error instanceof TypeError
  }
}

/** Starts one server on the first unused port and returns the editor's address. */
const serveFirst = async (build: boolean, [port = '5872', ...rest]: readonly string[]): Promise<string> => {
  if (await unused(port)) {
    await serve(port, build)
    return editorAt(port)
  }
  if (rest.length === 0) {
    throw new Error('The editor ports are already in use.')
  }
  return serveFirst(build, rest)
}

/** Only the parts of Electron objects each step touches, so they stay read-only here. */
type Contents = Readonly<Pick<WebContents, 'on' | 'setWindowOpenHandler'>>
type Frame = Readonly<Pick<BrowserWindow, 'destroy' | 'setTitle'>>
type Page = Readonly<Pick<WebContents, 'executeJavaScript'>>
type Cancellable = Readonly<Pick<Event, 'preventDefault'>>

const warn = (error: unknown): void => {
  globalThis.process.stderr.write(`${String(error)}\n`)
}

/** Keeps a window on the editor, sends other links to the system browser and asks before losing work. */
const guard = (editor: string, frame: Frame, contents: Contents, popup: boolean): void => {
  const follow = (event: Cancellable & Readonly<{url: string}>): void => {
    const target = moveTarget(event.url, editor, popup)
    if (target === 'window') {
      return
    }
    event.preventDefault()
    if (target === 'browser') {
      shell.openExternal(event.url).catch(warn)
      if (popup) {
        // Destroying a window inside its own navigation event is unsafe.
        globalThis.setTimeout(() => {
          frame.destroy()
        }, 0)
      }
    }
  }
  contents.on('will-navigate', follow)
  contents.on('will-redirect', follow)
  // Electron keeps the window open here without a word, so ask and close it ourselves.
  contents.on('will-prevent-unload', () => {
    dialog
      .showMessageBox({
        buttons: ['Stay', 'Close window'],
        cancelId: 0,
        message: 'Close with unsaved changes?'
      })
      .then(({response}: Readonly<{response: number}>) => {
        if (response === 1) {
          frame.destroy()
        }
        return response
      })
      .catch(warn)
  })
  contents.setWindowOpenHandler(({url}: Readonly<{url: string}>) => {
    const target = popupTarget(url, editor)
    if (target === 'browser') {
      shell.openExternal(url).catch(warn)
    }
    return {action: target === 'window' ? 'allow' : 'deny'}
  })
  contents.on('did-create-window', (child: Frame & Readonly<{webContents: Contents}>) => {
    guard(editor, child, child.webContents, true)
  })
}

const isTimes = (value: unknown): value is Readonly<Record<string, number>> =>
  typeof value === 'object' && value !== null

/** Waits until the page has finished loading and linking, then returns its step times. */
const readTimes = async (page: Page, deadline: number): Promise<Readonly<Record<string, number>>> => {
  const times: unknown = await page.executeJavaScript(finished)
  if (isTimes(times)) {
    return times
  }
  if (Date.now() > deadline) {
    throw new Error('The editor did not finish loading.')
  }
  await sleep(wait)
  return readTimes(page, deadline)
}

const nameOf = (copy: number, memory: boolean): string =>
  `Humanoit ${memory ? 'memory-only ' : ''}${String(copy)}`

type Launch = Readonly<{copy: number; memory: boolean; from: number; marks: Readonly<Record<string, number>>}>

/** Shows and logs how long each step took. */
const report = async (frame: Frame, page: Page, {copy, memory, from, marks}: Launch): Promise<void> => {
  const {skinLink = null, ...seen} = await readTimes(page, Date.now() + limit)
  const steps = Object.fromEntries(
    Object.entries({...marks, ...seen}).map(([name, at]: readonly [string, number]) => [name, at - from])
  )
  const line = timingLine({skinLink, steps})
  frame.setTitle(`${nameOf(copy, memory)} | ${line}`)
  if (!memory) {
    await appendFile(
      `${app.getPath('userData')}/launch-times.log`,
      `${new Date().toISOString()} | copy ${String(copy)} | ${line}\n`
    )
  }
  globalThis.process.stdout.write(`${line}\n`)
}

/** Copies that are open now, by number. Copy 1 keeps the default profile. */
const open = new Set<number>()
/** Memory-only copies are numbered apart, so they never push a saved copy off its profile. */
const openInMemory = new Set<number>()

const memoryWarning = {
  buttons: ['OK'],
  detail:
    'Closing it loses its settings, drafts, browser saves, assistant pairing and the ids of unfinished hair jobs. ' +
    'Save projects to a folder to keep them.',
  message: 'This copy keeps its browser storage in memory only.'
}

const allow = (
  profile: Readonly<Pick<Session, 'setPermissionCheckHandler' | 'setPermissionRequestHandler'>>,
  editor: string
): void => {
  profile.setPermissionRequestHandler(
    (
      _: unknown,
      permission: string,
      done: (allowed: boolean) => void,
      details: Readonly<{requestingUrl: string}>
    ) => {
      done(mayUse(permission, details.requestingUrl, editor))
    }
  )
  profile.setPermissionCheckHandler((_: unknown, permission: string, origin: string) =>
    mayUse(permission, origin, editor)
  )
}

/** Opens one window with its own settings, drafts and pairings, and times it. */
const openCopy = async (
  editor: string,
  from: number,
  marks: Readonly<Record<string, number>>,
  memory: boolean
): Promise<void> => {
  const used = memory ? openInMemory : open
  const copy = freeSlot(used)
  used.add(copy)
  const partition = partitionFor(copy, memory, Date.now())
  const profile = partition === null ? session.defaultSession : session.fromPartition(partition)
  allow(profile, editor)
  const window = new BrowserWindow({
    ...size,
    autoHideMenuBar: true,
    title: preparing ? 'Preparing Humanoit, one time' : nameOf(copy, memory),
    useContentSize: true,
    webPreferences: {session: profile}
  })
  window.on('closed', () => {
    used.delete(copy)
  })
  const seen = {...marks, window: Date.now()}
  if (memory) {
    dialog.showMessageBox(window, memoryWarning).catch(warn)
  }
  guard(editor, window, window.webContents, false)
  window.on('page-title-updated', (event: Cancellable) => {
    event.preventDefault()
  })
  window.webContents.debugger.attach()
  await window.loadURL('about:blank')
  await window.webContents.debugger.sendCommand('Page.enable')
  await window.webContents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', {source: probe})
  await window.loadURL(editor)
  await report(window, window.webContents, {copy, memory, from, marks: seen})
}

/** Resolves to the editor's address once the app and its server are up. */
const start = async (): Promise<string> => {
  await app.whenReady()
  return serveFirst(preparing, ports)
}

const isMemory = (asked: unknown): boolean =>
  typeof asked === 'object' && asked !== null && 'memory' in asked && asked.memory === true

const run = async (ready: Readonly<PromiseLike<string>>): Promise<void> => {
  const editor = await ready
  const reported = openCopy(editor, started, {server: Date.now()}, inMemory)
  // A failed timing must not close a working editor. Only setup depends on it.
  if (preparing) {
    await reported
    await sleep(settle)
    app.quit()
  } else {
    reported.catch(warn)
  }
}

if (app.requestSingleInstanceLock({memory: inMemory})) {
  const ready = start()
  app.on('window-all-closed', () => {
    app.quit()
  })
  // Running start again opens another copy.
  app.on('second-instance', (_: unknown, __: unknown, ___: unknown, asked: unknown) => {
    // Setup closes the app when it is done, which would close an extra copy too.
    if (preparing) {
      return
    }
    const from = Date.now()
    ready
      .then(async editor => {
        await openCopy(editor, from, {}, isMemory(asked))
        return editor
      })
      .catch(warn)
  })
  run(ready).catch((error: unknown) => {
    dialog.showErrorBox('Humanoit could not start', String(error))
    app.exit(1)
  })
} else {
  app.quit()
}
