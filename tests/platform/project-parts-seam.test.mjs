import {addGarment, createWardrobe, normalizeWardrobe} from '../../src/clothing/wardrobe.js'
import {joinSmooth} from '../../scripts/fit/part-seam.ts'
import {normals} from '../../src/math/mesh.js'

/** @typedef {Readonly<{indices: readonly number[], positions: readonly number[], region: string, uv: readonly number[]}>} Piece */
/** @typedef {import('../../scripts/fit/part-join.ts').Mesh & Readonly<{geometry: Readonly<{parts: readonly Piece[]}>}>} Item */
/** @typedef {Readonly<{key: string, point: readonly number[], uv: readonly number[]}>} Corner */
/** @typedef {readonly (readonly Corner[])[]} Faces */
/** @typedef {Readonly<{joint: string, part: Item, rest: Item, whole?: Item}>} Packets */

// An open dome, 16 columns by 8 rings. The first and last columns meet in a UV seam.
const columns = 16,
  rings = 8,
  radius = 100,
  /** @type {(value: unknown, expected: unknown, what: string) => void} */
  same = (value, expected, what) => {
    if (JSON.stringify(value) !== JSON.stringify(expected)) {
      throw new Error(`${what}: ${JSON.stringify(value)}, expected ${JSON.stringify(expected)}`)
    }
  },
  /** @type {(ring: number) => number} */
  angle = ring => ((Math.PI / 2) * (ring + 0.5)) / (rings + 1),
  /** @type {(ring: number) => number} */
  height = ring => radius * Math.cos(angle(ring)),
  // The dome's triangles. A corner's key decides which corners share a vertex, so corners on the two
  // sides of a hard edge at the crease ring get different keys.
  /** @type {(crease: number) => Faces} */
  dome = crease =>
    Array.from({length: rings * columns}, (_value, cell) => {
      const column = cell % columns,
        ring = Math.floor(cell / columns),
        [first, right, far, below] = [0, 1, 2, 3].map(at => {
          const across = Number(at === 1 || at === 2),
            down = Number(at > 1),
            around = (2 * Math.PI * ((column + across) % columns)) / columns,
            // The lower rings flare, so the ring between them can hold a visible crease.
            flare = 1 + 0.4 * Number(ring + down > 6),
            wide = radius * Math.sin(angle(ring + down))
          return {
            key: [column + across, ring + down, Number(ring + down === crease && ring >= crease)].join(' '),
            point: [wide * Math.cos(around), height(ring + down), flare * wide * Math.sin(around)],
            uv: [(1000 * (column + across)) / columns, (1000 * (ring + down)) / rings]
          }
        })
      return first && right && far && below
        ? [
            [first, right, far],
            [first, far, below]
          ]
        : []
    }).flat(),
  // A closed surface: four faces above, then four below.
  spikes = ['100 0 0', '0 0 -100', '-100 0 0', '0 0 100', '0 100 0', '0 -100 0'],
  solid = ['401', '412', '423', '430', '510', '521', '532', '503'].map(face =>
    face
      .split('')
      .map(at => ({key: at, point: String(spikes[Number(at)]).split(' ').map(Number), uv: [0, 0]}))
  ),
  /** @type {(value: unknown) => Item} */
  itemOf = value => {
    /** @type {(found: unknown) => found is Readonly<{items: readonly [Item]}>} */
    const holds = found => typeof found === 'object' && found !== null && 'items' in found,
      wardrobe = /** @type {unknown} */ (normalizeWardrobe(value))
    if (!holds(wardrobe)) {
      throw new Error('No item.')
    }
    return wardrobe.items[0]
  },
  /** @type {(faces: Faces, region: string, color?: string, colorMap?: string) => Item} */
  packet = (faces, region, color = '#804020', colorMap = '') => {
    const corners = faces.flat(),
      used = new Map(corners.map(corner => [corner.key, corner])),
      order = [...used.keys()],
      wardrobe = createWardrobe(),
      finish = {material: {color, ...(colorMap && {colorMap})}}
    addGarment(wardrobe, 'projectGarment', {
      geometry: {
        parts: [
          {
            indices: corners.map(corner => order.indexOf(corner.key)),
            positions: [...used.values()].flatMap(corner => corner.point),
            region,
            uv: [...used.values()].flatMap(corner => corner.uv)
          }
        ],
        version: 1
      },
      name: 'Dome',
      regions: {[region]: finish, whole: finish}
    })
    return itemOf(globalThis.structuredClone(wardrobe))
  },
  /** @type {(packets: Packets, smooth?: boolean) => Readonly<{note: string, report: string, item: Item}>} */
  join = (packets, smooth = false) => {
    const {bytes, note, report} = joinSmooth(packets, 'Joined', smooth),
      text = new globalThis.TextDecoder().decode(Uint8Array.from(bytes))
    return {item: itemOf(JSON.parse(text)), note, report}
  },
  /** @type {(report: string) => number | undefined} */
  sharedIn = report => {
    /** @type {(text: string) => Readonly<{sharedVertices?: number}>} */
    const parse = JSON.parse
    return parse(report).sharedVertices
  },
  // Every corner's normal as the editor computes it, keyed by the corner's face.
  /** @type {(item: Item) => Readonly<ReadonlyMap<string, readonly number[]>>} */
  shading = item =>
    new Map(
      item.geometry.parts.flatMap(({indices, positions}) => {
        const found = [...normals([...positions], [...indices])],
          points = indices.map(at => String(positions.slice(at * 3, at * 3 + 3)))
        return indices.map((at, corner) => {
          const start = corner - (corner % 3),
            face = points.slice(start, start + 3).toSorted((left, right) => left.localeCompare(right))
          return /** @type {[string, number[]]} */ ([
            `${face.join('|')}#${points[corner]}`,
            found.slice(at * 3, at * 3 + 3)
          ])
        })
      })
    ),
  // Widest difference between two shadings of the same faces.
  /** @type {(one: Item, two: Item) => number} */
  apart = (one, two) => {
    const other = shading(two),
      found = shading(one)
    return Math.max(
      ...[...found.keys()].flatMap(corner =>
        [0, 1, 2].map(lane =>
          Math.abs(Number(found.get(corner)?.at(lane)) - Number(other.get(corner)?.at(lane)))
        )
      )
    )
  },
  // Faces on each side of a test of their centres.
  /** @type {(faces: Faces, test: (centre: readonly number[]) => boolean) => readonly [Faces, Faces]} */
  cut = (faces, test) => {
    /** @type {(face: readonly Corner[]) => boolean} */
    const chosen = face =>
      test([0, 1, 2].map(lane => face.reduce((sum, corner) => sum + Number(corner.point[lane]), 0) / 3))
    return [faces.filter(face => chosen(face)), faces.filter(face => !chosen(face))]
  },
  /** @type {(faces: Faces, sides: readonly [Faces, Faces]) => Packets & Readonly<{whole: Item}>} */
  packets = (faces, [selected, others]) => ({
    joint: 'garment',
    part: packet(selected, 'selected'),
    rest: packet(others, 'rest'),
    whole: packet(faces, 'surface')
  }),
  visibleHint = 'Add --smooth-seam to shade across the cut as the whole surface did.\n'

// The whole surface's smooth shading comes back, and its creases and UV seam stay. The cut across the
// crease runs down column 8, shared at every ring, and column 0, the UV seam, shared nowhere.
/** @type {readonly Readonly<{name: string, crease: number, shared: number, test: (centre: readonly number[]) => boolean}>[]} */
const cases = [
  {crease: -1, name: 'smooth cut', shared: columns + 1, test: ([, y = 0]) => y > 60},
  {crease: 6, name: 'crease along the cut', shared: 0, test: ([, y = 0]) => y > height(6)},
  {crease: 6, name: 'crease across the cut', shared: rings + 2, test: ([, , z = 0]) => z > 0}
]
for (const {name, crease, test, shared} of cases) {
  const faces = dome(crease),
    given = packets(faces, cut(faces, test)),
    plain = join(given),
    smooth = join(given, true)

  same(
    plain.item.geometry.parts.map(part => part.region),
    ['rest', 'selected'],
    `${name}: default parts`
  )
  same(plain.item.geometry.parts[0], given.rest.geometry.parts[0], `${name}: default remainder`)
  same([plain.note, sharedIn(plain.report)], [shared ? visibleHint : '', undefined], `${name}: hint`)
  same(
    smooth.item.geometry.parts.map(part => part.region),
    ['surface'],
    `${name}: one part`
  )
  same([sharedIn(smooth.report), smooth.note], [shared, ''], `${name}: shared`)
  same(apart(given.whole, smooth.item) < 1e-6, true, `${name}: shaded as the whole`)
  same(apart(given.whole, plain.item) > 0.05, shared > 0, `${name}: the default shows the seam`)
}

{
  const faces = dome(-1),
    sides = cut(faces, ([, y = 0]) => y > 60),
    given = packets(faces, sides),
    [piece] = given.part.geometry.parts,
    positions = piece?.positions ?? [],
    /** @type {(change: Partial<Piece>) => Packets} */
    reshaped = change => ({
      ...given,
      part: {
        ...given.part,
        geometry: {parts: given.part.geometry.parts.map(part => Object.assign({...part}, change))}
      }
    }),
    // Points off the cut and off the dome's top opening move, as after a rebuild.
    raised = positions.map((value, at) => {
      const y = Number(positions[at - (at % 3) + 1])
      return at % 3 === 1 && y > height(3) && y < height(0) ? value + 6 : value
    }),
    rebuilt = join(reshaped({positions: raised}), true)
  same(
    raised.some((value, at) => value !== positions[at]),
    true,
    'rebuilt: moved'
  )
  same([sharedIn(rebuilt.report), rebuilt.item.geometry.parts.length], [columns + 1, 1], 'rebuilt: shared')

  // One rim vertex with its own UV stays split.
  const rim = (positions.findIndex((value, at) => at % 3 === 1 && value < 60) - 1) / 3,
    uv = (piece?.uv ?? []).map((value, at) => (at === rim * 2 ? value + 5 : value))
  same(sharedIn(join(reshaped({uv}), true).report), columns, 'UV seam stays')

  // Different finishes keep two parts.
  const painted = join({...given, part: packet(sides[0], 'selected', '#204080')}, true)
  same([painted.item.geometry.parts.length, sharedIn(painted.report)], [2, 0], 'different finish')
  same(painted.note.includes('Their seam stays, as documented.'), true, 'different finish: note')

  // Without the whole surface there is nothing to go by. A closed surface joins without it.
  const closed = {
      joint: 'garment',
      part: packet(solid.slice(0, 4), 'selected'),
      rest: packet(solid.slice(4), 'rest')
    },
    bare = join(closed, true),
    silent = join(closed)
  same(bare.item.geometry.parts, silent.item.geometry.parts, 'no whole: unchanged')
  same([bare.note.includes('add the whole surface'), silent.note], [true, ''], 'no whole: hint')
}

// A glTF round trip keeps float32 factors. They are the same finish, and the whole's numbers stay.
{
  const faces = dome(-1),
    sides = cut(faces, ([, y = 0]) => y > 60),
    /** @type {(item: Item) => Readonly<Record<string, {material: {metalness: number, roughness: number}}>>} */
    regionsOf = item =>
      /** @type {Readonly<{regions: Record<string, {material: {metalness: number, roughness: number}}>}>} */ (
        /** @type {unknown} */ (item)
      ).regions,
    /** @type {(found: Faces, region: string, metalness: number, roughness: number) => Item} */
    finished = (found, region, metalness, roughness) => {
      const item = packet(found, region)
      for (const {material} of Object.values(regionsOf(item))) {
        Object.assign(material, {metalness, roughness})
      }
      return item
    },
    whole = finished(faces, 'surface', 0.3, 0.7),
    rounded = [Math.fround(0.3), Math.fround(0.7)],
    /** @type {(item: Item) => readonly unknown[]} */
    factors = item =>
      item.geometry.parts.flatMap(({region}) => {
        const {material} = regionsOf(item)[region] ?? {}
        return [material?.metalness, material?.roughness]
      })
  for (const [part, rest] of [
    [rounded, [0.3, 0.7]],
    [[0.3, 0.7], rounded]
  ]) {
    const given = {
        joint: 'garment',
        part: finished(sides[0], 'selected', Number(part?.[0]), Number(part?.[1])),
        rest: finished(sides[1], 'rest', Number(rest?.[0]), Number(rest?.[1])),
        whole
      },
      plain = join(given),
      smooth = join(given, true)
    same(plain.note, visibleHint, 'float32 finish: hint')
    same(
      [factors(smooth.item), sharedIn(smooth.report)],
      [[0.3, 0.7], columns + 1],
      'float32 finish: one part'
    )
  }
  const given = {
      joint: 'garment',
      part: finished(sides[0], 'selected', 0.3, 0.71),
      rest: finished(sides[1], 'rest', 0.3, 0.7),
      whole
    },
    smooth = join(given, true)
  same(
    [factors(smooth.item), sharedIn(smooth.report)],
    [[0.3, 0.7, 0.3, 0.71], 0],
    'other roughness: two parts'
  )
  same(join(given).note, '', 'other roughness: no hint')
}

// A textured join packs its images in one table, which the smoothed layer must still resolve.
{
  const faces = dome(-1),
    sides = cut(faces, ([, y = 0]) => y > 60),
    [print, other] = ['AAAA', 'BBBB'].map(body => `data:image/png;base64,${body}`),
    /** @type {(found: readonly Faces[number][], region: string, map?: string) => Item} */
    printed = (found, region, map = print) => packet([...found], region, undefined, map),
    /** @type {(item: Item) => readonly unknown[]} */
    maps = item => {
      const {regions} = /** @type {Readonly<{regions: Record<string, {material: {colorMap?: string}}>}>} */ (
        /** @type {unknown} */ (item)
      )
      return item.geometry.parts.map(part => regions[part.region]?.material.colorMap)
    },
    given = {
      joint: 'garment',
      part: printed(sides[0], 'selected'),
      rest: printed(sides[1], 'rest'),
      whole: printed(faces, 'surface')
    },
    plain = join(given),
    smooth = join(given, true),
    mixed = join({...given, part: printed(sides[0], 'selected', other)}, true)

  same([plain.note, maps(plain.item)], [visibleHint, [print, print]], 'textured: default')
  same([maps(smooth.item), sharedIn(smooth.report)], [[print], columns + 1], 'textured: one part')
  same([maps(mixed.item), sharedIn(mixed.report)], [[print, other], 0], 'different textures: two parts')
}
