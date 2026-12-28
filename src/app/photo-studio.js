// The current editor owns authorization, pose suspension and texture baking.
const sessions = new WeakMap()
/**
 * @param {{readonly loading?:boolean, readonly s:unknown, readonly origin:unknown, readonly snapshot:()=>unknown, readonly task:(title:string,work:()=>Promise<ArrayBuffer|undefined>)=>Promise<unknown>,readonly modal?:OpenModal}} ctx - Editor session.
 * @param {unknown} state - Expected project identity.
 * @param {unknown} origin - Expected project location.
 * @param {string} fingerprint - Serialized project at launch.
 */
export async function photoStudio(ctx, state, origin, fingerprint) {
  if (ctx.loading === true || sessions.has(ctx)) {
    return
  }
  const session = new AbortController()
  sessions.set(ctx, session)
  const current = () => !session.signal.aborted && ctx.s === state && ctx.origin === origin
  const valid = () => current() && JSON.stringify(ctx.snapshot()) === fingerprint
  window.addEventListener('pagehide', () => session.abort(), {signal: session.signal})
  try {
    if (!valid()) {
      return
    }
    const bytes = await ctx.task('Preparing Photo Studio…', async () => {
      const {exportAsset} = await import('./export.js')
      if (!valid()) {
        return
      }
      let snapshot
      const ok = await exportAsset(
        ctx,
        'glb',
        (data, name, type) => {
          if (!valid()) {
            return false
          }
          if (type !== 'model/gltf-binary' || !(data instanceof Uint8Array) || data.length > 192000000) {
            throw Error('Photo Studio needs a posed GLB up to 192 MB.')
          }
          snapshot = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
          return true
        },
        {textures: true, current: valid}
      )
      if (ok && valid()) {
        return snapshot
      }
    })
    if (bytes instanceof ArrayBuffer && valid() && ctx.modal) {
      await showSnapshot(bytes, session, {current, modal: ctx.modal, valid})
    }
  } finally {
    session.abort()
    sessions.delete(ctx)
  }
}

/** @typedef {(title:string, options:Readonly<{cls:string}>) => {dialog:HTMLDialogElement,main:HTMLElement}} OpenModal */
/** @typedef {{readonly current:()=>boolean, readonly valid:()=>boolean, readonly modal:OpenModal}} Preview */

/**
 * @param {HTMLIFrameElement} frame - Isolated WebGPU viewer.
 * @param {HTMLDialogElement} dialog - Editor's native host.
 * @param {AbortSignal} signal - Stops keyboard forwarding on teardown.
 */
function connectViewer(frame, dialog, signal) {
  const doc = frame.contentDocument
  if (!doc || signal.aborted) {
    return
  }
  // The embedded viewer inherits neither theme variables nor keyboard events.
  const theme = getComputedStyle(document.documentElement)
  for (const token of [
    'interface-font',
    'panel',
    'raised',
    'sunken',
    'hover',
    'border-2',
    'text',
    'text-2',
    'accent',
    'accent-2',
    'inset'
  ]) {
    const name = `--pg-${token}`
    doc.documentElement.style.setProperty(name, theme.getPropertyValue(name))
  }
  doc.addEventListener(
    'keydown',
    event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !doc.querySelector('dialog[open]')) {
        event.preventDefault()
        dialog.close()
      }
    },
    {signal}
  )
}

/**
 * @param {OpenModal} modal - Native editor dialog factory.
 * @param {AbortSignal} signal - Lifetime of the current snapshot.
 * @returns {{dialog:HTMLDialogElement,frame:HTMLIFrameElement,main:HTMLElement,release:()=>void}} Controls and cleanup.
 */
function openViewer(modal, signal) {
  let opener = document.activeElement
  const {dialog, main} = modal('Photo Studio', {cls: 'photo-studio'})
  const frame = document.createElement('iframe')
  dialog.style.cssText =
    'width:96vw;height:94dvh;max-height:94dvh;max-width:none;overflow:hidden;display:flex;flex-direction:column'
  main.style.cssText = 'padding:0;flex:1;min-height:0;display:flex'
  frame.style.cssText = 'width:100%;height:100%;border:0'
  frame.title = 'Photo Studio'
  frame.addEventListener(
    'load',
    () => {
      connectViewer(frame, dialog, signal)
    },
    {signal}
  )
  function release() {
    const viewer = frame.contentWindow
    if (viewer) {
      viewer.dispatchEvent(new Event('photo-close'))
    }
    frame.remove()
    if (dialog.open) {
      dialog.close()
    }
    dialog.remove()
    // The editor becomes inert during preparation, which can leave focus on the body.
    if (opener && opener === document.body) {
      opener = document.querySelector('button.export')
    }
    if (opener && opener instanceof HTMLElement && opener.isConnected) {
      opener.focus({preventScroll: true})
    }
  }
  return {dialog, frame, main, release}
}

const pollMilliseconds = 250
const detachedLength = 0

/**
 * @param {ArrayBuffer} snapshot - Authorized snapshot, released on transfer or close.
 * @param {AbortController} session - Owns the renderer and its listeners.
 * @param {Preview} preview - Checks current project and fingerprint before transfer.
 * @returns {Promise<void>} Resolves when the frame has been released.
 */
export function showSnapshot(snapshot, session, preview) {
  return new Promise(resolve => {
    const {signal} = session
    const {dialog, frame, main, release} = openViewer(preview.modal, signal)
    const watch = setInterval(() => {
      if (!preview.current() || !dialog.isConnected) {
        end()
      }
    }, pollMilliseconds)
    function end() {
      clearInterval(watch)
      signal.removeEventListener('abort', end)
      session.abort()
      release()
      resolve()
    }
    window.addEventListener(
      'message',
      event => {
        const viewer = frame.contentWindow
        if (
          !viewer ||
          event.source !== viewer ||
          event.origin !== location.origin ||
          event.data !== 'photo-ready' ||
          snapshot.byteLength === detachedLength
        ) {
          return
        }
        if (!dialog.open || !preview.valid()) {
          end()
          return
        }
        // Transfer detaches this buffer, so a second ready message cannot reuse it.
        viewer.postMessage({kind: 'active', snapshot}, location.origin, [snapshot])
      },
      {signal}
    )
    signal.addEventListener('abort', end, {once: true})
    // Release the renderer before the native modal removes its iframe.
    dialog.addEventListener('close', end, {capture: true, once: true, signal})
    frame.src = '/__photo/'
    main.append(frame)
  })
}
