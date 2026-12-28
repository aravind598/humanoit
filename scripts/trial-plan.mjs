import assert from 'node:assert/strict'
import {z} from 'zod'
import {commands} from '../src/automation/protocol.js'

const input = key => commands['humanoit_' + key].inputSchema
const change = z.strictObject({
  id: z.string().regex(/^(face|anatomy|head|neckFit|smoothing)\.[\w.]+$/),
  expected: z.number(),
  value: z.number()
})
export const manifest = z.strictObject({
  version: z.literal(1),
  base: z.string().regex(/^(fixture|[a-f0-9]{64})$/),
  face: z.array(change).max(12),
  renderer: input('set_preview').omit({expected: true}).optional(),
  review: z.boolean().optional(),
  guides: z.boolean().optional(),
  hair: z.strictObject(input('groom_hair').shape).omit({expected: true}).optional(),
  outfit: input('set_outfit_visibility').shape.layers.optional(),
  garment: z
    .string()
    .regex(/^[\w-]{1,80}$/)
    .optional()
})

const views = {
  front: ['front', 'head'],
  side: ['left', 'head'],
  threeQuarter: ['threeQuarter', 'head'],
  heldOut: ['right', 'head'],
  eyes: ['front', 'eyes']
}
const poses = {
  left: {lookX: -0.7},
  right: {lookX: 0.7},
  up: {lookY: 0.65},
  down: {lookY: -0.65},
  half: {blink: 0.5},
  full: {blink: 1},
  jaw: {jawOpen: 0.65}
}
const diagonals = {
  upperLeft: {lookX: -0.7, lookY: 0.65},
  upperRight: {lookX: 0.7, lookY: 0.65},
  lowerLeft: {lookX: -0.7, lookY: -0.65},
  lowerRight: {lookX: 0.7, lookY: -0.65},
  closing: {lookX: 0.7, lookY: -0.65, blink: 0.5},
  closed: {lookX: -0.7, lookY: 0.65, blink: 1}
}
const channels = ['lookX', 'lookY', 'blink', 'jawOpen'].map(k => 'expression.' + k)

export async function compare(plan, {call, frame, geometry, reset, review, reopenCandidate}) {
  const ids = plan.face.map(c => c.id)
  assert.equal(new Set(ids).size, ids.length, 'Duplicate controls')
  const report = {
    base: plan.base,
    cameras: {},
    motion: {},
    untested: ['continuous blink sweep', 'scan error', 'hair/body intersections', 'cloth penetration']
  }
  async function apply() {
    if (plan.face.length) {
      await call('set_controls', {changes: plan.face})
    }
    if (plan.hair) {
      const {current} = await call('list_hairstyles')
      await call('groom_hair', {...plan.hair, expected: current.revision})
    }
    if (plan.outfit) {
      const {version} = await call('list_outfit')
      await call('set_outfit_visibility', {version, layers: plan.outfit})
    }
  }
  async function pass(side) {
    const candidate = side === 'candidate'
    if (plan.renderer) {
      await call('set_preview', {...plan.renderer, expected: await call('get_preview')})
    }
    if (candidate) {
      await apply()
    }
    const preview = await call('get_preview')
    if (candidate) {
      assert.deepEqual(preview, report.preview, 'Renderer drift')
    } else {
      report.preview = preview
    }
    const {controls} = await call('list_controls', {ids: channels})
    let previous = Object.fromEntries(controls.map(c => [c.id, c.value]))
    async function pose(values) {
      const changes = channels.map(id => ({id, expected: previous[id], value: values[id.slice(11)] ?? 0}))
      await call('set_controls', {changes})
      previous = Object.fromEntries(changes.map(c => [c.id, c.value]))
    }
    async function shot(label, key) {
      await frame(key, ...views[key], label)
      const {cameraKey} = await call(
        'capture',
        {angle: 'current', width: 512, height: 512},
        side + '-' + label
      )
      assert(cameraKey, 'No camera key')
      if (report.cameras[key]) {
        assert.equal(cameraKey, report.cameras[key], 'Camera drift: ' + key)
      } else {
        report.cameras[key] = cameraKey
      }
    }
    await pose({})
    for (const key of Object.keys(views)) {
      await shot(key, key)
    }
    if (plan.review) {
      report[side + 'Review'] = await review(report.cameras, side)
    }
    report.motion.rest = await geometry('rest')
    for (const [label, values] of Object.entries(plan.review ? {...poses, ...diagonals} : poses)) {
      await pose(values)
      await shot(label, label === 'jaw' ? 'front' : 'eyes')
      report.motion[label] = await geometry(label)
    }
    if (plan.hair || plan.guides) {
      try {
        const {locks} = await call('measure_hair_guides')
        if (locks.length) {
          report[side + 'Hair'] = {locks: locks.length, peakMm: Math.max(...locks.map(l => l.peakMm))}
        } else {
          report.untested.push(side + ' hair guides: no locks')
        }
      } catch (error) {
        if (!error.message.includes('show an applied strand design')) {
          throw error
        }
        report.untested.push(side + ' hair guides: requires visible named locks')
      }
    }
    if (plan.garment) {
      const {version} = await call('list_outfit')
      const args = {
        id: plan.garment,
        version,
        map: 'contact',
        angle: 'front',
        focus: 'torso',
        width: 512,
        height: 512
      }
      const diagnostics = (report[side + 'Garment'] = {})
      try {
        const {panels} = await call('garment_fit_map', args, side + '-contact')
        diagnostics.panels = panels
      } catch (error) {
        if (!error.message.includes('Choose a visible sewn pattern')) {
          throw error
        }
        report.untested.push(side + ' contact: requires visible sewn pattern')
      }
      try {
        const {times, backend, layers} = await call('check_garment_motion', {version}, side + '-cloth')
        Object.assign(diagnostics, {times, backend, layers})
      } catch (error) {
        if (!/Dynamic review interrupted or unavailable|Show a sewn garment/.test(error.message)) {
          throw error
        }
        report.untested.push(side + ' garment motion unavailable')
      }
    }
  }
  if (!plan.hair && !plan.guides) {
    report.untested.push('hair guides')
  }
  if (!plan.garment) {
    report.untested.push('garment contact and motion')
  }
  if (ids.length) {
    const {controls} = await call('list_controls', {ids})
    for (const {id, expected} of plan.face) {
      assert.equal(controls.find(c => c.id === id)?.value, expected, 'Stale ' + id)
    }
  }
  try {
    await pass('baseline')
    await reset(true)
    await pass('candidate')
    if (plan.review) {
      await reopenCandidate()
      report.candidateReview.reopened = true
    }
    if (plan.review) {
      assert.deepEqual(report.baselineReview.materials, report.candidateReview.materials, 'Material drift')
    }
    return report
  } finally {
    await reset()
  }
}
