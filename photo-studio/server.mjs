import {readFile, writeFile, mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, isAbsolute} from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {randomBytes} from 'node:crypto'
import {checkCamera, checkGLB, lamps, limit} from './contract.js'

const file = name => fileURLToPath(new URL(name, import.meta.url))
const exec = promisify(execFile)
export async function render(blender, bytes, view, signal) {
  signal.throwIfAborted()
  const dir = await mkdtemp(join(tmpdir(), 'humanoit-still-'))
  try {
    await writeFile(join(dir, 'snapshot.glb'), bytes, {mode: 0o600})
    await writeFile(join(dir, 'view.json'), JSON.stringify({...view, lamps}), {mode: 0o600})
    signal.throwIfAborted()
    const {stdout, stderr} = await exec(
      blender,
      [
        '--background',
        '--factory-startup',
        '--disable-autoexec',
        '--offline-mode',
        '-t',
        '4',
        '--debug-cycles',
        '--python-exit-code',
        '1',
        '--python',
        file('render.py')
      ],
      {cwd: dir, windowsHide: true, timeout: 90000, maxBuffer: 8000000, signal}
    )
    signal.throwIfAborted()
    const device = (stdout + '\n' + stderr).match(/Path tracing on: [^\r\n]+\(OptiX\)/)
    if (!device) {
      throw Error('OptiX device unconfirmed')
    }
    console.log(device[0])
    const png = await readFile(join(dir, 'result.png'))
    if (
      png.readUInt32BE(0) !== 0x89504e47 ||
      png.readUInt32BE(16) !== view.size ||
      png.readUInt32BE(20) !== view.size
    ) {
      throw Error('Invalid renderer output')
    }
    return png
  } finally {
    await rm(dir, {recursive: true, force: true, maxRetries: 3})
  }
}

export function photoRoutes({host, blender, worker = render, live = false}) {
  const origin = 'http://' + host
  const key = randomBytes(24).toString('hex')
  let bundle,
    busy = false
  if (blender && !isAbsolute(blender)) {
    throw Error('Choose an absolute path for HUMANOIT_PHOTO_BLENDER.')
  }
  return async function route(req, res, next) {
    if (!req.url.startsWith('/__photo/')) {
      return next()
    }
    function send(status, type, data) {
      if (res.destroyed) {
        return
      }
      res.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Frame-Options': 'SAMEORIGIN',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src blob:; connect-src 'self' blob:; frame-ancestors 'self'; base-uri 'none'"
      })
      res.end(data)
    }
    const fail = (status, msg) => send(status, 'text/plain', msg)
    const h = req.headers
    if (
      req.socket.remoteAddress !== '127.0.0.1' ||
      h.host !== host ||
      h['sec-fetch-site'] !== 'same-origin' ||
      (h.origin && h.origin !== origin)
    ) {
      return fail(403, 'Local only')
    }
    if (req.method === 'GET' && req.url === '/__photo/' && h['sec-fetch-dest'] === 'iframe') {
      const html = await readFile(file('viewer.html'), 'utf8')
      return send(200, 'text/html; charset=utf-8', html.replace('RENDER_KEY', blender ? key : ''))
    }
    if (req.method === 'GET' && req.url === '/__photo/viewer.js') {
      // Compile in memory on first use only. The main editor keeps its own Three version.
      bundle ??= import('esbuild').then(async ({build}) => {
        const compile = enabled =>
          build({
            entryPoints: [file('viewer.js')],
            bundle: true,
            write: false,
            define: {__PHOTO_LIVE__: String(enabled)},
            format: 'esm',
            target: 'es2022',
            external: ['oidn-webgpu']
          })
        if (live) {
          try {
            return await compile(true)
          } catch {
            console.warn('Live reflections build failed. Using standard Photo Studio.')
          }
        }
        return compile(false)
      })
      return send(200, 'text/javascript; charset=utf-8', (await bundle).outputFiles[0].contents)
    }
    if (!blender || req.url !== '/__photo/render') {
      return fail(404, 'Unavailable')
    }
    if (
      req.method !== 'POST' ||
      h.origin !== origin ||
      h['x-photo'] !== key ||
      h['content-type'] !== 'model/gltf-binary'
    ) {
      return fail(403, 'Denied')
    }
    if (busy) {
      return fail(409, 'Renderer busy')
    }
    const length = Number(h['content-length'])
    if (!Number.isSafeInteger(length) || length < 28 || length > limit || h['x-view']?.length > 512) {
      return fail(413, 'Invalid request size')
    }
    const controller = new AbortController()
    const cancel = () => controller.abort()
    res.on('close', cancel)
    busy = true
    try {
      const view = checkCamera(JSON.parse(h['x-view']))
      const chunks = []
      let size = 0
      for await (const part of req) {
        size += part.length
        if (size > length) {
          return fail(413, 'Snapshot too large')
        }
        chunks.push(part)
      }
      if (size !== length) {
        return fail(400, 'Incomplete snapshot')
      }
      const bytes = Buffer.concat(chunks)
      checkGLB(bytes)
      controller.signal.throwIfAborted()
      try {
        const png = await worker(blender, bytes, view, controller.signal)
        if (!controller.signal.aborted) {
          send(200, 'image/png', png)
        }
      } catch {
        fail(
          503,
          'OptiX still unavailable. Check Blender and the selected GPU. The browser preview remains available.'
        )
      }
    } catch {
      fail(400, 'Invalid snapshot or view')
    } finally {
      res.off('close', cancel)
      busy = false
    }
  }
}
