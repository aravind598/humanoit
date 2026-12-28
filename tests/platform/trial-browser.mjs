// Run with node --test tests/platform/trial-browser.mjs (set TRIAL_BROWSER for another Chromium channel).
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {chromium} from 'playwright-core'
import {reviewPage} from '../../scripts/trial-review.mjs'

test('measurements require the selected capture pair, even after a late response', async t => {
  const browser = await chromium.launch({channel: process.env.TRIAL_BROWSER || 'msedge'})
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const points = [{id: 'tip', label: 'Tip', x: 100, y: 100, region: 'nose'}]
  const review = {views: {front: points, slow: points, missing: points, small: points}}
  const template = await readFile(new URL('../../scripts/trial-review.html', import.meta.url), 'utf8')
  const body = reviewPage(template, {
    baselineReview: review,
    candidateReview: review,
    cameras: {},
    preview: {}
  })
  const png = async size =>
    Buffer.from(
      await page.evaluate(size => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = size
        return canvas.toDataURL().split(',')[1]
      }, size),
      'base64'
    )
  const image = await png(512),
    small = await png(256)
  const delay = Promise.withResolvers()
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') {
      return route.fulfill({contentType: 'text/html', body})
    }
    if (path === '/candidate-missing.png') {
      return route.fulfill({status: 404})
    }
    if (path === '/candidate-slow.png') {
      await delay.promise
    }
    return route.fulfill({contentType: 'image/png', body: path === '/baseline-small.png' ? small : image})
  })
  await page.goto('http://127.0.0.1/', {waitUntil: 'domcontentloaded'})
  const photo = () => page.setInputFiles('#photo', {name: 'ref.png', mimeType: 'image/png', buffer: image})
  const blocked = async () => {
    assert.equal(await page.isChecked('#lock'), false)
    assert(await page.isDisabled('#lock'))
    assert(await page.isDisabled('#save'))
    assert(await page.isDisabled('#omit'))
    await page.click('canvas')
    assert.doesNotMatch(await page.textContent('#scores'), / px/)
  }
  await photo()
  await page.check('#lock')
  await page.click('canvas')
  assert(await page.isEnabled('#save'))
  const missing = page.waitForResponse(r => r.url().endsWith('candidate-missing.png'))
  await page.selectOption('#angle', 'missing')
  assert(await page.isDisabled('#save'))
  await photo()
  await page.selectOption('#pass', 'candidate')
  assert.equal((await missing).status(), 404)
  await blocked()
  await page.getByText(/Missing or invalid.*candidate-missing/).waitFor()

  const slow = page.waitForRequest('**/candidate-slow.png')
  await page.selectOption('#angle', 'slow')
  await slow
  await photo()
  await page.selectOption('#pass', 'baseline')
  await blocked()
  await page.selectOption('#angle', 'small')
  await page.getByText(/Missing or invalid.*baseline-small/).waitFor()
  const finished = page.waitForResponse('**/candidate-slow.png')
  delay.resolve()
  await (await finished).finished()
  await page.evaluate(
    () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  )
  await blocked()
  assert.match(await page.textContent('#scores'), /baseline-small/)
  await page.selectOption('#angle', 'front')
  await page.selectOption('#pass', 'candidate')
  const download = page.waitForEvent('download')
  await page.click('#save')
  const record = JSON.parse(await readFile(await (await download).path(), 'utf8'))
  assert.equal(record.view, 'front')
  assert.equal(record.errorsPx[0].count, 1)
})
