import {mkdir, mkdtemp, readFile, rm, stat, symlink, truncate, writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {inspectGLB} from '../../scripts/inspect-glb.mjs'
import {linearPng} from '../../src/platform/linear-png.js'
import {normalizeWardrobe} from '../../src/clothing/wardrobe.js'
import os from 'node:os'
import {startReplacement} from '../../src/clothing/project-parts.ts'
import {writeGlb} from '../../src/rig/sparse.js'

const checkout = `${import.meta.dirname}/../..`,
  cli = `${checkout}/scripts/fit/rigid-parts.mts`,
  // Two faces of the quad in the shared accessor. Vertex 1 is unused.
  corners = Object.values({c0: 0, c1: 2, c2: 3, c3: 2, c4: 4, c5: 3}),
  factors = {
    baseColorFactor: Object.values({f0: 0.5, f1: 0.25, f2: 0, f3: 1}),
    metallicFactor: 0.25,
    roughnessFactor: 0.75
  },
  label = 'Crown plate',
  layout = {items: 1, xyz: 3},
  /** @type {(text: string) => number[]} */
  list = text => text.split(' ').map(Number),
  mapping = new Float32Array(list('0 0 0.5 0.5 0.25 0 0 0.75 0.25 0.75 0.5 0.5 1 0.5 0.5 1')),
  // Metres: quad a, c, d, e with an unused vertex b, then triangle f, g, h. f repeats a's position.
  metres = new Float32Array(
    list('0 0 0 0.125 0.125 0.125 0.25 0 0 0 0.5 0 0.25 0.5 0 0 0 0 0.5 0 0 0 0.25 0')
  ),
  // Node 0 is plain. Node 1 is mirrored in X and moved.
  /** @type {(moved?: Readonly<Partial<Record<string, number>>>, mapped?: boolean, faces?: readonly number[], texture?: Readonly<{image: Readonly<Iterable<number>>, sampler?: object | undefined, transform?: object | undefined}>) => Uint8Array} */
  model = (moved = {}, mapped = true, faces = corners, texture) => {
    const attributes = {POSITION: 0},
      count = metres.length / layout.xyz,
      positions = metres.map((value, at) => moved[at] ?? value),
      image = new Uint8Array(texture?.image ?? []),
      stream = new Uint8Array([
        ...new Uint8Array(positions.buffer),
        ...new Uint8Array(mapping.buffer),
        ...new Uint8Array(faces),
        ...image
      ]),
      offset = metres.byteLength + mapping.byteLength + faces.length,
      // With a texture: the image, plus a normal and a metallic map that a packet cannot carry.
      skin = texture && {
        extensionsUsed: texture.transform ? ['KHR_texture_transform'] : [],
        images: [{bufferView: 3, mimeType: 'image/png'}],
        materials: [
          {
            normalTexture: {index: 0},
            pbrMetallicRoughness: {
              ...factors,
              baseColorTexture: {index: 0, ...texture.transform},
              metallicRoughnessTexture: {index: 0}
            }
          }
        ],
        samplers: [texture.sampler ?? {}],
        textures: [{sampler: 0, source: 0}]
      }
    if (mapped) {
      Object.assign(attributes, {TEXCOORD_0: 1})
    }
    return writeGlb(
      {
        accessors: [
          {bufferView: 0, componentType: 5126, count, type: 'VEC3'},
          {bufferView: 1, componentType: 5126, count, type: 'VEC2'},
          {bufferView: 2, componentType: 5121, count: faces.length, type: 'SCALAR'}
        ],
        asset: {version: '2.0'},
        bufferViews: [
          {buffer: 0, byteLength: metres.byteLength},
          {buffer: 0, byteLength: mapping.byteLength, byteOffset: metres.byteLength},
          {buffer: 0, byteLength: faces.length, byteOffset: metres.byteLength + mapping.byteLength},
          ...(texture ? [{buffer: 0, byteLength: image.length, byteOffset: offset}] : [])
        ],
        buffers: [{byteLength: stream.byteLength}],
        materials: [{pbrMetallicRoughness: factors}],
        meshes: [{primitives: [{attributes, indices: 2, material: 0}]}],
        nodes: [{mesh: 0}, {mesh: 0, scale: list('-1 1 1'), translation: list('0.5 0.25 0')}],
        scene: 0,
        scenes: [{nodes: Object.values({n0: 0, n1: 1})}],
        ...skin
      },
      stream
    )
  },
  // The sRGB encoding of the linear factors.
  paint = {color: '#bc8900', metalness: 0.25, roughness: 0.75},
  permissions = {owner: 0o600, span: 0o1000},
  /** @type {(input: unknown) => import('../../src/clothing/project-parts.ts').Wardrobe} */
  reopen = input => {
    const wardrobe = normalizeWardrobe(input)
    assert.ok(wardrobe)
    return wardrobe
  },
  /** @type {(args: readonly string[]) => Readonly<{status: number | null, stderr: string, stdout: string}>} */
  run = args => childProcess.spawnSync(globalThis.process.execPath, [cli, ...args], {encoding: 'utf8'}),
  scratch = await mkdtemp(`${os.tmpdir()}/rigid-parts-`),
  // Named after the scratch folder, so it cannot hit a file of the user's.
  strayOutput = `${checkout}/${scratch.slice(scratch.lastIndexOf('rigid-parts-'))}.garment.json`,
  strayMask = strayOutput.replace('.garment.json', '.mask.json'),
  triangles = model(),
  unit = `${scratch}/source.glb`,
  unmapped = model({}, false),
  /** @type {(id: string, moved?: Readonly<Record<string, number>>, mapped?: boolean) => string} */
  whichPart = (id, moved, mapped) => {
    const listing = JSON.stringify(inspectGLB(model(moved, mapped), {id}))
    return String(/p[\da-f]{16}-\d+/u.exec(listing))
  }

try {
  await Promise.all([writeFile(unit, triangles), writeFile(`${scratch}/bare.glb`, unmapped)])

  // Plain, mirrored, fitted and unmapped exports in native units. The source stays unchanged.
  {
    // The quad faces +Z. Mirroring X reverses each face's turn, so swapping its last two corners restores +Z.
    const bare = `${scratch}/bare.glb`,
      flipped = Object.values({c0: 0, c1: 2, c2: 1, c3: 1, c4: 2, c5: 3}),
      ids = new Set(),
      kept = Object.values({c0: 0, c1: 1, c2: 2, c3: 1, c4: 3, c5: 2}),
      mask = `${scratch}/mask.json`,
      // Vertices a, c, d and e of the mirrored node.
      mirrored = list('500 250 0 250 250 0 500 750 0 250 750 0'),
      plain = list('0 0 0 250 0 0 0 500 0 250 500 0'),
      reads = [],
      shapes = [
        {indices: kept, joint: 'head', node: '0', positions: plain, source: unit, type: 'projectProp'},
        {indices: flipped, joint: 'head', node: '1', positions: mirrored, source: unit, type: 'projectProp'},
        {indices: kept, joint: 'garment', node: '0', positions: plain, source: unit, type: 'projectGarment'},
        {indices: kept, joint: 'head', node: '0', positions: plain, source: bare, type: 'projectProp'},
        // The mask lists face 1 (c, e, d). Mirroring reverses each side's one triangle.
        {
          extra: [mask, 'selected'],
          indices: list('0 2 1'),
          joint: 'head',
          node: '1',
          positions: list('250 250 0 250 750 0 500 750 0'),
          source: unit,
          suffix: '-m6b86b273ff34',
          type: 'projectProp',
          uv: list('250 0 250 750 0 750')
        },
        {
          extra: [mask, 'rest'],
          indices: list('0 2 1'),
          joint: 'garment',
          node: '1',
          positions: list('500 250 0 250 250 0 500 750 0'),
          source: unit,
          suffix: '-r6b86b273ff34',
          type: 'projectGarment',
          uv: list('0 0 250 0 0 750')
        }
      ],
      thousandths = Object.values({au: 0, av: 0, bu: 250, bv: 0, cu: 0, cv: 750, du: 250, dv: 750})
    await writeFile(mask, JSON.stringify({faces: list('1'), id: whichPart('node:1/primitive:0')}))
    for (const [at, shape] of shapes.entries()) {
      const {extra = [], joint, node, source, suffix} = shape,
        id = `node:${node}/primitive:0`,
        output = `${scratch}/${String(at)}.garment.json`,
        partId = whichPart(id, {}, source !== bare),
        {status, stderr, stdout} = run([source, id, partId, joint, label, output, ...extra])
      assert.deepEqual([status, stderr], [0, ''])
      if (typeof suffix === 'string') {
        assert.deepEqual(JSON.parse(stdout), {id: `${partId}${suffix}`, sharedVertices: 2, triangles: 1})
      } else {
        assert.equal(stdout, '')
      }
      reads.push(Promise.all([Promise.resolve(shape), readFile(output, 'utf8'), stat(output)]))
    }
    for (const [
      {indices, joint, node, positions, source, suffix = '', type, uv = thousandths},
      text,
      {mode}
    ] of await Promise.all(reads)) {
      const region = `${whichPart(`node:${node}/primitive:0`, {}, source !== bare)}${suffix}`,
        shape = {indices, positions, region},
        wardrobe = reopen(JSON.parse(text)),
        written = {parts: [shape], version: 1}
      if (source === unit) {
        Object.assign(shape, {uv})
      }
      if (joint !== 'garment') {
        Object.assign(written, {anchor: joint})
      }
      assert.deepEqual(
        [wardrobe.items.length, Reflect.get(wardrobe.items[0] ?? {}, 'geometry')],
        [layout.items, written]
      )
      assert.partialDeepStrictEqual(wardrobe.items[0], {
        name: label,
        regions: {[region]: {material: paint}, whole: {material: paint}},
        type
      })
      ids.add(String(Reflect.get(wardrobe.items[0] ?? {}, 'id')))
      // Windows has no owner-only mode bits.
      assert.ok(globalThis.process.platform === 'win32' || mode % permissions.span === permissions.owner)
    }
    // Room rendering needs unique item ids, even for exports of one part.
    assert.equal(ids.size, shapes.length)
    assert.deepEqual([...(await readFile(unit))], [...triangles], 'source unchanged')
  }

  // The exported packet replaces only the selected worn layer.
  {
    const packet = await readFile(`${scratch}/0.garment.json`, 'utf8'),
      /** @type {(text: string) => {items: [{geometry: object, regions: object}]}} */
      parsePacket = JSON.parse,
      {
        items: [exported]
      } = parsePacket(packet),
      rigid = {scale: 135, turn: 18},
      shelf = {
        geometry: {
          anchor: 'head',
          parts: [{indices: list('0 1 2'), positions: list('0 0 0 9 0 0 0 9 0'), region: 'panel'}],
          version: 1
        },
        id: 'neighbor',
        name: 'Brooch',
        type: 'projectProp'
      },
      slot = {geometry: shelf.geometry, id: 'kept', name: 'Worn crown', type: 'projectProp'},
      worn = reopen({
        items: [shelf, Object.assign(globalThis.structuredClone(slot), {regions: {whole: {fit: rigid}}})],
        selected: 'kept',
        version: 1
      }),
      yielded = await startReplacement(worn)(new globalThis.File([packet], 'crown.garment.json'))
    assert.equal(yielded.items[0], worn.items[0])
    // The slot keeps its identity and fit, and takes the packet's geometry and finish.
    Object.assign(slot, {
      geometry: exported.geometry,
      regions: Object.assign(globalThis.structuredClone(exported.regions), {
        whole: {fit: rigid, material: paint}
      })
    })
    assert.deepEqual(yielded, reopen({items: [shelf, slot], selected: 'kept', version: 1}))
  }

  // Every refusal exits nonzero, names its reason and writes nothing.
  {
    const broken = `${scratch}/broken.glb`,
      // Vertex c beyond 2 m, and vertex d moved onto a, which flattens one face.
      huge = `${scratch}/huge.glb`,
      id = 'node:0/primitive:0',
      inRepository = `${scratch}/repository/refused.garment.json`,
      // One byte over the reader limit, and one character over the label limit.
      limits = {bytes: 134_217_729, emoji: 41, label: 81},
      link = `${scratch}/linked.glb`,
      linkable = globalThis.process.platform !== 'win32',
      moved = {far: {6: 2.5}, flat: {10: 0}},
      output = `${scratch}/refused.garment.json`,
      pending = [],
      // Positions in the command line.
      places = {joint: 3, label: 4, output: 5, partId: 2, source: 0},
      planned = [unit, id, whichPart(id), 'head', label, output],
      refusals = [
        {reason: /supported object joint/u, words: planned.with(places.joint, 'tail')},
        {reason: /clothing as projectGarment/u, words: planned.with(places.label, 'Jacket')},
        {reason: /Give a label/u, words: planned.with(places.label, '  ')},
        {reason: /up to 80 characters/u, words: planned.with(places.label, 'x'.repeat(limits.label))},
        // 41 emoji are 41 code points but 82 UTF-16 units.
        {reason: /up to 80 characters/u, words: planned.with(places.label, '😀'.repeat(limits.emoji))},
        {reason: /outside source/u, words: planned.with(places.source, cli)},
        // Windows needs privileges to link, so it repeats the direct path.
        {
          reason: /outside source/u,
          words: planned.with(places.source, String([cli, link][Number(linkable)]))
        },
        {reason: /stale selection/u, words: planned.with(places.partId, 'p0000000000000000-0')},
        {reason: /Expected a valid GLB 2\.0 file\./u, words: planned.with(places.source, broken)},
        {reason: /The file was not read/u, words: planned.with(places.source, huge)},
        {
          reason: /Invalid project mesh coordinates/u,
          words: [`${scratch}/far.glb`, id, whichPart(id, moved.far), 'head', label, output]
        },
        {
          reason: /Remove degenerate project mesh triangles/u,
          words: [`${scratch}/flat.glb`, id, whichPart(id, moved.flat), 'head', label, output]
        },
        {reason: /outside source/u, words: planned.with(places.output, strayOutput)},
        {reason: /outside source repositories/u, words: planned.with(places.output, inRepository)},
        {reason: /Name the output/u, words: planned.with(places.output, `${scratch}/refused.json`)},
        {reason: /EEXIST/u, words: planned.with(places.output, `${scratch}/taken.garment.json`)},
        {reason: /Use: source\.glb/u, words: [unit]},
        {reason: /selected or rest/u, words: [...planned, `${scratch}/mask.json`]},
        // The mask belongs to the mirrored node.
        {reason: /Wrong or stale mask/u, words: [...planned, `${scratch}/mask.json`, 'rest']},
        {reason: /mask up to 2 MB/u, words: [...planned, huge, 'rest']},
        {reason: /outside source/u, words: [...planned, String([cli, link][Number(linkable)]), 'rest']}
      ]
    await mkdir(`${scratch}/repository/.git`, {recursive: true})
    await Promise.all([
      writeFile(broken, 'not a GLB'),
      writeFile(huge, ''),
      writeFile(`${scratch}/far.glb`, model(moved.far)),
      writeFile(`${scratch}/flat.glb`, model(moved.flat)),
      writeFile(`${scratch}/taken.garment.json`, 'mine')
    ])
    if (linkable) {
      await symlink(cli, link)
    }
    // A sparse file, so the oversized source costs no disk space.
    await truncate(huge, limits.bytes)
    for (const {reason, words} of refusals) {
      const {status, stderr} = run(words)
      assert.notEqual(status, 0, String(reason))
      assert.match(stderr, reason)
    }
    for (const file of [output, strayOutput, inRepository, `${scratch}/refused.json`]) {
      pending.push(assert.rejects(readFile(file), {code: 'ENOENT'}))
    }
    await Promise.all(pending)
    assert.equal(await readFile(`${scratch}/taken.garment.json`, 'utf8'), 'mine')
    assert.deepEqual([...(await readFile(unit))], [...triangles], 'source unchanged')
  }
  // A textured part keeps the texel under every face, plain, mirrored, transformed and clamped.
  {
    // Twenty-five distinct grays on a 5 by 5 image, so no face centre falls on a texel edge.
    const image = linearPng(
        Uint8Array.from({length: 25}, (_value, texel) => texel),
        5,
        5
      ),
      finish = {
        ...paint,
        colorMap: `data:image/png;base64,${globalThis.Buffer.from(image).toString('base64')}`,
        mapScale: 1,
        metalness: 0
      },
      moved = {extensions: {KHR_texture_transform: {offset: list('0.25 0.25'), scale: list('0.5 0.5')}}},
      repeated = {extensions: {KHR_texture_transform: {offset: list('1.25 -0.75'), scale: list('0.5 0.5')}}},
      note = 'Omitted maps: metallicRoughnessTexture, normalTexture. Metalness was set to 0.\n',
      /** @type {(text: string) => {geometry: {parts: [{indices: number[], uv: number[]}]}}} */
      parseItem = JSON.parse,
      /** @type {(part: Readonly<{indices: readonly number[], uv: readonly number[]}>) => number[]} */
      sample = ({indices, uv}) =>
        [0, 3].map(first => {
          const [across = 0, up = 0] = [0, 1].map(
            lane =>
              indices
                .slice(first, first + 3)
                .reduce((sum, vertex) => sum + Number(uv[vertex * 2 + lane]), 0) / 3000
          )
          // The native texture repeats and is flipped, so image rows run from V = 1 down.
          return Math.floor((1 - up + Math.floor(up)) * 5) * 5 + Math.floor((across - Math.floor(across)) * 5)
        }),
      // Gray under the centre of each face, read from the source with V running down.
      /** @type {readonly Readonly<{node: string, sampler?: Readonly<object>, texels: readonly number[], transform?: Readonly<object>}>[]} */
      cases = [
        {node: '0', texels: list('5 10')},
        {node: '1', texels: list('5 10')},
        {node: '0', texels: list('6 11'), transform: moved},
        // Repeating outside 0 to 1 reaches the same texels.
        {node: '0', texels: list('6 11'), transform: repeated},
        // Clamping needs every coordinate half a texel inside, which the transform provides.
        {node: '0', sampler: {wrapS: 33_071, wrapT: 33_648}, texels: list('6 11'), transform: moved}
      ],
      /** @type {(row: (typeof cases)[number], at: number) => Promise<void>} */
      check = async ({node, sampler, texels, transform}, at) => {
        const bytes = model({}, true, corners, {image, sampler, transform}),
          id = `node:${node}/primitive:0`,
          output = `${scratch}/textured-${String(at)}.garment.json`,
          partId = String(/p[\da-f]{16}-\d+/u.exec(JSON.stringify(inspectGLB(bytes, {id})))),
          source = `${scratch}/textured-${String(at)}.glb`
        await writeFile(source, bytes)
        const {status, stderr, stdout} = run([source, id, partId, 'head', label, output])
        assert.deepEqual([status, stderr, stdout], [0, note, ''])
        const [text, kept] = await Promise.all([readFile(output, 'utf8'), readFile(source)]),
          item = reopen(JSON.parse(text)).items[0],
          {geometry} = parseItem(JSON.stringify(item))
        assert.partialDeepStrictEqual(item, {
          regions: {[partId]: {material: finish}, whole: {material: finish}}
        })
        assert.deepEqual(sample(geometry.parts[0]), texels, partId)
        assert.deepEqual([...kept], [...bytes], 'source unchanged')
      }
    await Promise.all(
      cases.map(async (row, at) => {
        await check(row, at)
      })
    )
  }

  // Islands list deterministically and export like the mask of their faces. Refusals write nothing.
  {
    const apart = list('0 2 3 5 6 7 2 4 3'),
      bytes = model({}, true, apart),
      island = `${scratch}/islands.glb`,
      joined = `${scratch}/joined.glb`,
      output = `${scratch}/island-refused.garment.json`,
      /** @type {(source: string, node: string) => string} */
      partOf = (source, node) => {
        const faces = source === island ? apart : [...apart, ...list('4 6 7')]
        return String(
          /p[\da-f]{16}-\d+/u.exec(
            JSON.stringify(inspectGLB(model({}, true, faces), {id: `node:${node}/primitive:0`}))
          )
        )
      },
      pending = [],
      /** @type {(text: string) => Readonly<{id: string}>} */
      parseRow = JSON.parse,
      /** @type {(file: string) => Promise<unknown>} */
      pieceOf = async file => {
        const text = await readFile(file, 'utf8'),
          {items} = reopen(JSON.parse(text))
        /** @type {unknown} */
        const geometry = Reflect.get(items[0] ?? {}, 'geometry')
        return geometry
      },
      // SHA-256 prefixes of the face lists "0,2" and "1".
      tags = {plate: '-ma7841ea775e1', tip: '-m6b86b273ff34'},
      shapes = {
        0: [
          {
            bounds: [list('0 0 0'), list('0.25 0.5 0')],
            indices: list('0 1 2 1 3 2'),
            positions: list('0 0 0 250 0 0 0 500 0 250 500 0'),
            tag: tags.plate,
            triangles: 2,
            uv: list('0 0 250 0 0 750 250 750')
          },
          {
            bounds: [list('0 0 0'), list('0.5 0.25 0')],
            indices: list('0 1 2'),
            positions: list('0 0 0 500 0 0 0 250 0'),
            tag: tags.tip,
            triangles: 1,
            uv: list('500 500 1000 500 500 1000')
          }
        ],
        // Mirrored in X, so each face turns over.
        1: [
          {
            bounds: [list('0.25 0.25 0'), list('0.5 0.75 0')],
            indices: list('0 2 1 1 2 3'),
            positions: list('500 250 0 250 250 0 500 750 0 250 750 0'),
            tag: tags.plate,
            triangles: 2,
            uv: list('0 0 250 0 0 750 250 750')
          },
          {
            bounds: [list('0 0.25 0'), list('0.5 0.5 0')],
            indices: list('0 2 1'),
            positions: list('500 250 0 0 250 0 500 500 0'),
            tag: tags.tip,
            triangles: 1,
            uv: list('500 500 1000 500 500 1000')
          }
        ]
      }
    await Promise.all([
      writeFile(island, bytes),
      writeFile(joined, model({}, true, [...apart, ...list('4 6 7')])),
      writeFile(`${scratch}/empty.json`, ''),
      writeFile(`${scratch}/island-mask.json`, JSON.stringify({faces: list('0 2'), id: partOf(island, '0')}))
    ])
    for (const [node, rows] of Object.entries(shapes)) {
      const id = `node:${node}/primitive:0`,
        owner = partOf(island, node),
        listed = run([island, id, owner])
      assert.deepEqual([listed.status, listed.stderr], [0, ''])
      assert.equal(run([island, id, owner]).stdout, listed.stdout)
      const printed = listed.stdout.trim().split('\n')
      assert.equal(printed.length, rows.length)
      for (const [at, {bounds, indices, positions, tag, triangles: count, uv}] of rows.entries()) {
        assert.deepEqual(parseRow(String(printed[at])), {
          id: `${owner}${tag}`,
          triangles: count,
          worldBounds: bounds
        })
        const region = `${owner}${tag}`,
          file = `${scratch}/island-${node}-${String(at)}.garment.json`,
          {status, stdout} = run([island, id, region, 'head', label, file])
        assert.equal(status, 0)
        assert.deepEqual(JSON.parse(stdout), {id: region, sharedVertices: 0, triangles: count})
        pending.push(
          Promise.all([
            pieceOf(file),
            Promise.resolve({anchor: 'head', parts: [{indices, positions, region, uv}], version: 1})
          ])
        )
      }
    }
    // The same faces from a hand-written mask give the same piece.
    const id = 'node:0/primitive:0',
      masked = `${scratch}/island-masked.garment.json`,
      owner = partOf(island, '0'),
      region = `${owner}${tags.plate}`
    assert.equal(
      run([island, id, owner, 'head', label, masked, `${scratch}/island-mask.json`, 'selected']).status,
      0
    )
    pending.push(Promise.all([pieceOf(masked), pieceOf(`${scratch}/island-0-0.garment.json`)]))
    for (const [actual, expected] of await Promise.all(pending)) {
      assert.deepEqual(actual, expected)
    }
    // The reported bounds are the proposed faces', not the whole part's.
    const tip = run([
      island,
      id,
      owner,
      'propose',
      '{"box":[[0.1,0,0],[0.5,0.1,0]]}',
      `${scratch}/tip.mask.json`
    ])
    assert.deepEqual(Reflect.get(parseRow(tip.stdout), 'worldBounds'), [list('0 0 0'), list('0.5 0.25 0')])
    // A bridging face makes one island, which keeps the part's own ID.
    const bridged = run([joined, id, partOf(joined, '0')])
    assert.equal(parseRow(bridged.stdout).id, partOf(joined, '0'))
    const words = [island, id, region, 'head', label, output]
    for (const {args, reason} of [
      {args: words.with(2, `${owner}-m000000000000`), reason: /Unknown island/u},
      {args: words.with(2, `${region}-m000000000000`), reason: /Unknown island/u},
      {args: words.with(0, joined), reason: /stale selection/u},
      {args: words.with(1, 'node:1/primitive:0'), reason: /stale selection/u},
      {args: [...words, `${scratch}/island-mask.json`, 'selected'], reason: /not both/u},
      {args: [island, id, owner, 'head'], reason: /Use: source\.glb/u},
      {args: [island, id, region], reason: /Use: source\.glb/u},
      {args: [...words.with(2, owner), `${scratch}/empty.json`, 'selected'], reason: /JSON/u}
    ]) {
      const {status, stderr} = run(args)
      assert.notEqual(status, 0, String(reason))
      assert.match(stderr, reason)
    }
    await assert.rejects(readFile(output), {code: 'ENOENT'})
    assert.deepEqual([...(await readFile(island))], [...bytes], 'source unchanged')
  }
  // A proposal writes only a mask, which the export then accepts unchanged.
  {
    const id = 'node:1/primitive:0',
      owner = whichPart(id),
      mask = `${scratch}/proposed.mask.json`,
      // World metres of the mirrored node. Face 1 lies above the quad's diagonal.
      rule = '{"box":[[0,0.5,0],[1,1,0]]}',
      words = [unit, id, owner, 'propose', rule, mask],
      {status, stderr, stdout} = run(words)
    assert.deepEqual([status, stderr], [0, ''])
    assert.deepEqual(JSON.parse(stdout), {
      boundaryMetres: Math.hypot(0.25, 0.5),
      id: `${owner}-m6b86b273ff34`,
      pieces: 1,
      sharedVertices: 2,
      triangles: 1,
      worldBounds: [list('0.25 0.25 0'), list('0.5 0.75 0')]
    })
    assert.equal(await readFile(mask, 'utf8'), JSON.stringify({faces: list('1'), id: owner}))
    assert.equal(run(words.with(5, `${scratch}/again.mask.json`)).stdout, stdout)
    assert.equal(
      run([unit, id, owner, 'head', label, `${scratch}/proposed.garment.json`, mask, 'rest']).status,
      0
    )
    // Each refusal has its own output, which must not appear.
    const fresh = words.with(5, `${scratch}/refused.mask.json`),
      refusals = [
        {args: fresh.with(2, 'p0000000000000000-0'), reason: /stale selection/u},
        {args: fresh.with(2, `${owner}-m6b86b273ff34`), reason: /not an island/u},
        {args: fresh.with(4, '{"box":[[5,5,5],[6,6,6]]}'), reason: /each side/u},
        {args: fresh.with(4, '{"seed":0,"degrees":1}'), reason: /each side/u},
        {args: fresh.with(4, 'crown'), reason: /JSON/u},
        {args: fresh.with(4, '{"seed":1,"seed":0,"degrees":1}'), reason: /key once/u},
        {args: words.with(5, `${scratch}/refused.json`), reason: /Name the output/u},
        {args: words.with(5, strayMask), reason: /outside source/u},
        {args: [...fresh, mask, 'rest'], reason: /expected never/u}
      ]
    for (const {args, reason} of [{args: words, reason: /EEXIST/u}, ...refusals]) {
      const result = run(args)
      assert.notEqual(result.status, 0, String(reason))
      assert.match(result.stderr, reason)
    }
    await Promise.all(
      [`${scratch}/refused.mask.json`, `${scratch}/refused.json`, strayMask].map(async file => {
        await assert.rejects(readFile(file), {code: 'ENOENT'})
      })
    )
    assert.deepEqual([...(await readFile(unit))], [...triangles], 'source unchanged')
  }
} finally {
  await Promise.all([
    rm(scratch, {force: true, recursive: true}),
    rm(strayOutput, {force: true}),
    rm(strayMask, {force: true})
  ])
}
