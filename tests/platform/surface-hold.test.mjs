import {Group} from 'three'
import {checkStandalone, surfaceHold} from '../../src/clothing/surface-hold.ts'

/** @type {(label: string, passed: boolean) => void} */
const verify = (label, passed) => {
  if (!passed) {
    throw new Error(label)
  }
}

const standalone = () => {
  const prop = {id: 'badge', type: 'projectProp'}
  checkStandalone(prop)
  for (const surfaceAttachment of [null, {owner: 'panel', version: 1}]) {
    const item = {...prop, surfaceAttachment},
      before = JSON.stringify(item)
    let refused = false
    try {
      checkStandalone(item)
    } catch (error) {
      refused = error instanceof Error && error.message.includes('Unbind')
    }
    verify('separate transfer must refuse the linked child', refused && JSON.stringify(item) === before)
  }
}

const plain = {id: 'badge', type: 'projectProp', visible: true},
  linked = {...plain, surfaceAttachment: {owner: 'panel'}},
  parent = {id: 'panel', type: 'projectGarment', visible: true},
  other = {...plain, id: 'other'},
  draw = () => ({group: new Group()})

/** @param {boolean} reverse */
const order = reverse => {
  const item = reverse ? linked : {...plain, surfaceAttachment: null},
    items = reverse ? [item, other, parent] : [parent, other, item],
    before = JSON.stringify(items),
    solver = surfaceHold({s: {wardrobe: {items}}}),
    badge = draw(),
    panel = draw(),
    spare = draw(),
    records = new Map([
      [plain.id, {item: plain, instance: badge}],
      [other.id, {item: other, instance: spare}]
    ])
  solver.begin(items, records)
  verify('existing child draw hidden before any solver can fail', !badge.group.visible)
  verify('unrelated draw unchanged', spare.group.visible)
  const colliders = []
  for (const layer of items.toReversed()) {
    const instance = layer === item ? badge : layer === parent ? panel : spare
    instance.group.visible = true
    if (!solver.withhold(layer, instance)) {
      colliders.push(layer.id)
    }
  }
  verify(
    'collision stack retains unrelated order',
    colliders.join(',') === (reverse ? 'panel,other' : 'other,panel')
  )
  verify('linked child withheld', !badge.group.visible && solver.unavailable(item.id))
  verify('parent and neighbor visible', panel.group.visible && spare.group.visible)
  verify('no authored edits', before === JSON.stringify(items))
  solver.begin([parent, other, plain], records)
  badge.group.visible = true
  verify('unbind hides the prior draw until success', solver.withhold(plain, badge) && !badge.group.visible)
  solver.begin([parent, other, plain], records)
  verify('failed ordinary solve remains unavailable', solver.unavailable(plain.id) && !badge.group.visible)
  verify('the linked record can never release this slot', !solver.restored(linked, badge))
  verify('success restores the ordinary draw', solver.restored(plain, badge) && badge.group.visible)
  verify('no stale status', !solver.unavailable(plain.id))
}

const previews = () => {
  const items = [parent, linked, other],
    solver = surfaceHold({s: {wardrobe: {items}}}),
    badge = draw(),
    spare = draw(),
    records = new Map([
      [plain.id, {item: plain, instance: badge}],
      [other.id, {item: other, instance: spare}]
    ])
  spare.group.visible = false
  solver.preview(records)
  verify('direct sculpt preview hides a newly linked worn ID', !badge.group.visible && solver.previewing())
  verify('never reveal hidden neighbors', !spare.group.visible)
  solver.frame({}, records, {preview: {}})
  verify('hidden live status does not describe cached playback', !solver.unavailable(plain.id))
  solver.frame({}, records)
  verify('a full frame ends the temporary preview', !solver.previewing())
  badge.group.visible = true
  solver.frame({bodyEditing: true}, records)
  verify('early body-edit return hides the previously posed child', !badge.group.visible)
  solver.clear()
  verify('clear cancels an outstanding preview', !solver.previewing() && !solver.unavailable(plain.id))
  const stale = surfaceHold({s: {wardrobe: {items: [plain]}}})
  records.set(plain.id, {item: linked, instance: badge})
  badge.group.visible = true
  stale.preview(records)
  verify('a stale linked draw also stays hidden', !badge.group.visible)
  records.clear()
  stale.begin([linked], records)
  const fresh = draw()
  verify('new draw is withheld before its first update', stale.withhold(plain, fresh) && !fresh.group.visible)
  const ordinary = surfaceHold({})
  ordinary.preview(records)
  verify('ordinary previews can refresh', !ordinary.previewing())
}

standalone()
order(false)
order(true)
previews()
