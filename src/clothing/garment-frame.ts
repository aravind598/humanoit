import {isFields} from './rigid-seat.ts'
import {meshComparison, sameComparison} from './mesh-snapshot.js'
import {z} from 'zod'
import {BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, Vector3} from 'three'

type Points = Readonly<ArrayLike<number>>
type Corners = readonly [number, number, number]

// All positions are in metres. Tiny edges and near-straight angles amplify solver noise.
const minEdge = 1e-6,
  minSine = 1e-4,
  basis = (points: Points, corners: Corners): Matrix4 | undefined => {
    const [a, b, c] = corners
    if (!corners.every(i => Number.isSafeInteger(i) && i >= 0 && 3 * i + 2 < points.length)) {
      return undefined
    }
    const origin = new Vector3().fromArray(points, 3 * a),
      u = new Vector3().fromArray(points, 3 * b).sub(origin),
      v = new Vector3().fromArray(points, 3 * c).sub(origin),
      n = new Vector3().crossVectors(u, v),
      ab = u.length(),
      ac = v.length(),
      bc = u.distanceTo(v),
      sine = n.length() / Math.max(ab * ac, ac * bc, ab * bc)
    if (!Number.isFinite(sine) || Math.min(ab, ac, bc) <= minEdge || sine <= minSine) {
      return undefined
    }
    const x = u.normalize(),
      z = n.normalize(),
      y = new Vector3().crossVectors(z, x)
    return new Matrix4().makeBasis(x, y, z).setPosition(origin)
  }

const index = z.int().nonnegative().max(39999),
  ordered = z.tuple([index, index, index]).readonly(),
  face = z
    .strictObject({
      owner: z.string().min(1).max(80),
      region: z.string().min(1).max(40),
      version: z.string().min(1).max(128),
      part: z.int().nonnegative().max(23),
      triangle: z.int().nonnegative().max(79999),
      sites: ordered
    })
    .readonly()

type Face = z.infer<typeof face>
const pickedFace = face.unwrap().omit({version: true})
type Picked = Omit<Face, 'version'>
interface Part {
  readonly region: string
  readonly positions: readonly number[]
  readonly indices: readonly number[]
}
interface Owner {
  readonly id: string
  readonly type: string
  readonly geometry: {readonly version: number; readonly parts: readonly Part[]}
  readonly regions: Readonly<Partial<Record<string, {readonly fit: unknown}>>>
  readonly drape?: unknown
}
interface Live {
  readonly item: Owner
  readonly group: unknown
  readonly mesh: unknown
  readonly cut: {readonly positions: Points; readonly indices: Points; readonly regions: readonly string[]}
  readonly positions: Points
}
type Outfit = () => {readonly version: string; readonly items: readonly {readonly id: string}[]}
interface Refusal {
  readonly kind: 'unavailable'
  readonly reason: string
}
type Motion = Refusal | {readonly kind: 'ready'; readonly transform: Matrix4}
type Review = Refusal | {readonly kind: 'reviewed'; readonly sample: (displayed?: Points) => Motion}

const owns = (geometry: unknown, positions: Points, indices: Points): boolean => {
    if (!(geometry instanceof BufferGeometry)) {
      return false
    }
    const attribute: unknown = geometry.getAttribute('position')
    return (
      attribute instanceof BufferAttribute &&
      attribute.itemSize === 3 &&
      attribute.array === positions &&
      geometry.getIndex()?.array === indices
    )
  },
  refuse = (reason: string): Refusal => ({kind: 'unavailable', reason}),
  // Snapshot only the authored data that controls placement. Paint and selection can change.
  revision = (item: Owner): unknown => {
    const {id, geometry, regions, drape} = item,
      fit = Object.keys(regions).map(id => [id, regions[id]?.fit])
    return meshComparison({wardrobe: {items: [{id, geometry, fit, drape}]}})
  },
  // A material group may combine several parts. The cut preserves vertex order, not face order.
  groupedIndex = (parts: readonly Part[], site: Pick<Face, 'part' | 'region' | 'triangle'>): number => {
    const sizes = new Map<string, number>()
    let slot = 3 * site.triangle
    for (const [i, p] of parts.entries()) {
      sizes.set(p.region, (sizes.get(p.region) ?? 0) + p.indices.length)
      if (i < site.part && p.region === site.region) {
        slot += p.indices.length
      }
    }
    for (const [region, count] of sizes) {
      if (region === site.region) {
        break
      }
      slot += count
    }
    return slot
  },
  // The inverse of groupedIndex, for a face hit on the displayed mesh.
  faceOf = ({item, cut}: Pick<Live, 'item' | 'cut'>, faceIndex: number): Picked | undefined => {
    const region = cut.regions.at(cut.indices[3 * faceIndex] ?? Number.NaN),
      {parts} = item.geometry
    for (const [part, {indices, region: own}] of parts.entries()) {
      if (region !== undefined && own === region) {
        const triangle = faceIndex - groupedIndex(parts, {part, region, triangle: 0}) / 3,
          sites = ordered.safeParse(indices.slice(3 * triangle, 3 * triangle + 3))
        if (triangle >= 0 && sites.success) {
          return {owner: item.id, region, part, triangle, sites: sites.data}
        }
      }
    }
    return undefined
  },
  cornersOf = (site: Face, source: Live): Corners | undefined => {
    const {part, triangle, region, sites} = site,
      {item, cut} = source,
      {parts} = item.geometry,
      selected = parts.at(part)
    if (
      !selected ||
      selected.region !== region ||
      !Object.hasOwn(item.regions, region) ||
      !sites.every(
        (v, j) => selected.indices.at(3 * triangle + j) === v && 3 * v + 2 < selected.positions.length
      )
    ) {
      return undefined
    }
    const slot = groupedIndex(parts, site),
      offset = parts.slice(0, part).reduce((n, p) => n + p.positions.length / 3, 0),
      [a, b, c] = sites,
      corners: Corners = [offset + a, offset + b, offset + c]
    if (
      !corners.every(
        (v, j) =>
          cut.indices[slot + j] === v &&
          cut.regions.at(v) === region &&
          [0, 1, 2].every(
            d =>
              cut.positions[3 * v + d] ===
              Math.fround((selected.positions.at(3 * (v - offset) + d) ?? Number.NaN) * 0.001)
          )
      )
    ) {
      return undefined
    }
    return corners
  },
  // Never take caller-supplied pose buffers. Check that the solved cut still owns the displayed mesh.
  current = (live: Live, site: Face, resolve: Outfit): boolean => {
    const {item, cut, mesh, positions, group} = live,
      {version, items} = resolve(),
      matches = items.filter(o => o.id === site.owner)
    return (
      mesh instanceof Mesh &&
      mesh.parent === group &&
      version === site.version &&
      matches.length === 1 &&
      matches.at(0) === item &&
      owns(mesh.geometry, positions, cut.indices) &&
      positions.length === cut.positions.length
    )
  }

// Only accept native normalized mesh data. The fit and source values are compared by value below.
function garment(item: unknown): item is Owner {
  if (
    !isFields(item) ||
    item.type !== 'projectGarment' ||
    typeof item.id !== 'string' ||
    !isFields(item.geometry) ||
    item.geometry.version !== 1 ||
    !Array.isArray(item.geometry.parts) ||
    !isFields(item.regions)
  ) {
    return false
  }
  const parts: readonly unknown[] = item.geometry.parts
  return (
    parts.length <= 24 &&
    parts.every(
      p =>
        isFields(p) &&
        typeof p.region === 'string' &&
        Array.isArray(p.positions) &&
        Array.isArray(p.indices) &&
        p.positions.length <= 120000 &&
        p.indices.length <= 240000
    ) &&
    Object.values(item.regions).every(region => isFields(region))
  )
}
interface Reader {
  readonly begin: () => boolean
  readonly finish: () => void
  readonly disconnect: () => void
  readonly connect: (group: unknown, mesh: unknown, cut: unknown, positions: unknown) => void
  readonly review: (request: unknown, resolve: Outfit) => Review
}

function reviewFace(read: () => Live | undefined, request: unknown, resolve: Outfit): Review {
  const parsed = face.safeParse(request),
    original = read()
  if (!parsed.success || !original || !current(original, parsed.data, resolve)) {
    return refuse('Choose a current worn garment face.')
  }
  const {data: site} = parsed,
    corners = cornersOf(site, original)
  if (!corners) {
    return refuse('Choose the ordered corners of the reviewed triangle.')
  }
  const rest = basis(original.cut.positions, corners)
  if (!rest) {
    return refuse('The rest triangle has no stable frame.')
  }
  const inverse = rest.clone().invert()
  const sample = (displayed?: Points): Motion => {
    const live = read()
    if (
      !live ||
      live.item !== original.item ||
      live.cut !== original.cut ||
      !current(live, site, resolve) ||
      !cornersOf(site, live)
    ) {
      return refuse('The surface changed. Review the attachment again.')
    }
    const next = basis(displayed ?? live.positions, corners)
    if (!next) {
      return refuse('The moving triangle has no stable frame.')
    }
    const transform = next.multiply(inverse)
    // Inversion rounds the affine row of a tilted face. The pose reader requires it exactly.
    transform.elements[15] = 1
    return {kind: 'ready', transform}
  }
  const first = sample()
  return first.kind === 'unavailable' ? first : {kind: 'reviewed', sample}
}

// Unreviewed: names a clicked triangle of the current cut for `review` to check. Set on the
// group, so the solver's instance type and its callers stay as they are.
const publishPicker = (group: unknown, itemOf: () => unknown, cutOf: () => Live['cut'] | undefined): void => {
  if (group instanceof Group) {
    group.userData['faceAt'] = (faceIndex: number): Picked | undefined => {
      const item = itemOf(),
        cut = cutOf()
      return cut && garment(item) ? faceOf({item, cut}, faceIndex) : undefined
    }
  }
}

/**
 * Connect a garment cut once at build time. Review by worn ID, outfit version, region,
 * zero-based part and triangle, and three ordered part-local vertex indices. The resolver
 * must read the current wardrobe on every sample. Rebuilds invalidate the old reader.
 *
 * Sample after the garment update. The matrix maps rest points to posed points (model-space
 * metres) at any turn; only a degenerate triangle refuses. No posed points are written here.
 * @param {() => unknown} itemOf - Retrieves the current normalized layer from the solver.
 * @returns {Reader} The cut connection and read-only face review operations.
 */
function garmentFrames(itemOf: () => unknown): Reader {
  let active: (Omit<Live, 'item'> & {readonly stamp: unknown}) | undefined,
    ready = false
  const connect: Reader['connect'] = (group, mesh, cut, positions) => {
      active = undefined
      ready = false
      publishPicker(group, itemOf, () => active?.cut)
      const item = itemOf()
      if (
        garment(item) &&
        isFields(cut) &&
        cut.positions instanceof Float32Array &&
        cut.indices instanceof Uint32Array &&
        Array.isArray(cut.regions) &&
        positions instanceof Float32Array
      ) {
        const {indices, regions, positions: rest} = cut
        active = {group, mesh, positions, cut: {indices, regions, positions: rest}, stamp: revision(item)}
      }
    },
    read = (): Live | undefined => {
      const item = itemOf()
      if (!ready || !active || !garment(item) || sameComparison(active.stamp, revision(item)) !== true) {
        return undefined
      }
      return {...active, item}
    },
    review: Reader['review'] = (request, resolve) => reviewFace(read, request, resolve)
  return {
    connect,
    review,
    begin: (): boolean => {
      const interrupted = active !== undefined && !ready
      ready = false
      return interrupted
    },
    finish: (): void => {
      ready = true
    },
    disconnect: (): void => {
      active = undefined
    }
  }
}

export {garmentFrames, pickedFace}
