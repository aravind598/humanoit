import {PartReplacementError, importAction, startReplacement} from '../../src/clothing/project-parts.ts'
import {normalizeWardrobe, packWardrobe, removeGarment} from '../../src/clothing/wardrobe.js'
import OutfitMesh from '../../src/automation/outfit-mesh.ts'
import assert from 'node:assert/strict'
import {linearPng} from '../../src/platform/linear-png.js'
import {commands} from '../../src/automation/outfit-protocol.js'
import {permission} from '../../src/automation/protocol.js'
import {templateOptions} from '../clothing/project-geometry-fixture.mjs'
import {test} from 'node:test'

const prop = templateOptions('projectProp')
const cloth = templateOptions('projectGarment')
const fit = {scale: 135, turn: 18}
const stored = {
  geometry: prop.geometry,
  id: 'kept',
  name: 'Crown',
  regions: {whole: {fit}},
  type: 'projectProp',
  visible: false
}
const sibling = {geometry: prop.geometry, id: 'neighbor', name: 'Brooch', type: 'projectProp'}
const sleeve = {baseCoverage: 'top', geometry: cloth.geometry, id: 'sleeve', type: 'projectGarment'}

// A distinct vertex and UVs plus a synthetic one-pixel grey PNG generated with linearPng.
const {geometry} = templateOptions('projectProp')
assert.ok(geometry)
const [triangle] = geometry.parts
assert.ok(triangle)
const tipMillimeters = -9
const uvUnit = 1000
triangle.positions[0] = tipMillimeters
Object.assign(triangle, {uv: [0, 0, uvUnit, 0, 0, uvUnit]})
const colorMap =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4XmOoAwAAgAB/8vS/KAAAAABJRU5ErkJggg=='
const material = {color: '#345678', colorMap}
const source = {
  geometry,
  id: 'from_file',
  name: 'Ornament',
  regions: {piece: {material}},
  type: 'projectProp'
}

/**
 * @param {readonly unknown[]} items - Untrusted layers, including malformed test packets.
 * @returns {File} A local native packet for the chooser.
 */
const packet = items => new globalThis.File([JSON.stringify({items, version: 1})], 'swap.garment.json')

/**
 * @param {Readonly<{id: string}>} target - Native recipe for the inner slot.
 * @returns {import('../../src/clothing/project-parts.ts').Wardrobe} Normalized live outfit.
 */
const outfit = target => {
  const result = normalizeWardrobe({items: [sibling, target], selected: target.id, version: 1})
  assert.ok(result)
  return result
}

await test('replace just the inner prop, keeping slot identity and fit through reopening', async () => {
  const original = outfit(stored)
  const before = globalThis.structuredClone(original)
  const next = await startReplacement(original)(packet([source]))
  const expected = globalThis.structuredClone(stored)
  expected.geometry = geometry
  Object.assign(expected.regions, {piece: {material}})
  assert.deepEqual(next, outfit(expected))
  assert.equal(next.items[0], original.items[0])
  assert.deepEqual(original, before)
  assert.deepEqual(normalizeWardrobe(packWardrobe(next)), next)
})

const renderLimit = 512
const beyondLimit = renderLimit + 1
/**
 * @param {number} width - Width in pixels.
 * @param {number} height - Height in pixels.
 * @returns {File} A real embedded PNG, small enough to pass the byte budget.
 */
const paintedMesh = (width, height) => {
  const png = linearPng(new Uint8Array(width * height), width, height)
  const paint = globalThis.structuredClone(source)
  paint.regions.piece.material.colorMap = `data:image/png;base64,${globalThis.btoa(String.fromCodePoint(...png))}`
  return packet([paint])
}

await test('refuse a replacement that cannot render before touching the selected layer', async () => {
  const original = outfit(stored)
  const before = globalThis.structuredClone(original)
  const apply = startReplacement(original)
  const commit = () => {
    assert.fail('An oversized map must not create an undo step')
  }
  await assert.rejects(apply(paintedMesh(beyondLimit, 1), commit), /512 px/u)
  await assert.rejects(apply(paintedMesh(1, beyondLimit), commit), /512 px/u)
  assert.deepEqual(original, before)
  const result = await apply(paintedMesh(renderLimit, renderLimit))
  assert.deepEqual(normalizeWardrobe(packWardrobe(result)), result)
})

await test('a fitted garment keeps the worn base coverage and takes the new dye', async () => {
  const update = globalThis.structuredClone(sleeve)
  update.baseCoverage = 'bottom'
  Object.assign(update, {regions: {piece: {material}}})
  let committed = false
  const next = await startReplacement(outfit(sleeve))(packet([update]), () => {
    committed = true
  })
  assert.equal(committed, true)
  update.baseCoverage = sleeve.baseCoverage
  assert.deepEqual(next, outfit(update))
})

await test('reject malformed, empty, extra and incompatible layers without changing the outfit', async () => {
  const original = outfit(stored)
  const before = globalThis.structuredClone(original)
  const replace = startReplacement(original)
  await assert.rejects(replace(packet([])), PartReplacementError)
  await assert.rejects(replace(packet([source, sibling])), PartReplacementError)
  await assert.rejects(replace(packet([source, {}])), /invalid or duplicate garment/iu)
  await assert.rejects(replace(packet([sleeve])), /same project mesh/iu)
  assert.deepEqual(original, before)
})

await test('reject a different joint and rigid clothing before accepting geometry', async () => {
  const replace = startReplacement(outfit(stored))
  const wrist = globalThis.structuredClone(source)
  wrist.geometry.anchor = 'hand_l'
  await assert.rejects(replace(packet([wrist])), /same project mesh/iu)
  const jacket = globalThis.structuredClone(stored)
  jacket.name = 'Jacket'
  await assert.rejects(replace(packet([jacket])), /projectGarment/u)
  await assert.rejects(startReplacement(outfit(jacket))(packet([source])), /projectGarment/u)
})

// The same check, detach and commit order as humanoit_remove_garment.
class Removal extends OutfitMesh {
  /** @param {string} version - Version the caller read. */
  take(version) {
    this.check('live', version)
    const item = this.worn(stored.id)
    this.commit(() => {
      removeGarment(this.state.wardrobe, item.id)
      this.detach(item.id)
    })
  }
}

/** @typedef {Readonly<{clothing: Readonly<Record<string, unknown>>, mode: string, version: string}>} Options */

/**
 * @param {unknown} wardrobe - Live outfit.
 * @param {Options} options - Native hooks, how the edit treats its callback, and the version read.
 * @returns {string} Version used.
 */
const remove = (wardrobe, options) => {
  let state = {engine: 'epic', look: {}, wardrobe}
  const before = globalThis.structuredClone(state)
  const editor = {
    clothing: options.clothing,
    /** @param {() => void} write - Native edit callback. */
    edit: write => {
      if (options.mode === 'never') {
        assert.fail('A refused command must not start an edit.')
      }
      if (options.mode !== 'skip') {
        write()
      }
      if (options.mode === 'swap') {
        state = before
      }
    }
  }
  Object.defineProperty(editor, 's', {get: () => state})
  new Removal(editor).take(options.version)
  return options.version
}

await test('a refused removal restores detached tests and keeps the layer', () => {
  const calls = {restored: ''}
  const wardrobe = outfit(stored)
  const clothing = {
    clearTests: () => () => {
      calls.restored += 'x'
    },
    showOutfit: () => assert.fail('Removal must not open the outfit panel.')
  }
  assert.throws(() => remove(wardrobe, {clothing, mode: 'skip', version: 'live'}), /editor rejected/u)
  const open = {clothing: {pattern: {}}, mode: 'never', version: 'live'}
  assert.throws(() => remove(wardrobe, open), /exit Pattern/u)
  assert.throws(() => remove(wardrobe, {clothing, mode: 'never', version: 'old'}), /Outfit changed/u)
  assert.deepEqual([calls.restored, wardrobe.items.length], ['', outfit(stored).items.length])
  assert.throws(() => remove(wardrobe, {clothing, mode: 'swap', version: 'live'}), /editor rejected/u)
  assert.equal(calls.restored, 'x')
})

await test('an accepted removal keeps detached tests and clears the draft selection', () => {
  const calls = {restored: ''}
  const wardrobe = outfit(stored)
  const clothing = {
    clearTests: () => () => {
      calls.restored += 'x'
    },
    draftSelection: 'pick'
  }
  assert.doesNotThrow(() => remove(wardrobe, {clothing, mode: 'apply', version: 'live'}))
  assert.deepEqual(
    [calls.restored, Object.hasOwn(clothing, 'draftSelection'), wardrobe.items.length],
    ['', false, [sibling].length]
  )
})

await test('refuse oversized files before reading and redact malformed JSON', async () => {
  const replace = startReplacement(outfit(stored))
  const tooLarge = {name: 'big.json', size: 32_000_001, text: () => assert.fail('read oversized file')}
  await assert.rejects(replace(tooLarge), /32 MB/u)
  await assert.rejects(replace(new globalThis.File(['private'], 'bad.json')), /Choose a valid/u)
  await assert.rejects(replace(new globalThis.File([], 'mesh.glb')), PartReplacementError)
})

await test('check the captured slot again and preserve unrelated edits', async () => {
  const original = outfit(stored)
  const [other, target] = original.items
  assert.ok(target && other)
  const replace = startReplacement(original)
  other.name = 'Updated brooch'
  const next = await replace(packet([source]))
  assert.equal(next.items[0], other)
  target.name = 'Changed in place'
  await assert.rejects(replace(packet([source])), /mesh changed/iu)
})

await test('choosing another slot during the file read invalidates the pending edit', async () => {
  const {items, version} = outfit(stored)
  const live = {items, selected: stored.id, version}
  const pending = startReplacement(live)(packet([source]), () => assert.fail('committed stale data'))
  live.selected = sibling.id
  await assert.rejects(pending, PartReplacementError)
  assert.deepEqual(live.items, outfit(stored).items)
})

await test('a stale ID cannot authorize a swap through the native first-layer fallback', async () => {
  const {items, version} = outfit(stored)
  const live = {items, selected: sibling.id, version}
  const replace = startReplacement(live)
  live.selected = 'missing'
  await assert.rejects(replace(packet([source])), /mesh changed/iu)
  assert.throws(() => startReplacement(live), PartReplacementError)
})

await test('Clothing checks declared formats and readable pixels before acknowledging a replacement', async () => {
  const wardrobe = outfit(stored)
  const before = globalThis.structuredClone(wardrobe)
  /** @type {string[]} */
  const errors = []
  const editor = {
    clothing: {showOutfit: () => assert.fail('changed outfit')},
    edit: () => assert.fail('wrote history'),
    /** @param {unknown} reason - The editor must get a fixed error without private file data. */
    error: reason => {
      assert.ok(reason instanceof PartReplacementError)
      errors.push(reason.message)
    },
    notify: () => assert.fail('false success'),
    s: {engine: 'epic', wardrobe},
    tab: 'Clothing'
  }
  const original = Reflect.get(globalThis, 'createImageBitmap')
  let decodes = 0
  Reflect.set(globalThis, 'createImageBitmap', async () => {
    decodes += 1
    await Promise.resolve()
    throw new Error('private decoder detail')
  })
  try {
    const mislabeled = globalThis.structuredClone(source)
    mislabeled.regions.piece.material.colorMap = colorMap.replace('image/png', 'image/jpeg')
    const wrongFormat = importAction(editor, async () => {
      await Promise.resolve()
      return packet([mislabeled])
    })
    assert.ok(wrongFormat !== false)
    await wrongFormat.run()
    assert.deepEqual(errors, ['Invalid garment image format.'])
    assert.equal(decodes, 0)
    const badPadding = globalThis.structuredClone(source)
    badPadding.regions.piece.material.colorMap = 'data:image/png;base64,A'
    await assert.rejects(startReplacement(wardrobe)(packet([badPadding])), {
      message: 'Invalid garment image format.',
      name: 'PartReplacementError'
    })
    const corrupt = importAction(editor, async () => {
      await Promise.resolve()
      return packet([source])
    })
    assert.ok(corrupt !== false)
    await corrupt.run()
    assert.deepEqual(errors, ['Invalid garment image format.', 'Could not decode a garment texture.'])
    assert.equal(decodes, 1)
    assert.deepEqual(wardrobe, before)
  } finally {
    Reflect.set(globalThis, 'createImageBitmap', original)
  }
})

await test('release shared bitmaps before accepting, refusing or abandoning a changed slot', async () => {
  const {items, version} = outfit(stored)
  const live = {items, selected: stored.id, version}
  const shared = packet([{...source, regions: {...source.regions, whole: {material}}}])
  const original = Reflect.get(globalThis, 'createImageBitmap')
  const counts = {closed: 0, decoded: 0}
  let width = 1
  let switchSlot = false
  const refused = () => assert.fail('Invalid or stale decoded data cannot create an edit')
  Reflect.set(globalThis, 'createImageBitmap', async () => {
    counts.decoded += 1
    await Promise.resolve()
    if (switchSlot) {
      live.selected = sibling.id
    }
    return {
      close: () => {
        counts.closed += 1
      },
      height: 1,
      width
    }
  })
  try {
    const apply = startReplacement(live)
    await assert.rejects(apply(paintedMesh(beyondLimit, 1), refused), /512 px/u)
    assert.deepEqual(counts, {closed: 0, decoded: 0})
    const accepted = await apply(shared)
    assert.deepEqual(packWardrobe(accepted)?.maps, [colorMap])
    assert.deepEqual(counts, {closed: 1, decoded: 1})

    width = beyondLimit
    await assert.rejects(apply(shared, refused), /512 px/u)
    assert.deepEqual(counts, {closed: 2, decoded: 2})

    width = 1
    switchSlot = true
    await assert.rejects(apply(shared, refused), /mesh changed/iu)
    assert.deepEqual(counts, {closed: 3, decoded: 3})
    assert.deepEqual(live.items, outfit(stored).items)
    assert.equal(live.selected, sibling.id)
  } finally {
    Reflect.set(globalThis, 'createImageBitmap', original)
  }
})

await test('cancel and late project changes leave editor history untouched', async () => {
  let state = {engine: 'epic', wardrobe: outfit(stored)}
  const clothing = {showOutfit: () => assert.fail('changed outfit')}
  const editor = {
    clothing,
    edit: () => assert.fail('wrote history'),
    error: () => assert.fail('unexpected error'),
    notify: () => assert.fail('false success'),
    tab: 'Clothing'
  }
  // The native editor exposes its active project as .s. The getter follows a project switch.
  Object.defineProperty(editor, 's', {get: () => state})
  const cancel = importAction(editor, async () => {
    await Promise.resolve()
  })
  assert.ok(cancel !== false)
  await cancel.run()
  const changed = importAction(editor, async () => {
    await Promise.resolve()
    state = globalThis.structuredClone(state)
    return packet([source])
  })
  assert.ok(changed !== false)
  await changed.run()
})

await test('private names need project files and the schemas bound both tools', () => {
  const tools = ['humanoit_identify_layer', 'humanoit_adjust_garment']
  const sent = {includeName: true, name: 'Hat'}
  const granted = tools.flatMap(tool => [permission(tool, sent), permission(tool, {})])
  assert.deepEqual(granted, ['files', 'control', 'files', 'control'])
  const target = {id: 'kept', name: 'Hat', select: true, version: globalThis.crypto.randomUUID()}
  assert.ok(commands.humanoit_adjust_garment.inputSchema.safeParse(target).success)
  assert.ok(!commands.humanoit_identify_layer.inputSchema.safeParse(target).success)
})
const ask = (id = '', version = 'live') => ({changes: [], id, version})
const worn = (active = false) => {
  const wardrobe = {items: [...outfit(stored).items, {id: 'tee', type: 'shirt'}], selected: sibling.id}
  const editor = {
    clothing: {
      select: (id = '', region = '') => {
        assert.equal(region, 'whole')
        wardrobe.selected = id
      }
    },
    edit: () => assert.fail('Selection is not history.'),
    motion: {active},
    switchTab: (tab = '') => {
      editor.tab = tab
    },
    tab: 'Pose'
  }
  return {editor: Object.defineProperty(editor, 's', {value: {engine: 'epic', look: {}, wardrobe}}), wardrobe}
}

await test('select switches tab without history, and every refusal changes nothing', () => {
  const {editor, wardrobe} = worn()
  const before = Object.assign(globalThis.structuredClone(wardrobe), {selected: stored.id})
  new OutfitMesh(editor).select(ask(stored.id), 'live')
  assert.deepEqual([editor.tab, wardrobe], ['Clothing', before])
  Reflect.deleteProperty(editor.clothing, 'select')
  const named = Object.assign(ask(stored.id), {name: 'Hat'})
  for (const request of [ask('gone'), ask('tee'), ask(stored.id, 'old'), named, ask(sibling.id)]) {
    assert.throws(() => {
      new OutfitMesh(editor).select(request, 'live')
    }, /worn|Outfit changed|alone|rejected/u)
  }
  assert.deepEqual(wardrobe, before)
})

await test('identify reads during motion, with the joint and the name only on request', () => {
  const read = new OutfitMesh(worn(true).editor)
  const crown = {id: stored.id, joint: geometry.anchor, selected: false, version: 'live'}
  assert.deepEqual(read.identify(ask(stored.id), 'live'), crown)
  assert.equal(read.identify({id: stored.id, includeName: true, version: 'live'}, 'live').name, stored.name)
  assert.throws(() => read.identify(ask(stored.id, 'old'), 'live'), /Outfit changed/u)
  assert.throws(() => read.identify(ask('tee'), 'live'), /project mesh/u)
})
