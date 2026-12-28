import {Group, Mesh} from 'three'
import {previewOutfit} from '../../src/motion/preview-input.js'
import {surfacePreview} from '../../src/clothing/surface-preview.ts'

const parent = {id: 'panel', type: 'projectGarment', visible: true},
  prop = {id: 'badge', type: 'projectProp', name: 'Button', visible: true},
  neighbor = {...prop, id: 'neighbor'},
  bound = {...prop, surfaceAttachment: {version: 1, owner: parent.id}},
  original = {items: [parent, prop, neighbor]},
  linked = {items: [parent, bound, neighbor]}

/** @param {string} id - Native layer ID recorded by the decoder. */
const meshFor = id => {
  const mesh = new Mesh()
  mesh.userData.previewGarmentId = id
  return mesh
}

/** @type {(label: string, passed: boolean) => void} */
const verify = (label, passed) => {
  if (!passed) {
    throw new Error(label)
  }
}

// A baked loop must never interpolate the rigid child's vertices. Ordinary props still bake.
const workerInput = () => {
  const look = {clothing: false, stockings: 1, stockTop: 42},
    before = JSON.stringify(linked),
    ordinary = previewOutfit({look, wardrobe: original})
  verify('ordinary prop retained', ordinary.items.length === 3 && ordinary.items[1] === prop)
  for (const wardrobe of [linked, {items: linked.items.toReversed()}]) {
    const result = previewOutfit({look, wardrobe})
    verify('only the linked prop omitted', result.items.length === 2)
    verify('first layer unchanged', result.items[0] === wardrobe.items[0])
    verify('last layer unchanged', result.items[1] === wardrobe.items[2])
    verify('legacy cuff unchanged', result.cuff === ordinary.cuff)
  }
  const orphan = {...prop, surfaceAttachment: null},
    malformed = previewOutfit({look, wardrobe: {items: [orphan, neighbor]}})
  verify('invalid marker withheld', malformed.items.length === 1 && malformed.items[0] === neighbor)
  verify('wardrobe unchanged', JSON.stringify(linked) === before)
}

const reusedGroup = () => {
  const guard = surfacePreview(),
    group = new Group(),
    garment = meshFor(parent.id),
    decoration = meshFor(prop.id),
    hidden = meshFor(prop.id),
    other = meshFor(neighbor.id)
  hidden.visible = false
  group.add(garment, decoration, hidden, other)
  const layout = [...group.children],
    visibility = () => [garment.visible, decoration.visible, hidden.visible, other.visible],
    originalVisibility = visibility(),
    restored = () => visibility().every((shown, index) => shown === originalVisibility[index]),
    preview = {group, items: original.items},
    editor = {s: {wardrobe: linked}}
  guard.update({s: {wardrobe: original}}, preview)
  verify('ordinary preview unchanged', restored())
  for (let frame = 0; frame < 2; frame += 1) {
    guard.update(editor, preview)
    verify('only linked ID unavailable', guard.unavailable(prop.id) && !guard.unavailable(neighbor.id))
    verify('suppress earlier joint copy', !decoration.visible && visibility()[2] === false)
    verify('matching names do not hide other IDs', garment.visible && other.visible)
  }
  guard.clear()
  verify('detach releases status', !guard.unavailable(prop.id))
  verify('restore owned visibility only', restored())
  verify('decoder layout length unchanged', group.children.length === layout.length)
  for (const [index, mesh] of layout.entries()) {
    verify('decoder order unchanged', group.children[index] === mesh)
  }
}

const swappedGroup = () => {
  const guard = surfacePreview(),
    mesh = meshFor(prop.id),
    group = new Group()
  group.add(mesh)
  guard.update({s: {wardrobe: original}}, {group, items: linked.items})
  verify('stale linked header withheld', !mesh.visible)
  const fresh = {group: new Group(), items: [parent, neighbor]}
  guard.update({s: {wardrobe: linked}}, fresh)
  verify('previous group restored', mesh.visible)
  verify('freshly omitted ID reported without geometry', guard.unavailable(prop.id))
  guard.update({s: {wardrobe: original}}, fresh)
  verify('next unbound preview releases status', !guard.unavailable(prop.id))
}

// A previous damage test can have the same ID as the new prop even if its header changes mid-loop.
const staleTest = () => {
  for (const initiallyVisible of [true, false]) {
    const guard = surfacePreview(),
      mesh = meshFor(prop.id),
      group = new Group(),
      tests = new Map([[prop.id, mesh]]),
      stocking = {...prop, type: 'stocking'},
      previous = {s: {wardrobe: {items: [stocking]}}}
    group.add(mesh)
    mesh.visible = initiallyVisible
    guard.hideForTest(mesh)
    guard.update(previous, {group, items: [stocking]})
    verify('existing damage test remains live', !guard.skipLive(stocking, tests))
    verify('an ordinary layer uses its cache', guard.skipLive(neighbor, tests))
    verify('jewelry still follows its joint', !guard.skipLive({type: 'silverRing'}, tests))
    for (const items of [[stocking], []]) {
      guard.update({s: {wardrobe: linked}}, {group, items})
      verify('a linked child solves live behind the cache', !guard.skipLive(bound, tests))
      verify('stale cache remains hidden', !mesh.visible)
    }
    guard.clear()
    verify('test mesh visibility restored exactly', mesh.visible === initiallyVisible)
  }
}

workerInput()
reusedGroup()
swappedGroup()
staleTest()
