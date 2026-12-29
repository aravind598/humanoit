import assert from 'node:assert/strict'
import test from 'node:test'
import {validateRigMap} from '../../src/rig-preview/map.ts'

const roles = [
  'root',
  'pelvis',
  'chest',
  'head',
  'upperArm',
  'forearm',
  'hand',
  'leftThigh',
  'leftShin',
  'leftFoot',
  'rightThigh',
  'rightShin',
  'rightFoot'
]
const pairs = Object.fromEntries(roles.map((role, id) => [role, {source: id, receiver: id}]))
const map = {
  axis: 'Y-up',
  root: 'translation',
  scale: 1,
  poles: {left: [1, 0, 0], right: [1, 0, 0]},
  pairs
}
const table = {
  nodes: [-1, 0, 1, 2, 2, 4, 5, 1, 7, 8, 1, 10, 11].map((parent, i) => ({
    name: `source-${String(i)}`,
    parent,
    position: [0, -1, 0],
    rotation: [0, 0, 0, 1]
  })),
  joints: roles.map((_, id) => roles.length - 1 - id)
}

await test('pairs use explicit node IDs and cannot reuse one joint', () => {
  assert.equal(validateRigMap(map, table, table).kind, 'valid')
  for (const source of [0, 99]) {
    const result = validateRigMap({...map, pairs: {...pairs, hand: {source, receiver: 6}}}, table, table)
    assert.equal(result.kind, 'invalid')
    assert.equal(result.role, 'hand')
  }
})

await test('scale, pole and helper errors are refused without altering the map or bind tables', () => {
  const original = JSON.stringify({map, table})
  for (const [input, role] of [
    [{...map, axis: 'Z-up'}, 'axis'],
    [{...map, root: 'pelvis'}, 'root'],
    [{...map, scale: 0}, 'scale'],
    [{...map, scale: Infinity}, 'scale'],
    [{...map, scale: 2}, 'leftShin'],
    [{...map, poles: {...map.poles, left: [0, 0, 0]}}, 'poles.left'],
    [{...map, poles: {...map.poles, right: [0, 1, 0]}}, 'poles.right'],
    [{...map, helper: {receiver: 12, split: 1.2}}, 'helper.split']
  ]) {
    const result = validateRigMap(input, table, table)
    assert.equal(result.kind, 'invalid')
    assert.equal(result.role, role)
  }
  assert.equal(JSON.stringify({map, table}), original)
})

const identity = [0, 0, 0, 1]
const shifted = Object.fromEntries(roles.map((role, i) => [role, {source: i, receiver: i + 1}]))
const splitRig = {
  joints: [...table.joints.map(id => id + 1), 14],
  nodes: [
    {parent: -1, position: [0, 0, 0], rotation: identity},
    ...[0, 1, 2, 3, 3, 5, 14, 2, 8, 9, 2, 11, 12].map((parent, i) => ({
      name: `receiver-${String(i)}`,
      parent,
      position: [0, -0.75, 0],
      rotation: i === 0 ? [0, 0, Math.SQRT1_2, Math.SQRT1_2] : identity
    })),
    {parent: 6, position: [0, -0.25, 0], rotation: identity}
  ]
}
const withHelper = {
  ...map,
  pairs: shifted,
  scale: 0.75,
  poles: {left: [0, 1, 0], right: [0, 1, 0]},
  helper: {receiver: 14, split: 0.5}
}

await test('a rotated receiver preserves the 13 correspondences, independent of map and skin order', () => {
  const source = table
  for (const split of [0, 0.5, 1]) {
    const helper = {receiver: 14, split}
    const reversed = Object.fromEntries(Object.entries(shifted).toReversed())
    const input = {...withHelper, helper, pairs: reversed}
    const before = JSON.stringify({source, input, splitRig})
    const result = validateRigMap(input, source, splitRig)
    assert.equal(result.kind, 'valid')
    assert.deepEqual(result.map, {...withHelper, helper})
    assert.equal(Object.isFrozen(result.map.pairs.hand), true)
    assert.equal(Object.isFrozen(input.pairs.hand), false)
    assert.equal(JSON.stringify({source, input, splitRig}), before)
  }
})

await test('missing, extra, repeated and non-numeric matches name the field', () => {
  const missing = Object.fromEntries(Object.entries(pairs).toSpliced(6, 1))
  for (const [entries, role] of [
    [missing, 'pairs.hand'],
    [{...pairs, extra: {source: 15, receiver: 15}}, 'pairs'],
    [{...pairs, head: {source: '3', receiver: 3}}, 'pairs.head.source'],
    [{...pairs, head: {source: 3, receiver: 1}}, 'head'],
    [{...pairs, head: {source: 3, receiver: 1.1}}, 'pairs.head.receiver']
  ]) {
    const result = validateRigMap({...map, pairs: entries}, table, table)
    assert.equal(result.kind, 'invalid')
    assert.equal(result.role, role)
    if (role === 'head') {
      assert.equal(result.reason, 'receiver joint is assigned twice')
    } else if (role === 'pairs') {
      assert.equal(result.reason, 'Unexpected field in joint map')
    } else {
      assert.match(result.reason, /integer/u)
    }
  }
})

await test('world poles, helper axis and split, skin membership and ancestry are checked before playback', () => {
  const invalidInputs = [
    [{...withHelper, poles: map.poles}, 'poles.left'],
    [{...withHelper, helper: undefined}, 'hand'],
    [{...withHelper, helper: {receiver: 14, split: -0.01}}, 'helper.split'],
    [{...withHelper, helper: {receiver: 4, split: 0.5}}, 'helper']
  ]
  for (const [input, role] of invalidInputs) {
    const result = validateRigMap(input, table, splitRig)
    assert.equal(result.kind, 'invalid')
    assert.equal(result.role, role)
  }
  const omitted = {...splitRig, joints: splitRig.joints.filter(id => id !== 7)}
  assert.deepEqual(validateRigMap(withHelper, table, omitted), {
    kind: 'invalid',
    role: 'hand',
    reason: 'receiver node is outside the selected skin'
  })
  const ambiguous = {...splitRig, joints: [...splitRig.joints, 7]}
  assert.deepEqual(validateRigMap(withHelper, table, ambiguous), {
    kind: 'invalid',
    role: 'hand',
    reason: 'receiver joint is assigned twice'
  })
})

await test('invalid parent, outer cycle, bind and limb failures identify the role without changing inputs', () => {
  /** @type {readonly [number,{parent?:number,position?:number[],rotation?:number[]},string][]} */
  const failures = [
    [0, {parent: 0}, 'root'],
    [0, {position: [1, 0, 0]}, 'root'],
    [3, {parent: 10}, 'chest'],
    [14, {position: [0, 0, 1]}, 'helper'],
    [6, {position: [0, 0, 0]}, 'forearm'],
    [10, {position: [0, 0, 0]}, 'leftShin'],
    [11, {rotation: [0, 0, 0, 0]}, 'rightThigh'],
    [12, {position: [0, -0.5, 0]}, 'rightShin'],
    [7, {position: [0, Number.NaN, 1]}, 'hand'],
    [5, {rotation: [0, 0, Infinity, 1]}, 'upperArm']
  ]
  for (const [id, edit, role] of failures) {
    const nodes = splitRig.nodes.slice()
    const node = nodes.at(id)
    assert.ok(node)
    nodes[id] = {...node, ...edit}
    const receiver = {...splitRig, nodes}
    const before = JSON.stringify({receiver, withHelper, table})
    const result = validateRigMap(withHelper, table, receiver)
    assert.equal(result.kind, 'invalid')
    assert.equal(result.role, role)
    assert.equal(JSON.stringify({receiver, withHelper, table}), before)
  }
})
