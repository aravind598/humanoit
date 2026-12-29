import {mkdir, mkdtemp, readFile, rm, stat, symlink, truncate, writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {inspectGLB} from '../../scripts/inspect-glb.mjs'
import {review} from '../../scripts/fit/part-review.config.ts'
import {linearPng} from '../../src/platform/linear-png.js'
import {normalizeWardrobe} from '../../src/clothing/wardrobe.js'
import os from 'node:os'
import {joinParts} from '../../scripts/fit/part-join.ts'
import {readMesh, startReplacement} from '../../src/clothing/project-parts.ts'
import sharp from 'sharp'
import {writeGlb} from '../../src/rig/sparse.js'
import {z as schema} from 'zod'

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
  mapping = list('0 0 0.5 0.5 0.25 0 0 0.75 0.25 0.75 0.5 0.5 1 0.5 0.5 1'),
  // Metres: quad a, c, d, e with an unused vertex b, then triangle f, g, h. f repeats a's position.
  metres = list('0 0 0 0.125 0.125 0.125 0.25 0 0 0 0.5 0 0.25 0.5 0 0 0 0 0.5 0 0 0 0.25 0'),
  // Node 0 is plain. Node 1 is mirrored in X and moved.
  /** @type {(moved?: Readonly<Partial<Record<string, number>>>, mapped?: boolean, faces?: readonly number[], texture?: Readonly<{image: Readonly<Iterable<number>>, sampler?: object | undefined, transform?: object | undefined, unbound?: boolean}>, shape?: Readonly<{points?: readonly number[], uvs?: readonly number[]}>) => Uint8Array} */
  model = (moved = {}, mapped = true, faces = corners, texture, {points = metres, uvs = mapping} = {}) => {
    const attributes = {POSITION: 0},
      count = points.length / layout.xyz,
      positions = new Float32Array(points.map((value, at) => moved[at] ?? value)),
      coordinates = new Float32Array(uvs),
      image = new Uint8Array(texture?.image ?? []),
      stream = new Uint8Array([
        ...new Uint8Array(positions.buffer),
        ...new Uint8Array(coordinates.buffer),
        ...new Uint8Array(faces),
        ...image
      ]),
      offset = positions.byteLength + coordinates.byteLength + faces.length,
      // With a texture: the image, plus a normal and a metallic map that a packet cannot carry.
      skin = texture && {
        extensionsUsed: texture.transform ? ['KHR_texture_transform'] : [],
        images: [{bufferView: 3, mimeType: image[0] === 255 ? 'image/jpeg' : 'image/png'}],
        materials: [
          {
            normalTexture: {index: 0},
            pbrMetallicRoughness: {
              ...factors,
              ...(texture.unbound !== true && {baseColorTexture: {index: 0, ...texture.transform}}),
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
          {buffer: 0, byteLength: positions.byteLength},
          {buffer: 0, byteLength: coordinates.byteLength, byteOffset: positions.byteLength},
          {buffer: 0, byteLength: faces.length, byteOffset: positions.byteLength + coordinates.byteLength},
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

  // Two closed components: mismatched masks can silently drop the second tetrahedron.
  {
    const points = list(
        '0 0 0 0.03125 0 0 0 0.03125 0 0 0 0.03125 0.125 0 0 0.15625 0 0 0.125 0.03125 0 0.125 0 0.03125'
      ),
      first = list('0 2 1 0 1 3 1 2 3 2 0 3'),
      faces = [...first, ...first.map(vertex => vertex + 4)],
      whole = `${scratch}/two-components.garment.json`,
      top = 'node:0/primitive:0',
      /** @type {(name: string, bytes: Readonly<Iterable<number>>) => Promise<readonly string[]>} */
      selection = async (name, bytes) => {
        const source = `${scratch}/${name}.glb`,
          data = Uint8Array.from(bytes),
          id = String(/p[\da-f]{16}-\d+/u.exec(JSON.stringify(inspectGLB(data, {id: top}))))
        await writeFile(source, data)
        return [source, top, id, 'head', label]
      },
      words = await selection('two-components', model({}, false, faces, undefined, {points})),
      /** @type {(name: string, mask: string, args?: readonly string[]) => Promise<Readonly<{part: string, rest: string}>>} */
      split = async (name, mask, args = words) => {
        const part = `${scratch}/${name}-part.garment.json`,
          rest = `${scratch}/${name}-rest.garment.json`,
          maskFile = `${scratch}/${name}-mask.json`
        await writeFile(maskFile, JSON.stringify({faces: list(mask), id: args[2]}))
        assert.equal(run([...args, part, maskFile, 'selected']).status, 0)
        assert.equal(run([...args, rest, maskFile, 'rest']).status, 0)
        return {part, rest}
      }
    assert.equal(run([...words, whole]).status, 0)
    const a = await split('two-a', '1 2 3'),
      b = await split('two-b', '1 2 3 4 5 6 7'),
      c = await split('two-c', '1 2'),
      otherWords = await selection('other-components', model({}, true, faces, undefined, {points})),
      other = await split('two-other', '1 2 3', otherWords),
      originals = [whole, a.rest, a.part, b.rest, b.part, c.rest, c.part, other.part],
      snapshot = async () => {
        const contents = await Promise.all(
          originals.map(async file => {
            const content = await readFile(file, 'utf8')
            return content
          })
        )
        return contents
      },
      before = await snapshot()
    assert.notEqual(otherWords[2], words[2])
    /** @type {readonly Readonly<{name: string, rest: string, part: string, reason: string}>[]} */
    const mismatches = [
      {name: 'ba', rest: b.rest, part: a.part, reason: 'different masks'},
      {name: 'ab', rest: a.rest, part: b.part, reason: 'different masks'},
      {name: 'ca', rest: c.rest, part: a.part, reason: 'different masks'},
      {name: 'ac', rest: a.rest, part: c.part, reason: 'different masks'},
      {name: 'same-side', rest: a.rest, part: b.rest, reason: 'different masks'},
      {name: 'wrong-source', rest: a.rest, part: other.part, reason: 'different sources'}
    ]
    await Promise.all(
      mismatches.map(async ({name, rest, part, reason}) => {
        const output = `${scratch}/mismatched-${name}.garment.json`,
          result = run([rest, 'join', part, 'head', label, output, whole])
        assert.notEqual(result.status, 0, result.stdout)
        assert.ok(result.stderr.includes(reason), result.stderr)
        await assert.rejects(stat(output), {code: 'ENOENT'})
      })
    )
    /** @type {(text: string) => Readonly<{items: readonly [Readonly<{geometry: Readonly<{parts: readonly Readonly<{indices: readonly number[], positions: readonly number[]}>[]}>}>]}>} */
    const parsePacket = JSON.parse
    /** @type {(text: string) => string[]} */
    const trianglesOf = text =>
        parsePacket(text)
          .items[0].geometry.parts.flatMap(({indices, positions}) =>
            Array.from({length: indices.length / layout.xyz}, (_value, face) =>
              indices
                .slice(face * layout.xyz, (face + 1) * layout.xyz)
                .map(vertex => positions.slice(vertex * layout.xyz, (vertex + 1) * layout.xyz).join(' '))
                .toSorted()
                .join('|')
            )
          )
          .toSorted(),
      original = await readFile(whole, 'utf8'),
      expected = trianglesOf(original)
    assert.equal(expected.length, 8)
    /** @type {(name: string, pair: Readonly<{part: string, rest: string}>) => Promise<void>} */
    const verifyMatching = async (name, pair) => {
      const output = `${scratch}/matching-${name}.garment.json`,
        result = run([pair.rest, 'join', pair.part, 'head', label, output, whole])
      assert.deepEqual(
        [result.status, result.stderr],
        [0, 'Add --smooth-seam to shade across the cut as the whole surface did.\n']
      )
      assert.deepEqual(JSON.parse(result.stdout), {openEdges: 0, splitIdentity: 'matching'})
      // The option adds its count to the report and writes one part, which replaces a worn layer.
      const merged = `${scratch}/smoothed-${name}.garment.json`,
        smoothed = run([pair.rest, 'join', pair.part, 'head', label, merged, whole, '--smooth-seam'])
      assert.deepEqual([smoothed.status, smoothed.stderr], [0, ''])
      assert.equal(Number(Reflect.get(JSON.parse(smoothed.stdout), 'sharedVertices')) > 0, true)
      const text = await readFile(merged, 'utf8'),
        [layer] = parsePacket(text).items,
        worked = reopen({items: [{...layer, id: 'worn'}], selected: 'worn', version: 1}),
        replaced = await startReplacement(worked)(new globalThis.File([text], 'joined.garment.json'))
      assert.equal(layer.geometry.parts.length, 1)
      assert.deepEqual(Reflect.get(replaced.items[0] ?? {}, 'geometry'), layer.geometry)
      const joined = await readFile(output, 'utf8')
      assert.deepEqual(trianglesOf(joined), expected)
      // Check both components through selected replacement and an original-packet restore.
      const packet = parsePacket(original).items[0],
        slot = Object.assign(globalThis.structuredClone(packet), {id: 'worn', name: 'Worn'}),
        neighbor = Object.assign(globalThis.structuredClone(packet), {id: 'neighbor', name: 'Neighbor'}),
        worn = reopen({items: [neighbor, slot], selected: 'worn', version: 1}),
        changed = await startReplacement(worn)(new globalThis.File([joined], 'joined.garment.json')),
        restored = await startReplacement(changed)(new globalThis.File([original], 'original.garment.json'))
      assert.equal(changed.selected, worn.selected)
      assert.equal(restored.selected, worn.selected)
      assert.equal(changed.items[0], worn.items[0])
      assert.equal(restored.items[0], worn.items[0])
      assert.deepEqual(trianglesOf(JSON.stringify({items: [changed.items[1]]})), expected)
      assert.deepEqual(restored.items, worn.items)
    }
    await Promise.all([verifyMatching('a', a), verifyMatching('b', b)])
    // A re-exported external side has new provenance, not a contradictory split tag.
    const rebuiltWords = await selection(
        'rebuilt-component',
        model({}, false, first.slice(layout.xyz), undefined, {points: points.with(11, 0.0625)})
      ),
      rebuilt = `${scratch}/rebuilt-component.garment.json`,
      output = `${scratch}/rejoined-component.garment.json`
    assert.equal(run([...rebuiltWords, rebuilt]).status, 0)
    const result = run([a.rest, 'join', rebuilt, 'head', label, output, whole])
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), {openEdges: 0, splitIdentity: 'unchecked'})
    assert.deepEqual(
      trianglesOf(await readFile(output, 'utf8')),
      [
        ...trianglesOf(await readFile(a.rest, 'utf8')),
        ...trianglesOf(await readFile(rebuilt, 'utf8'))
      ].toSorted()
    )
    assert.deepEqual(await snapshot(), before)
  }

  // A pair of opposite triangles is not a closed replacement, even if every edge is paired.
  {
    const points = list('0 0 0 30 0 0 0 30 0'),
      whole = `${scratch}/duplicate-whole.garment.json`,
      tetrahedron = [...points, ...list('0 0 30')],
      /** @type {(region: string, positions: readonly number[], indices: readonly number[], uv?: readonly number[]) => string} */
      packet = (region, positions, indices, uv) =>
        JSON.stringify({
          items: [
            {
              geometry: {
                anchor: 'head',
                parts: [{indices, positions, region, ...(uv === undefined ? {} : {uv})}],
                version: 1
              },
              id: 'piece',
              name: 'Piece',
              type: 'projectProp',
              visible: true
            }
          ],
          selected: 'piece',
          version: 1
        }),
      bottom = packet('bottom', points, list('0 2 1')),
      sideFaces = list('0 1 3 0 3 2 1 2 3'),
      sides = packet('sides', tetrahedron, sideFaces),
      thin = [...points, ...list('0 -0.005 0')],
      original = packet('original', tetrahedron, list('0 2 1 0 1 3 0 3 2 1 2 3')),
      /** @type {readonly Readonly<{name: string, part: string, reason: string | null, remainder?: string, whole?: string}>[]} */
      cases = [
        {
          name: 'opposite',
          part: packet('opposite', points, list('0 1 2')),
          reason: 'duplicates a remainder triangle'
        },
        {
          name: 'opposite-whole',
          part: packet('opposite', points, list('0 1 2')),
          reason: 'duplicates a remainder triangle',
          whole
        },
        {
          name: 'offset',
          part: packet('offset', list('0 0 0.009 30 0 0.009 0 30 0.009'), list('0 1 2')),
          reason: 'duplicates a remainder triangle',
          whole
        },
        {
          name: 'reordered',
          part: packet('reordered', list('0 30 0 0 0 0 30 0 0'), list('2 0 1'), list('0 0 0.2 0.9 0.6 0.7')),
          reason: 'duplicates a remainder triangle'
        },
        {name: 'same-winding', part: packet('same', points, list('0 2 1')), reason: 'same way'},
        // The flap survives in the packet even when the 0.01 mm seam check collapses it.
        {
          name: 'third-use',
          part: sides,
          reason: 'not manifold',
          remainder: packet('base', thin, list('0 2 1 0 1 3'))
        },
        {
          name: 'outside-tolerance',
          part: sides,
          reason: 'boundaries do not match',
          remainder: packet('base', [...points, ...list('0 -0.011 0')], list('0 2 1 0 1 3'))
        },
        // Move the cap to the flap tip so only the two bottom faces traverse 1→0.
        {
          name: 'reversed-flap',
          part: packet('sides', tetrahedron.with(1, -0.005), sideFaces),
          reason: 'same way',
          remainder: packet('base', thin, list('0 2 1 1 0 3'))
        },
        {
          name: 'valid-sides',
          part: sides,
          reason: null,
          whole
        }
      ]
    await writeFile(whole, original)
    await Promise.all(
      cases.map(async ({name, part, reason, remainder = bottom, whole: surface}) => {
        const source = `${scratch}/duplicate-${name}.garment.json`,
          rim = `${scratch}/duplicate-${name}-rim.garment.json`,
          output = `${scratch}/duplicate-${name}-joined.garment.json`
        await Promise.all([writeFile(rim, remainder), writeFile(source, part)])
        const result = run([
          rim,
          'join',
          source,
          'head',
          label,
          output,
          ...(surface === undefined ? [] : [surface])
        ])
        if (reason === null) {
          assert.equal(result.status, 0, result.stderr)
          assert.deepEqual(JSON.parse(result.stdout), {openEdges: 0, splitIdentity: 'unchecked'})
          const wardrobe = reopen(JSON.parse(await readFile(output, 'utf8')))
          // Verify both uses of the saved edge by position: 1→0 below and 0→1 in the sides.
          assert.deepEqual(wardrobe.items[0]?.geometry, {
            anchor: 'head',
            parts: [
              {indices: list('0 2 1'), positions: points, region: 'bottom'},
              {indices: sideFaces, positions: tetrahedron, region: 'sides'}
            ],
            version: 1
          })
        } else {
          assert.notEqual(result.status, 0, name)
          assert.ok(result.stderr.includes(reason), result.stderr)
          await assert.rejects(readFile(output), {code: 'ENOENT'})
        }
        assert.equal(await readFile(source, 'utf8'), part)
        assert.equal(await readFile(rim, 'utf8'), remainder)
      })
    )
    assert.equal(await readFile(whole, 'utf8'), original)

    // The apex is one indexed vertex, even though each incident edge is paired.
    const bases = list('-35 0 0 -5 0 0 -35 30 0 5 0 0 35 0 0 5 30 0'),
      rim = packet('base', bases, list('0 2 1 3 5 4')),
      pinched = list('0 1 6 1 2 6 2 0 6 3 4 6 4 5 6 5 3 6'),
      separate = list('0 1 6 1 2 6 2 0 6 3 4 7 4 5 7 5 3 7'),
      wire = `${scratch}/vertex-link-base.garment.json`,
      /** @type {readonly Readonly<{name: string, positions: readonly number[], indices: readonly number[], refuse: boolean, uv?: readonly number[]}>[]} */
      alternatives = [
        {name: 'pinched', positions: [...bases, ...list('0 10 30')], indices: pinched, refuse: true},
        {
          name: 'separate',
          positions: [...bases, ...list('-1 10 30 1 10 30')],
          indices: separate,
          refuse: false
        },
        // Coincident centres are still different indexed vertices and do not imply a pinch.
        {
          name: 'coincident',
          positions: [...bases, ...list('0 10 30 0 10 30')],
          indices: separate,
          refuse: false
        },
        // One neighbour is duplicated for a UV seam; its position still connects the link.
        {
          name: 'uv',
          positions: [...bases, ...list('-1 10 30 1 10 30 -5 0 0')],
          indices: separate.with(3, 8),
          uv: list('0 0 1 0 0 1 0 0 1 0 0 1 0.5 0.5 0.5 0.5 0.25 0.25'),
          refuse: false
        }
      ]
    await writeFile(wire, rim)
    await Promise.all(
      alternatives.map(async ({name, positions, indices, refuse, uv}) => {
        const part = packet('cap', positions, indices, uv),
          input = `${scratch}/vertex-link-${name}.garment.json`,
          output = `${scratch}/vertex-link-${name}-joined.garment.json`
        await writeFile(input, part)
        const result = run([wire, 'join', input, 'head', label, output])
        if (refuse) {
          assert.notEqual(result.status, 0, name)
          assert.match(result.stderr, /non-manifold vertex.*cap.*6/u)
          await assert.rejects(readFile(output), {code: 'ENOENT'})
        } else {
          assert.deepEqual([result.status, result.stderr], [0, ''], name)
          assert.deepEqual(JSON.parse(result.stdout), {openEdges: 0, splitIdentity: 'unchecked'})
          const wardrobe = reopen(JSON.parse(await readFile(output, 'utf8')))
          assert.deepEqual(wardrobe.items[0]?.geometry, {
            anchor: 'head',
            version: 1,
            parts: [
              {region: 'base', positions: bases, indices: list('0 2 1 3 5 4')},
              {region: 'cap', positions, indices, ...(uv === undefined ? {} : {uv})}
            ]
          })
        }
        assert.equal(await readFile(input, 'utf8'), part)
      })
    )
    assert.equal(await readFile(wire, 'utf8'), rim)

    // Both sides have open fans. Welding can close two rings on just one remainder index.
    const oneApex = [...bases, ...list('0 10 30')],
      twoApexes = [...oneApex, ...list('0 10 30')],
      keptFaces = list('0 2 1 3 5 4 0 1 6 3 4 7'),
      returnedFaces = list('1 2 6 2 0 6 4 5 7 5 3 7'),
      allFaces = [...keptFaces, ...returnedFaces],
      reference = packet('surface', twoApexes, allFaces),
      returned = packet('patch', twoApexes, returnedFaces),
      sharedRim = packet('rim', oneApex, keptFaces.with(keptFaces.length - 1, 6)),
      splitRim = packet('rim', twoApexes, keptFaces),
      beforeWeld = `${scratch}/weld-original.garment.json`,
      patchFile = `${scratch}/weld-patch.garment.json`,
      sharedFile = `${scratch}/weld-shared.garment.json`,
      splitFile = `${scratch}/weld-split.garment.json`,
      refusedFile = `${scratch}/weld-pinched.garment.json`,
      validFile = `${scratch}/weld-valid.garment.json`
    await Promise.all([
      writeFile(beforeWeld, reference),
      writeFile(patchFile, returned),
      writeFile(sharedFile, sharedRim),
      writeFile(splitFile, splitRim)
    ])
    const weld = ['join', patchFile, 'head', label],
      refused = run([sharedFile, ...weld, refusedFile, beforeWeld, '--smooth-seam'])
    assert.equal(refused.status, 1, refused.stdout)
    assert.equal(refused.stdout, '')
    assert.match(refused.stderr, /non-manifold vertex.*surface.*6/u)
    await assert.rejects(readFile(refusedFile), {code: 'ENOENT'})
    const valid = run([splitFile, ...weld, validFile, beforeWeld, '--smooth-seam'])
    assert.deepEqual([valid.status, valid.stderr], [0, ''])
    assert.deepEqual(JSON.parse(valid.stdout), {
      openEdges: 0,
      sharedVertices: 8,
      splitIdentity: 'unchecked'
    })
    const resultLayer = reopen(JSON.parse(await readFile(validFile, 'utf8'))).items[0]
    assert.deepEqual(resultLayer?.geometry, {
      anchor: 'head',
      parts: [{region: 'surface', positions: twoApexes, indices: allFaces}],
      version: 1
    })
    assert.equal(await readFile(beforeWeld, 'utf8'), reference)
    assert.equal(await readFile(patchFile, 'utf8'), returned)
    assert.equal(await readFile(sharedFile, 'utf8'), sharedRim)
    assert.equal(await readFile(splitFile, 'utf8'), splitRim)
  }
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
        // On Windows this would write a hidden stream onto the source.
        {reason: /without a colon/u, words: planned.with(places.output, `${unit}:y.garment.json`)},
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
    for (const file of [
      output,
      strayOutput,
      inRepository,
      `${scratch}/refused.json`,
      `${unit}:y.garment.json`
    ]) {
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

  // A neighboring untextured square may share storage, but not the addressed texture binding.
  {
    const id = 'node:0/primitive:0',
      clamp = 33_071,
      mirrorRepeat = 33_648,
      positions = new Uint8Array(
        new Float32Array(list('0 0 0 0.5 0 0 0.5 0.5 0 0 0.5 0 1 0 0 1.5 0 0 1.5 0.5 0 1 0.5 0')).buffer
      ),
      unit = list('0 0 1 0 1 1 0 1'),
      safe = list('0.25 0.25 0.75 0.25 0.75 0.75 0.25 0.75'),
      image = linearPng(new Uint8Array(8 * 4 * 3).fill(127), 8, 4, 3),
      /** @type {(layout: Readonly<{shared: boolean, edge?: boolean, shifted?: boolean, invalidNeighbor?: boolean}>) => Uint8Array} */
      squares = ({shared, edge = false, shifted = false, invalidNeighbor = false}) => {
        const uv = new Uint8Array(
            new Float32Array([
              ...(edge ? unit : safe),
              ...(invalidNeighbor ? [Number.NaN, ...unit.slice(1)] : unit)
            ]).buffer
          ),
          faces = new Uint8Array(list(shared ? '0 1 2 0 2 3 4 5 6 4 6 7' : '0 1 2 0 2 3 0 1 2 0 2 3')),
          stream = new Uint8Array([...positions, ...uv, ...faces, ...image]),
          count = shared ? 8 : 4,
          transform = shifted ? {extensions: {KHR_texture_transform: {offset: [0, 0.25]}}} : {}
        return writeGlb(
          {
            accessors: [
              {bufferView: 0, componentType: 5126, count, type: 'VEC3'},
              {bufferView: 1, componentType: 5126, count, type: 'VEC2'},
              {bufferView: 2, componentType: 5121, count: 6, type: 'SCALAR'},
              {bufferView: 2, byteOffset: 6, componentType: 5121, count: 6, type: 'SCALAR'},
              ...(shared
                ? []
                : [
                    {
                      bufferView: 0,
                      byteOffset: positions.length / 2,
                      componentType: 5126,
                      count: 4,
                      type: 'VEC3'
                    },
                    {bufferView: 1, byteOffset: uv.length / 2, componentType: 5126, count: 4, type: 'VEC2'}
                  ])
            ],
            asset: {version: '2.0'},
            bufferViews: [
              {buffer: 0, byteLength: positions.length},
              {buffer: 0, byteLength: uv.length, byteOffset: positions.length},
              {buffer: 0, byteLength: faces.length, byteOffset: positions.length + uv.length},
              {buffer: 0, byteLength: image.length, byteOffset: positions.length + uv.length + faces.length}
            ],
            buffers: [{byteLength: stream.length}],
            extensionsUsed: shifted ? ['KHR_texture_transform'] : [],
            images: [{bufferView: 3, mimeType: 'image/png'}],
            materials: [{pbrMetallicRoughness: {baseColorTexture: {index: 0, ...transform}}}],
            meshes: [
              {
                primitives: [
                  {attributes: {POSITION: 0, TEXCOORD_0: 1}, indices: 2, material: 0},
                  {attributes: {POSITION: shared ? 0 : 4, TEXCOORD_0: shared ? 1 : 5}, indices: 3}
                ]
              }
            ],
            nodes: [{mesh: 0}],
            samplers: [{wrapS: clamp, wrapT: shifted ? mirrorRepeat : clamp}],
            scene: 0,
            scenes: [{nodes: [0]}],
            textures: [{sampler: 0, source: 0}]
          },
          stream
        )
      },
      /** @type {(name: string, bytes: Readonly<Iterable<number>>, refusal?: Readonly<RegExp>) => Promise<void>} */
      checkWrap = async (name, bytes, refusal) => {
        const source = `${scratch}/wrap-${name}.glb`,
          output = `${scratch}/wrap-${name}.garment.json`,
          partId = String(/p[\da-f]{16}-\d+/u.exec(JSON.stringify(inspectGLB(bytes, {id})))),
          mask = JSON.stringify({id: partId, faces: [0]}),
          request = new Uint8Array([
            ...bytes,
            ...new globalThis.TextEncoder().encode(JSON.stringify({id, mask}))
          ]),
          words = [source, id, partId, 'head', 'Panel', output]
        assert.match(partId, /^p[\da-f]{16}-\d+$/u)
        await writeFile(source, new Uint8Array(bytes))
        const {status, stderr} = run(words)
        if (refusal === undefined) {
          assert.doesNotThrow(
            () => {
              assert.equal(review(request), JSON.stringify({rest: 1, selected: 1, sharedVertices: 2}))
            },
            `CLI status ${String(status)}: ${stderr}`
          )
          assert.equal(status, 0, stderr)
          const packet = await readFile(output, 'utf8')
          assert.partialDeepStrictEqual(reopen(JSON.parse(packet)).items[0], {
            geometry: {
              parts: [
                {
                  indices: list('0 1 2 0 2 3'),
                  region: partId,
                  uv: list('250 750 750 750 750 250 250 250'),
                  positions: list('0 0 0 500 0 0 500 500 0 0 500 0')
                }
              ]
            }
          })
          assert.equal(run(words).status, 1, 'create-only output')
          assert.equal(await readFile(output, 'utf8'), packet)
        } else {
          assert.equal(status, 1)
          assert.match(stderr, refusal)
          assert.throws(() => review(request), refusal)
          await assert.rejects(readFile(output), {code: 'ENOENT'})
        }
        assert.deepEqual(new Uint8Array(await readFile(source)), bytes, 'source unchanged')
      }
    await checkWrap('separate', squares({shared: false}))
    await checkWrap('shared', squares({shared: true}))
    await checkWrap('real-edge', squares({shared: true, edge: true}), /image edge/u)
    await checkWrap('transformed-edge', squares({shared: true, shifted: true}), /image edge/u)
    await checkWrap(
      'invalid-unused',
      squares({shared: true, invalidNeighbor: true}),
      /Non-finite coordinates/u
    )
  }
  // External untextured returns can explicitly choose the native painting convention.
  {
    const id = 'node:0/primitive:0',
      side = 1 / 32,
      points = [0, 0, 0, side, 0, 0, side, side, 0, 0, side, 0],
      uvs = list('0.25 0.25 0.75 0.25 0.75 0.75 0.25 0.75'),
      faces = list('0 1 2 0 2 3'),
      image = linearPng(
        Uint8Array.from(
          {length: 8 * 4 * 3},
          (_value, at) => (at < 8 * 2 * 3 ? [216, 50, 37] : [17, 74, 187])[at % 3] ?? 0
        ),
        8,
        4,
        3
      ),
      textured = model({}, true, faces, {image}, {points, uvs}),
      returned = model({}, true, faces.slice(0, 3), {image, unbound: true}, {points, uvs}),
      bare = model({}, false, faces.slice(0, 3), undefined, {points, uvs}),
      invalid = model(
        {},
        true,
        faces.slice(0, 3),
        {image, unbound: true},
        {points, uvs: uvs.with(0, Number.NaN)}
      ),
      /** @type {(name: string, bytes: Readonly<Iterable<number>>) => Promise<Readonly<{source: string, partId: string, bytes: Readonly<Iterable<number>>}>>} */
      prepare = async (name, bytes) => {
        const source = `${scratch}/paint-${name}.glb`,
          payload = Uint8Array.from(bytes),
          partId = String(/p[\da-f]{16}-\d+/u.exec(JSON.stringify(inspectGLB(payload, {id}))))
        assert.match(partId, /^p[\da-f]{16}-\d+$/u)
        await writeFile(source, payload)
        return {source, partId, bytes}
      },
      source = await prepare('textured', textured),
      external = await prepare('returned', returned),
      fullReturn = await prepare(
        'full-return',
        model({}, true, faces, {image, unbound: true}, {points, uvs})
      ),
      noUv = await prepare('bare', bare),
      badUv = await prepare('invalid', invalid),
      mask = `${scratch}/paint.mask.json`
    await writeFile(mask, JSON.stringify({id: source.partId, faces: [0]}))
    /** @param {string} name - Output name. @param {Readonly<Awaited<ReturnType<typeof prepare>>>} input - Authored fixture. @param {readonly string[]} options - Explicit conversion options. */
    const convert = async (name, input, options) => {
      const output = `${scratch}/paint-${name}.garment.json`,
        result = run([input.source, id, input.partId, 'head', label, output, ...options])
      assert.equal(result.status, 0, result.stderr)
      const packet = await readFile(output, 'utf8')
      const item = reopen(JSON.parse(packet)).items[0]
      assert.ok(item)
      return {output, item}
    }
    const before = await convert('selected', source, [mask, 'selected']),
      other = await convert('rest', source, [mask, 'rest']),
      whole = await convert('whole', source, []),
      legacy = await convert('legacy', external, []),
      ready = await convert('ready', external, ['--paint-ready']),
      alreadyPainted = await convert('already-painted', source, [mask, 'selected', '--paint-ready'])
    assert.deepEqual(
      {...alreadyPainted.item, id: before.item.id},
      before.item,
      'textured maps never flip twice'
    )
    const piece = schema.object({
        indices: schema.array(schema.number()),
        positions: schema.array(schema.number()),
        region: schema.string(),
        uv: schema.array(schema.number()).optional()
      }),
      geometry = schema.object({parts: schema.array(piece)}),
      original = geometry.parse(before.item.geometry).parts[0],
      raw = geometry.parse(legacy.item.geometry).parts[0],
      upright = geometry.parse(ready.item.geometry).parts[0]
    assert.ok(original && raw && upright)
    assert.deepEqual(raw.uv, list('250 250 750 250 750 750'))
    assert.deepEqual(upright.uv, list('250 750 750 750 750 250'))
    assert.deepEqual(upright.uv, original.uv)
    assert.deepEqual(upright, {...raw, uv: original.uv})
    const joined = `${scratch}/paint-joined.garment.json`,
      result = run([other.output, 'join', ready.output, 'head', label, joined, whole.output])
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), {openEdges: 4, splitIdentity: 'unchecked'})
    const layer = reopen(JSON.parse(await readFile(joined, 'utf8'))).items[0]
    assert.ok(layer?.geometry)
    assert.deepEqual(geometry.parse(layer.geometry).parts, [
      ...geometry.parse(other.item.geometry).parts,
      upright
    ])
    const returnedMask = `${scratch}/paint-returned.mask.json`
    await writeFile(returnedMask, JSON.stringify({id: fullReturn.partId, faces: [0]}))
    const returnedSelected = await convert('return-selected', fullReturn, [
        returnedMask,
        'selected',
        '--paint-ready'
      ]),
      returnedRest = await convert('return-rest', fullReturn, [returnedMask, 'rest', '--paint-ready']),
      returnedWhole = await convert('return-whole', fullReturn, ['--paint-ready']),
      splitJoin = `${scratch}/paint-split-joined.garment.json`,
      mixedJoin = `${scratch}/paint-mixed-joined.garment.json`,
      own = run([
        returnedRest.output,
        'join',
        returnedSelected.output,
        'head',
        label,
        splitJoin,
        returnedWhole.output
      ]),
      mixed = run([other.output, 'join', returnedSelected.output, 'head', label, mixedJoin, whole.output])
    assert.equal(own.status, 0, own.stderr)
    assert.deepEqual(JSON.parse(own.stdout), {openEdges: 4, splitIdentity: 'matching'})
    assert.equal(mixed.status, 1, mixed.stderr)
    assert.match(mixed.stderr, /different sources/u)
    await assert.rejects(readFile(mixedJoin), {code: 'ENOENT'})
    /** @type {(name: string, words: readonly string[], error: Readonly<RegExp>) => Promise<void>} */
    const refuse = async (name, words, error) => {
      const output = `${scratch}/paint-refused-${name}.garment.json`,
        result = run([...words, output, '--paint-ready'])
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, error)
      await assert.rejects(readFile(output), {code: 'ENOENT'})
    }
    await refuse('missing', [noUv.source, id, noUv.partId, 'head', label], /requires UV0/u)
    await refuse('invalid', [badUv.source, id, badUv.partId, 'head', label], /Non-finite coordinates/u)
    await refuse('join', [other.output, 'join', ready.output, 'head', label], /only when exporting/u)
    await refuse(
      'smooth-join',
      [other.output, 'join', ready.output, 'head', label, '--smooth-seam'],
      /only when exporting/u
    )
    // The listing flag and paint-ready export are distinct operations, even when supplied together.
    const listing = [external.source, id, external.partId]
    for (const options of [['--paint-ready'], ['--paint-ready', '--join-edges']]) {
      const refused = run([...listing, ...options])
      assert.equal(refused.status, 1, refused.stderr)
      assert.match(refused.stderr, /only when exporting/u)
    }
    const proposedMask = `${scratch}/paint-refused-propose.mask.json`,
      proposed = run([...listing, 'propose', '{"seed":0,"degrees":1}', proposedMask, '--paint-ready'])
    assert.equal(proposed.status, 1, proposed.stderr)
    assert.match(proposed.stderr, /only when exporting/u)
    await assert.rejects(readFile(proposedMask), {code: 'ENOENT'})
    await refuse('mixed-flags', [...listing, 'head', label, '--join-edges'], /only to list/u)
    await Promise.all(
      [source, external, fullReturn, noUv, badUv].map(async input => {
        assert.deepEqual([...(await readFile(input.source))], [...input.bytes])
      })
    )
  }
  // An oversized texture is refused, or shrunk on request with a report. Its UVs reach the same colors.
  {
    const side = 512,
      // Each packet texel is the mean of four source texels that differ.
      even = Uint8Array.from({length: side * side * 3}, (_value, at) => 2 + ((at * 7919) % 251)),
      twice = Uint8Array.from({length: even.length * 4}, (_value, at) => {
        const column = Math.floor(at / 3) % (side * 2),
          row = Math.floor(at / 3 / (side * 2)),
          texel = Math.floor(row / 2) * side + Math.floor(column / 2)
        return Number(even[texel * 3 + (at % 3)]) + ((row + column) % 2 === 0 ? 2 : -2)
      }),
      // A flat 520 by 8 gray JPEG.
      jpeg = globalThis.Buffer.from(
        '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2MBERISGBUYLxoaL2NCOEJjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY//AABEIAAgCCAMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/AKNABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQB//2Q==',
        'base64'
      ),
      id = 'node:0/primitive:0',
      small = linearPng(even, side, side, 3),
      wide = side + 1,
      narrow = 4,
      white = new Map([
        [0, 255],
        [128, 255],
        [384, 255]
      ]),
      // Reference RGB coverage for output intervals of width 513/512 input texels.
      weighted = new Map([
        [0, 255],
        [127, 64],
        [128, 191],
        [383, 191],
        [384, 64]
      ]),
      /** @type {(width: number, height: number, vertical: boolean, levels: Readonly<ReadonlyMap<number, number>>) => Uint8Array} */
      stripes = (width, height, vertical, levels) =>
        Uint8Array.from({length: width * height * 3}, (_value, at) => {
          const pixel = Math.floor(at / 3)
          return levels.get(vertical ? Math.floor(pixel / width) : pixel % width) ?? 0
        }),
      // The same pixels behind a text chunk that takes the file over the byte limit.
      text = globalThis.Buffer.from(`tEXt${'a'.repeat(1_200_000)}`),
      /** @type {readonly Readonly<{expected: Readonly<Iterable<number>>, image: Readonly<Iterable<number>>, size: string}>[]} */
      cases = [
        {
          expected: small,
          image: [
            ...small.slice(0, -12),
            // The chunk's length (1,200,000) and checksum, both big-endian.
            ...list('0 18 79 128'),
            ...text,
            ...list('159 22 29 206'),
            ...small.slice(-12)
          ],
          size: '512 x 512, was 512 x 512'
        },
        {
          expected: linearPng(even, side, side, 3),
          image: linearPng(twice, side * 2, side * 2, 3),
          size: '512 x 512, was 1024 x 1024'
        },
        {
          expected: linearPng(new Uint8Array(side * 8 * 3).fill(100), side, 8, 3),
          image: jpeg,
          size: '512 x 8, was 520 x 8'
        },
        {
          expected: linearPng(stripes(side, narrow, false, weighted), side, narrow, 3),
          image: linearPng(stripes(wide, narrow, false, white), wide, narrow, 3),
          size: '512 x 4, was 513 x 4'
        },
        {
          expected: linearPng(stripes(narrow, side, true, weighted), narrow, side, 3),
          image: linearPng(stripes(narrow, wide, true, white), narrow, wide, 3),
          size: '4 x 512, was 4 x 513'
        }
      ]
    await Promise.all(
      cases.map(async ({expected, image, size}, at) => {
        const bytes = model({}, true, corners, {image}),
          output = `${scratch}/shrunk-${String(at)}.garment.json`,
          partId = String(/p[\da-f]{16}-\d+/u.exec(JSON.stringify(inspectGLB(bytes, {id})))),
          source = `${scratch}/oversized-${String(at)}.glb`,
          words = [source, id, partId, 'head', label, output]
        await writeFile(source, bytes)
        const refused = run(words)
        assert.equal(refused.status, 1)
        assert.match(refused.stderr, /add --shrink/u)
        await assert.rejects(readFile(output), {code: 'ENOENT'})
        if (at === 0) {
          const paintOnly = run([...words, '--paint-ready'])
          assert.equal(paintOnly.status, 1, paintOnly.stderr)
          assert.match(paintOnly.stderr, /add --shrink/u)
        }
        const {status, stderr} = run([...words, '--shrink', ...(at === 0 ? ['--paint-ready'] : [])])
        assert.equal(status, 0, stderr)
        assert.ok(
          stderr.startsWith(`Texture saved as PNG at ${size.replace(',', ' px,')}.\nOmitted maps:`),
          stderr
        )
        const text = await readFile(output, 'utf8'),
          colorMap = `data:image/png;base64,${globalThis.Buffer.from([...expected]).toString('base64')}`
        assert.partialDeepStrictEqual(reopen(JSON.parse(text)).items[0], {
          geometry: {parts: [{uv: list('0 1000 250 1000 0 250 250 250')}]},
          regions: {whole: {material: {colorMap}}}
        })
        assert.deepEqual([...(await readFile(source))], [...bytes], 'source unchanged')
      })
    )

    // An interlaced PNG, or a second header, would inflate without limit. Both are refused before decoding.
    const big = [...linearPng(twice, side * 2, side * 2, 3)],
      interlaced = big.with(28, 1),
      repeated = big.toSpliced(33, 0, ...big.slice(8, 33)),
      // A valid 1024-row header over valid pixel data for 256, which pngjs alone would accept.
      short = [...big.slice(0, 33), ...linearPng(even, side * 2, side / 2, 3).slice(33)],
      /** @type {readonly Readonly<{image: Readonly<Iterable<number>>, reason: Readonly<RegExp>}>[]} */
      attempts = [
        {image: interlaced, reason: /without interlacing/u},
        {image: repeated, reason: /without interlacing/u},
        {image: short, reason: /damaged or unsupported/u}
      ]
    await Promise.all(
      attempts.map(async ({image, reason}, at) => {
        const bytes = model({}, true, corners, {image}),
          output = `${scratch}/hostile-${String(at)}.garment.json`,
          partId = String(/p[\da-f]{16}-\d+/u.exec(JSON.stringify(inspectGLB(bytes, {id})))),
          source = `${scratch}/hostile-${String(at)}.glb`
        await writeFile(source, bytes)
        const {status, stderr} = run([source, id, partId, 'head', label, output, '--shrink'])
        assert.equal(status, 1)
        assert.match(stderr, reason)
        await assert.rejects(readFile(output), {code: 'ENOENT'})
      })
    )

    // Within the limits the flag changes nothing: the image is copied and nothing is reported.
    const tiny = linearPng(even.slice(0, 48), 4, 4, 3),
      bytes = model({}, true, corners, {image: tiny}),
      output = `${scratch}/copied.garment.json`,
      source = `${scratch}/within.glb`,
      partId = String(/p[\da-f]{16}-\d+/u.exec(JSON.stringify(inspectGLB(bytes, {id}))))
    await writeFile(source, bytes)
    const {status, stderr} = run([source, id, partId, 'head', label, output, '--shrink'])
    assert.equal(status, 0, stderr)
    assert.doesNotMatch(stderr, /Texture saved/u)
    const copied = globalThis.Buffer.from(tiny).toString('base64')
    assert.ok((await readFile(output, 'utf8')).includes(copied))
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
  // Flat shapes over the island limit join along equal edge positions, and the command says so.
  {
    const segments = 251,
      // Two closed double cones in one part, every corner its own vertex.
      points = new Float32Array(
        [0, 0.5].flatMap(x =>
          Array.from({length: segments}, (_value, at) => {
            /** @type {(step: number) => number[]} */
            const rim = step => {
              const angle = ((step % segments) / segments) * 2 * Math.PI
              return [x + Math.cos(angle) / 10, Math.sin(angle) / 10, 0]
            }
            return [[x, 0, 0.1], rim(at), rim(at + 1), [x, 0, -0.1], rim(at + 1), rim(at)].flat()
          }).flat()
        )
      ),
      count = points.length / layout.xyz,
      uvs = Float32Array.from({length: count * 2}, (_value, at) => (at % 5) / 4),
      order = Uint16Array.from({length: count}, (_value, at) => at),
      stream = new Uint8Array([
        ...new Uint8Array(points.buffer),
        ...new Uint8Array(uvs.buffer),
        ...new Uint8Array(order.buffer)
      ]),
      bytes = writeGlb(
        {
          accessors: [
            {bufferView: 0, componentType: 5126, count, type: 'VEC3'},
            {bufferView: 1, componentType: 5126, count, type: 'VEC2'},
            {bufferView: 2, componentType: 5123, count, type: 'SCALAR'}
          ],
          asset: {version: '2.0'},
          bufferViews: [
            {buffer: 0, byteLength: points.byteLength},
            {buffer: 0, byteLength: uvs.byteLength, byteOffset: points.byteLength},
            {buffer: 0, byteLength: order.byteLength, byteOffset: points.byteLength + uvs.byteLength}
          ],
          buffers: [{byteLength: stream.byteLength}],
          materials: [{pbrMetallicRoughness: factors}],
          meshes: [{primitives: [{attributes: {POSITION: 0, TEXCOORD_0: 1}, indices: 2, material: 0}]}],
          nodes: [{mesh: 0}],
          scene: 0,
          scenes: [{nodes: [0]}]
        },
        stream
      ),
      id = 'node:0/primitive:0',
      owner = String(/p[\da-f]{16}-\d+/u.exec(JSON.stringify(inspectGLB(bytes, {id})))),
      source = `${scratch}/flat-shaded.glb`,
      note = 'More than 1,000 islands by vertex index. Faces that share an edge position were joined.\n'
    await writeFile(source, bytes)
    const listed = run([source, id, owner]),
      again = run([source, id, owner])
    assert.deepEqual([listed.status, listed.stderr], [0, note])
    assert.equal(again.stdout, listed.stdout)
    /** @type {(text: string) => Readonly<{id: string, triangles: number}>} */
    const parseRow = JSON.parse,
      rows = listed.stdout
        .trim()
        .split('\n')
        .map(line => parseRow(line))
    assert.deepEqual(
      rows.map(row => row.triangles),
      [segments * 2, segments * 2]
    )
    const region = String(rows[1]?.id),
      file = `${scratch}/flat-shaded.garment.json`,
      {status, stderr} = run([source, id, region, 'head', label, file])
    assert.deepEqual([status, stderr], [0, note])
    const half = count / 2,
      {items} = reopen(JSON.parse(await readFile(file, 'utf8')))
    assert.deepEqual(Reflect.get(items[0] ?? {}, 'geometry'), {
      anchor: 'head',
      parts: [
        {
          indices: Array.from({length: half}, (_value, at) => at),
          positions: Array.from(points.subarray(half * layout.xyz), value => value * 1000),
          region,
          uv: Array.from(uvs.subarray(half * 2), value => value * 1000)
        }
      ],
      version: 1
    })
  }
  // --join-edges lists flat faces that share an edge position as one island. Every ID exports without it.
  {
    // Two cubes apart, every quad with its own four corners.
    const quads = ['0132', '4675', '0451', '2376', '0264', '1573'],
      points = [0, 0.5].flatMap(x =>
        quads.flatMap(quad =>
          Array.from(quad, Number).flatMap(corner => [
            x + (corner % 2) / 4,
            (Math.floor(corner / 2) % 2) / 4,
            Math.floor(corner / 4) / 4
          ])
        )
      ),
      faces = Array.from({length: 12}, (_value, quad) =>
        [0, 1, 2, 0, 2, 3].map(side => quad * 4 + side)
      ).flat(),
      shape = {points, uvs: Array.from({length: 96}, () => 0)},
      bytes = model({}, false, faces, undefined, shape),
      id = 'node:0/primitive:0',
      owner = String(/p[\da-f]{16}-\d+/u.exec(JSON.stringify(inspectGLB(bytes, {id})))),
      source = `${scratch}/cubes.glb`,
      output = `${scratch}/cubes-refused.garment.json`,
      /** @type {(text: string) => Readonly<{id: string, triangles: number}>} */
      parseRow = JSON.parse,
      /** @type {(args: readonly string[]) => Readonly<{note: string, rows: readonly Readonly<{id: string, triangles: number}>[]}>} */
      listing = args => {
        const {status, stderr, stdout} = run([source, id, owner, ...args])
        assert.equal(status, 0, stderr)
        return {
          note: stderr,
          rows: stdout
            .trim()
            .split('\n')
            .map(line => parseRow(line))
        }
      }
    await writeFile(source, bytes)
    const apart = listing([]),
      joined = listing(['--join-edges'])
    assert.equal(apart.note, '')
    assert.deepEqual(
      apart.rows.map(row => row.triangles),
      Array.from({length: 12}, () => 2)
    )
    assert.equal(joined.note, 'Faces that share an edge position were joined.\n')
    assert.deepEqual(
      joined.rows.map(row => row.triangles),
      [12, 12]
    )
    for (const [at, row] of [joined.rows[1], apart.rows[1]].entries()) {
      const region = String(row?.id),
        file = `${scratch}/cubes-${String(at)}.garment.json`,
        {status, stdout} = run([source, id, region, 'head', label, file])
      assert.equal(status, 0, region)
      assert.partialDeepStrictEqual(JSON.parse(stdout), {id: region, triangles: row?.triangles})
    }
    const words = [source, id, owner, 'head', label, output]
    for (const {args, reason} of [
      {args: words.with(2, `${owner}-m000000000000`), reason: /Unknown island/u},
      {args: [...words, '--join-edges'], reason: /only to list/u},
      {args: [source, 'join', source, 'head', label, output, '--join-edges'], reason: /only to list/u}
    ]) {
      const {status, stderr} = run(args)
      assert.notEqual(status, 0, String(reason))
      assert.match(stderr, reason)
    }
    const mask = `${scratch}/cubes.mask.json`,
      proposed = run([source, id, owner, 'propose', '{"seed":0,"degrees":1}', mask, '--join-edges'])
    assert.notEqual(proposed.status, 0)
    assert.match(proposed.stderr, /only to list/u)
    await Promise.all(
      [output, mask].map(async file => {
        await assert.rejects(readFile(file), {code: 'ENOENT'})
      })
    )
  }
  // Join: split a seamless octahedron, change the top, put it back.
  {
    // Vertex 0 is the top and 5 the bottom. Faces 0 to 3 are the top half, wound outward.
    const faces = list('0 2 1 0 3 2 0 4 3 0 1 4 5 1 2 5 2 3 5 3 4 5 4 1'),
      points = list('0 0.25 0 0.25 0 0 0 0 0.25 -0.25 0 0 0 0 -0.25 0 -0.25 0'),
      uvs = list('0 0 0.1 0.2 0.3 0.4 0.5 0.6 0.7 0.8 1 1'),
      top = 'node:0/primitive:0',
      /** @typedef {Readonly<{indices: readonly number[], positions: readonly number[], region: string, uv: readonly number[]}>} Piece */
      /** @typedef {Readonly<{material: Readonly<{color: string, colorMap?: string, mapScale?: number, metalness?: number}>, fit: object}>} Finish */
      /** @typedef {Readonly<{type: string, geometry: Readonly<{anchor?: string, parts: readonly Piece[]}>, regions: Readonly<Record<string, Finish> & {whole: Finish}>}>} Mesh */
      /** @type {(bytes: string | Readonly<Blob>) => Promise<Mesh>} */
      meshFrom = async bytes => {
        const found = await readMesh(new globalThis.File([bytes], 'packet.garment.json'))
        /** @type {(value: unknown) => value is Mesh} */
        const shaped = value => typeof value === 'object' && value !== null && 'geometry' in value
        assert.ok(shaped(found))
        return found
      },
      /** @type {(files: readonly string[]) => Promise<readonly Mesh[]>} */
      meshesOf = async files => {
        const meshes = await Promise.all(
          files.map(async file => {
            const mesh = await meshFrom(await readFile(file, 'utf8'))
            return mesh
          })
        )
        return meshes
      },
      // Change the first piece of a packet.
      /** @type {(mesh: Readonly<Mesh>, change: (piece: Piece) => object) => Mesh} */
      reshaped = (mesh, change) => {
        const {parts} = mesh.geometry,
          [piece] = parts
        assert.ok(piece)
        const changed = Object.assign(globalThis.structuredClone(piece), change(piece))
        return Object.assign(globalThis.structuredClone(mesh), {
          geometry: Object.assign(globalThis.structuredClone(mesh.geometry), {parts: parts.with(0, changed)})
        })
      },
      // Move one lane of the first vertex at this X.
      /** @type {(mesh: Readonly<Mesh>, x: number, lane: number, by: number) => Mesh} */
      nudged = (mesh, x, lane, by) =>
        reshaped(mesh, ({positions}) => {
          const found = positions.findIndex((value, at) => at % layout.xyz === 0 && value === x)
          return {positions: positions.with(found + lane, Number(positions[found + lane]) + by)}
        }),
      // One face gets its own copy of a corner, moved along Y.
      /** @type {(mesh: Readonly<Mesh>, corner: number, by?: number) => Mesh} */
      noisy = (mesh, corner, by = 0.004) =>
        reshaped(mesh, ({indices, positions, uv}) => {
          const vertex = Number(indices[corner]),
            [x = 0, y = 0, z = 0] = positions.slice(vertex * layout.xyz, (vertex + 1) * layout.xyz)
          return {
            indices: indices.with(corner, positions.length / layout.xyz),
            positions: [...positions, x, y + by, z],
            uv: [...uv, ...uv.slice(vertex * 2, (vertex + 1) * 2)]
          }
        }),
      // Each triangle as its corners, rotated to start at the least one, so winding is kept.
      /** @type {(pieces: readonly Piece[]) => string[]} */
      triangleSet = pieces =>
        pieces
          .flatMap(({indices, positions, uv}) =>
            Array.from({length: indices.length / layout.xyz}, (_value, face) => {
              const found = indices
                .slice(face * layout.xyz, (face + 1) * layout.xyz)
                .map(vertex =>
                  String([
                    positions.slice(vertex * layout.xyz, (vertex + 1) * layout.xyz),
                    uv.slice(vertex * 2, (vertex + 1) * 2)
                  ])
                )
              return found
                .map((_corner, turn) => [...found.slice(turn), ...found.slice(0, turn)].join(' '))
                .toSorted()[0]
            })
          )
          .map(String)
          .toSorted(),
      /** @type {(rest: Readonly<Mesh>, part: Readonly<Mesh>, whole?: Readonly<Mesh>, joint?: string) => Promise<Readonly<{openEdges: number, pieces: readonly Piece[]}>>} */
      join = async (rest, part, whole, joint = 'head') => {
        const packets = {joint, part, rest}
        if (whole) {
          Object.assign(packets, {whole})
        }
        const {bytes, openEdges} = joinParts(packets, 'Joined'),
          text = new globalThis.TextDecoder().decode(bytes),
          mesh = await meshFrom(text)
        return {openEdges, pieces: mesh.geometry.parts}
      },
      /** @type {(name: string, used: readonly number[], mask: string, texture?: Readonly<{image: Readonly<Iterable<number>>}>) => Promise<Readonly<{part: string, rest: string, whole: string}>>} */
      split = async (name, used, mask, texture) => {
        const bytes = model({}, true, used, texture, {points, uvs}),
          source = `${scratch}/${name}.glb`,
          files = {
            part: `${scratch}/${name}-part.garment.json`,
            rest: `${scratch}/${name}-rest.garment.json`,
            whole: `${scratch}/${name}-whole.garment.json`
          },
          partId = String(/p[\da-f]{16}-\d+/u.exec(JSON.stringify(inspectGLB(bytes, {id: top})))),
          maskFile = `${scratch}/${name}-mask.json`,
          words = [source, top, partId, 'head', label]
        await Promise.all([
          writeFile(source, bytes),
          writeFile(maskFile, JSON.stringify({faces: list(mask), id: partId}))
        ])
        for (const args of [
          [...words, files.part, maskFile, 'selected'],
          [...words, files.rest, maskFile, 'rest'],
          [...words, files.whole]
        ]) {
          assert.equal(run(args).status, 0)
        }
        return files
      },
      files = await split('closed', faces, '0 1 2 3'),
      [part, rest, whole] = await meshesOf([files.part, files.rest, files.whole])
    assert.ok(part && rest && whole)
    const [restPiece] = rest.geometry.parts
    assert.ok(restPiece)

    // An external edit can rename a part without moving the authored finish to the new key.
    {
      const changed = reshaped(part, () => ({region: 'patch'})),
        original = JSON.stringify({items: [changed], version: 1}),
        input = `${scratch}/renamed.garment.json`,
        destination = `${scratch}/renamed-output.garment.json`
      await writeFile(input, original)
      const result = run([files.rest, 'join', input, 'head', 'Joined', destination])
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /geometry\.parts\[0\]\.region/u)
      assert.equal(result.stdout, '')
      await assert.rejects(stat(destination), {code: 'ENOENT'})
      assert.equal(await readFile(input, 'utf8'), original)
    }

    // The command: a changed interior leaves an exact remainder and two materials.
    const rebuilt = `${scratch}/rebuilt.garment.json`,
      output = `${scratch}/changed.garment.json`
    {
      // Only the top vertex has this height.
      const raised = reshaped(part, ({positions}) => ({
          positions: positions.map((value, at) => {
            if (at % layout.xyz === 1 && value === 250) {
              return 320
            }
            return value
          })
        })),
        region = String(part.geometry.parts[0]?.region),
        items = [
          Object.assign(globalThis.structuredClone(raised), {
            regions: Object.assign(globalThis.structuredClone(raised.regions), {
              [region]: {material: {color: '#123456'}}
            })
          })
        ]
      await writeFile(rebuilt, JSON.stringify({items, version: 1}))
      const inputs = await meshesOf([files.rest, rebuilt]),
        {status, stderr, stdout} = run([files.rest, 'join', rebuilt, 'head', 'Joined', output])
      assert.deepEqual([status, stderr], [0, ''])
      assert.deepEqual(JSON.parse(stdout), {openEdges: 0, splitIdentity: 'matching'})
      assert.deepEqual(await meshesOf([files.rest, rebuilt]), inputs)
      const joined = await meshFrom(await readFile(output, 'utf8')),
        pieces = joined.geometry.parts,
        [kept, added] = pieces
      assert.deepEqual(kept, restPiece)
      assert.deepEqual(triangleSet(pieces.slice(1)), triangleSet(raised.geometry.parts))
      assert.equal(added?.positions.includes(320), true)
      assert.deepEqual(
        pieces.map(({region: name}) => joined.regions[name]?.material.color),
        [paint.color, '#123456']
      )

      // A valid header alone does not prove that the paint decodes. The damaged cases keep
      // the start of a real image and stop before the pixels are complete.
      const sample = sharp({create: {background: '#123456', channels: 3, height: 4, width: 8}}),
        samples = await Promise.all([
          sample.clone().png().toBuffer(),
          sample.clone().jpeg().toBuffer(),
          sample.clone().webp().toBuffer()
        ]),
        /** @type {(name: string, map: string, reason?: Readonly<RegExp>, options?: readonly string[]) => Promise<void>} */
        checkTexture = async (name, map, reason, options = []) => {
          const input = `${scratch}/${name}.garment.json`,
            destination = `${scratch}/${name}-joined.garment.json`,
            withTexture = {
              ...raised,
              regions: {[region]: {material: {color: '#123456', colorMap: '@map:0'}}}
            },
            original = JSON.stringify({items: [withTexture], maps: [map], version: 1})
          await writeFile(input, original)
          const result = run([files.rest, 'join', input, 'head', 'Joined', destination, ...options])
          if (reason) {
            assert.notEqual(result.status, 0)
            assert.match(result.stderr, reason)
            assert.doesNotMatch(result.stderr, /broken!|base64,/u)
            assert.equal(result.stdout, '')
            await assert.rejects(readFile(destination), {code: 'ENOENT'})
          } else {
            assert.deepEqual([result.status, result.stderr], [0, ''])
            const reopened = await meshFrom(await readFile(destination, 'utf8'))
            assert.equal(reopened.regions[region]?.material.colorMap, map)
            assert.equal(reopened.regions[region].material.color, '#123456')
            assert.deepEqual(reopened.geometry.parts[0], restPiece)
          }
          assert.equal(await readFile(input, 'utf8'), original)
        }
      await checkTexture('bad-table', 'data:image/jpeg;base64,broken!', /embedded PNG/u)
      await Promise.all(
        ['png', 'jpeg', 'webp'].map(async (format, at) => {
          const bytes = samples[at]
          assert.ok(bytes)
          // A tiny JPEG's frame header starts after the midpoint. Keep it and cut its last scan.
          const prefix = `data:image/${format};base64,`,
            cut = format === 'jpeg' ? bytes.length - 4 : Math.floor(bytes.length / 2)
          await checkTexture(`paint-${format}`, prefix + bytes.toString('base64'))
          await checkTexture(
            `torn-${format}`,
            prefix + bytes.subarray(0, cut).toString('base64'),
            /texture|image/iu
          )
        })
      )
      const [png] = samples,
        wrongFormat = `data:image/jpeg;base64,${png.toString('base64')}`
      await checkTexture('wrong-format', wrongFormat, /texture|image/iu)
      // Seam smoothing must not publish an unreadable map or a success report either.
      await checkTexture('wrong-format-smooth', wrongFormat, /texture|image/iu, [
        files.whole,
        '--smooth-seam'
      ])
      assert.deepEqual(await meshesOf([files.rest, rebuilt]), inputs)

      // The joined packet replaces a worn layer and leaves its neighbor.
      const slot = {
          geometry: {anchor: 'head', parts: [restPiece], version: 1},
          id: 'kept',
          name: 'Worn gem',
          type: 'projectProp'
        },
        neighbor = Object.assign(globalThis.structuredClone(slot), {id: 'neighbor', name: 'Brooch'}),
        worn = reopen({items: [neighbor, slot], selected: 'kept', version: 1}),
        text = await readFile(output, 'utf8'),
        yielded = await startReplacement(worn)(new globalThis.File([text], 'joined.garment.json'))
      assert.equal(yielded.items[0], worn.items[0])
      assert.deepEqual(
        [yielded.items[1]?.id, yielded.items[1]?.name, Reflect.get(yielded.items[1] ?? {}, 'geometry')],
        ['kept', 'Worn gem', {anchor: 'head', parts: pieces, version: 1}]
      )
    }

    // An unmodified rejoin is the whole export. Drift inside the tolerance snaps to the fixed remainder.
    {
      const same = await join(rest, part),
        drifted = await join(rest, nudged(part, 250, 1, 0.009))
      assert.deepEqual(triangleSet(same.pieces), triangleSet(whole.geometry.parts))
      assert.equal(same.openEdges, 0)
      assert.deepEqual([drifted.openEdges, drifted.pieces[0]], [0, restPiece])
    }

    // Welding vertices 0 and 3 exposes a cut in a malformed, initially closed remainder.
    // There was no opposite rim to measure against, even though the nearby corners are 0.001 mm apart.
    {
      const closed = reshaped(rest, () => ({
          indices: list('0 1 2 0 1 3 0 3 1 0 2 3 0 3 2 1 2 4 1 4 2'),
          positions: list('0 0 0 30 0 0 0 30 0 0 0 0.005 30 30 0'),
          uv: list('0 0 1 0 0 1 0 0 1 1')
        })),
        patch = reshaped(part, () => ({
          indices: list('0 1 4 3 4 2'),
          positions: list('0 0 0 30.001 0 0 0 30.001 0 0 0 0.005 100 100 0'),
          uv: list('0 0 1 0 0 1 0 0 1 1')
        })),
        before = globalThis.structuredClone([closed, patch])
      await assert.rejects(
        join(closed, patch),
        /2 in the remainder, 4 in the part\. Largest distance: Infinity mm/u
      )
      assert.deepEqual([closed, patch], before)
    }

    // Inside the search cube, but farther than the 0.01 mm snap radius along the diagonal.
    {
      const diagonal = nudged(nudged(part, 250, 1, 0.008), 250, 2, 0.008)
      await assert.rejects(join(rest, diagonal), /Largest distance: 0\.011 mm/u)
    }

    // Two corners are 0.014 mm apart. The patch vertex at x = 0 is exactly between them.
    // The first remainder corner wins the tie, even though its x is larger.
    {
      const base = reshaped(rest, () => ({
          indices: list('0 2 1'),
          positions: list('0.007 0 0 -0.007 0 0 30 20 0'),
          uv: list('0 0 1 0 0 1')
        })),
        cap = reshaped(part, () => ({
          indices: list('0 1 3 0 3 2 1 2 3'),
          positions: list('0 0 0 -0.007 0 0 30 20 0 0 0 30'),
          uv: list('0 0 1 0 0 1 1 1')
        })),
        joined = await join(base, cap)
      assert.deepEqual(joined.pieces[0], base.geometry.parts[0])
      assert.deepEqual(joined.pieces[1]?.positions, list('0.007 0 0 -0.007 0 0 30 20 0 0 0 30'))
      assert.equal(joined.openEdges, 0)
    }

    // Both sides need measuring. Only the denser rim has vertices between the shared corners.
    {
      /** @type {(mesh: Readonly<Mesh>, count: number, height: number, gap?: number) => Mesh} */
      const cone = (mesh, count, height, gap = 0) =>
        reshaped(mesh, () => {
          const radiusMm = 41,
            steps = Array.from({length: count}, (_value, at) => at),
            rim = steps.flatMap(step => {
              const angle = (step * 2 * Math.PI) / count
              return [radiusMm * Math.cos(angle), radiusMm * Math.sin(angle), gap]
            })
          return {
            indices: steps.flatMap(step => {
              const next = ((step + 1) % count) + 1
              return height > 0 ? [0, step + 1, next] : [0, next, step + 1]
            }),
            positions: [0, 0, height, ...rim],
            uv: Array.from({length: (count + 1) * 2}, () => 0)
          }
        })
      // Radius 41 mm. The midpoint to its nearest corner is 2 × 41 × sin(π/32).
      await assert.rejects(
        join(cone(rest, 16, -12), cone(part, 32, 12)),
        /16 in the remainder, 32 in the part\. Largest distance: 8\.037 mm/u
      )
      await assert.rejects(
        join(cone(rest, 32, -12), cone(part, 16, 12)),
        /32 in the remainder, 16 in the part\. Largest distance: 8\.037 mm/u
      )
      const lower = cone(rest, 512, -12)
      await assert.rejects(
        join(lower, cone(part, 512, 12, 0.025)),
        /512 in the remainder, 512 in the part\. Largest distance: 0\.025 mm/u
      )
      const result = await join(lower, cone(part, 512, 12, 0.009))
      assert.equal(result.openEdges, 0)
      assert.deepEqual(result.pieces[0], lower.geometry.parts[0])
    }

    // Only the whole surface's own openings may stay open, on either side of the cut.
    await Promise.all(
      [
        {mask: '0 1 2 3', name: 'open-rest', used: faces.slice(0, -3)},
        {mask: '0 1 2', name: 'open-part', used: [...faces.slice(0, 9), ...faces.slice(12)]}
      ].map(async (/** @type {Readonly<{mask: string, name: string, used: readonly number[]}>} */ cut) => {
        const {mask, name, used} = cut,
          open = await split(name, used, mask),
          [openPart, openRest, openWhole] = await meshesOf([open.part, open.rest, open.whole])
        assert.ok(openPart && openRest && openWhole)
        await assert.rejects(join(openRest, openPart), /boundaries do not match.*add the whole surface/u)
        const joined = await join(openRest, openPart, openWhole)
        assert.equal(joined.openEdges, 3)
        assert.deepEqual(triangleSet(joined.pieces), triangleSet(openWhole.geometry.parts))
        if (name === 'open-part') {
          // The part's own opening touches this vertex. It snaps to the whole surface.
          assert.equal((await join(openRest, nudged(openPart, 250, 1, 0.009), openWhole)).openEdges, 3)
        }
      })
    )

    // An open boundary may only be excused by a whole packet in the same fitted frame.
    {
      const remainder = {indices: list('0 2 1'), positions: list('0 0 0 30 0 0 0 30 0'), region: 'bottom'},
        rebuiltSide = {indices: list('0 1 2'), positions: list('0 0 0 30 0 0 0 0 30'), region: 'side'},
        original = {
          indices: list('0 2 1 0 1 3'),
          positions: list('0 0 0 30 0 0 0 30 0 0 0 30'),
          region: 'source'
        },
        closed = Object.assign({}, original, {indices: list('0 2 1 0 1 3 0 3 2 1 2 3')}),
        /** @type {(piece: Readonly<{indices: readonly number[], positions: readonly number[], region: string}>, options?: Readonly<{type?: string, anchor?: string | null, fit?: Readonly<{scale: number, turn?: number}>}>) => string} */
        packet = (piece, {type = 'projectProp', anchor = 'head', fit} = {}) =>
          JSON.stringify({
            items: [
              {
                geometry: {anchor: anchor ?? undefined, parts: [piece], version: 1},
                id: 'piece',
                name: 'Piece',
                regions: fit === undefined ? undefined : {whole: {fit}},
                type,
                visible: true
              }
            ],
            selected: 'piece',
            version: 1
          }),
        /** @type {readonly Readonly<{name: string, bytes: string, status: number}>[]} */
        variants = [
          {bytes: packet(original), name: 'matching', status: 0},
          {
            bytes: packet(original, {fit: {scale: 100, turn: 0}}),
            name: 'defaults',
            status: 0
          },
          {bytes: packet(original, {anchor: 'neck_01'}), name: 'anchor', status: 1},
          {bytes: packet(original, {type: 'projectGarment', anchor: null}), name: 'type', status: 1},
          {bytes: packet(original, {fit: {scale: 125}}), name: 'fit', status: 1},
          {bytes: packet(closed), name: 'closed', status: 1}
        ],
        /** @type {(name: string) => string} */
        pathOf = name => `${scratch}/frame-${name}.garment.json`,
        /** @type {readonly Readonly<{name: string, bytes: string}>[]} */
        inputs = [
          {bytes: packet(remainder), name: 'remainder'},
          {bytes: packet(rebuiltSide), name: 'side'},
          ...variants
        ]
      await Promise.all(
        inputs.map(async ({name, bytes}) => {
          await writeFile(pathOf(name), bytes)
        })
      )
      const words = [pathOf('remainder'), 'join', pathOf('side'), 'head', 'Combination'],
        /** @type {readonly Readonly<{name: string, status: number, outputFile: string, result: ReturnType<typeof run>}>[]} */
        results = variants.map(({name, status}) => {
          const outputFile = pathOf(`joined-${name}`)
          return {name, outputFile, result: run([...words, outputFile, pathOf(name)]), status}
        }),
        noOriginal = pathOf('no-original'),
        noOriginalResult = run([...words, noOriginal])
      assert.deepEqual(
        results.map(({result}) => result.status),
        variants.map(({status}) => status)
      )
      await Promise.all(
        results.map(async ({name, status, outputFile, result}) => {
          if (status === 0) {
            assert.match(result.stdout, /"openEdges":\s*4/u)
            const outputMesh = await meshFrom(await readFile(outputFile, 'utf8'))
            assert.equal(outputMesh.geometry.parts.length, 2)
          } else {
            assert.match(
              result.stderr,
              name === 'closed'
                ? /boundaries do not match/u
                : /third packet.*same mesh type, joint and rigid fit/iu
            )
            await assert.rejects(readFile(outputFile), {code: 'ENOENT'})
          }
        })
      )
      assert.equal(noOriginalResult.status, 1)
      assert.match(noOriginalResult.stderr, /boundaries do not match/u)
      await assert.rejects(readFile(noOriginal), {code: 'ENOENT'})
      await Promise.all(
        inputs.map(async ({name, bytes}) => {
          assert.equal(await readFile(pathOf(name), 'utf8'), bytes)
        })
      )
    }

    // Rounding noise: points within 0.01 mm count as one, only where the exact points do not meet.
    {
      const seam = noisy(rest, 0),
        joined = await join(seam, part)
      assert.deepEqual([joined.openEdges, joined.pieces[0]], [0, seam.geometry.parts[0]])
      assert.equal((await join(rest, noisy(part, 0))).openEdges, 0)
      // A whole surface with the same noise on the cut keeps it open, like any opening of its own,
      // until a noisy part makes the exact edges disagree. Its face 4 is the remainder's face 0.
      const rough = noisy(rest, 1),
        surface = noisy(whole, 4 * layout.xyz + 1)
      assert.equal((await join(rough, part, surface)).openEdges, 4)
      assert.equal((await join(rough, noisy(part, 0), surface)).openEdges, 0)
      // An opening of the whole surface that touches the noise still counts as its own.
      /** @type {(mesh: Readonly<Mesh>) => Mesh} */
      const holed = mesh => reshaped(mesh, ({indices}) => ({indices: indices.slice(0, -layout.xyz)}))
      assert.equal(
        (await join(holed(seam), noisy(part, 0), holed(noisy(whole, 4 * layout.xyz)))).openEdges,
        3
      )
      // A thin face between the two copies has no edges of its own once they count as one.
      const thin = reshaped(seam, ({indices}) => ({
        indices: [...indices, Number(indices[1]), Number(indices[0]), Number(restPiece.indices[0])]
      }))
      assert.equal((await join(thin, part)).openEdges, 0)

      // Without one face, only the three edges of the real hole are counted.
      const missing = holed(seam),
        // A round hole 0.1 mm wide in one face, its 42 points under 0.008 mm apart.
        pinhole = reshaped(part, ({indices, positions, uv}) => {
          const face = indices.slice(0, layout.xyz),
            [a, b, c] = face.map(vertex => positions.slice(vertex * layout.xyz, (vertex + 1) * layout.xyz)),
            start = positions.length / layout.xyz,
            steps = Array.from({length: 42}, (_value, step) => step),
            ring = steps.flatMap(step => {
              const turn = (step / steps.length) * 2 * Math.PI
              return [0, 1, 2].map(lane => {
                const [from = 0, to = 0, last = 0] = [a?.[lane], b?.[lane], c?.[lane]],
                  middle = (from + to + last) / 3
                // Unit axes of this equilateral face: toward corner a, and along the side from c to b.
                return (
                  middle +
                  (0.05 * Math.cos(turn) * (from - middle)) / (250 * Math.sqrt(2 / 3)) +
                  (0.05 * Math.sin(turn) * (to - last)) / (250 * Math.SQRT2)
                )
              })
            }),
            fans = steps.flatMap(step => {
              const next = (step + 1) % steps.length,
                [here = 0, there = 0] = [step, next].map(at => Math.floor((at + 7) / 14) % 3),
                corner = Number(face[here]),
                fan = [corner, start + next, start + step]
              if (here !== there) {
                fan.push(corner, Number(face[there]), start + next)
              }
              return fan
            })
          return {
            indices: [...fans, ...indices.slice(layout.xyz)],
            positions: [...positions, ...ring],
            uv: [...uv, ...steps.flatMap(() => [0, 0])]
          }
        }),
        // The whole octahedron, noisy seam and all, as the remainder of a part that is closed too.
        sealed = reshaped(rest, () => {
          const [piece] = noisy(whole, 0).geometry.parts
          return {indices: piece?.indices, positions: piece?.positions, uv: piece?.uv}
        }),
        tetrahedron = reshaped(part, () => ({
          indices: list('0 1 2 0 3 1 0 2 3 1 3 2'),
          positions: list('0 0 0 9 0 0 0 9 0 0 0 9'),
          uv: list('0 0 0 0 0 0 0 0')
        }))
      await Promise.all([
        assert.rejects(join(noisy(rest, 0, 0.02), part), /boundaries do not match/u),
        assert.rejects(join(missing, part), /2 in the remainder, 1 in the part/u),
        assert.rejects(join(rest, pinhole), /0 in the remainder, \d+ in the part/u),
        assert.rejects(join(sealed, tetrahedron), /no cut to join/u)
      ])

      // A wall under 0.01 mm thick whose exact edges meet keeps both sides.
      /** @type {(mesh: Readonly<Mesh>, from: number) => Mesh} */
      const flattened = (mesh, from) =>
        reshaped(mesh, ({positions}) => ({
          positions: positions.map((value, at) => {
            if (at % layout.xyz === 1 && value === from) {
              return Math.sign(from) * 0.004
            }
            return value
          })
        }))
      assert.equal((await join(flattened(rest, -250), flattened(part, 250))).openEdges, 0)
    }

    // Textured packets keep each side's own map, its UVs and the metalness written for it.
    {
      const grays = Uint8Array.from({length: 25}, (_value, texel) => texel),
        image = linearPng(grays, 5, 5),
        /** @type {(bytes: Readonly<Iterable<number>>) => string} */
        uri = bytes => `data:image/png;base64,${globalThis.Buffer.from([...bytes]).toString('base64')}`,
        other = uri(linearPng(grays.toReversed(), 5, 5)),
        skin = await split('skin', faces, '0 1 2 3', {image}),
        [skinPart, skinWhole] = await meshesOf([skin.part, skin.whole])
      assert.ok(skinPart && skinWhole)
      const region = String(skinPart.geometry.parts[0]?.region),
        finish = skinPart.regions[region],
        repainted = `${scratch}/repainted.garment.json`,
        joinedFile = `${scratch}/skinned.garment.json`,
        items = [
          Object.assign(globalThis.structuredClone(skinPart), {
            regions: Object.assign(globalThis.structuredClone(skinPart.regions), {
              [region]: {material: Object.assign({}, finish?.material, {colorMap: other})}
            })
          })
        ]
      await writeFile(repainted, JSON.stringify({items, version: 1}))
      const {status, stderr} = run([skin.rest, 'join', repainted, 'head', 'Joined', joinedFile])
      assert.deepEqual([status, stderr], [0, ''])
      const joined = await meshFrom(await readFile(joinedFile, 'utf8'))
      // The triangle sets compare UVs corner by corner.
      assert.deepEqual(triangleSet(joined.geometry.parts), triangleSet(skinWhole.geometry.parts))
      assert.deepEqual(
        joined.geometry.parts.map(({region: name}) => {
          const {colorMap, mapScale, metalness} = joined.regions[name]?.material ?? {}
          return [colorMap, mapScale, metalness]
        }),
        [
          [uri(image), 1, 0],
          [other, 1, 0]
        ]
      )
    }

    // Every geometry refusal names its reason and leaves its inputs as they were.
    {
      const corner = list('250 0 0 0 0 250 -250 0 0 0 0 -250'),
        // A thin strip along the cut, with no top.
        ribbon = reshaped(part, () => ({
          indices: [0, 1, 2, 3].flatMap(to => {
            const from = (to + 1) % 4
            return [4 + from, from, to, 4 + from, to, 4 + to]
          }),
          positions: [...corner, ...corner.map((value, at) => (at % layout.xyz === 1 ? 1 : value * 0.99))],
          uv: Array.from({length: 16}, () => 0)
        })),
        // One face of the top half, then the same face with a hole that touches no edge of the cut.
        single = reshaped(part, () => ({
          indices: [0, 1, 2],
          positions: list('0 250 0 0 0 250 250 0 0'),
          uv: list('0 0 0 0 0 0')
        })),
        holed = reshaped(part, ({indices, positions, uv}) => {
          const first = indices.slice(0, layout.xyz),
            [a = 0, b = 0, c = 0] = first,
            inner = positions.length / layout.xyz,
            [d, e, f] = [inner, inner + 1, inner + 2],
            added = first.flatMap(heavy =>
              [0, 1, 2].map(
                lane =>
                  first.reduce(
                    (sum, vertex) => sum + Number(positions[vertex * layout.xyz + lane]),
                    Number(positions[heavy * layout.xyz + lane])
                  ) / 4
              )
            )
          return {
            indices: [a, b, e, a, e, d, b, c, f, b, f, e, c, a, d, c, d, f, ...indices.slice(layout.xyz)],
            positions: [...positions, ...added],
            uv: [...uv, 0, 0, 0, 0, 0, 0]
          }
        }),
        // A two-sided flap on one edge: no open edge, four triangles on that edge.
        flap = reshaped(part, ({indices, positions, uv}) => {
          const [a = 0, b = 0] = indices,
            tip = positions.length / layout.xyz
          return {
            indices: [...indices, a, b, tip, b, a, tip],
            positions: [...positions, ...list('90 400 90')],
            uv: [...uv, 0, 0]
          }
        }),
        flipped = reshaped(part, ({indices}) => ({
          indices: indices.map((vertex, at) => indices[at + ([0, 1, -1][at % layout.xyz] ?? 0)] ?? vertex)
        })),
        closed = reshaped(part, () => ({
          indices: list('0 1 2 0 3 1 0 2 3 1 3 2'),
          positions: list('0 0 0 9 0 0 0 9 0 0 0 9'),
          uv: list('0 0 0 0 0 0 0 0')
        })),
        // 13,331 two-sided loose triangles: each packet is inside the vertex budget, their sum is not.
        loose = Array.from({length: 13_331}, (_value, at) => [
          at / 10,
          500,
          0,
          at / 10 + 1,
          500,
          0,
          at / 10,
          501,
          0
        ]),
        crowded = Object.assign(globalThis.structuredClone(part), {
          geometry: Object.assign(globalThis.structuredClone(part.geometry), {
            parts: [
              ...part.geometry.parts,
              {
                indices: Array.from({length: loose.length}, (_value, at) => at).flatMap(at =>
                  [0, 1, 2, 0, 2, 1].map(step => at * layout.xyz + step)
                ),
                positions: loose.flat(),
                region: 'loose',
                uv: Array.from({length: loose.length * 6}, () => 0)
              }
            ]
          })
        }),
        far = reshaped(part, ({positions}) => ({positions: positions.map(value => value + 500)})),
        neck = Object.assign(globalThis.structuredClone(part), {
          geometry: Object.assign(globalThis.structuredClone(part.geometry), {anchor: 'neck_01'})
        }),
        scaled = Object.assign(globalThis.structuredClone(part), {
          regions: Object.assign(globalThis.structuredClone(part.regions), {whole: {fit: {scale: 120}}})
        }),
        // The hole's inner triangle filled again, then given its own copies 0.004 mm off the ring around it.
        full = reshaped(holed, ({indices, positions}) => {
          const end = positions.length / layout.xyz
          return {indices: [...indices, end - 3, end - 2, end - 1]}
        }),
        added = Number(full.geometry.parts[0]?.indices.length) - 3,
        [piece] = noisy(noisy(noisy(full, added), added + 1), added + 2).geometry.parts,
        // Only the surface before the split holds that noise.
        surface = reshaped(rest, ({indices, positions, uv}) => {
          const start = positions.length / layout.xyz
          return {
            indices: [...indices, ...(piece?.indices ?? []).map(vertex => vertex + start)],
            positions: [...positions, ...(piece?.positions ?? [])],
            uv: [...uv, ...(piece?.uv ?? [])]
          }
        }),
        refusals = [
          // Noise in the part makes the exact edges disagree. The whole surface's noise excuses no hole.
          {part: noisy(holed, 0), reason: /0 in the remainder, 3 in the part/u, whole: surface},
          {part: neck, reason: /same mesh type, joint and rigid fit/u},
          {part: scaled, reason: /same mesh type, joint and rigid fit/u},
          {joint: 'neck_01', part, reason: /does not match the packets/u},
          {joint: 'garment', part, reason: /does not match the packets/u},
          {part: rest, reason: /same region name/u},
          {
            part: nudged(part, 250, 1, 5),
            reason: /2 in the remainder, 2 in the part\. Largest distance: 5\.000 mm/u
          },
          {part: closed, reason: /4 in the remainder, 0 in the part\. The rebuilt part has no open edge\./u},
          {part: single, reason: /3 in the remainder, 2 in the part/u, whole},
          {part: ribbon, reason: /0 in the remainder, 4 in the part/u, whole},
          {part: holed, reason: /0 in the remainder, 3 in the part/u, whole},
          {part, reason: /does not hold the whole remainder/u, whole: far},
          {part, reason: /does not hold the whole remainder/u, whole: part},
          {part, reason: /no cut to join/u, whole: rest},
          {part: flap, reason: /not manifold/u},
          {part: flipped, reason: /walk a shared edge the same way/u},
          {part: crowded, reason: /40,000 vertices/u}
        ],
        inputs = globalThis.structuredClone([rest, whole, refusals]),
        pending = []
      for (const {joint, part: tried, reason, whole: surface} of refusals) {
        pending.push(assert.rejects(join(rest, tried, surface, joint), reason))
      }
      await Promise.all(pending)
      assert.deepEqual([rest, whole, refusals], inputs)
      assert.equal((await join(rest, noisy(full, 0), surface)).openEdges, 0)
    }

    // Command refusals: paths, sizes, usage and packets that must not be echoed. Nothing is written.
    {
      const refused = `${scratch}/join-refused.garment.json`,
        malformed = `${scratch}/malformed.garment.json`,
        oversized = `${scratch}/oversized.garment.json`,
        inside = `${scratch}/repository/inside.garment.json`,
        words = [files.rest, 'join', rebuilt, 'head', 'Joined', refused]
      const copy = await readFile(rebuilt)
      await Promise.all([
        writeFile(malformed, 'private-words {'),
        writeFile(oversized, ''),
        writeFile(inside, copy)
      ])
      // A sparse file, one byte over the packet budget.
      await truncate(oversized, 32_000_001)
      const written = await readFile(output, 'utf8')
      for (const {args, reason} of [
        {args: words.with(2, malformed), reason: /Choose a valid \.garment\.json file\./u},
        {args: words.with(2, oversized), reason: /up to 32 MB/u},
        {args: words.with(2, inside), reason: /outside source repositories/u},
        {args: words.with(5, strayOutput), reason: /outside source/u},
        {args: words.with(5, output), reason: /EEXIST/u},
        {args: words.with(5, `${unit}:join.garment.json`), reason: /without a colon/u},
        {args: [...words, files.part], reason: /does not hold the whole remainder/u},
        {args: words.slice(0, 5), reason: /Use: source\.glb/u},
        {args: [...words, files.whole, 'rest'], reason: /Use: source\.glb/u}
      ]) {
        const {status, stderr} = run(args)
        assert.notEqual(status, 0, String(reason))
        assert.match(stderr, reason)
        assert.doesNotMatch(stderr, /private-words/u)
      }
      await assert.rejects(readFile(refused), {code: 'ENOENT'})
      await assert.rejects(readFile(`${unit}:join.garment.json`), {code: 'ENOENT'})
      await assert.rejects(readFile(strayOutput), {code: 'ENOENT'})
      assert.equal(await readFile(output, 'utf8'), written)
    }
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
        {args: words.with(5, `${unit}:x.mask.json`), reason: /without a colon/u},
        {args: [...fresh, mask, 'rest'], reason: /expected never/u}
      ]
    for (const {args, reason} of [{args: words, reason: /EEXIST/u}, ...refusals]) {
      const result = run(args)
      assert.notEqual(result.status, 0, String(reason))
      assert.match(result.stderr, reason)
    }
    await Promise.all(
      [`${scratch}/refused.mask.json`, `${scratch}/refused.json`, `${unit}:x.mask.json`, strayMask].map(
        async file => {
          await assert.rejects(readFile(file), {code: 'ENOENT'})
        }
      )
    )
    assert.deepEqual([...(await readFile(unit))], [...triangles], 'source unchanged')
  }
  // A source over the packet budget exports a side within it. An output over the budget writes nothing.
  {
    const id = 'node:0/primitive:0',
      /**
       * An isolated triangle, then a closed fan of segments faces, under a mirrored and moved node.
       * @type {(segments: number, repeat?: number) => Readonly<{bytes: Readonly<Uint8Array>, corners: readonly number[], points: Readonly<ArrayLike<number>>, uvs: Readonly<ArrayLike<number>>}>}
       */
      dense = (segments, repeat = 0) => {
        const points = Float32Array.from([
            0.2,
            0,
            0,
            0.22,
            0,
            0,
            0.2,
            0.02,
            0,
            0,
            0,
            0,
            ...Array.from({length: segments}, (_value, at) => {
              const angle = (at / segments) * Math.PI * 2
              return [Math.cos(angle) * 0.1, Math.sin(angle) * 0.1, 0]
            }).flat()
          ]),
          count = points.length / 3,
          uvs = Float32Array.from({length: count * 2}, (_value, at) => (at % 2 ? 0.5 : at / 2 / count)),
          fan = Array.from({length: segments}, (_value, at) => [3, 4 + at, 4 + ((at + 1) % segments)]).flat(),
          faces = repeat ? Array.from({length: repeat}, () => [0, 1, 2]).flat() : [0, 1, 2, ...fan],
          corners = new Uint32Array(faces),
          stream = new Uint8Array([
            ...new Uint8Array(points.buffer),
            ...new Uint8Array(uvs.buffer),
            ...new Uint8Array(corners.buffer)
          ]),
          first = points.byteLength,
          second = uvs.byteLength,
          third = corners.byteLength
        return {
          bytes: writeGlb(
            {
              accessors: [
                {bufferView: 0, componentType: 5126, count, type: 'VEC3'},
                {bufferView: 1, componentType: 5126, count, type: 'VEC2'},
                {bufferView: 2, componentType: 5125, count: faces.length, type: 'SCALAR'}
              ],
              asset: {version: '2.0'},
              bufferViews: [
                {buffer: 0, byteLength: first},
                {buffer: 0, byteLength: second, byteOffset: first},
                {buffer: 0, byteLength: third, byteOffset: first + second}
              ],
              buffers: [{byteLength: stream.length}],
              meshes: [{primitives: [{attributes: {POSITION: 0, TEXCOORD_0: 1}, indices: 2}]}],
              nodes: [{mesh: 0, scale: [-1, 1, 1], translation: [0.5, 0.25, 0]}],
              scene: 0,
              scenes: [{nodes: [0]}]
            },
            stream
          ),
          corners: faces,
          points,
          uvs
        }
      },
      /** @type {(text: string) => Readonly<{items: readonly [Readonly<{geometry: Readonly<{parts: readonly [Readonly<{indices: readonly number[], positions: readonly number[], uv: readonly number[]}>]}>}>]}>} */
      parsePacket = JSON.parse,
      /** @type {(name: string, bytes: Readonly<Iterable<number>>) => Promise<Readonly<{source: string, partId: string, mask: (name: string, faces: readonly number[], owner?: string) => Promise<string>}>>} */
      save = async (name, bytes) => {
        const source = `${scratch}/${name}.glb`,
          data = Uint8Array.from(bytes),
          partId = String(/p[\da-f]{16}-\d+/u.exec(JSON.stringify(inspectGLB(data, {id}))))
        await writeFile(source, data)
        return {
          mask: async (file, faces, owner = partId) => {
            await writeFile(`${scratch}/${file}.json`, JSON.stringify({faces, id: owner}))
            return `${scratch}/${file}.json`
          },
          partId,
          source
        }
      },
      // The two rows of the issue: 40,000 and 40,001 source vertices.
      rows = [39_996, 39_997].map(async segments => {
        const {bytes, corners: faces, points, uvs} = dense(segments),
          {mask, partId, source} = await save(`dense-${String(segments)}`, bytes),
          chosen = await mask(`dense-${String(segments)}`, [0])
        assert.equal(
          review(
            new Uint8Array([
              ...bytes,
              ...new globalThis.TextEncoder().encode(
                JSON.stringify({id, mask: await readFile(chosen, 'utf8')})
              )
            ])
          ),
          JSON.stringify({rest: segments, selected: 1, sharedVertices: 0})
        )
        await Promise.all(
          ['selected', 'rest'].map(async side => {
            const output = `${scratch}/dense-${String(segments)}-${side}.garment.json`,
              {status, stderr} = run([source, id, partId, 'head', label, output, chosen, side])
            assert.equal(status, 0, stderr)
            const text = await readFile(output, 'utf8')
            reopen(JSON.parse(text))
            const [part] = parsePacket(text).items[0].geometry.parts,
              wanted = faces.slice(...(side === 'selected' ? [0, 3] : [3])),
              // The node mirrors X, so the last two corners of every triangle swap.
              order = Array.from(wanted, (_vertex, at) => Number(wanted[at + Number([0, 1, -1][at % 3])]))
            assert.equal(part.positions.length / 3, new Set(order).size)
            assert.deepEqual(
              part.indices.flatMap(vertex =>
                part.positions
                  .slice(vertex * 3, vertex * 3 + 3)
                  .concat(part.uv.slice(vertex * 2, vertex * 2 + 2))
              ),
              order.flatMap(vertex => {
                const [x = 0, y = 0, z = 0] = [0, 1, 2].map(lane => Number(points[vertex * 3 + lane]))
                return [
                  Math.fround(0.5 - x) * 1000,
                  Math.fround(y + 0.25) * 1000,
                  z * 1000,
                  Number(uvs[vertex * 2]) * 1000,
                  Number(uvs[vertex * 2 + 1]) * 1000
                ]
              })
            )
          })
        )
        assert.deepEqual(new Uint8Array(await readFile(source)), bytes, 'source unchanged')
      })
    await Promise.all(rows)

    const over = await save('over', dense(40_000).bytes),
      many = await save('many', dense(3, 80_001).bytes),
      head = await over.mask('over-head', [0]),
      fan = await over.mask(
        'over-fan',
        Array.from({length: 40_000}, (_value, face) => face + 1)
      ),
      stale = await over.mask('over-stale', [0], many.partId),
      output = `${scratch}/over.garment.json`,
      /** @type {(file: Readonly<{source: string, partId: string}>, ...rest: readonly string[]) => string[]} */
      words = (file, ...rest) => [file.source, id, file.partId, 'head', label, output, ...rest]
    for (const {args, reason} of [
      {args: words(over), reason: /40,000 vertices/u},
      {args: words(over, head, 'rest'), reason: /40,000 vertices/u},
      {args: words(over, fan, 'selected'), reason: /40,000 vertices/u},
      {args: words(many), reason: /80,000 triangles/u},
      {args: words(over, stale, 'selected'), reason: /Wrong or stale mask/u}
    ]) {
      const {status, stderr} = run(args)
      assert.equal(status, 1, String(reason))
      assert.match(stderr, reason)
    }
    await assert.rejects(readFile(output), {code: 'ENOENT'})
  }
} finally {
  await Promise.all([
    rm(scratch, {force: true, recursive: true}),
    rm(strayOutput, {force: true}),
    rm(strayMask, {force: true})
  ])
}
