import assert from 'node:assert/strict'
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  truncate,
  writeFile
} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {test} from 'node:test'
import {inspect, inspectTool} from '../../mcp/parts-addon/inspect.ts'
import {openWorkFolder, readGlb, writeGlb} from '../../mcp/parts-addon/work-folder.ts'
import {budget} from '../../scripts/fit/part-budget.ts'
import {writeGlb as fixtureGlb} from '../../src/rig/sparse.js'

await test('work-folder boundary refuses unsafe files and publishes only complete GLBs', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'humanoit-parts-addon-'))
  const grantPath = path.join(root, 'grant')
  const source = path.join(grantPath, 'part.glb')
  const outside = path.join(root, 'outside.glb')
  const bytes = fixtureGlb({asset: {version: '2.0'}}, new Uint8Array())
  const readError = {message: 'Choose a regular GLB file in the granted work folder.'}
  const writeError = {message: 'Could not write a new GLB in the granted work folder.'}
  try {
    await mkdir(grantPath)
    await writeFile(source, bytes)
    await writeFile(outside, bytes)
    const grant = await openWorkFolder(grantPath)
    // Structural copies are not launcher-issued grants.
    await assert.rejects(readGlb({...grant}, 'part.glb'), readError)
    await assert.rejects(writeGlb({...grant}, 'forged.glb', bytes), writeError)
    // Exact read/write bytes and no overwrite.
    assert.deepEqual(await readGlb(grant, 'part.glb'), new Uint8Array(bytes))
    await writeGlb(grant, 'new.glb', bytes)
    assert.deepEqual(new Uint8Array(await readFile(path.join(grantPath, 'new.glb'))), bytes)
    await assert.rejects(writeGlb(grant, 'new.glb', bytes), writeError)
    assert.deepEqual(new Uint8Array(await readFile(path.join(grantPath, 'new.glb'))), bytes)
    // Invalid names, directories, links, malformed and oversized files.
    await link(outside, path.join(grantPath, 'linked.glb'))
    await mkdir(path.join(grantPath, 'directory.glb'))
    await writeFile(path.join(grantPath, 'bad.glb'), new Uint8Array(20))
    const large = path.join(grantPath, 'large.glb')
    await writeFile(large, bytes)
    await truncate(large, budget.bytes + 1)
    const forbidden = [
      '../outside.glb',
      outside,
      'part.glb:extra',
      'linked.glb',
      'directory.glb',
      'bad.glb',
      'large.glb'
    ]
    await Promise.all(
      forbidden.map(async name => {
        await assert.rejects(readGlb(grant, name), readError)
      })
    )
    await assert.rejects(writeGlb(grant, '../output.glb', bytes), writeError)
    await assert.rejects(writeGlb(grant, 'bad-output.glb', new Uint8Array(20)), writeError)
    assert.deepEqual(new Uint8Array(await readFile(outside)), bytes)
    await assert.rejects(openWorkFolder(globalThis.process.cwd()))
    // Symlink and junction targets, including the grant itself.
    const alias = path.join(root, 'alias')
    await symlink(grantPath, alias, 'junction')
    await assert.rejects(openWorkFolder(alias))
    const linked = path.join(grantPath, 'symlink.glb')
    await symlink(outside, linked, 'file')
    await assert.rejects(readGlb(grant, 'symlink.glb'), readError)
    await assert.rejects(writeGlb(grant, 'symlink.glb', bytes), writeError)
    assert.deepEqual(new Uint8Array(await readFile(outside)), bytes)
    // Cancellation must leave neither a published output nor an owned temp.
    const abort = new globalThis.AbortController()
    abort.abort()
    await assert.rejects(readGlb(grant, 'part.glb', abort.signal), readError)
    await assert.rejects(writeGlb(grant, 'cancelled.glb', bytes, abort.signal), writeError)
    const running = new globalThis.AbortController()
    const pending = writeGlb(grant, 'cancelled.glb', bytes, running.signal)
    running.abort()
    await assert.rejects(pending, writeError)
    // Exercise cancellation exactly after the exclusive temp opens and after the
    // complete write, before link publication; no filesystem mocks are needed.
    /** @type {(abortAt: number) => Promise<void>} */
    const assertCancelledAt = async abortAt => {
      let checks = 0
      const signal = {
        throwIfAborted() {
          checks += 1
          if (checks === abortAt) {
            throw new Error('cancelled')
          }
        }
      }
      await assert.rejects(writeGlb(grant, 'cancelled.glb', bytes, signal), writeError)
      assert.equal(checks, abortAt)
      assert.ok(
        !(await readdir(grantPath)).some(name => name.startsWith('.parts-') || name === 'cancelled.glb')
      )
    }
    await assertCancelledAt(2)
    await assertCancelledAt(3)
    // A replaced grant directory must never be reused.
    await rename(grantPath, path.join(root, 'original'))
    await mkdir(grantPath)
    await writeFile(source, bytes)
    await assert.rejects(readGlb(grant, 'part.glb'), readError)
    await assert.rejects(writeGlb(grant, 'no.glb', bytes), writeError)
    assert.deepEqual(await readdir(grantPath), ['part.glb'])
  } finally {
    await rm(root, {recursive: true, force: false})
  }
})

/** @param {number} scale */
function syntheticPart(scale) {
  const positions = new Uint8Array(new Float32Array([0, 0, 0, scale, 0, 0, 0, scale, 0]).buffer)
  return fixtureGlb(
    {
      asset: {version: '2.0'},
      accessors: [{bufferView: 0, componentType: 5126, count: 3, type: 'VEC3'}],
      bufferViews: [{buffer: 0, byteLength: positions.length}],
      buffers: [{byteLength: positions.length}],
      meshes: [{primitives: [{attributes: {POSITION: 0}}]}],
      nodes: Array.from({length: 5}, () => ({mesh: 0, name: 'PRIVATE_MARKER'})),
      scene: 0,
      scenes: [{nodes: [0, 1, 2, 3, 4]}]
    },
    positions
  )
}

await test('read-only part inspection returns bounded source-bound metadata, not asset contents', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'humanoit-addon-inspect-')),
    first = syntheticPart(1),
    changed = syntheticPart(2),
    abort = new globalThis.AbortController(),
    grant = await openWorkFolder(root)
  try {
    await writeFile(path.join(root, 'part.glb'), first)
    await writeFile(path.join(root, 'changed.glb'), changed)
    const report = await inspect(grant, {file: 'part.glb'}, abort.signal)
    assert.equal(report.count, 10)
    assert.equal(report.rows.length, 8)
    assert.equal(report.next, 8)
    assert.match(report.fingerprint, /^[a-f0-9]{16}$/u)
    assert.equal(report.units, 'm')
    assert.equal(inspectTool.annotations.readOnlyHint, true)
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE_MARKER|part\.glb/u)
    const page = await inspect(
      grant,
      {file: 'part.glb', offset: report.next, expectedFingerprint: report.fingerprint},
      abort.signal
    )
    assert.equal(page.rows.length, 2)
    assert.equal(page.next, null)
    const selected = await inspect(
      grant,
      {file: 'part.glb', id: 'node:0/primitive:0', expectedFingerprint: report.fingerprint},
      abort.signal
    )
    const selectedRow = selected.rows[0]
    assert.ok(selectedRow)
    assert.deepEqual(selectedRow.worldBounds, [
      [0, 0, 0],
      [1, 1, 0]
    ])
    assert.equal(selectedRow.triangles, 1)
    assert.match(String(selectedRow.partId), new RegExp(`^p${report.fingerprint}-`, 'u'))
    /** @type {(input: Readonly<Record<string,unknown>>) => Promise<void>} */
    const refuse = async input => {
      await assert.rejects(inspect(grant, input, abort.signal))
    }
    await refuse({file: 'changed.glb', id: 'node:0/primitive:0', expectedFingerprint: report.fingerprint})
    await refuse({file: 'part.glb', id: 'node:99/primitive:0', expectedFingerprint: report.fingerprint})
    await refuse({file: 'part.glb', offset: 8})
    await refuse({file: '../part.glb'})
    await refuse({file: 'part.glb', path: root})
    abort.abort()
    await refuse({file: 'part.glb'})
    assert.deepEqual(new Uint8Array(await readFile(path.join(root, 'part.glb'))), first)
    assert.deepEqual(new Uint8Array(await readFile(path.join(root, 'changed.glb'))), changed)
  } finally {
    await rm(root, {recursive: true, force: false})
  }
})
