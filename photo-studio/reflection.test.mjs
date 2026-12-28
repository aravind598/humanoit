import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {BufferGeometry, Group, InstancedMesh, Mesh, BufferAttribute} from 'three/webgpu'
import {fileURLToPath} from 'node:url'
import {reflectionSession, fitsLiveBudget, liveControlState} from './reflection-session.js'

test('only eligible snapshots show the 1024 px resolution hint', () => {
  assert.deepEqual(liveControlState(true, 1024, false), {hidden: false, disabled: true, hint: true})
  assert.deepEqual(liveControlState(true, 512, false), {hidden: false, disabled: false, hint: false})
  assert.equal(liveControlState(true, 512, true).disabled, true)
  for (const px of [512, 1024]) {
    assert.deepEqual(liveControlState(false, px, false), {hidden: true, disabled: true, hint: false})
  }
})

test('ordinary viewer build never resolves the optional packages', async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('viewer.js', import.meta.url))],
    bundle: true,
    write: false,
    define: {__PHOTO_LIVE__: 'false'},
    format: 'esm',
    target: 'es2022',
    external: ['oidn-webgpu'],
    metafile: true
  })
  assert.equal(
    Object.keys(result.metafile.inputs).some(p => /live\/adapter|@pmndrs|denoiser\//.test(p)),
    false
  )
})

test('live budget excludes empty, dense, instanced and fragmented scenes', () => {
  function root(n, count, instances = 1) {
    const group = new Group(),
      geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(count * 3), 3))
    for (let i = 0; i < n; i++) {
      group.add(instances === 1 ? new Mesh(geometry) : new InstancedMesh(geometry, undefined, instances))
    }
    return group
  }
  const indexed = root(1, 3)
  indexed.children[0].geometry.setIndex([0, 1, 2])
  assert.ok(fitsLiveBudget(indexed))
  indexed.visible = false
  assert.equal(fitsLiveBudget(indexed), false)
  assert.equal(fitsLiveBudget(new Mesh(new BufferGeometry())), false)
  assert.equal(fitsLiveBudget(root(1, 4)), false)
  assert.ok(fitsLiveBudget(root(1, 1500, 1000)))
  for (const scene of [root(0, 3), root(1, 1500, 1001), root(1, 1503, 1000), root(257, 3)]) {
    assert.equal(fitsLiveBudget(scene), false)
  }
})

function mock(log) {
  return {
    render() {
      log.push('draw')
    },
    dispose() {
      log.push('dispose')
    },
    ssr: {
      resetHistory() {
        log.push('color')
      }
    },
    hybrid: {
      resetHistory() {
        log.push('denoiser')
      }
    }
  }
}
test('camera cuts drop color and denoiser history and idle frames stop submitting', async () => {
  const live = reflectionSession(),
    log = []
  await live.start(() => mock(log))
  assert.deepEqual(log, ['color', 'denoiser'])
  live.frame()
  live.move()
  assert.equal(live.remaining, 12)
  for (let i = 0; i < 12; i++) {
    assert.ok(live.frame())
  }
  assert.equal(live.frame(), false)
  live.reset()
  assert.deepEqual(log.slice(-2), ['color', 'denoiser'])
  live.stop()
  live.close()
  assert.equal(log.filter(x => x === 'dispose').length, 1)
})
test('replacement releases a stale build and the current scene exactly once', async () => {
  const live = reflectionSession(),
    old = [],
    current = []
  const pending = live.start(() => mock(old))
  assert.ok(await live.start(() => mock(current)))
  assert.equal(await pending, false)
  assert.deepEqual(old, ['dispose'])
  live.close()
  assert.deepEqual(current, ['color', 'denoiser', 'dispose'])
})
test('close during initialization and failed builds cannot retain a live effect', async () => {
  const live = reflectionSession(),
    log = []
  await assert.rejects(
    live.start(async () => {
      throw Error('unsupported')
    })
  )
  assert.equal(live.active, false)
  const pending = live.start(() => mock(log))
  live.close()
  assert.equal(await pending, false)
  assert.deepEqual(log, ['dispose'])
  assert.equal(await live.start(() => assert.fail()), false)
})
