import {
  attachmentPlacement,
  attachmentSource,
  hasSurfaceAttachment,
  isSurfaceAttachmentRelated,
  readSurfaceAttachment,
  verifySurfaceAttachment
} from '../../src/clothing/surface-attachment.ts'
import {PartReplacementError, importAction, startReplacement} from '../../src/clothing/project-parts.ts'
import {
  createGarment,
  duplicateGarment,
  editRegion,
  normalizeWardrobe,
  packWardrobe,
  removeGarment,
  resetGarment,
  resetRegion
} from '../../src/clothing/wardrobe.js'
import {checkWardrobeSize} from '../../src/clothing/wardrobe-size.js'
import OutfitMesh from '../../src/automation/outfit-mesh.ts'
import assert from 'node:assert/strict'
import {apparelBindings} from '../../src/wizard/apparel-binding.js'
import {isKnownRefusal} from '../../src/automation/garment-refusal.ts'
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

await test('shared paint, whole defaults and unused metadata are independent of a renamed part', async () => {
  const replace = startReplacement(outfit(stored))
  const shared = {...geometry, parts: [triangle, triangle]}
  const regions = {...source.regions, unused: {material}}
  const next = await replace(packet([{...source, geometry: shared, regions}]))
  const painted = {...stored, geometry: shared, regions: {...stored.regions, ...source.regions}}
  assert.deepEqual(normalizeWardrobe(packWardrobe(next)), outfit(painted))

  const changed = {...geometry, parts: [triangle, {...triangle, region: 'patch'}]}
  const renamed = {...source, geometry: changed}
  const metadata = {...source.regions, note: {name: 'Label'}, whole: {material}}
  const unpainted = await replace(packet([{...renamed, regions: metadata}]))
  const expected = {...stored, geometry: changed, regions: {...source.regions, whole: {fit, material}}}
  assert.deepEqual(unpainted, outfit(expected))

  const zfab = /** @type {const} */ ({
    name: 'Plain',
    values: {fBuK: 1, fBvK: 1, fDensity: 1, fFriction: 1, fHK: 1, fSuK: 1, fSvK: 1, fThickness: 1}
  })
  const finishes = /** @type {const} */ ([{material: {color: '#875432'}}, {fabric: 'woven'}, {zfab}])
  await Promise.all(
    finishes.map(async prior => {
      const unmatched = {...source.regions, old: prior, patch: {name: 'Label'}}
      await assert.rejects(replace(packet([{...renamed, regions: unmatched}])), {
        name: 'PartReplacementError',
        message:
          'Check geometry.parts[1].region. Match its key in regions or remove the unused finish, then retry.'
      })
    })
  )
})

await test('only a native finish can satisfy a replacement or strand paint at an unused key', async () => {
  const changed = {...geometry, parts: [{...triangle, region: 'patch'}]}
  const renamed = {...source, geometry: changed}
  const original = outfit(stored)
  const before = globalThis.structuredClone(original)
  const replace = startReplacement(original)
  const refused = () => assert.fail('ignored metadata cannot authorize an edit')
  const ignored = /** @type {const} */ ([
    {fabric: ''},
    {fabric: 'cotton'},
    {material: {name: 'Patch'}},
    {material: {shader: 'custom'}},
    {material: {color: 'not a tint'}},
    {material: {colorMap: null}}
  ])
  await Promise.all(
    ignored.map(async annotation => {
      const regions = {...source.regions, patch: annotation}
      await assert.rejects(replace(packet([{...renamed, regions}]), refused), /geometry\.parts\[0\]\.region/u)
      const unpainted = {...renamed, regions: {unused: annotation}}
      const defaultSlot = {...stored, geometry: changed}
      assert.deepEqual(await replace(packet([unpainted])), outfit(defaultSlot))
    })
  )
  assert.deepEqual(original, before)

  // A malformed live zfab is a native error before any region matching can run.
  const invalid = {...renamed, regions: {patch: {zfab: {name: 'Label'}}}}
  await assert.rejects(replace(packet([invalid]), refused), /unsupported .zfab/u)

  const defaults = /** @type {const} */ ([
    {fabric: 'woven'},
    {material: {color: '#3c3230'}},
    {material: {colorMap: ''}},
    {material: {shader: 'woven'}}
  ])
  await Promise.all(
    defaults.map(async patch => {
      const regions = {...source.regions, patch}
      const accepted = await replace(packet([{...renamed, regions}]))
      assert.deepEqual(normalizeWardrobe(packWardrobe(accepted)), accepted)
    })
  )
})

await test('a renamed mesh region must not strand the original finish', async () => {
  const original = outfit(stored)
  const before = globalThis.structuredClone(original)
  const replace = startReplacement(original)
  const patch = {...triangle, region: 'patch'}
  const changed = {...geometry, parts: [patch]}
  const renamed = {...source, geometry: changed}
  const refused = () => assert.fail('A stranded finish must not create an undo step')
  await assert.rejects(replace(packet([renamed]), refused), /geometry\.parts\[0\]\.region/u)
  assert.deepEqual(original, before)

  const corrected = {...renamed, regions: {patch: {material}}}
  const next = await replace(packet([corrected]))
  const fitted = {...stored, geometry: changed, regions: {...stored.regions, ...corrected.regions}}
  assert.deepEqual(normalizeWardrobe(packWardrobe(next)), outfit(fitted))
  assert.equal(next.items[0], original.items[0])

  // The saved-project reader and a deliberately unpainted region still use the native defaults.
  const omitted = {...renamed, regions: {}}
  const defaultSlot = {...stored, geometry: changed}
  assert.deepEqual(await replace(packet([omitted])), outfit(defaultSlot))
  assert.deepEqual(outfit(renamed), outfit(omitted))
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

/** @type {(field: string, value: string, maps?: readonly string[]) => File} */
const texturePacket = (field, value, maps = []) => {
  const layer = {...source, regions: {piece: {material: {...material, [field]: value}}}}
  return new globalThis.File([JSON.stringify({items: [layer], maps, version: 1})], 'piece.garment.json')
}

await test('an explicit paint map cannot disappear during a mesh replacement', async () => {
  const worn = outfit(stored)
  const before = globalThis.structuredClone(worn)
  const replace = startReplacement(worn)
  const damaged = 'data:image/png;base64,abc!'
  const commit = () => assert.fail('A damaged map must not create a history entry')
  await assert.rejects(replace(texturePacket('colorMap', '@map:0', [damaged]), commit), /embedded PNG/u)
  await assert.rejects(replace(texturePacket('normalMap', damaged), commit), /embedded PNG/u)
  await assert.rejects(replace(texturePacket('colorMap', '@map:99'), commit), /Missing garment texture/u)
  assert.deepEqual(worn, before)
  const painted = await replace(texturePacket('colorMap', '@map:0', [colorMap]))
  assert.deepEqual(normalizeWardrobe(packWardrobe(painted)), painted)
  assert.deepEqual(painted, await replace(packet([source])))
  const unpainted = await replace(texturePacket('colorMap', '', [damaged]))
  assert.deepEqual(unpainted, await replace(texturePacket('colorMap', '')))
  assert.deepEqual(painted, await replace(texturePacket('colorMap', '@map:0', [colorMap, damaged])))
})

await test('reject a damaged normal map before the Clothing editor acknowledges the edit', async () => {
  const wardrobe = outfit(stored)
  const before = globalThis.structuredClone(wardrobe)
  const file = texturePacket('normalMap', 'data:image/webp;base64,broken!')
  let refused = false
  const editor = {
    clothing: {showOutfit: () => assert.fail('changed outfit')},
    edit: () => assert.fail('wrote history'),
    /** @param {unknown} reason - Passed through the same error hook as the native chooser. */
    error: reason => {
      assert.ok(reason instanceof PartReplacementError)
      assert.match(reason.message, /embedded PNG/u)
      assert.doesNotMatch(reason.message, /broken/u)
      refused = true
    },
    notify: () => assert.fail('false success'),
    s: {engine: 'epic', wardrobe},
    tab: 'Clothing'
  }
  const action = importAction(editor, async () => {
    await Promise.resolve()
    return file
  })
  assert.ok(action !== false)
  await action.run()
  assert.equal(refused, true)
  assert.deepEqual(editor.s.wardrobe, before)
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

// Unexposed codec only: no editor mutation, saved version or tool registration.
const attachmentPanel = {
    indices: [0, 1, 2, 1, 3, 2],
    positions: [0, 0, 0, 30, 0, 0, 0, 30, 0, 30, 30, 0],
    region: 'panel',
    uv: [0, 0, 1, 0, 0, 1, 1, 1]
  },
  attachmentParent = {
    geometry: {parts: [attachmentPanel], version: 1},
    id: 'garment-parent',
    name: 'Synthetic panel',
    type: 'projectGarment'
  },
  /** @type {(change: Readonly<{positions?: readonly number[],indices?: readonly number[],uv?: readonly number[]}>) => object} */
  parentGeometry = change => ({version: 1, parts: [{...attachmentPanel, ...change}]}),
  attachmentChild = {
    geometry: {
      anchor: 'head',
      parts: [{indices: [0, 1, 2], positions: [0, 0, 0, 5, 0, 0, 0, 5, 0], region: 'badge'}],
      version: 1
    },
    id: 'rigid-child',
    name: 'Synthetic badge',
    type: 'projectProp'
  },
  /** @type {{readonly translation: readonly number[], readonly rotation: readonly number[]}} */
  restOffset = {rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], translation: [0.01, -0.02, 0.03]},
  /** @type {(input: unknown) => Readonly<{wardrobe: object, items: readonly unknown[], parent: object, child: object}>} */
  attachmentFixtureFrom = input => {
    /** @type {unknown} */
    const result = normalizeWardrobe(input)
    assert.ok(
      result !== null && typeof result === 'object' && 'items' in result && Array.isArray(result.items)
    )
    /** @type {readonly unknown[]} */
    const items = result.items
    const [parent, child] = items
    assert.ok(typeof parent === 'object' && parent !== null && typeof child === 'object' && child !== null)
    return {child, items, parent, wardrobe: result}
  },
  /** @type {(parent?: Readonly<object>, child?: Readonly<object>) => ReturnType<typeof attachmentFixtureFrom>} */
  attachmentFixture = (parent = attachmentParent, child = attachmentChild) =>
    attachmentFixtureFrom({items: [parent, child], selected: 'rigid-child', version: 1}),
  attachmentRecordFor = async () => {
    const fixture = attachmentFixture(),
      parentHash = await attachmentSource(fixture.parent),
      childHash = await attachmentSource(fixture.child),
      record = readSurfaceAttachment({
        owner: attachmentParent.id,
        part: 0,
        region: 'panel',
        restOffset,
        sites: [0, 1, 2],
        source: {child: childHash, parent: parentHash},
        triangle: 0,
        version: 1
      })
    return {fixture, record}
  }

await test('surface attachment codec accepts a proper unit quaternion and rejects malformed records', async () => {
  const {record} = await attachmentRecordFor(),
    parsed = readSurfaceAttachment(record)
  assert.deepEqual(parsed, record)
  assert.ok(Object.isFrozen(parsed) && Object.isFrozen(parsed.source) && Object.isFrozen(parsed.sites))
  assert.ok(Object.isFrozen(parsed.restOffset.translation) && Object.isFrozen(parsed.restOffset.rotation))
  assert.notEqual(parsed.restOffset, record.restOffset)
  const invalid = [
    {...record, version: 2},
    {...record, owner: 'constructor'},
    {...record, region: 'whole'},
    {...record, sites: [0, 0, 2]},
    {...record, source: {parent: 'bad', child: record.source.child}},
    {...record, source: {...record.source, extra: 'unexpected'}},
    {...record, extra: 'unexpected'},
    {...record, restOffset: {...restOffset, rotation: [0, 0, 0, 2]}},
    {...record, restOffset: {...restOffset, rotation: [0, 0, 0, 0]}},
    {...record, restOffset: {...restOffset, translation: [10.01, 0, 0]}},
    {...record, restOffset: {...restOffset, translation: [Infinity, 0, 0]}},
    {...record, restOffset: {...restOffset, scale: [1, 1, 1]}}
  ]
  for (const value of invalid) {
    assert.throws(() => readSurfaceAttachment(value), /Invalid surface attachment/u)
  }
})

await test('surface attachment verifies exact unique native owner and ordered face without mutation', async () => {
  const {fixture, record} = await attachmentRecordFor(),
    {parent, child, items} = fixture,
    before = JSON.stringify(items),
    verified = await verifySurfaceAttachment(child, items, record)
  assert.deepEqual(verified, record)
  const refusal = /current rigid object and one distinct project garment/u,
    faceRefusal = /reviewed garment face has changed/u
  await Promise.all([
    assert.rejects(verifySurfaceAttachment(child, [parent], record), refusal),
    assert.rejects(verifySurfaceAttachment(globalThis.structuredClone(child), items, record), refusal),
    assert.rejects(
      verifySurfaceAttachment(child, [parent, child, globalThis.structuredClone(parent)], record),
      refusal
    ),
    assert.rejects(verifySurfaceAttachment(child, items, {...record, owner: attachmentChild.id}), refusal),
    assert.rejects(verifySurfaceAttachment(child, items, {...record, region: 'other'}), faceRefusal),
    assert.rejects(verifySurfaceAttachment(child, items, {...record, part: 1}), faceRefusal),
    assert.rejects(verifySurfaceAttachment(child, items, {...record, triangle: 1}), faceRefusal),
    assert.rejects(verifySurfaceAttachment(child, items, {...record, sites: [1, 0, 2]}), faceRefusal)
  ])
  const illegalParent = {...parent, surfaceAttachment: record}
  await assert.rejects(
    verifySurfaceAttachment(child, [illegalParent, child], record),
    /parent must be a flexible project garment/u
  )
  assert.equal(JSON.stringify(items), before)
})

await test('canonical source hashes exclude cosmetics and detect geometry, UV and child fit changes', async () => {
  const {fixture, record} = await attachmentRecordFor()
  // Independent canonical JSON digests of the two original synthetic sources.
  assert.equal(record.source.parent, '03ae24f3979bf480a569e9a398ca08231279809e0a04d0471d06467e55e201ff')
  assert.equal(record.source.child, '3392a8f78fd7f4494fc212129dae91d7c367b7490884cecb2b1ab9d44de9cad3')
  const cosmeticParent = {
      ...attachmentParent,
      name: 'Other art',
      visible: false,
      regions: {panel: {material: {color: '#fa1234'}, physical: {warp: 2}}}
    },
    cosmeticChild = {
      ...attachmentChild,
      name: 'Other badge',
      visible: false,
      regions: {badge: {material: {color: '#1234fa'}}}
    },
    cosmetic = attachmentFixture(cosmeticParent, cosmeticChild),
    unchanged = await verifySurfaceAttachment(cosmetic.child, cosmetic.items, record)
  assert.match(JSON.stringify(cosmetic.parent), /"warp":2[,}]/u)
  assert.doesNotMatch(JSON.stringify(fixture.parent), /"warp":2[,}]/u)
  assert.deepEqual(unchanged, record)
  const replaced = attachmentFixture({
      ...attachmentParent,
      geometry: parentGeometry({positions: attachmentPanel.positions.with(9, 31)})
    }),
    resized = attachmentFixture(attachmentParent, {
      ...attachmentChild,
      regions: {whole: {fit: {scale: 125, turn: 0}}}
    }),
    uvEdited = attachmentFixture({
      ...attachmentParent,
      geometry: parentGeometry({uv: attachmentPanel.uv.with(6, 0.9)})
    })
  // The changed parent vertex is not on the selected face.
  await Promise.all([
    assert.rejects(verifySurfaceAttachment(replaced.child, replaced.items, record), /source has changed/u),
    assert.rejects(verifySurfaceAttachment(resized.child, resized.items, record), /source has changed/u),
    assert.rejects(verifySurfaceAttachment(uvEdited.child, uvEdited.items, record), /source has changed/u),
    assert.rejects(attachmentSource({...fixture.parent, drape: {version: 1}}), /undraped/u)
  ])
})

await test('attachment digest refuses in-flight source mutation and same-ID substitution', async () => {
  const {fixture, record} = await attachmentRecordFor(),
    {parent, child, items} = fixture,
    pending = verifySurfaceAttachment(child, items, record)
  // Simulate a normalized geometry replacement outside the selected triangle during hashing.
  Reflect.set(parent, 'geometry', parentGeometry({positions: attachmentPanel.positions.with(9, 31)}))
  await assert.rejects(pending, /source has changed/u)
  const fresh = attachmentFixture(),
    substituted = verifySurfaceAttachment(fresh.child, fresh.items, record)
  Reflect.set(fresh.items, 0, globalThis.structuredClone(fresh.parent))
  await assert.rejects(substituted, /source has changed/u)
})

await test('normalized source verifier refuses malformed whole geometry, fit and aggregate limits before hashing', async () => {
  const {fixture, record} = await attachmentRecordFor(),
    densePart = {positions: Array.from({length: 60_003}, () => 0), indices: [0, 1, 2]},
    /** @type {(source: Readonly<object>,reason: Readonly<RegExp>,child?: boolean) => Promise<void>} */
    rejectSource = async (source, reason, child = false) => {
      await assert.rejects(attachmentSource(source), reason)
      await assert.rejects(
        child
          ? verifySurfaceAttachment(source, [fixture.parent, source], record)
          : verifySurfaceAttachment(fixture.child, [source, fixture.child], record),
        reason
      )
    }
  await Promise.all([
    rejectSource(
      {...fixture.parent, geometry: parentGeometry({indices: attachmentPanel.indices.with(4, -1)})},
      /outside its part/u
    ),
    rejectSource(
      {...fixture.parent, geometry: parentGeometry({uv: attachmentPanel.uv.slice(0, 6)})},
      /Wrong number of project mesh coordinates/u
    ),
    rejectSource(
      {...fixture.child, geometry: {...attachmentChild.geometry, anchor: 'unknown_joint'}},
      /supported object joint/u,
      true
    ),
    rejectSource({...fixture.parent, regions: {panel: {fit: {}}}}, /not normalized/u),
    rejectSource(
      {...fixture.child, regions: {badge: {fit: {}}, whole: {fit: {scale: 1e50, turn: 0}}}},
      /not normalized/u,
      true
    ),
    rejectSource(
      {...fixture.parent, geometry: parentGeometry({positions: [0, 0, 0, 30, 0, 0, 60, 0, 0, 30, 30, 0]})},
      /degenerate/u
    ),
    rejectSource(
      {
        ...fixture.parent,
        geometry: {
          version: 1,
          parts: [
            {...densePart, region: 'panel'},
            {...densePart, region: 'extra'}
          ]
        }
      },
      /40,000 vertices and 80,000 triangles/u
    )
  ])
})

await test('unbound wardrobe v1/v2 packing and reopen remain byte-stable', async () => {
  const {fixture, record} = await attachmentRecordFor(),
    stockings = attachmentFixtureFrom({
      version: 2,
      items: [attachmentParent, attachmentChild, {id: 'stocking', type: 'stocking', damageProfile: 'staged'}],
      selected: attachmentChild.id
    })
  await Promise.all(
    [fixture.wardrobe, stockings.wardrobe].map(async (wardrobe, index) => {
      const json = JSON.stringify(packWardrobe(wardrobe)),
        /** @type {unknown} */
        parsed = JSON.parse(json),
        reopened = attachmentFixtureFrom(parsed)
      assert.ok(json.startsWith(`{"version":${String(index + 1)},`))
      assert.deepEqual(await verifySurfaceAttachment(reopened.child, reopened.items, record), record)
      assert.equal(JSON.stringify(packWardrobe(reopened.wardrobe)), json)
    })
  )
})

// Use the same original panel/badge fixture, with a third unrelated layer as a negative control.
const unrelatedId = 'guard-unrelated',
  wardrobeRefusal = /surface attachment|surface-linked/iu,
  guardFixture = () =>
    attachmentFixtureFrom({
      version: 1,
      items: [attachmentParent, attachmentChild, {id: unrelatedId, type: 'shirt'}],
      selected: attachmentChild.id
    }),
  /** @type {(marker:unknown)=>ReturnType<typeof guardFixture>} */
  stagedAttachment = marker => {
    const fixture = guardFixture()
    Reflect.set(fixture.child, 'surfaceAttachment', marker)
    return fixture
  },
  /** @type {(item:unknown)=>string} */
  copiedId = item => {
    assert.ok(typeof item === 'object' && item !== null && 'id' in item && typeof item.id === 'string')
    return item.id
  }

await test('legacy and standalone imports refuse any explicit attachment marker instead of silently dropping it', async () => {
  const {record} = await attachmentRecordFor()
  for (const surfaceAttachment of [record, null, undefined, {}]) {
    const linked = {...attachmentChild, surfaceAttachment}
    assert.throws(() => normalizeWardrobe({version: 1, items: [attachmentParent, linked]}), wardrobeRefusal)
    assert.throws(() => normalizeWardrobe({version: 2, items: [attachmentParent, linked]}), wardrobeRefusal)
    assert.throws(() => normalizeWardrobe({version: 1, items: [linked]}), wardrobeRefusal)
    assert.throws(() => createGarment(attachmentChild.type, linked), wardrobeRefusal)
  }
})

await test('packing a link writes version 3 and never an orphan archive', async () => {
  const {record} = await attachmentRecordFor(),
    {wardrobe, child} = stagedAttachment(record),
    prior = JSON.stringify(wardrobe)
  assert.equal(packWardrobe(wardrobe)?.version, 3)
  assert.throws(() => packWardrobe({items: [child], selected: attachmentChild.id}), wardrobeRefusal)
  assert.equal(JSON.stringify(wardrobe), prior)
})

await test('related remove, duplicate and reset refuse before any state write, unrelated edits remain usable', async () => {
  const {record} = await attachmentRecordFor(),
    {wardrobe, items} = stagedAttachment(record),
    prior = JSON.stringify(wardrobe)
  for (const id of [attachmentParent.id, attachmentChild.id]) {
    for (const edit of [removeGarment, duplicateGarment, resetGarment]) {
      assert.throws(() => edit(wardrobe, id), wardrobeRefusal)
      assert.equal(JSON.stringify(wardrobe), prior)
    }
  }
  const linkedPrior = JSON.stringify(items.slice(0, 2)),
    copy = copiedId(duplicateGarment(wardrobe, unrelatedId))
  resetGarment(wardrobe, unrelatedId)
  removeGarment(wardrobe, copy)
  removeGarment(wardrobe, unrelatedId)
  assert.equal(JSON.stringify(items), linkedPrior)
})

await test('legacy unbound packing and edits remain available with no version promotion', () => {
  const {wardrobe, items} = guardFixture(),
    packed = packWardrobe(wardrobe)
  assert.equal(packed?.version, 1)
  assert.deepEqual(normalizeWardrobe(packed), wardrobe)
  const copy = copiedId(duplicateGarment(wardrobe, attachmentChild.id))
  resetGarment(wardrobe, attachmentChild.id)
  removeGarment(wardrobe, copy)
  removeGarment(wardrobe, attachmentParent.id)
  assert.equal(items.length, 2)
})

await test('own malformed markers guard the related ID without restricting unrelated edits', () => {
  for (const marker of [null, undefined, {}]) {
    const {wardrobe, items} = stagedAttachment(marker)
    assert.equal(
      items.some(item => hasSurfaceAttachment(item)),
      true
    )
    assert.equal(isSurfaceAttachmentRelated(items, attachmentChild.id), true)
    assert.equal(isSurfaceAttachmentRelated(items, attachmentParent.id), false)
    assert.equal(isSurfaceAttachmentRelated(items, unrelatedId), false)
    assert.throws(() => removeGarment(wardrobe, attachmentChild.id), wardrobeRefusal)
    assert.throws(() => packWardrobe(wardrobe), wardrobeRefusal)
    removeGarment(wardrobe, unrelatedId)
  }
  const {wardrobe} = stagedAttachment({owner: attachmentParent.id})
  assert.throws(() => resetGarment(wardrobe, attachmentParent.id), wardrobeRefusal)
})

await test('checked synchronous placement is the same canonical source as the async digest', async () => {
  const {parent, child} = attachmentFixture(),
    initial = attachmentPlacement(child),
    expected = await attachmentSource(child),
    bytes = new globalThis.TextEncoder().encode(initial),
    hash = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  assert.equal(
    Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join(''),
    expected
  )
  assert.equal(attachmentPlacement({...child, name: 'cosmetic change'}), initial)
  assert.notEqual(attachmentPlacement({...child, id: 'replacement'}), initial)
  assert.throws(
    () => attachmentPlacement({...parent, surfaceAttachment: undefined}),
    /parent must be a flexible project garment/u
  )
})

await test('native guard rejects an own non-enumerable marker before the accessory options spread', () => {
  const options = Object.defineProperty({}, 'surfaceAttachment', {value: null})
  assert.throws(() => createGarment('accessory', options), wardrobeRefusal)
})

await test('effective inherited collection and identity cannot bypass refusal of own markers', async () => {
  const {record} = await attachmentRecordFor(),
    {wardrobe} = stagedAttachment(record),
    /** @type {unknown} */
    inherited = Object.create(wardrobe)
  assert.equal(packWardrobe(inherited)?.version, 3)
  assert.throws(() => removeGarment(inherited, attachmentParent.id), wardrobeRefusal)
  const fresh = stagedAttachment(record),
    before = JSON.stringify(fresh.wardrobe)
  Object.setPrototypeOf(fresh.child, {id: attachmentChild.id})
  Reflect.deleteProperty(fresh.child, 'id')
  const withoutOwnId = JSON.stringify(fresh.wardrobe)
  assert.notEqual(withoutOwnId, before)
  for (const edit of [removeGarment, duplicateGarment, resetGarment]) {
    assert.throws(() => edit(fresh.wardrobe, attachmentChild.id), wardrobeRefusal)
    assert.equal(JSON.stringify(fresh.wardrobe), withoutOwnId)
  }
})

await test('canonical codec refuses inherited required fields and guard refuses inherited owner of own marker', async () => {
  const {record} = await attachmentRecordFor(),
    {owner, ...rest} = record,
    /** @type {unknown} */
    inheritedOwner = Object.assign(Object.create({owner}), rest),
    /** @type {unknown} */
    inheritedDigest = Object.assign(Object.create({parent: record.source.parent}), {
      child: record.source.child
    }),
    /** @type {unknown} */
    inheritedRotation = Object.assign(Object.create({rotation: record.restOffset.rotation}), {
      translation: record.restOffset.translation
    })
  assert.throws(() => readSurfaceAttachment(inheritedOwner), /Invalid surface attachment/u)
  assert.throws(
    () => readSurfaceAttachment({...record, source: inheritedDigest}),
    /Invalid surface attachment/u
  )
  assert.throws(
    () => readSurfaceAttachment({...record, restOffset: inheritedRotation}),
    /Invalid surface attachment/u
  )
  const inheritedSite = [...record.sites]
  Object.setPrototypeOf(inheritedSite, {1: record.sites[1]})
  Reflect.deleteProperty(inheritedSite, '1')
  assert.throws(() => readSurfaceAttachment({...record, sites: inheritedSite}), /Invalid surface attachment/u)
  const accessorOwner = Object.defineProperty({...record}, 'owner', {get: () => record.owner})
  assert.throws(() => readSurfaceAttachment(accessorOwner), /Invalid surface attachment/u)
  const {wardrobe} = stagedAttachment(inheritedOwner)
  assert.throws(() => removeGarment(wardrobe, attachmentParent.id), wardrobeRefusal)
})

// Ten unrelated layers around the linked pair, saved as the text a project or a draft stores.
const others = Array.from({length: 10}, (_, at) => ({id: `other-${String(at)}`, type: 'shirt'})),
  /** @type {(wardrobe: unknown) => string} */
  saveText = wardrobe => JSON.stringify(packWardrobe(wardrobe)),
  /** @type {(text: string) => ReturnType<typeof attachmentFixtureFrom>} */
  reopen = text => {
    /** @type {unknown} */
    const parsed = JSON.parse(text)
    return attachmentFixtureFrom(parsed)
  },
  linkedFixture = async () => {
    const {record} = await attachmentRecordFor(),
      fixture = attachmentFixtureFrom({
        items: [attachmentParent, attachmentChild, ...others],
        selected: attachmentChild.id,
        version: 1
      }),
      unbound = JSON.stringify(fixture.items.slice(2))
    Reflect.set(fixture.child, 'surfaceAttachment', record)
    return {...fixture, record, unbound}
  }

await test('a linked decoration saves as version 3 and reopens byte for byte', async () => {
  const {wardrobe, record, unbound} = await linkedFixture(),
    saved = saveText(wardrobe),
    reopened = reopen(saved),
    link = readSurfaceAttachment(Reflect.get(reopened.child, 'surfaceAttachment'))
  assert.ok(saved.startsWith('{"version":3,'))
  assert.equal(saveText(reopened.wardrobe), saved)
  assert.deepEqual(link, record)
  assert.equal(JSON.stringify(reopened.items.slice(2)), unbound)
  assert.deepEqual(await verifySurfaceAttachment(reopened.child, reopened.items, link), record)
  // Local drafts keep the measured packed object in IndexedDB, which clones it.
  /** @type {unknown} */
  const measured = checkWardrobeSize(reopened.wardrobe).data,
    draft = attachmentFixtureFrom(globalThis.structuredClone(measured))
  assert.equal(saveText(draft.wardrobe), saved)
})

await test('a changed source reopens with its link intact for the live view to withhold', async () => {
  const {wardrobe, record} = await linkedFixture(),
    edited = saveText(wardrobe).replace('30,30,0]', '31,30,0]'),
    reopened = reopen(edited)
  assert.equal(saveText(reopened.wardrobe), edited)
  assert.deepEqual(Reflect.get(reopened.child, 'surfaceAttachment'), record)
  await assert.rejects(verifySurfaceAttachment(reopened.child, reopened.items, record), /source has changed/u)
})

await test('saving and reopening refuse a wrong version, owner, type, chain or face', async () => {
  const {record, parent, child, items} = await linkedFixture(),
    rest = items.slice(2),
    /** @type {(change: object) => object} */
    linked = change => ({...child, surfaceAttachment: {...record, ...change}}),
    broken = [
      [child, ...rest],
      [parent, linked({owner: 'other-0'}), ...rest],
      [parent, linked({owner: attachmentChild.id}), ...rest],
      [parent, linked({sites: [1, 0, 2]}), ...rest],
      [parent, linked({triangle: 2}), ...rest],
      [parent, linked({part: 1}), ...rest],
      [parent, linked({region: 'other'}), ...rest],
      [{...parent, surfaceAttachment: record}, child, ...rest]
    ]
  for (const layers of broken) {
    assert.throws(() => normalizeWardrobe({items: layers, version: 3}), wardrobeRefusal)
    assert.throws(() => packWardrobe({items: layers}), wardrobeRefusal)
  }
  for (const version of [1, 2]) {
    assert.throws(() => normalizeWardrobe({items, version}), wardrobeRefusal)
  }
  assert.throws(() => normalizeWardrobe({items: rest, version: 3}), wardrobeRefusal)
})

await test('a link cannot be broken by a fit edit, a reset or a mesh replacement', async () => {
  const {wardrobe, record} = await linkedFixture(),
    live = reopen(saveText(wardrobe)),
    before = JSON.stringify(live.child)
  for (const key of ['scale', 'turn']) {
    assert.throws(() => editRegion(live.child, 'whole', 'fit', key, 110), wardrobeRefusal)
  }
  assert.throws(() => resetRegion(live.child, 'whole'), wardrobeRefusal)
  assert.equal(JSON.stringify(live.child), before)
  editRegion(live.child, 'whole', 'material', 'color', '#123456')
  // A garment has no fit settings, so its reset and fit edits leave the linked source alone.
  editRegion(live.parent, 'whole', 'fit', 'scale', 110)
  resetRegion(live.parent, 'whole')
  assert.equal(await attachmentSource(live.parent), record.source.parent)
  assert.equal(await attachmentSource(live.child), record.source.child)
  const worn = normalizeWardrobe(packWardrobe(live.wardrobe))
  assert.ok(worn)
  assert.throws(() => startReplacement(worn), /Unbind/u)
})

await test('New Human fingerprints a linked decoration one layer at a time', async () => {
  const {wardrobe, items, child, record} = await linkedFixture(),
    ctx = {s: {engine: 'epic', look: {}, wardrobe}},
    nodes = {previews: {outputs: {}}},
    /** @type {() => Promise<unknown>} */
    stamp = async () => {
      /** @type {unknown} */
      const live = await apparelBindings(ctx, nodes)({id: 'apparel-1'}, [attachmentChild.id])
      assert.ok(typeof live === 'object' && live !== null && 'stamp' in live)
      return live.stamp
    },
    linked = await stamp()
  Reflect.set(child, 'surfaceAttachment', {...record, triangle: 1})
  assert.notEqual(await stamp(), linked)
  Reflect.deleteProperty(child, 'surfaceAttachment')
  assert.notEqual(await stamp(), linked)
  assert.equal(items.length, others.length + 2)
})

await test('an import that trips the link check tells the user to unbind', async () => {
  const {wardrobe, items, record} = await linkedFixture()
  Reflect.set(items[1] ?? {}, 'surfaceAttachment', {...record, triangle: 1})
  assert.throws(
    () => packWardrobe(wardrobe),
    error => isKnownRefusal(error) && /Unbind/u.test(error.message)
  )
})
