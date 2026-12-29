import {garmentFrames} from '../../src/clothing/garment-frame.ts'
import {Box3, BoxGeometry, BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, Vector3} from 'three'
import {bindOffset, poseAttachment} from '../../src/clothing/surface-pose.ts'
import {overlapStatus, reportOverlap, seatSkin} from '../../src/clothing/rigid-seat.ts'
import assert from 'node:assert/strict'
import {bodyColliders} from '../../src/clothing/cloth-contact.js'
import {project} from '../../src/clothing/stretch-fit.js'
import {supportsTool} from '../../src/clothing/definitions.js'

// The body is a box; a small triangle lies behind its front face by a chosen depth, in metres.
const box = {
    block: 0.0136,
    centre: 0,
    edge: 0.02,
    grid: 1e-5,
    height: 0.5,
    thickness: 0.2,
    wall: 0.1,
    width: 0.3
  },
  corners = new BoxGeometry(box.width, box.height, box.thickness).toNonIndexed().getAttribute('position'),
  depths = {deep: 0.06, least: 0.001, under: 0.0004},
  /** @type {(depth: number) => Float32Array} */
  faceAt = depth => {
    const {centre, edge, wall} = box,
      front = wall - depth
    return Float32Array.from([centre, centre, front, edge, centre, front, centre, edge, front])
  },
  frame = {positions: Float32Array.from(corners.array)},
  hull = {triangles: Uint32Array.from({length: corners.count}, (unused, index) => index)},
  // A layer showing a copy of the coordinates, and that copy.
  /** @type {(coords: ArrayLike<number>) => {group: Group, points: Float32Array, geometry: BufferGeometry}} */
  layerOf = coords => {
    const points = Float32Array.from(coords),
      geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(points, 3))
    return {group: new Group().add(new Mesh(geometry)), points, geometry}
  },
  overlaps = {
    eighteen: 0.018,
    five: 0.005,
    outside: -0.001,
    sixty: 0.06,
    ten: 0.01,
    twelve: 0.012,
    twentyFour: 0.024,
    two: 0.002
  },
  prop = {type: 'projectProp'},
  shoes = {type: 'projectShoes'}

// The fitting that follows never moves a rigid object, and measuring it does not either.
for (const depth of Object.values(overlaps)) {
  const {group, points} = layerOf(faceAt(depth))
  project(seatSkin(prop, hull, frame), points)
  reportOverlap(prop, group, hull, frame)
  assert.deepEqual(points, faceAt(depth))
}

// A sunk block keeps its thickness.
{
  const bounds = new Box3(),
    {group, points} = layerOf([...faceAt(overlaps.ten), ...faceAt(overlaps.ten - box.block)])
  project(seatSkin(prop, hull, frame), points)
  reportOverlap(prop, group, hull, frame)
  bounds.setFromArray(points)
  assert.ok(Math.abs(bounds.max.z - bounds.min.z - box.block) < box.grid)
}

// Other layers get the body's own skin, are moved out of it and report nothing.
{
  const {group, points} = layerOf(faceAt(depths.deep)),
    tree = seatSkin(shoes, hull, frame)
  assert.partialDeepStrictEqual(bodyColliders(hull, frame), [{tree}])
  project(tree, points)
  reportOverlap(shoes, group, hull, frame)
  assert.notDeepEqual(points, faceAt(depths.deep))
  assert.deepEqual(group.userData, {})
}

// The status names whole millimetres from 1 mm and is cleared under that.
{
  const {group, points} = layerOf(faceAt(overlaps.eighteen))
  reportOverlap(prop, group, hull, frame)
  assert.equal(overlapStatus({group}), 'Overlaps body 18 mm')
  points.set(faceAt(depths.least))
  reportOverlap(prop, group, hull, frame)
  assert.equal(overlapStatus({group}), 'Overlaps body 1 mm')
  points.set(faceAt(depths.under))
  reportOverlap(prop, group, hull, frame)
  assert.deepEqual(group.userData, {})
  assert.equal(overlapStatus({group}), undefined)
}

// A rigid object can be selected, but never pulled or pinned: that would bend it.
assert.deepEqual(
  ['select', 'pull', 'pin'].map(tool => Boolean(supportsTool(prop, tool))),
  [true, false, false]
)

// One approved face on the second part. A matching display name cannot authorize another owner.
const site = {owner: 'strip', version: 'v1', part: 1, triangle: 0, region: 'cloth', sites: [0, 1, 2]},
  trial = () => {
    const part = {region: 'cloth', positions: [0, 0, 0, 22, 0, 0, 0, 22, 0], indices: [0, 1, 2]},
      item = {
        id: site.owner,
        type: 'projectGarment',
        geometry: {version: 1, parts: [globalThis.structuredClone(part), part]},
        regions: {cloth: {fit: {scale: 100}, material: {color: 'blue'}}}
      },
      cut = {
        positions: Float32Array.from([...part.positions, ...part.positions], v => 0.001 * v),
        indices: Uint32Array.of(0, 1, 2, 3, 4, 5),
        regions: Array.from({length: 6}, () => 'cloth')
      },
      {group, points, geometry} = layerOf(cut.positions),
      mesh = group.children.at(0),
      live = {item, cut, group, mesh, positions: points},
      outfit = {items: [item], version: site.version},
      reader = garmentFrames(() => live.item),
      read = reader.review,
      resolve = () => outfit
    assert.ok(mesh instanceof Mesh)
    geometry.setIndex(new BufferAttribute(cut.indices, 1))
    reader.connect(group, mesh, cut, points)
    reader.finish()
    const result = read(site, resolve)
    assert.ok(result.kind === 'reviewed')
    return {live, outfit, read, resolve, sample: result.sample, points, geometry}
  }

{
  const {sample, points, live} = trial()
  assert.equal(sample().kind, 'ready')
  points.set([0.01, 0.02, 0.03, 0.01, 0.02, 0.03, 0.01, 0.04, 0.03], 9)
  assert.equal(sample().kind, 'unavailable')
  points.set([0.01, 0.02, 0.03, 0.03, 0.02, 0.03, 0.01, 0.04, 0.03], 9)
  const moved = sample()
  assert.ok(moved.kind === 'ready')
  const origin = new Vector3().applyMatrix4(moved.transform)
  assert.ok(origin.distanceTo(new Vector3(0.01, 0.02, 0.03)) < 1e-7)
  assert.equal(moved.transform.determinant(), 1)
  live.item.regions.cloth.material.color = 'red'
  assert.equal(sample().kind, 'ready')
  live.item.regions.cloth.fit.scale = 90
  assert.equal(sample().kind, 'unavailable')
}

{
  const {read, resolve} = trial()
  for (const bad of [
    {part: -1},
    {part: 2},
    {triangle: 2},
    {owner: 'copy'},
    {version: 'stale'},
    {region: 'other'},
    {sites: [0, 0, 1]},
    {sites: [0, 2, 1]},
    {sites: [0, 1, 3]},
    {sites: [0, 1, 1.5]},
    {sites: [0, 1]}
  ]) {
    assert.equal(read({...site, ...bad}, resolve).kind, 'unavailable')
  }
}

// A moving, shearing triangle carries an offset square. All four corners have known rigid targets.
{
  const {sample, points, live} = trial(),
    before = globalThis.structuredClone(live.item),
    badge = [-0.011, 0.011].flatMap(x => [-0.011, 0.011].map(y => new Vector3(x, y, 0.006)))
  for (const axis of [new Vector3(0, 1, 0), new Vector3(1, 0, 0)]) {
    for (const t of [0, 0.25, 0.5, 0.75, 1, 0.75, 0.5, 0.25, 0]) {
      const delta = new Vector3(0.008 * t, 0 - 0.006 * t, 0.004 * t),
        angle = (t * Math.PI) / 3,
        a = new Vector3(0.022 + 0.006 * t, 0, 0).applyAxisAngle(axis, angle).add(delta),
        b = new Vector3(0.003 * t, 0.022 + 0.005 * t, 0).applyAxisAngle(axis, angle).add(delta)
      points.set([...delta, ...a, ...b], 9)
      const pose = sample()
      assert.ok(pose.kind === 'ready')
      const moved = []
      for (const p of badge) {
        moved.push(p.clone().applyMatrix4(pose.transform))
      }
      for (const [i, p] of badge.entries()) {
        const actual = moved.at(i)
        assert.ok(actual)
        assert.ok(actual.distanceTo(p.clone().applyAxisAngle(axis, angle).add(delta)) < 0.0001)
        for (let j = i + 1; j < badge.length; j += 1) {
          const other = moved.at(j),
            q = badge.at(j)
          assert.ok(other && q)
          assert.ok(Math.abs(actual.distanceTo(other) / p.distanceTo(q) - 1) <= 0.01)
        }
      }
    }
  }
  assert.deepEqual(live.item, before)
  assert.deepEqual(points, live.cut.positions)
}

{
  const {sample, read, resolve, points, live} = trial()
  for (const y of [0, 1e-9, Number.NaN, Number.POSITIVE_INFINITY]) {
    points[16] = y
    const copy = points.slice()
    assert.equal(sample().kind, 'unavailable')
    assert.equal(read(site, resolve).kind, 'unavailable')
    assert.deepEqual(points, copy)
    points.set(live.cut.positions)
    assert.equal(sample().kind, 'ready')
  }
  // The two diagonal edges are exactly perpendicular. Any turn passes, on review too.
  const a = 0.016,
    b = a * Math.tan(Math.PI / 18000)
  points.set([0, 0, 0, a, a, 0, -a, a, 0], 9)
  assert.equal(sample().kind, 'ready')
  points.set([0, 0, 0, -a, a, 0, -a, -a, 0], 9)
  assert.equal(sample().kind, 'ready')
  assert.equal(read(site, resolve).kind, 'reviewed')
  points.set(live.cut.positions)
  assert.equal(sample().kind, 'ready')
  points.set([0, 0, 0, b, a, 0, -a, b, 0], 9)
  assert.equal(sample().kind, 'ready')
  live.cut.indices[4] = 3
  assert.equal(sample().kind, 'unavailable')
}
{
  const {sample, live, outfit, points, geometry, read, resolve} = trial()
  outfit.items.push(live.item)
  assert.equal(sample().kind, 'unavailable')
  outfit.items.length = 0
  assert.equal(sample().kind, 'unavailable')
  outfit.items.push(globalThis.structuredClone(live.item))
  assert.equal(sample().kind, 'unavailable')
  outfit.items[0] = live.item
  outfit.version = 'v2'
  assert.equal(sample().kind, 'unavailable')
  outfit.version = site.version
  geometry.setAttribute('position', new BufferAttribute(points.slice(), 3))
  assert.equal(sample().kind, 'unavailable')
  geometry.setAttribute('position', new BufferAttribute(points, 3))
  assert.equal(sample().kind, 'ready')
  const part = live.item.geometry.parts.at(0)
  assert.ok(part)
  part.positions[0] = 1
  assert.equal(sample().kind, 'unavailable')
  outfit.version = 'v3'
  assert.equal(read({...site, version: outfit.version}, resolve).kind, 'unavailable')
  outfit.version = site.version
  part.positions[0] = 0
  live.group.clear()
  assert.equal(sample().kind, 'unavailable')
}

// Bind a rigid decoration in a non-neutral frame. Repeated final parent samples must not
// compound joint pose, scale its geometry, or modify an unrelated layer.
{
  const {sample, points, live, outfit} = trial(),
    neutral = Float32Array.of(0.011, 0.012, 0.005, 0.023, 0.012, 0.005, 0.011, 0.024, 0.005),
    child = layerOf(neutral),
    sibling = layerOf(neutral),
    original = neutral.slice(),
    offset = new Matrix4().makeRotationZ(Math.PI / 9).setPosition(0.002, -0.001, 0.004),
    axis = new Vector3(0, 1, 0),
    childId = {...globalThis.structuredClone(live.item), id: 'decoration', type: 'projectProp'},
    neighborId = {...globalThis.structuredClone(live.item), id: 'neighbor', type: 'projectProp'},
    source = globalThis.structuredClone(live.item),
    /** @type {(amount: number) => Matrix4} */
    move = amount => {
      const theta = (amount * Math.PI) / 3,
        shift = new Vector3(0.008 * amount, -0.004 * amount, 0.006 * amount),
        transform = new Matrix4().makeRotationAxis(axis, theta).setPosition(shift),
        a = new Vector3().add(shift),
        b = new Vector3(0.022 + 0.004 * amount, 0, 0).applyMatrix4(transform),
        c = new Vector3(0.002 * amount, 0.022, 0).applyMatrix4(transform)
      points.set([...a, ...b, ...c], 9)
      return transform
    }
  const parentAtBind = move(1),
    sampledBind = sample()
  assert.ok(sampledBind.kind === 'ready')
  const displayedChild = parentAtBind.clone().multiply(offset),
    binding = bindOffset(sampledBind.transform, displayedChild)
  assert.ok(binding.kind === 'bound')
  for (const order of [
    [live.item, childId, neighborId],
    [childId, neighborId, live.item]
  ]) {
    // The parent sample is taken after the caller's final solve, in either wardrobe order.
    outfit.items.splice(0, outfit.items.length, ...order)
    for (const amount of [1, 0.75, 0.5, 0.25, 0, 0.25, 0.5, 0.75, 1]) {
      const expected = move(amount).multiply(offset),
        parentBefore = points.slice(),
        parentFrame = sample()
      assert.ok(parentFrame.kind === 'ready')
      const posed = poseAttachment(parentFrame.transform, binding.restOffset, neutral)
      assert.ok(posed.kind === 'posed')
      assert.notEqual(posed.positions, child.points)
      assert.notEqual(posed.positions, neutral)
      child.points.set(posed.positions)
      child.geometry.computeBoundingBox()
      child.geometry.computeVertexNormals()
      for (let i = 0; i < neutral.length; i += 3) {
        const target = new Vector3().fromArray(neutral, i).applyMatrix4(expected),
          actual = new Vector3().fromArray(child.points, i)
        assert.ok(actual.distanceTo(target) < 1e-7)
      }
      assert.ok(
        Math.abs(
          new Vector3().fromArray(child.points).distanceTo(new Vector3().fromArray(child.points, 3)) - 0.012
        ) < 1e-7
      )
      assert.deepEqual(points, parentBefore)
      assert.deepEqual(neutral, original)
      assert.deepEqual(sibling.points, original)
      assert.deepEqual(live.item, source)
    }
  }
  const lastGood = child.points.slice()
  points.copyWithin(12, 9, 12)
  assert.equal(sample().kind, 'unavailable')
  assert.deepEqual(child.points, lastGood)
  move(1)
  const recovered = sample()
  assert.ok(recovered.kind === 'ready')
  const pose = poseAttachment(recovered.transform, binding.restOffset, neutral)
  assert.ok(pose.kind === 'posed')
  assert.deepEqual(pose.positions, lastGood)
}

// A valid-looking decomposed quaternion is insufficient: tiny shear over the specified
// orthogonality tolerance, perspective, scaling and reflection must all refuse.
{
  const identity = new Matrix4(),
    perspective = new Matrix4(),
    tinyPerspective = new Matrix4(),
    badHomogeneous = new Matrix4(),
    infinite = new Matrix4(),
    rest = Float32Array.of(0, 0, 0, 0.01, 0, 0, 0, 0.01, 0),
    bound = bindOffset(identity, identity)
  assert.ok(bound.kind === 'bound')
  perspective.elements[3] = 0.01
  tinyPerspective.elements[3] = 5e-7
  badHomogeneous.elements[15] = 1 + 5e-7
  infinite.elements[12] = Number.POSITIVE_INFINITY
  for (const invalid of [
    new Matrix4().makeScale(1.01, 1, 1),
    new Matrix4().makeScale(-1, 1, 1),
    new Matrix4().makeScale(0, 1, 1),
    new Matrix4().makeShear(0.1, 0, 0, 0, 0, 0),
    new Matrix4().makeShear(1.5e-6, 0, 0, 0, 0, 0),
    perspective,
    tinyPerspective,
    badHomogeneous,
    infinite
  ]) {
    assert.equal(bindOffset(invalid, identity).kind, 'unavailable')
    assert.equal(bindOffset(identity, invalid).kind, 'unavailable')
    assert.equal(poseAttachment(invalid, bound.restOffset, rest).kind, 'unavailable')
  }
  assert.equal(bindOffset(new Matrix4().makeShear(0.5e-6, 0, 0, 0, 0, 0), identity).kind, 'bound')
  const translated = new Matrix4().makeTranslation(11, 0, 0)
  assert.equal(bindOffset(translated, translated).kind, 'bound')
  assert.equal(bindOffset(identity, translated).kind, 'unavailable')
  assert.equal(poseAttachment(identity, bound.restOffset, new Float32Array(120000)).kind, 'posed')
  assert.equal(
    poseAttachment(identity, {...bound.restOffset, translation: [11, 0, 0]}, rest).kind,
    'unavailable'
  )
  assert.equal(
    poseAttachment(identity, {...bound.restOffset, rotation: [0, 0, 0, 2]}, rest).kind,
    'unavailable'
  )
  for (const bad of [
    [],
    [0, 0],
    [Number.NaN, 0, 0],
    [1e40, 0, 0],
    {length: -3},
    {length: 3.5},
    {length: Number.POSITIVE_INFINITY},
    {length: 120003}
  ]) {
    assert.equal(poseAttachment(identity, bound.restOffset, bad).kind, 'unavailable')
  }
}
