import {keepProgram} from '../../src/studio/shader-keep.ts'
import {WebGLExtensions} from 'three/src/renderers/webgl/WebGLExtensions.js'

/** @type {(passed: boolean, message: string) => void} */
const expect = (passed, message) => {
    if (!passed) {
      throw new Error(message)
    }
  },
  /** @type {{at: number, run: () => void}[]} */
  timers = [],
  /** @type {string[]} */
  log = [],
  state = {broken: false, lost: false, now: 0},
  /** @type {Map<object, string>} */
  sources = new Map(),
  twinContext = {
    LINK_STATUS: 'status',
    attachShader: (/** @type {unknown} */ _program, /** @type {Readonly<object>} */ shader) => {
      log.push(`attach ${sources.get(shader)}`)
    },
    compileShader: (/** @type {Readonly<object>} */ shader) => {
      log.push(`compile ${sources.get(shader)}`)
    },
    createProgram: () => ({}),
    createShader: () => ({}),
    flush: () => log.length,
    getExtension: (/** @type {string} */ name) => {
      log.push(`extension ${name}`)
      return {
        loseContext: () => {
          log.push('lose')
        }
      }
    },
    getProgramParameter: () => {
      log.push(`status at ${state.now}`)
      return true
    },
    linkProgram: () => {
      if (state.broken) {
        throw new Error('Twin failed.')
      }
      log.push(`link at ${state.now}`)
    },
    shaderSource: (/** @type {Readonly<object>} */ shader, /** @type {string} */ source) => {
      sources.set(shader, source)
    }
  },
  page = {
    SHADER_TYPE: 'type',
    getAttachedShaders: () => [
      {source: 'vertex', type: 1},
      {source: 'fragment', type: 2}
    ],
    getShaderParameter: (/** @type {Readonly<{type: number}>} */ shader) => shader.type,
    getShaderSource: (/** @type {Readonly<{source: string}>} */ shader) => shader.source,
    isContextLost: () => state.lost
  }

Object.assign(globalThis, {
  OffscreenCanvas: class {
    getContext = () => twinContext
  },
  performance: {now: () => state.now},
  setTimeout: (/** @type {() => void} */ run, /** @type {number} */ delay) => {
    timers.push({at: state.now + delay, run})
  }
})

// Submit programs that link at the given times, then run every timer in time order. Later than the
// given times, the programs are disposed or the context is lost.
const run = (
    /** @type {readonly number[]} */ linkedAt,
    disposedAfter = Number.POSITIVE_INFINITY,
    lostAfter = Number.POSITIVE_INFINITY
  ) => {
    log.length = 0
    state.now = 0
    const submitted = linkedAt.map(at => ({
      isReady: () => state.now >= at,
      program: /** @type {object | undefined} */ ({})
    }))
    for (const made of submitted) {
      keepProgram(page, made)
    }
    for (let next = timers.shift(); next; next = timers.shift()) {
      state.now = next.at
      state.lost = state.now > lostAfter
      for (const made of submitted) {
        if (state.now > disposedAfter) {
          made.program = undefined
        }
      }
      next.run()
      timers.sort(
        (/** @type {Readonly<{at: number}>} */ left, /** @type {Readonly<{at: number}>} */ right) =>
          left.at - right.at
      )
    }
    return submitted
  },
  logged = (/** @type {string} */ start) => log.filter(line => line.startsWith(start))

run([200])
expect(log.length === 0, 'A quick link must not open a twin')

const [slow] = run([5000])
expect(logged('attach').join(',') === 'attach vertex,attach fragment', 'The twin got other sources')
expect(
  logged('compile').join(',') === 'compile vertex,compile fragment',
  'The twin shaders were not compiled'
)
expect(logged('link').join(',') === 'link at 300', 'The twin must start after the quick window')
// Linked at 5000: read only after that long again, plus the margin.
expect(logged('status').join(',') === 'status at 12000', 'The status was read early')
expect(log.at(-1) === 'lose', 'The twin was not released')
expect(!log.some(line => line.includes('parallel')), 'The twin must never use parallel compile')
log.length = 0
keepProgram(page, slow)
expect(timers.length === 0 && log.length === 0, 'A linked program needs no twin')

// three.js enables these on every renderer, and the twin must match it. An upgrade that changes
// the list, or moves this file, fails here.
/** @type {string[]} */
const wanted = []
const fake = {
    getExtension: (/** @type {string} */ name) => {
      wanted.push(`extension ${name}`)
      return null
    }
  },
  /** @type {unknown} */
  installed = Reflect.construct(WebGLExtensions, [fake])
if (
  typeof installed === 'object' &&
  installed !== null &&
  'init' in installed &&
  typeof installed.init === 'function'
) {
  Reflect.apply(installed.init, installed, [])
}
run([5000])
expect(
  wanted.length > 0 &&
    logged('extension').join(',') === [...wanted, 'extension WEBGL_lose_context'].join(','),
  'The twin extensions differ from three.js'
)

// Two programs share one twin. It stays until the second is read.
run([1000, 9000])
expect(
  logged('status').length === 2 && log.indexOf('lose') === log.length - 1,
  'The shared twin was released early'
)

run([Number.POSITIVE_INFINITY], 1000)
expect(
  logged('status').length === 0 && log.at(-1) === 'lose',
  'Dispose before the link must stop the twin unread'
)

// The preview studio is disposed soon after its link, long before the planned read.
run([5000], 6000)
expect(
  logged('status').join(',') === 'status at 12000' && log.at(-1) === 'lose',
  'A program disposed after linking must still be saved'
)

run([5000], Number.POSITIVE_INFINITY, 1000)
expect(logged('status').length === 0 && log.at(-1) === 'lose', 'A lost context must stop the twin')
state.lost = false

state.broken = true
run([5000])
expect(log.at(-1) === 'lose' && timers.length === 0, 'A failing twin must be released')
state.broken = false

Object.assign(globalThis, {OffscreenCanvas: undefined})
run([5000])
expect(log.length === 0 && timers.length === 0, 'Without a twin there is nothing to do')
