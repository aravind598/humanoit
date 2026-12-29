import {
  BufferGeometry,
  DirectionalLight,
  Mesh,
  MeshStandardMaterial,
  RectAreaLight,
  Scene,
  Vector3
} from 'three/webgpu'
import {argv, stdout} from 'node:process'
import {MotionBudget} from './motion-budget.ts'
import {PortraitLights} from './lighting.ts'
import {SurfaceFilter} from './surface-filter.ts'
import assert from 'node:assert/strict'
import path from 'node:path'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'

await test('motion limits respect the output and compact viewport', () => {
  assert.equal(new MotionBudget('max', 1024, false).side, 640)
  assert.equal(new MotionBudget('max', 512, false).side, 512)
  assert.equal(new MotionBudget('max', 1024, true).side, 256)
  assert.equal(new MotionBudget('30', 512, true).side, 128)
  assert.throws(() => new MotionBudget('30', 0, true), RangeError)
  assert.throws(() => new MotionBudget('120', 512, false), RangeError)
})

/**
 * @param {Readonly<MotionBudget>} budget - Active motion quality.
 * @param {number} ms - Completed frame time.
 * @param {number} count - Frames to observe.
 * @returns {void} Updates the controller.
 */
function feed(budget, ms, count) {
  for (let index = 0; index < count; index += 1) {
    budget.observe(ms, true)
  }
}

const windowFrames = 24
const slow = 40
const fast = 10
const longRun = 400
const firstRise = 384
const maxWork = 8
const reducedWork = 7

await test('raise resolution before path work and cut work first when slow', () => {
  const budget = new MotionBudget('30', 1024, false)
  const beforeRise = 43
  feed(budget, fast, beforeRise)
  assert.equal(budget.side, 256)
  feed(budget, fast, 1)
  assert.equal(budget.side, firstRise)
  feed(budget, fast, longRun)
  assert.deepEqual([budget.side, budget.units], [640, maxWork])
  feed(budget, slow, windowFrames)
  assert.deepEqual([budget.side, budget.units], [640, reducedWork])
})

await test('higher target reacts to the same workload', () => {
  const normal = new MotionBudget('30', 512, false)
  const quick = new MotionBudget('60', 512, false)
  const moderate = 25
  feed(normal, moderate, windowFrames)
  feed(quick, moderate, windowFrames)
  assert.equal(normal.side, 256)
  assert.ok(quick.side < 256)
})
await test('compact motion recovers after reaching the floor', () => {
  const compact = new MotionBudget('30', 1024, true)
  const fixed = new MotionBudget('max', 1024, true)
  feed(fixed, slow, longRun)
  assert.deepEqual([fixed.side, fixed.units], [256, maxWork])
  feed(compact, slow, longRun)
  assert.equal(compact.side, 80)
  feed(compact, fast, longRun)
  assert.equal(compact.side, 256)
})

await test('report a missed target only after sustained overload at the floor', () => {
  const budget = new MotionBudget('30', 1024, true)
  const near = 30
  while (budget.side > 80) {
    feed(budget, slow, 1)
    assert.equal(budget.warning, '')
  }
  feed(budget, slow, windowFrames)
  assert.equal(budget.warning, '')
  feed(budget, slow, windowFrames)
  assert.match(budget.warning, /too slow for smooth ray tracing/u)
  feed(budget, near, windowFrames)
  assert.notEqual(budget.warning, '')
  feed(budget, fast, windowFrames + windowFrames)
  assert.equal(budget.warning, '')
  const sharp = new MotionBudget('60', 1024, true)
  feed(sharp, slow, longRun)
  assert.match(sharp.warning, /Try 30 FPS/u)
})

await test('a stalled device is warned within a few frames, spikes and warm-up are not', () => {
  const stall = 500
  const warm = 4
  const enough = 5
  const notes = {30: /too slow for smooth/u, 60: /Try 30 FPS/u, max: /Try 30 FPS/u}
  for (const [mode, note] of Object.entries(notes)) {
    const budget = new MotionBudget(mode, 1024, false)
    feed(budget, stall, warm + enough - 1)
    assert.equal(budget.warning, '')
    feed(budget, slow, 1)
    feed(budget, stall, enough - 1)
    assert.equal(budget.warning, '')
    feed(budget, stall, 1)
    assert.match(budget.warning, note)
  }
})

await test('a stall warning ends once the controller recovers', () => {
  const recovered = 30
  const stall = 500
  const budget = new MotionBudget('30', 1024, false)
  feed(budget, stall, windowFrames)
  assert.notEqual(budget.warning, '')
  feed(budget, recovered, windowFrames + windowFrames)
  assert.equal(budget.warning, '')
})

await test('hidden frames, invalid times and isolated spikes do not affect quality', () => {
  const budget = new MotionBudget('30', 512, false)
  const almost = 23
  feed(budget, fast, almost)
  budget.observe(slow, true)
  budget.observe(slow, false)
  feed(budget, fast, windowFrames)
  budget.observe(Number.NaN, true)
  assert.equal(budget.side, 256)
})

await test('soft portrait preserves the actual Classic lights and subject', () => {
  const scene = new Scene()
  const classic = new DirectionalLight()
  scene.add(classic)
  const rig = new PortraitLights(scene, new Vector3(), new Vector3(1, 1, 1))
  rig.upload(() => {
    for (const light of scene.children) {
      assert.ok(light instanceof RectAreaLight)
    }
    assert.ok(scene.children.length > 0)
  })
  assert.equal(scene.children[0], classic)
  assert.throws(() => {
    rig.upload(() => {
      throw new Error('GPU error')
    })
  }, /GPU error/u)
  assert.equal(scene.children[0], classic)
})
await test('invalid lighting bounds cannot change the snapshot', () => {
  const scene = new Scene()
  assert.throws(() => new PortraitLights(scene, new Vector3(), new Vector3()), RangeError)
  assert.throws(() => new PortraitLights({}, new Vector3(), new Vector3()), TypeError)
  assert.equal(scene.children.length, 0)
})
await test('missing GPU queue cannot be treated as a completed frame', () => {
  assert.throws(() => MotionBudget.queue({}), TypeError)
  assert.throws(() => MotionBudget.queue({device: {queue: {onSubmittedWorkDone: true}}}), TypeError)
})

await test('source size preserves key flux while a different preset changes it', () => {
  const scene = new Scene()
  const rig = new PortraitLights(scene, new Vector3(), new Vector3(1, 1, 1))
  const sample = () => {
    let power = 0
    rig.upload(() => {
      const [light] = scene.children
      assert.ok(light instanceof RectAreaLight)
      power = light.width * light.height * light.intensity
    })
    return power
  }
  const initial = sample()
  const double = 200
  rig.adjust('soft', 0, double)
  assert.equal(sample(), initial)
  rig.adjust('neon', 0, double)
  assert.notEqual(sample(), initial)
  rig.dispose()
})
await test('invalid controls never enter the tracer', () => {
  const rig = new PortraitLights(new Scene(), new Vector3(), new Vector3(1, 1, 1))
  assert.throws(() => {
    rig.adjust('unknown', 0, 0)
  }, RangeError)
  assert.throws(() => {
    rig.adjust('soft', Number.NaN, 0)
  }, RangeError)
  assert.throws(() => {
    rig.adjust('soft', 0, 0)
  }, RangeError)
  rig.dispose()
})
await test('opaque guidance skips transparent or grouped surfaces', () => {
  const scene = new Scene()
  const material = new MeshStandardMaterial()
  const mesh = new Mesh(new BufferGeometry(), material)
  scene.add(mesh)
  assert.equal(SurfaceFilter.canGuide(scene), true)
  material.transparent = true
  assert.equal(SurfaceFilter.canGuide(scene), false)
  scene.clear().add(new Mesh(mesh.geometry, [new MeshStandardMaterial()]))
  assert.equal(SurfaceFilter.canGuide(scene), false)
})

/** @typedef {{readonly time:number, readonly level:string}} Frame */
const second = 1000
const seconds = 15
const duration = seconds * second
const percentile = 0.95
/**
 * @param {readonly Frame[]} times - Ordered completion offsets in ms.
 * @returns {{counts:number[], gaps:number[]}} Window bins and intervals.
 */
function intervals(times) {
  const counts = Array.from({length: seconds}, () => 0)
  const gaps = []
  let previous = 0
  for (const {time} of times) {
    assert.ok(Number.isFinite(time) && time >= previous && time < duration)
    const index = Math.floor(time / second)
    counts[index] = (counts[index] ?? 0) + 1
    gaps.push(time - previous)
    previous = time
  }
  return {counts, gaps: [...gaps, duration - previous]}
}
/**
 * @param {readonly number[]} gaps - Intervals in ms.
 * @returns {number} Nearest-rank 95th percentile.
 */
function slowGap(gaps) {
  return gaps.toSorted((ms1, ms2) => ms1 - ms2)[Math.ceil(gaps.length * percentile) - 1] ?? duration
}
/**
 * @param {readonly number[]} gaps - Intervals in ms.
 * @returns {number} Their sum.
 */
function total(gaps) {
  let sum = 0
  for (const gap of gaps) {
    sum += gap
  }
  return sum
}
/**
 * @param {readonly Frame[]} times - Ordered completions.
 * @param {readonly number[]} gaps - Interval ending at each completion.
 * @returns {Map<string, number[]>} Gaps per resolution. The trailing gap has no frame.
 */
function byLevel(times, gaps) {
  /** @type {Map<string, number[]>} */
  const levels = new Map()
  for (const [index, {level}] of times.entries()) {
    const [side = level] = /\d+ px/u.exec(level) ?? []
    levels.set(side, [...(levels.get(side) ?? []), gaps[index] ?? 0])
  }
  return levels
}
/**
 * @param {readonly Frame[]} times - Ordered completions.
 * @param {readonly number[]} gaps - Interval ending at each completion.
 * @returns {{msByLevel:Record<string, number>, p95ByLevel:Record<string, number>}} Time and pacing per resolution.
 */
function levelStats(times, gaps) {
  /** @type {Record<string, number>} */
  const msByLevel = {}
  /** @type {Record<string, number>} */
  const p95ByLevel = {}
  for (const [side, own] of byLevel(times, gaps)) {
    msByLevel[side] = total(own)
    p95ByLevel[side] = slowGap(own)
  }
  return {msByLevel, p95ByLevel}
}
/**
 * @param {readonly Frame[]} times - Queue completions in ms since warm-up ended.
 * @param {30 | 60} target - Requested FPS.
 * @returns {{fps:number, slowest:number, p95:number, misses:number, missesAtFloor:number, msByLevel:Record<string, number>, p95ByLevel:Record<string, number>, pass:boolean}} Wall pacing.
 */
function pacing(times, target) {
  const {counts, gaps} = intervals(times)
  const p95 = slowGap(gaps)
  const fps = times.length / seconds
  const slowest = Math.min(...counts)
  const deadline = second / target
  const misses = gaps.filter(gap => gap > deadline).length
  const missesAtFloor = times.filter(
    ({level}, index) => level.includes(' 80 px') && (gaps[index] ?? 0) > deadline
  ).length
  const pass = fps >= target && slowest >= target && p95 <= deadline
  const {msByLevel, p95ByLevel} = levelStats(times, gaps)
  return {fps, misses, missesAtFloor, msByLevel, p95, p95ByLevel, pass, slowest}
}

const interval = 20
await test('frame pacing rejects a hidden stall despite a fast average', () => {
  const length = duration / interval
  const times = Array.from({length}, (unused, index) => ({level: '', time: index * interval}))
  assert.ok(pacing(times, 30).pass)
  assert.equal(pacing(times, 60).pass, false)
  const stalled = pacing(times.slice(second / interval), 30)
  assert.ok(stalled.fps > 30 && stalled.misses > 0)
  assert.equal(stalled.pass, false)
  assert.equal(pacing([], 30).pass, false)
  assert.throws(() => pacing(times.toReversed(), 30))
  assert.throws(() => pacing([{level: '', time: Number.NaN}], 30))
})
await test('attribute late frames only to their completion resolution', () => {
  const floor = {level: 'Tracing 80 px', time: second}
  const above = {level: 'Tracing 180 px', time: second + slow}
  assert.equal(pacing([floor, above], 30).missesAtFloor, 1)
})
await test('report time and p95 at each resolution, whatever the work level', () => {
  const frames = [
    {level: 'Tracing · 80 px · 6× work', time: second},
    {level: 'Tracing · 80 px · 7× work', time: second + slow},
    {level: 'Tracing · 192 px · 6× work', time: second + slow + interval}
  ]
  const {msByLevel, p95ByLevel} = pacing(frames, 30)
  assert.deepEqual(msByLevel, {'192 px': interval, '80 px': second + slow})
  assert.deepEqual(p95ByLevel, {'192 px': interval, '80 px': second})
})
/**
 * @param {string} mode - Motion target shown by the viewer's control.
 * @param {readonly Frame[]} times - Timed frames.
 * @returns {void} Throws unless Maximum was timed at its full path budget.
 */
function assertMaximum(mode, times) {
  assert.equal(mode, 'max')
  assert.ok(times.length > 0)
  assert.ok(times.every(({level}) => level.includes(' 8×')))
}
await test('a Maximum run needs timed frames that all use its full path budget', () => {
  const full = {level: 'Tracing · 512 px · 8× work', time: second}
  const lower = {level: 'Tracing · 512 px · 7× work', time: second}
  assertMaximum('max', [full])
  assert.throws(() => {
    assertMaximum('30', [full])
  })
  assert.throws(() => {
    assertMaximum('max', [])
  })
  assert.throws(() => {
    assertMaximum('max', [full, lower])
  })
})
const missing = 404
const contentType = 'text/html'
/**
 * @param {string} origin - Loopback page.
 * @returns {Promise<(route: Pick<import('playwright-core').Route,'request'|'abort'|'fulfill'>)=>Promise<void>>} Intercept every request in memory.
 */
async function pages(origin) {
  const {build} = await import('esbuild')
  const html = await readFile(new globalThis.URL('viewer.html', import.meta.url), 'utf8')
  const {outputFiles} = await build({
    absWorkingDir: import.meta.dirname,
    bundle: true,
    define: {__PHOTO_LIVE__: 'false'},
    entryPoints: ['orbit.ts', 'viewer.js'],
    external: ['oidn-webgpu'],
    format: 'esm',
    outdir: 'preview',
    write: false
  })
  const root = '<body><script type="module" src="/__photo/orbit.js"></script>'
  const files = new Map([
    [`${origin}/`, {body: root, contentType}],
    [`${origin}/__photo/`, {body: html.replace('RENDER_KEY', ''), contentType}]
  ])
  for (const file of outputFiles) {
    const url = `${origin}/__photo/${path.basename(file.path)}`
    files.set(url, {body: file.text, contentType: 'text/javascript'})
  }
  /** @param {Pick<import('playwright-core').Route,'request'|'abort'|'fulfill'>} route - Local page request. */
  async function respond(route) {
    const resource = files.get(route.request().url())
    await route.fulfill(resource ?? {status: missing})
  }
  return respond
}

/** @param {Readonly<Pick<import('playwright-core').Page,'evaluate'|'frameLocator'|'locator'>> & {readonly mouse: Pick<import('playwright-core').Mouse,'down'|'up'>}} page - Orbit controls. */
async function drag(page) {
  const viewer = page.frameLocator('#prepared')
  // The 512 px default caps motion at 512; --large lets it climb to the 640 px limit (#121).
  if (argv.includes('--large')) {
    await viewer.locator('#size').selectOption('1024')
  }
  // Hover waits until the fixture names the frame. Run options set before that are lost.
  await viewer.locator('canvas').hover()
  // Maximum does not adapt, so it is timed in its own run and never scored.
  if (argv.includes('--max')) {
    await page.evaluate(() => {
      const host = globalThis.document.querySelector('#prepared')
      if (host instanceof globalThis.HTMLElement) {
        host.dataset.timed = 'max'
      }
    })
  }
  await page.mouse.down()
  await page.locator('#release').waitFor({state: 'attached'})
  await page.mouse.up()
  await page.locator('#finished').waitFor({state: 'attached'})
}
/**
 * @param {Readonly<Pick<import('playwright-core').Page,'frameLocator'|'title'>>} page - Finished run.
 * @param {string} version - Browser version.
 * @param {readonly Frame[]} times - Timed frames.
 * @returns {Promise<void>} Print the result, then judge it by the target the control shows.
 */
async function report(page, version, times) {
  const result = pacing(times, 30)
  const mode = await page.frameLocator('#finished').locator('#targetRate').inputValue()
  stdout.write(`${version} ${mode} ${await page.title()} ${JSON.stringify(result)}\n`)
  // Maximum does not adapt, so its pacing is reported and never scored.
  if (argv.includes('--max')) {
    assertMaximum(mode, times)
  } else {
    assert.ok(result.pass)
  }
}
/**
 * @param {string} origin - Loopback address, so a new port gives a new session.
 * @returns {Promise<void>} Render through an isolated page with no network access.
 */
async function orbit(origin) {
  const {chromium} = await import('playwright-core')
  const respond = await pages(origin)
  const browser = await chromium.launch({channel: 'msedge'})
  async function measure() {
    const page = await browser.newPage({serviceWorkers: 'block'})
    page.setDefaultTimeout(60 * second)
    await page.route('**/*', respond)
    await page.goto(origin)
    await drag(page)
    const times = await page.evaluate(() => {
      const offsets = []
      for (const entry of globalThis.performance.getEntriesByType('mark')) {
        if (entry.name.startsWith('Tracing')) {
          offsets.push({level: entry.name, time: entry.startTime})
        }
      }
      return offsets
    })
    await report(page, browser.version(), times)
  }
  try {
    await measure()
  } finally {
    await browser.close()
  }
}
if (argv.includes('--orbit')) {
  // A second launch on another port proves the run needs no earlier session.
  await test('WebGPU camera orbit across a restart and port change', async () => {
    await orbit('http://127.0.0.1:5952')
    await orbit('http://127.0.0.1:5953')
  })
}
/**
 * @param {Readonly<Pick<import('playwright-core').Frame,'evaluate'>>} frame - Viewer frame.
 * @returns {Promise<void>} Destroy the device the viewer draws with.
 */
async function destroyDevice(frame) {
  // The canvas context hands back the device the viewer configured it with.
  const destroyed = await frame.evaluate(() => {
    const canvas = globalThis.document.querySelector('canvas')
    const context = canvas instanceof globalThis.HTMLCanvasElement && canvas.getContext('webgpu')
    if (!(context instanceof globalThis.GPUCanvasContext)) {
      return false
    }
    const configuration = context.getConfiguration()
    if (!configuration) {
      return false
    }
    configuration.device.destroy()
    return true
  })
  assert.ok(destroyed)
}
/**
 * @param {Readonly<Pick<import('playwright-core').Page,'frame'|'frameLocator'|'locator'>>} page - Loaded preview.
 * @param {string} origin - Loopback address.
 * @returns {Promise<void>} Lose the device and check what the user sees.
 */
async function expectLoss(page, origin) {
  // Advanced RT is on and settled, with its controls showing.
  await page.locator('#prepared').waitFor({state: 'attached'})
  const viewer = page.frameLocator('#prepared')
  await viewer.locator('#controls').waitFor()
  const frame = page.frame({url: `${origin}/__photo/`})
  assert.ok(frame)
  await destroyDevice(frame)
  await viewer.locator('#motionStatus').filter({hasText: 'WebGPU disconnected'}).waitFor()
  await viewer.locator('#controls').waitFor({state: 'hidden'})
}
/**
 * @param {string} origin - Loopback address.
 * @returns {Promise<void>} Run the device-loss check in an isolated browser.
 */
async function deviceLoss(origin) {
  const {chromium} = await import('playwright-core')
  const respond = await pages(origin)
  const browser = await chromium.launch({channel: 'msedge'})
  try {
    const page = await browser.newPage({serviceWorkers: 'block'})
    page.setDefaultTimeout(60 * second)
    await page.route('**/*', respond)
    await page.goto(origin)
    await expectLoss(page, origin)
  } finally {
    await browser.close()
  }
}
if (argv.includes('--device-loss')) {
  await test('a destroyed GPU device shows the message and hides the controls', async () => {
    await deviceLoss('http://127.0.0.1:5952')
  })
}
