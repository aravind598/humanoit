/*
 * A link that finishes in the background of a context using KHR_parallel_shader_compile is kept in
 * memory, not on disk. The same link in a context that never enabled it is saved once its status is
 * read. So a slow program is linked a second time, alongside, in a hidden twin context.
 */

// Three enables these on every renderer. The browser's cache key may depend on them.
const extensions = [
    'EXT_color_buffer_float',
    'WEBGL_clip_cull_distance',
    'OES_texture_float_linear',
    'EXT_color_buffer_half_float',
    'WEBGL_multisampled_render_to_texture',
    'WEBGL_render_shared_exponent'
  ],
  // A program linked within this came from the cache.
  quick = 300,
  // The twin may have queued behind the page's program, so it gets that long again plus this.
  margin = 2000,
  pause = 100

interface Submitted {
  readonly program?: WebGLProgram
  readonly isReady: () => boolean
}

type Context = Readonly<
  Pick<
    WebGL2RenderingContext,
    | 'attachShader'
    | 'compileShader'
    | 'createProgram'
    | 'createShader'
    | 'flush'
    | 'getExtension'
    | 'getProgramParameter'
    | 'getAttachedShaders'
    | 'getShaderParameter'
    | 'getShaderSource'
    | 'isContextLost'
    | 'linkProgram'
    | 'shaderSource'
    | 'LINK_STATUS'
    | 'SHADER_TYPE'
  >
>
type Sources = readonly (readonly [number, string])[]

let shared: Context | null = null,
  users = 0

const isContext = (value: unknown): value is Context =>
    typeof value === 'object' && value !== null && 'getAttachedShaders' in value,
  isSubmitted = (value: unknown): value is Submitted =>
    typeof value === 'object' && value !== null && 'program' in value && 'isReady' in value

function openTwin(): Context {
  if (!shared) {
    shared = new globalThis.OffscreenCanvas(1, 1).getContext('webgl2', {
      antialias: false,
      depth: false,
      powerPreference: 'high-performance'
    })
    for (const name of extensions) {
      shared?.getExtension(name)
    }
  }
  if (!shared) {
    throw new Error('No second context.')
  }
  users += 1
  return shared
}

function closeTwin(): void {
  users -= 1
  if (users === 0) {
    shared?.getExtension('WEBGL_lose_context')?.loseContext()
    shared = null
  }
}

/*
 * Three binds no attribute before linking these programs: the skin materials set no
 * index0AttributeName and their geometry has no morph targets. So the sources are the whole key.
 */
function link(twin: Context, sources: Sources): WebGLProgram {
  const program = twin.createProgram()
  for (const [type, source] of sources) {
    const shader = twin.createShader(type)
    if (!shader) {
      throw new Error('No second shader.')
    }
    twin.shaderSource(shader, source)
    twin.compileShader(shader)
    twin.attachShader(program, shader)
  }
  twin.linkProgram(program)
  twin.flush()
  return program
}

// Start the twin if the page's program is slow. Reading its status before it linked stalls the GPU.
function watch(gl: Context, submitted: Submitted, sources: Sources): void {
  const began = globalThis.performance.now()
  let twin: Context | null = null,
    copy: WebGLProgram | null = null
  const finish = (): void => {
      try {
        // The page's program linked, so it may be disposed by now. A lost context still cancels.
        if (twin && copy && !gl.isContextLost()) {
          twin.getProgramParameter(copy, twin.LINK_STATUS)
        }
      } finally {
        closeTwin()
      }
    },
    poll = (): void => {
      try {
        // Disposing the material destroys the program. Before it linked, there is nothing to save.
        const gone = gl.isContextLost() || !submitted.program
        if (!gone && !submitted.isReady()) {
          if (!twin && globalThis.performance.now() - began >= quick) {
            twin = openTwin()
            copy = link(twin, sources)
          }
          globalThis.setTimeout(poll, pause)
        } else if (twin && gone) {
          closeTwin()
        } else if (twin) {
          globalThis.setTimeout(finish, globalThis.performance.now() - began + margin)
        }
      } catch {
        // Saving is optional.
        if (twin) {
          closeTwin()
        }
      }
    }
  globalThis.setTimeout(poll, pause)
}

/** Save a just submitted three program for the next launch. Call before its first use. */
export function keepProgram(gl: unknown, submitted: unknown): void {
  // A linked program needs no twin, and three may already have deleted its shaders.
  if (!isContext(gl) || !isSubmitted(submitted) || !submitted.program || submitted.isReady()) {
    return
  }
  try {
    // Three deletes the shaders at first use, so read them now.
    const sources = (gl.getAttachedShaders(submitted.program) ?? []).map(shader => {
      const source = gl.getShaderSource(shader)
      if (source === null || source === '') {
        throw new Error('No shader source.')
      }
      return [Number(gl.getShaderParameter(shader, gl.SHADER_TYPE)), source] as const
    })
    watch(gl, submitted, sources)
  } catch {
    // Saving is optional.
  }
}
