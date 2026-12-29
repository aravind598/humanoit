import {
  BufferGeometry,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  ShaderLib,
  WebGLRenderTarget
} from 'three'
import {hasDetail, leanShader, leanSkin, previewReady, previewScene} from '../../src/studio/lean-skin.ts'
import {materialVariants} from '../../src/studio/material-variants.js'
import {fabricGLSL} from '../../src/studio/fabric.js'

/** @type {(passed: boolean, message: string) => void} */
const expect = (passed, message) => {
    if (!passed) {
      throw new Error(message)
    }
  },
  foot = 'footSkin(tissue,p,paint.specular,footRecess);',
  hand = 'handSkin(tissue,p);',
  lean = leanShader(fabricGLSL),
  side = {left: {}}

// The real shader: each call once, and nothing else differs. A call renamed upstream fails here.
expect(fabricGLSL.split(foot).length === 2 && fabricGLSL.split(hand).length === 2, 'A skin call moved')
expect(
  lean === fabricGLSL.replace(foot, 'footRecess=0.;').replace(hand, ''),
  'The lean text differs by more than the two calls'
)
for (const missing of [fabricGLSL.replace(foot, ''), fabricGLSL.replace(hand, ''), fabricGLSL + hand]) {
  expect(leanShader(missing) === missing, 'A missing or repeated call must keep the full text')
}

const looks = [
  undefined,
  {},
  {footDetail: {}, handDetail: {}},
  {footDetail: side},
  {handDetail: side},
  {footDetail: {right: {}}}
]
expect(
  looks.map((/** @type {unknown} */ look) => Number(hasDetail(look))).join('') === '000111',
  'Detail misjudged'
)

// A figure and renderer without a GPU. Timers run by hand, so the background work is deterministic.
/** @type {Map<number, () => void>} */
const timers = new Map()
let count = 0
Object.assign(globalThis, {
  clearTimeout: (/** @type {number} */ id) => timers.delete(id),
  document: {documentElement: {dataset: {ready: 'true'}}},
  setTimeout: (/** @type {() => void} */ run) => {
    count += 1
    timers.set(count, run)
    return count
  }
})
const tick = () => {
    const [next] = timers
    if (next) {
      const [id, run] = next
      timers.delete(id)
      run()
    }
  },
  stock = () => ({
    fragmentShader: ShaderLib.standard.fragmentShader,
    uniforms: {},
    vertexShader: ShaderLib.standard.vertexShader
  }),
  setup = (
    /** @type {Readonly<{parallel?: boolean, linked?: boolean, engine?: string, colorSpace?: string}>} */ {
      parallel = true,
      linked = false,
      engine = 'epic',
      colorSpace = 'srgb'
    } = {}
  ) => {
    const material = new MeshStandardMaterial(),
      /** @type {string[]} */
      compiled = [],
      /** @type {unknown[]} */
      kept = [],
      /** @type {{target: unknown, shadows: boolean}[]} */
      states = [],
      bound = {target: /** @type {unknown} */ ('canvas'), face: 0, level: 0},
      shadowMap = {enabled: false},
      fullKey = 'original',
      camera = new PerspectiveCamera(),
      state = {broken: false, drawn: true, linked, lost: false, refused: false, shown: linked},
      program = {isReady: () => state.linked, program: {}},
      // The pictures' program links on its own.
      pictures = {isReady: () => state.shown, program: {}},
      /** @type {(readonly unknown[])[]} */
      received = [],
      /** @type {unknown[]} */
      texts = [],
      /** @type {(...ignored: readonly unknown[]) => void} */
      skip = () => {
        compiled.at(0)
      },
      /** @type {(...args: readonly unknown[]) => void} */
      record = (...args) => {
        received.push(args)
      },
      /** @type {(readonly unknown[])[]} */
      forwarded = [],
      mesh = new Mesh(new BufferGeometry(), material),
      figure = {
        body: {engine},
        mesh,
        surface: {material, update: record}
      },
      renderer = {
        compile: (
          /** @type {Readonly<{material?: unknown, children?: readonly Readonly<{material?: unknown}>[]}>} */ object
        ) => {
          const found = object.material ?? object.children?.[0]?.material,
            used = found instanceof MeshStandardMaterial ? found : material,
            shader = stock()
          if (state.broken || (state.refused && used.name === 'picture')) {
            throw new Error('No compile.')
          }
          compiled.push(used.customProgramCacheKey())
          Reflect.apply(Reflect.get(used, 'onBeforeCompile'), used, [shader])
          texts.push(shader.fragmentShader)
          states.push({shadows: shadowMap.enabled, target: bound.target})
          return new Set([used])
        },
        extensions: {has: () => parallel},
        getActiveCubeFace: () => bound.face,
        getActiveMipmapLevel: () => bound.level,
        getContext: () => ({
          flush: skip,
          // Only the shader saving reads the attached shaders.
          getAttachedShaders: (/** @type {unknown} */ linking) => {
            kept.push(linking)
            // Saving is optional, so failing here leaves no timer behind.
            throw new Error('No shaders in this fake.')
          },
          isContextLost: () => state.lost
        }),
        getRenderTarget: () => bound.target,
        outputColorSpace: 'srgb',
        properties: {
          get: (/** @type {Readonly<{name: string}>} */ used) => ({
            currentProgram: used.name === 'picture' ? pictures : state.drawn ? program : undefined,
            outputColorSpace: colorSpace
          })
        },
        setRenderTarget: (/** @type {unknown} */ target, face = 0, level = 0) => {
          Object.assign(bound, {face, level, target})
        },
        shadowMap
      }
    Object.assign(material, {
      customProgramCacheKey: () => fullKey,
      onBeforeCompile: (/** @type {Readonly<{uniforms: object}>} */ shader) => {
        Object.assign(shader.uniforms, {skinColor: {value: 1}})
        Object.assign(shader, {fragmentShader: fabricGLSL})
      }
    })
    let redraws = 0
    material.addEventListener(/** @type {never} */ ('bodytexture'), () => {
      redraws += 1
    })
    const compile = () => {
      const shader = stock()
      Reflect.apply(Reflect.get(material, 'onBeforeCompile'), material, [shader])
      return shader
    }
    Object.assign(mesh, {
      onBeforeRender: (/** @type {readonly unknown[]} */ ...args) => {
        forwarded.push(args)
      }
    })
    leanSkin(figure, {camera: () => camera, renderer, scene: new Scene()})
    return {
      build: () => compile().fragmentShader,
      compile,
      draw: (
        /** @type {Readonly<{viewport?: boolean, used?: unknown}>} */ {viewport = true, used = material} = {}
      ) => {
        const args = [null, null, {userData: {studioViewport: viewport}}, null, used]
        Reflect.apply(Reflect.get(mesh, 'onBeforeRender'), mesh, args)
        return args
      },
      redraws: () => redraws,
      forwarded,
      bound,
      compiled,
      kept,
      states,
      dispose: () => {
        material.dispose()
      },
      figure,
      fullKey,
      key: () => material.customProgramCacheKey(),
      material,
      received,
      renderer,
      state,
      texts
    }
  }

const drain = () => {
    while (timers.size > 0) {
      tick()
    }
  },
  plain = (/** @type {string} */ text) =>
    text.includes('diffuseColor.rgb=mix(skinColor*vPigment,studioFabric,suit)'),
  varyings = 'varying vec3 vForm,vPigment;\nvarying vec2 vCut;\n',
  {dataset} = globalThis.document.documentElement

// The first draw is plain, and the lean program links behind it before the editor is ready.
const first = setup()
dataset.ready = 'false'
const plainKey = first.key(),
  shader = first.compile()
const drawnWith = first.draw()
expect(
  first.forwarded[0]?.length === drawnWith.length &&
    drawnWith.every((value, i) => value === first.forwarded[0]?.[i]),
  'The mesh lost its own draw callback'
)
expect(plain(shader.fragmentShader) && plainKey.endsWith('|simple-skin'), 'A new figure must start plain')
expect('skinColor' in shader.uniforms, 'Plain must keep the uniforms of the original')
expect(
  shader.fragmentShader.startsWith(
    `uniform vec3 skinColor,studioFabric;\nuniform float studioOpacity;\nuniform bool meshTop,meshShorts;\n${varyings}`
  ),
  'The plain color lost its uniforms or varyings'
)
expect(
  shader.vertexShader.startsWith(`attribute vec3 form,pigment;\nattribute vec2 cut;\n${varyings}`) &&
    shader.vertexShader.includes('vForm=form;vPigment=pigment;vCut=cut;'),
  'The plain vertices lost their varyings'
)
tick()
const leanKey = first.compiled[0] ?? ''
expect(leanKey.endsWith('|lean-skin') && first.texts[0] === lean, 'The lean program was not submitted')
expect(first.kept.length === 1, 'The lean program was not saved')
expect(plain(first.build()), 'Submitting must leave the drawn skin plain')
dataset.ready = 'true'
tick()
expect(first.key() === plainKey && first.redraws() === 0, 'An unlinked program must not be drawn')
expect(first.compiled.length === 1, 'The full program must wait for the lean one to link')
dataset.ready = 'false'
first.state.linked = true
tick()
expect(first.key() === leanKey && first.build() === lean, 'A linked program must be drawn')
tick()
expect(first.redraws() === 1, 'The stage was not asked to draw again')
tick()
expect(first.compiled.length === 1, 'The full program must wait for the editor')
dataset.ready = 'true'
drain()
expect(first.compiled[1] === first.fullKey && first.key() === leanKey, 'The full program was not prepared')
first.dispose()

// Plain never stays: not after a lost context, nor after a failure.
const lostPlain = setup()
lostPlain.state.lost = true
tick()
expect(!plain(lostPlain.build()), 'A lost context must not leave the plain skin')

// Disposing right after leaving plain also drops the redraw.
timers.clear()
const promoted = setup()
promoted.draw({viewport: false})
promoted.dispose()
expect(timers.size === 0, 'Dispose must stop the redraw')

// Stills and override materials force the real skin. Detail goes straight to full.
const still = setup(),
  override = setup()
still.draw({viewport: false})
override.draw({used: new MeshStandardMaterial()})
expect(still.build() === lean && override.build() === lean, 'Only the live viewport may draw plain')
for (const made of [still, override]) {
  made.dispose()
}
timers.clear()

// Detail of either digit switches to full, and the update keeps its arguments.
for (const look of [{footDetail: side}, {handDetail: side}]) {
  const changed = setup(),
    {version} = changed.material
  changed.figure.surface.update(look, 'tint', true)
  changed.draw({viewport: false})
  expect(changed.material.version > version, 'Detail must ask for a new program')
  const [got = []] = changed.received
  expect(got[0] === look && got[1] === 'tint' && got[2] === true, 'An update lost arguments')
  expect(changed.build() === fabricGLSL, 'Detail must bring back the full text')
  expect(changed.key() === changed.fullKey, 'Full must use the original key')
  changed.dispose()
}

// Strand hair draws a clone of the skin. It never draws plain, and it is the one prepared.
timers.clear()
const strand = setup({linked: true}),
  mesh = strand.figure.mesh,
  variants = materialVariants(() => undefined)
variants.bind(mesh, () => 'strand')
const clone = mesh.material
const plainVersion = clone.version
strand.draw({used: clone})
expect(clone.version > plainVersion, 'A clone must leave the plain skin at once')
variants.restore()
const cloneVersion = clone.version
drain()
expect(clone !== strand.material, 'No clone was bound')
expect(strand.compiled.join(',') === `${strand.fullKey}-strand`, 'The clone was not prepared')
expect(strand.texts[0] === fabricGLSL && strand.build() === lean, 'The clone must link the full text once')
expect(clone.version > cloneVersion, 'The clone must go back to the lean program')
strand.dispose()

// Closing the stage stops the background work.
const closed = setup()
closed.dispose()
expect(timers.size === 0, 'Dispose must stop the background work')

// The preview waits for the figure's program, then for its own.
const fail = (/** @type {unknown} */ error) => {
    throw error
  },
  flush = async () => {
    await new Promise(resolve => {
      globalThis.setImmediate(resolve)
    })
  },
  settled = async (/** @type {Readonly<Promise<void>>} */ promise) => {
    let done = false
    const watch = async () => {
      await promise
      done = true
    }
    watch().catch(fail)
    await flush()
    return done
  },
  shownCard = () => ({isConnected: true}),
  // A studio's scene, with the one skin its pictures share.
  studio = (body = {}) => {
    const scene = new Scene(),
      skin = new MeshStandardMaterial({name: 'picture'})
    skin.customProgramCacheKey = () => 'picture'
    scene.add(new Mesh(new BufferGeometry(), skin))
    previewScene(body, scene, 'preview')
    return body
  },
  preview = async (
    /** @type {object} */ renderer,
    /** @type {Readonly<{isConnected: boolean}>} */ card = shownCard(),
    /** @type {Readonly<{stage?: object, body?: object}>} */ moved = {},
    /** @type {object} */ body = studio()
  ) => {
    const stage = {renderer}
    await previewReady(stage, body, card, Object.assign({body, stage}, moved))
  },
  // Runs timers one by one, letting each waiting picture go on in between.
  advance = async (steps = 60) => {
    await flush()
    if (steps > 0) {
      tick()
      await advance(steps - 1)
    }
  },
  order = (/** @type {Readonly<{compiled: readonly string[]}>} */ made) =>
    made.compiled.map(key => key.split('|').at(-1)).join(' '),
  outcome = async (/** @type {Readonly<Promise<void>>} */ promise) => {
    try {
      await promise
      return 'shown'
    } catch {
      return 'failed'
    }
  },
  // A picture wanted before the full program goes first, right after the lean one.
  checkFirst = async () => {
    timers.clear()
    const made = setup(),
      other = setup(),
      pending = preview(made.renderer)
    await advance()
    expect(order(made) === 'lean-skin', 'The picture must wait for the lean program')
    made.state.linked = true
    other.state.linked = true
    await advance()
    expect(order(made) === 'lean-skin picture', 'An early picture must go before the full program')
    expect(order(other) === 'lean-skin original', 'Another stage must not wait')
    made.state.shown = true
    await advance()
    expect(order(made) === 'lean-skin picture original', 'The full program must follow the picture')
    expect(await settled(pending), 'The early picture never showed')
  },
  // The full program follows at once when the picture fails.
  checkGivenUp = async () => {
    timers.clear()
    const broken = setup(),
      failed = outcome(preview(broken.renderer))
    broken.state.refused = true
    broken.state.linked = true
    await advance()
    expect((await failed) === 'failed', 'A failed picture must reject')
    expect(order(broken) === 'lean-skin original', 'A failed picture must not hold the full program')
  },
  // Once the full program is submitted, a new picture waits for it. One whose program linked does not.
  checkAfterFull = async () => {
    timers.clear()
    const made = setup(),
      body = studio()
    made.state.linked = true
    made.state.shown = true
    await advance(1)
    const first = preview(made.renderer, shownCard(), {}, body)
    await advance()
    expect(await settled(first), 'The first picture never showed')
    timers.clear()
    const late = setup()
    late.state.linked = true
    await advance(2)
    late.state.linked = false
    await advance(3)
    expect(order(late) === 'lean-skin original', 'The full program was not submitted')
    const waits = preview(late.renderer),
      known = preview(late.renderer, shownCard(), {}, body)
    late.state.shown = true
    await advance()
    expect(!(await settled(waits)), 'A new picture must wait for the full program')
    expect(await settled(known), 'A linked picture program needs no turn')
    late.state.linked = true
    await advance()
    expect(await settled(waits), 'The waiting picture never showed')
  },
  // Nothing may hold a picture for ever.
  checkReleased = async () => {
    timers.clear()
    const disposed = setup(),
      gone = preview(disposed.renderer)
    disposed.state.shown = true
    disposed.dispose()
    await advance()
    expect(await settled(gone), 'A disposed figure must not hold the picture')

    timers.clear()
    const full = setup(),
      clicked = preview(full.renderer)
    full.figure.surface.update({footDetail: side})
    full.state.linked = true
    full.state.shown = true
    await advance()
    expect(await settled(clicked), 'A full figure must not hold the picture')

    timers.clear()
    const undrawn = setup({linked: true})
    undrawn.state.drawn = false
    const unblocked = preview(undrawn.renderer)
    await advance()
    expect(await settled(unblocked), 'A skin never drawn must not hold the picture')

    timers.clear()
    const broken = setup(),
      released = preview(broken.renderer)
    broken.state.shown = true
    broken.state.broken = true
    let threw = false
    try {
      tick()
    } catch {
      threw = true
    }
    broken.state.broken = false
    await advance()
    expect(threw && (await settled(released)), 'A failed compile must not hold the picture')
    expect(!plain(broken.build()), 'A failed compile must not leave the plain skin')

    // Drawn late, the lean program links, so pictures wait again.
    timers.clear()
    const late = setup()
    late.state.drawn = false
    await advance(2)
    late.state.drawn = true
    await advance(2)
    const behind = preview(late.renderer)
    await advance(2)
    expect(order(late) === 'lean-skin', 'A picture must wait for a lean program drawn late')
    late.state.linked = true
    late.state.shown = true
    await advance()
    expect(await settled(behind), 'The late picture never showed')

    timers.clear()
    const serial = setup({parallel: false})
    tick()
    expect(
      timers.size === 0 && serial.compiled.length === 0,
      'No parallel compile must mean no background work'
    )
    expect(serial.build() === lean, 'No parallel compile must mean no plain skin')
    expect(await settled(preview(serial.renderer)), 'No parallel compile must not wait')

    timers.clear()
    const lost = setup(),
      rejected = outcome(preview(lost.renderer))
    lost.state.lost = true
    await advance()
    expect((await rejected) === 'failed', 'A lost context must reject')
  },
  // Every program is saved, each drawn state is restored, and a picture waits for its own link.
  checkSaved = async () => {
    timers.clear()
    const saved = setup()
    saved.bound.target = 'cube'
    const shown = preview(saved.renderer)
    tick()
    expect(
      saved.states[0]?.target === null && saved.bound.target === 'cube',
      'Preparing must draw like the canvas and restore the target'
    )
    Object.assign(saved.bound, {face: 2, level: 1})
    saved.state.linked = true
    await advance()
    expect(saved.kept.length === 2, 'The preview program was not saved')
    expect(
      saved.states[1]?.target === 'preview' && saved.states[1].shadows,
      'The preview was submitted with other state'
    )
    expect(
      saved.bound.target === 'cube' && saved.bound.face === 2 && saved.bound.level === 1,
      'The render target was not restored'
    )
    expect(!saved.renderer.shadowMap.enabled, 'The shadow state was not restored')
    expect(!(await settled(shown)), 'The preview must wait for its own link')
    saved.state.shown = true
    saved.state.linked = false
    await advance()
    expect(await settled(shown), 'A linked preview must start')
    expect(saved.kept.length === 3, 'The full program was not saved')
  },
  // A picture nobody wants by the time its turn comes is never submitted.
  unwanted = async (/** @type {Readonly<{stage?: object, body?: object}>} */ moved, leaves = false) => {
    timers.clear()
    const early = setup({linked: true}),
      card = shownCard(),
      dropped = preview(early.renderer, card, moved)
    card.isConnected = !leaves
    await advance()
    expect(
      (await settled(dropped)) && order(early) === 'lean-skin original',
      'An unwanted picture was compiled'
    )
  },
  checkPreview = async () => {
    await checkFirst()
    await checkGivenUp()
    await checkAfterFull()
    await checkReleased()
    await checkSaved()
    await unwanted({}, true)
    await unwanted({stage: {}})
    await unwanted({body: {}})

    // A linear buffer draws the skin, so the full program is prepared for one.
    timers.clear()
    const buffered = setup({colorSpace: 'srgb-linear'})
    tick()
    expect(
      buffered.states[0]?.target instanceof WebGLRenderTarget && buffered.bound.target === 'canvas',
      'A linear draw needs a linear target'
    )

    timers.clear()
    const other = setup({engine: 'mhr'})
    tick()
    expect(timers.size === 0 && other.compiled.length === 0, 'Only epic bodies prepare in the background')
  }

checkPreview().catch(fail)
