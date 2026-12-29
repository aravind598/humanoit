import {freeSlot, partitionFor, mayUse, moveTarget, popupTarget, timingLine} from '../../desktop/rules.ts'
import assert from 'node:assert/strict'
import {fabricGLSL} from '../../src/studio/fabric.js'
import {footSkinGLSL} from '../../src/extremities/foot-skin.js'
import test from 'node:test'

const editor = 'http://127.0.0.1:5872/editor?engine=epic'

await test('the editor window stays on the editor and popups follow the popup rule', () => {
  assert.equal(moveTarget('http://127.0.0.1:5872/editor', editor, false), 'window')
  for (const url of [
    'http://127.0.0.1:5850/editor',
    'http://127.0.0.1:5868/connect',
    'file:///x',
    'not a url'
  ]) {
    assert.equal(moveTarget(url, editor, false), 'deny', url)
  }
  assert.equal(moveTarget('https://example.com/', editor, false), 'browser')
  assert.equal(moveTarget('http://127.0.0.1:5868/connect', editor, true), 'window')
  assert.equal(moveTarget('https://checkout.stripe.com/x', editor, true), 'browser')
  assert.equal(moveTarget('file:///x', editor, true), 'deny')
})

await test('popups open for pairing, leave for the browser or are refused', () => {
  assert.equal(popupTarget('about:blank', editor), 'window')
  assert.equal(popupTarget('http://127.0.0.1:5868/connect', editor), 'window')
  assert.equal(popupTarget('https://example.com/', editor), 'browser')
  assert.equal(popupTarget('file:///x', editor), 'deny')
})

await test('only the editor gets only the permissions it asks for', () => {
  assert.equal(mayUse('fileSystem', 'http://127.0.0.1:5872/editor', editor), true)
  assert.equal(mayUse('geolocation', 'http://127.0.0.1:5872/editor', editor), false)
  assert.equal(mayUse('fileSystem', 'https://example.com/', editor), false)
})

await test('the timing line says whether the saved skin was used', () => {
  assert.equal(timingLine({skinLink: 250, steps: {server: 2700}}), 'server 2.7 s | saved skin reused')
  assert.equal(timingLine({skinLink: 20_000, steps: {}}), ' | skin prepared again')
  assert.equal(timingLine({skinLink: null, steps: {}}), ' | no skin')
})

await test('a new copy takes the lowest free number', () => {
  assert.equal(freeSlot(new Set()), 1)
  assert.equal(freeSlot(new Set([1, 3])), 2)
})

await test('the skin shader still has the function the timing looks for', () => {
  assert.match(footSkinGLSL, /void footSkin\(/u)
  assert.ok(fabricGLSL.includes('footSkin(tissue,p,paint.specular,footRecess);'))
})

await test('a memory-only copy never gets a partition that is written to disk', () => {
  for (const copy of [1, 2]) {
    assert.match(String(partitionFor(copy, true, 5)), /^memory-/u)
  }
  assert.equal(partitionFor(1, false, 5), null)
  assert.equal(partitionFor(2, false, 5), 'persist:copy-2')
})
