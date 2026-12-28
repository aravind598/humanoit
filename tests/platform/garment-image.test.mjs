import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import test, {mock} from 'node:test'

/** @typedef {readonly Readonly<{hex: string, name: string}>[]} Cases */
/** @typedef {readonly Readonly<{hex: string, message: string, name: string}>[]} Refusals */
// One declaration keeps the default one-var rule.
// Names sort after everything they use, which also satisfies sort-vars and no-use-before-define.
const bitmapHeight = 2,
  bitmapWidth = 4,
  decoyStart = 65_509,
  frameTail = '03011100021101031101',
  hexRadix = 16,
  hexWidth = 2,
  /**
   * Builds one JPEG frame header segment in hex from a marker byte such as c0, a height and a width.
   * @type {(marker: string, height: string, width: string) => string}
   */
  jpegFrame = (marker, height, width) => `ff${marker}001108${height}${width}${frameTail}`,
  jpegStart = 'ffd8',
  none = 0,
  one = 1,
  /**
   * Stubs the private epic tables, which hosted CI does not have, while the importer loads.
   * @type {(url: string, _context: unknown, next: Parameters<import('node:module').LoadHookSync>[2]) => ReturnType<import('node:module').LoadHookSync>}
   */
  privateTableStub = (url, _context, next) => {
    if (url.endsWith('/epic/tables.js')) {
      return {format: 'module', shortCircuit: true, source: 'export default {}'}
    }
    return next(url)
  },
  /** @type {() => Promise<(raw: string) => Promise<unknown>>} */
  readDecoder = async () => {
    const hooks = registerHooks({load: privateTableStub})
    try {
      const {decodeMap} = await import('../../src/automation/garment-import.js')
      return decodeMap
    } finally {
      hooks.deregister()
    }
  },
  segmentBytes = 65_531,
  smallFrame = jpegFrame('c0', '0002', '0004'),
  /**
   * Converts hexadecimal text to the binary string that atob returns, one character per byte.
   * @type {(hex: string) => string}
   */
  toBinary = hex =>
    Array.from({length: hex.length / hexWidth}, (_unused, index) =>
      String.fromCodePoint(Number.parseInt(hex.slice(index * hexWidth, (index + one) * hexWidth), hexRadix))
    ).join(''),
  /**
   * A 600 x 1 frame behind the given marker and two APP1 segments. A walk that wrongly reads the marker as
   * having a length field lands on the 2 x 2 frame planted in the first APP1 body. TEM (FF 01) has no length,
   * and FF 00 is escaped data where the walk must stop.
   * @type {(marker: string) => string}
   */
  trickyDecoy = marker => {
    const offset = decoyStart * hexWidth,
      planted = jpegFrame('c0', '0002', '0002'),
      segment = `ffe1fffd${'00'.repeat(segmentBytes)}`,
      whole = [jpegStart, marker, segment, segment, jpegFrame('c0', '0001', '0258')].join('')
    return `${whole.slice(none, offset)}${planted}${whole.slice(offset + planted.length)}`
  },
  truncatedDigits = 10,
  /** @type {Refusals} */
  unreadableJpegs = [
    {
      hex: trickyDecoy('ff01'),
      message: 'Use a map up to 512 px per side and 1.5 million encoded characters.',
      name: 'a 600 x 1 decoy behind TEM'
    },
    {
      hex: `${jpegStart}ff0100${smallFrame}`,
      message: 'Could not read garment JPEG dimensions.',
      name: 'a stray byte after TEM'
    },
    {
      hex: `${jpegStart}${smallFrame}`.slice(none, truncatedDigits),
      message: 'Could not read garment JPEG dimensions.',
      name: 'a truncated frame header'
    },
    {
      hex: trickyDecoy('ff00'),
      message: 'Could not read garment JPEG dimensions.',
      name: 'escaped data FF 00'
    },
    {
      hex: `${jpegStart}${jpegFrame('c0', '0002', '0000')}`,
      message: 'Could not read garment image dimensions.',
      name: 'zero width'
    }
  ],
  /** @type {Cases} */
  validJpegs = [
    {hex: `${jpegStart}ffd0${smallFrame}`, name: 'RST0'},
    {hex: `${jpegStart}ffd7${smallFrame}`, name: 'RST7'},
    {hex: `${jpegStart}ff01${smallFrame}`, name: 'TEM'},
    {hex: `${jpegStart}ff${smallFrame}`, name: 'a fill byte'},
    {hex: `${jpegStart}ffffff01${smallFrame}`, name: 'fill bytes then TEM'},
    {hex: `${jpegStart}${jpegFrame('c2', '0002', '0004')}`, name: 'progressive'}
  ],
  /**
   * Runs a check with a counting stand-in for the browser decoder, then restores the original.
   * @type {(body: (decodeMap: (raw: string) => Promise<unknown>, calls: Readonly<{closes: number, decodes: number}>) => Promise<void>, decodedWidth?: number) => Promise<void>}
   */
  withDecoder = async (body, decodedWidth = bitmapWidth) => {
    const calls = {closes: none, decodes: none},
      decodeMap = await readDecoder(),
      original = Reflect.get(globalThis, 'createImageBitmap'),
      standIn = {
        close: () => {
          calls.closes += one
        },
        height: bitmapHeight,
        width: decodedWidth
      }
    Reflect.set(globalThis, 'createImageBitmap', async () => {
      calls.decodes += one
      await Promise.resolve()
      return standIn
    })
    try {
      await body(decodeMap, calls)
    } finally {
      Reflect.set(globalThis, 'createImageBitmap', original)
    }
  }

await Promise.all([
  ...validJpegs.map(async ({hex, name}) => {
    await test(`a JPEG with ${name} imports with one decode and one close`, async () => {
      await withDecoder(async (decodeMap, calls) => {
        assert.deepEqual(await decodeMap(toBinary(hex)), {
          height: bitmapHeight,
          mime: 'jpeg',
          width: bitmapWidth
        })
        assert.deepEqual(calls, {closes: one, decodes: one})
      })
    })
  }),
  ...unreadableJpegs.map(async ({hex, message, name}) => {
    await test(`a JPEG with ${name} is refused before any decode`, async () => {
      await withDecoder(async (decodeMap, calls) => {
        await assert.rejects(decodeMap(toBinary(hex)), {message})
        assert.deepEqual(calls, {closes: none, decodes: none})
      })
    })
  })
])

await test('an unfinished map or garment upload compares stand-ins, not the live project', async () => {
  const hooks = registerHooks({load: privateTableStub})
  const [imports, maps, {default: OutfitMesh}, {versionOf}, {normalizeWardrobe}] = await Promise.all([
    import('../../src/automation/garment-import.js'),
    import('../../src/automation/garment-maps.js'),
    import('../../src/automation/outfit-mesh.ts'),
    import('../../src/automation/outfit.js'),
    import('../../src/clothing/wardrobe.js')
  ]).finally(() => {
    hooks.deregister()
  })
  const id = 'tee'
  const wardrobe = normalizeWardrobe({items: [{id, type: 'shirt'}], selected: id, version: one})
  const editor = {origin: {}, s: {engine: 'epic', look: {}, wardrobe}}
  /** @type {unknown} */
  const version = versionOf(editor)
  const {signal} = new globalThis.AbortController()
  const guard = () => {
    signal.throwIfAborted()
  }
  const options = {guard, signal}
  const first = {data: 'AAAA', final: false, offset: none}
  const next = {data: 'AAAA', final: false, offset: first.data.length}
  const map = {id, key: 'colorMap', region: 'whole', version}
  const garment = {format: 'garment.json', version}
  // Every chunk gets the same constant stand-in, so each second chunk is accepted despite the new origin.
  // A call site that passes the live project instead refuses it.
  const source = mock.method(OutfitMesh, 'source', () => ({origin: none, s: none}))
  try {
    await maps.run(editor, 'humanoit_set_garment_map', Object.assign({chunk: first}, map), options)
    editor.origin = {}
    await maps.run(editor, 'humanoit_set_garment_map', Object.assign({chunk: next}, map), options)
    await imports.run(editor, 'humanoit_import_garment', Object.assign({chunk: first}, garment), options)
    editor.origin = {}
    await imports.run(editor, 'humanoit_import_garment', Object.assign({chunk: next}, garment), options)
  } finally {
    source.mock.restore()
  }
})

await test('a returned part needs a matching finish, while a plain import keeps native defaults', async () => {
  const hooks = registerHooks({load: privateTableStub})
  const [{run}, {versionOf}, {normalizeWardrobe}] = await Promise.all([
    import('../../src/automation/garment-import.js'),
    import('../../src/automation/outfit.js'),
    import('../../src/clothing/wardrobe.js')
  ]).finally(() => {
    hooks.deregister()
  })
  const id = 'left'
  const part = {indices: [0, 1, 2], positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], region: 'patch'}
  const layer = {geometry: {parts: [part], version: one}, id, type: 'projectGarment'}
  const wardrobe = normalizeWardrobe({items: [layer], selected: id, version: one})
  const state = {engine: 'epic', look: {}, wardrobe}
  const before = globalThis.structuredClone(state)
  /** @typedef {Readonly<{items: readonly unknown[], version: number}>} Worn */
  /** @type {(write: (target: Readonly<{engine: string, wardrobe: Worn | undefined}>) => void) => void} */
  const edit = write => {
    write(state)
  }
  const editor = {edit: mock.fn(edit), origin: {}, s: state}
  /** @type {unknown} */
  const version = versionOf(editor)
  const {signal} = new globalThis.AbortController()
  const options = {guard: mock.fn(), signal}
  const regions = {patch: {material: {name: 'Patch'}}, privateKey: {material: {colorMap: '@map:99'}}}
  const text = JSON.stringify({items: [{...layer, regions}], version: one})
  const chunk = {data: globalThis.btoa(text), final: true, offset: none}
  const request = {chunk, format: 'garment.json', version}
  const command = 'humanoit_import_garment'
  await assert.rejects(run(editor, command, {...request, replace: id}, options), {
    message:
      'Check geometry.parts[0].region. Match its key in regions or remove the unused finish, then retry.'
  })
  assert.equal(editor.edit.mock.callCount(), none)
  assert.equal(versionOf(editor), version)
  assert.deepEqual(state, before)
  await run(editor, command, request, options)
  assert.equal(editor.edit.mock.callCount(), one)
})

await test('a refused garment gets the known reason, never text from the file', async () => {
  const hooks = registerHooks({load: privateTableStub})
  const [{run}, {versionOf}] = await Promise.all([
    import('../../src/automation/garment-import.js'),
    import('../../src/automation/outfit.js')
  ]).finally(() => {
    hooks.deregister()
  })
  const editor = {edit: mock.fn(), origin: {}, s: {engine: 'epic', look: {}}}
  const before = globalThis.structuredClone(editor.s)
  /** @type {unknown} */
  const version = versionOf(editor)
  const {signal} = new globalThis.AbortController()
  const options = {guard: mock.fn(), signal}
  /** @type {(text: string) => Promise<void>} */
  const send = async text => {
    const chunk = {data: globalThis.btoa(text), final: true, offset: none}
    await run(editor, 'humanoit_import_garment', {chunk, format: 'garment.json', version}, options)
  }
  /** @type {(part: object) => string} */
  const packet = part =>
    JSON.stringify({
      items: [{geometry: {parts: [part], version: one}, id: 'piece', type: 'projectGarment'}],
      version: one
    })
  const triangle = {indices: [0, 1, 2], positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], region: 'piece'}
  const spare = {positions: [...triangle.positions, 1, 1, 0], uv: [0, 0, 1, 0, 0, 1, 1, 1]}
  const general = 'Invalid or unsupported .garment.json file. Check the data and upload again from offset 0.'
  /** @type {readonly (readonly [string, string])[]} */
  const refusals = [
    [packet({...triangle, ...spare}), 'Remove unused vertices from the project mesh.'],
    [packet({...triangle, region: 'secret name'}), 'Give each mesh part a valid region name.'],
    [packet({...triangle, uv: [0]}), 'Wrong number of project mesh coordinates.'],
    [packet({...triangle, indices: [0, 1, 1, 0, 2, 2]}), 'Remove degenerate project mesh triangles.'],
    ['secret text', general]
  ]
  await Promise.all(
    refusals.map(async ([text, message]) => {
      await assert.rejects(send(text), {message})
    })
  )
  assert.deepEqual(editor.s, before)
  assert.equal(editor.edit.mock.callCount(), none)
})

await test('check both replacement dimensions before decoding or changing the outfit version', async () => {
  const hooks = registerHooks({load: privateTableStub})
  const [{run}, {versionOf}, {normalizeWardrobe, packWardrobe}] = await Promise.all([
    import('../../src/automation/garment-import.js'),
    import('../../src/automation/outfit.js'),
    import('../../src/clothing/wardrobe.js')
  ]).finally(() => {
    hooks.deregister()
  })
  const id = 'left'
  const part = {indices: [0, 1, 2], positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], region: 'piece'}
  const layer = {geometry: {parts: [part], version: one}, id, type: 'projectGarment'}
  const wardrobe = normalizeWardrobe({items: [layer], selected: id, version: one})
  const state = {engine: 'epic', look: {}, wardrobe}
  const before = globalThis.structuredClone(state)
  /** @typedef {Readonly<{items: readonly unknown[], version: number}>} SavedOutfit */
  /** @type {(write: (target: Readonly<{engine: string, wardrobe: SavedOutfit | undefined}>) => void) => void} */
  const edit = write => {
    write(state)
  }
  const editor = {edit: mock.fn(edit), origin: {}, s: state}
  /** @type {unknown} */
  const version = versionOf(editor)
  const {signal} = new globalThis.AbortController()
  const options = {guard: mock.fn(), signal}
  // The decoder stand-in reports 4 x 2 even for a large JPEG. The header check must run first.
  /** @type {(width: string, height: string) => Promise<string>} */
  const replace = async (width, height) => {
    const frame = jpegFrame('c0', height, width)
    const map = `data:image/jpeg;base64,${globalThis.btoa(toBinary(jpegStart + frame))}`
    const regions = {piece: {material: {colorMap: '@map:0'}}}
    const text = JSON.stringify({items: [{...layer, regions}], maps: [map], version: one})
    const chunk = {data: globalThis.btoa(text), final: true, offset: none}
    const request = {chunk, format: 'garment.json', replace: id, version}
    await run(editor, 'humanoit_import_garment', request, options)
    return map
  }
  const maxSide = '0200' // JPEG frame dimensions are big-endian hexadecimal (512 pixels).
  const tooLarge = '0201'
  await withDecoder(
    async (_decodeMap, calls) => {
      await assert.rejects(replace(maxSide, maxSide), /512 px/u)
      assert.deepEqual(calls, {closes: one, decodes: one})
      assert.equal(editor.edit.mock.callCount(), none)
    },
    Number.parseInt(tooLarge, hexRadix)
  )
  await withDecoder(async (_decodeMap, calls) => {
    await assert.rejects(replace(tooLarge, maxSide), /512 px/u)
    await assert.rejects(replace(maxSide, tooLarge), /512 px/u)
    await assert.rejects(replace('1000', maxSide), /512 px/u)
    assert.equal(editor.edit.mock.callCount(), none)
    assert.deepEqual(state, before)
    assert.equal(versionOf(editor), version)
    assert.deepEqual(calls, {closes: none, decodes: none})
    const map = await replace(maxSide, maxSide)
    assert.equal(editor.edit.mock.callCount(), one)
    assert.deepEqual(calls, {closes: one, decodes: one})
    assert.deepEqual(packWardrobe(state.wardrobe)?.maps, [map])
  })
})
