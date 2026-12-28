import {raiseArms} from '../../src/conform/custom/raised-arms.ts'

/*
 * A stick body in centimetres: a trunk and two arm tubes. The template holds its arms 45 degrees down with a
 * slightly bent elbow. Its two controls turn the upper arm down and the forearm up, as the rig's do.
 */
const body = {around: 12, elbow: 0.4, fore: 30, radius: 3, rings: 20, shoulder: [18, 140], upper: 30},
  rest = -Math.PI / 4,
  names = ['l', 'r'].flatMap(side => [`pose_driver_upperarm_${side}.ry`, `pose_driver_lowerarm_${side}.rz`]),
  /** @typedef {Readonly<{angle: number, bend: number}>} Pose One arm's direction and elbow. */
  /** @type {(from: readonly number[], to: readonly number[], radius: number) => number[]} */
  rings = ([x = 0, y = 0], [endX = 0, endY = 0], radius) => {
    const length = Math.hypot(endX - x, endY - y)
    return Array.from({length: (body.rings + 1) * body.around}, (_value, index) => {
      const along = Math.floor(index / body.around) / body.rings,
        turn = (2 * Math.PI * (index % body.around)) / body.around,
        across = radius * Math.cos(turn)
      return [
        x + (endX - x) * along - (across * (endY - y)) / length,
        y + (endY - y) * along + (across * (endX - x)) / length,
        radius * Math.sin(turn)
      ]
    }).flat()
  },
  /** @type {(left: Pose, right: Pose) => number[]} */
  posed = (left, right) => [
    ...rings([0, 0], [0, 150], 12),
    ...[left, right].flatMap(({angle, bend}, side) => {
      const sign = side === 0 ? 1 : -1,
        [x = 0, y = 0] = body.shoulder,
        elbowX = x + body.upper * Math.cos(angle),
        elbowY = y + body.upper * Math.sin(angle),
        elbow = [sign * elbowX, elbowY],
        wrist = [
          sign * (elbowX + body.fore * Math.cos(angle + bend)),
          elbowY + body.fore * Math.sin(angle + bend)
        ]
      return [rings([sign * x, y], elbow, body.radius), rings(elbow, wrist, body.radius)].flat()
    })
  ],
  part = (body.rings + 1) * body.around,
  /** @type {(tube: number) => number[]} */
  tubeTriangles = tube =>
    Array.from({length: body.rings * body.around}, (_value, at) => {
      const low = tube * part + at,
        next = tube * part + at - (at % body.around) + ((at + 1) % body.around)
      return [low, next, low + body.around, next, next + body.around, low + body.around]
    }).flat(),
  count = 5 * part,
  triangles = Uint32Array.from(Array.from({length: 5}, (_value, tube) => tubeTriangles(tube)).flat()),
  template = {
    base: posed({angle: rest, bend: -body.elbow}, {angle: rest, bend: -body.elbow}),
    jointIds: Uint16Array.from({length: count}, (_value, vertex) => Math.floor(vertex / part)),
    jointNames: ['spine', 'upperarm_l', 'lowerarm_l', 'upperarm_r', 'lowerarm_r'],
    offsets: Uint32Array.from({length: count + 1}, (_value, vertex) => vertex),
    vertexCount: count,
    weights: new Float32Array(count).fill(1)
  },
  /** @typedef {Readonly<{left?: number, right?: number, scale?: number, shift?: number}>} Scan */
  /** @typedef {Readonly<{positions: readonly number[], triangles: readonly number[]}>} Extra */
  /** @type {(height: number, radius: number) => Extra} */
  disc = (height, radius) => {
    const around = 96
    return {
      positions: [
        0,
        height,
        0,
        ...Array.from({length: around}, (_value, step) => [
          radius * Math.cos((2 * Math.PI * step) / around),
          height,
          radius * Math.sin((2 * Math.PI * step) / around)
        ]).flat()
      ],
      // Facing up, as a floor does.
      triangles: Array.from({length: around}, (_value, step) => [
        0,
        1 + ((step + 1) % around),
        1 + step
      ]).flat()
    }
  },
  /** @type {Extra} */
  bare = {positions: [], triangles: []},
  // A thin bar held across the shoulders, reaching farther than the hands.
  bar = {positions: rings([-85, 140], [85, 140], 2), triangles: tubeTriangles(0)},
  /** @type {(scan: Scan, extra?: Extra) => {positions: Float32Array, triangles: Uint32Array}} */
  scanOf = ({left = rest, right = left, scale = 1, shift = 0}, extra = bare) => {
    const positions = posed({angle: left, bend: 0}, {angle: right, bend: 0}).concat(extra.positions)
    return {
      positions: Float32Array.from(positions, (value, at) => scale * (value + (at % 3 === 0 ? shift : 0))),
      triangles: Uint32Array.from([...triangles, ...extra.triangles.map(id => id + count)])
    }
  },
  /** @type {(state: Readonly<ArrayLike<number>>) => {centers: number[], positions: number[]}} */
  evaluate = state => {
    const at = (/** @type {number} */ id) => state[id] ?? 0,
      scale = at(580),
      shift = 100 * at(444),
      [x = 0, y = 0] = body.shoulder
    return {
      centers: [0, 0, 0, x, y, 0, 0, 0, 0, -x, y, 0, 0, 0, 0],
      positions: posed(
        {angle: rest - at(0), bend: at(1) - body.elbow},
        {angle: rest - at(2), bend: at(3) - body.elbow}
      ).map((value, index) => scale * (value + (index % 3 === 0 ? shift : 0)))
    }
  },
  /** @typedef {Readonly<{angles?: object, alignBody?: boolean, free?: number, kind?: number, extra?: Extra}>} Options */
  /** @typedef {Readonly<{state: readonly number[], penalty: readonly number[], rows: readonly (readonly number[])[]}>} Result */
  /** @type {(scan: Scan, options?: Options) => Result} */
  run = (scan, {angles, alignBody = true, free = 1, kind = 0, extra = bare} = {}) => {
    const target = scanOf(scan, extra),
      state = new Float64Array(581),
      values = new Float32Array(609),
      active = new Uint8Array(581).fill(1),
      penalty = new Float64Array(581).fill(5),
      /** @type {number[][]} */
      rows = []
    state[580] = scan.scale ?? 1
    state[444] = (scan.shift ?? 0) / 100
    values.fill(free, 28, 28 + names.length)
    const closest = (/** @type {ArrayLike<number>} */ positions, /** @type {number} */ at) => {
        let distance = Infinity
        for (let id = 0; id < target.positions.length; id += 3) {
          distance = Math.min(
            distance,
            Math.hypot(
              (target.positions[id] ?? 0) - (positions[at] ?? 0),
              (target.positions[id + 1] ?? 0) - (positions[at + 1] ?? 0),
              (target.positions[id + 2] ?? 0) - (positions[at + 2] ?? 0)
            )
          )
        }
        return {distance}
      },
      fit = {alignBody, angles, flip: false, stages: [{kind, values}], target, weld: true},
      pull = raiseArms(template, fit, names, state, evaluate, closest)
    pull(active, penalty, 1, (/** @type {readonly number[]} */ ...row) => {
      rows.push([...row])
    })
    return {penalty: [...penalty], rows, state: [...state.subarray(0, names.length)]}
  },
  /** @type {(passed: boolean, message: string) => void} */
  check = (passed, message) => {
    if (!passed) {
      throw new Error(message)
    }
  },
  /** @type {(result: Result, side: number) => boolean} */
  // The arm's direction is measured at its thick end, so the raise and the elbow are only close.
  isSeeded = ({state}, side) =>
    Math.abs((state[2 * side] ?? 0) + Math.PI / 4) < 0.07 &&
    Math.abs((state[2 * side + 1] ?? 0) - body.elbow) < 0.25,
  /** @type {(result: Result) => boolean} */
  isUntouched = ({penalty, rows, state}) =>
    rows.length === 0 && state.every(value => value === 0) && penalty.every(value => value === 5)

// A T-pose raises both arms, frees only their two upper arm controls and pulls each end to the scan's.
for (const scale of [1, 0.4]) {
  const result = run({left: 0, scale, shift: 3})
  check(isSeeded(result, 0) && isSeeded(result, 1), 'Both arms must start raised.')
  check(
    String([...result.penalty.keys()].filter(id => result.penalty[id] !== 5)) === '0,2',
    'Only the two upper arm controls lose their prior.'
  )
  check(result.rows.length === 2, 'Each arm needs one row.')
  for (const [side, [, x = 0, y = 0, , , nx = 0]] of result.rows.entries()) {
    const sign = side === 0 ? 1 : -1
    check(
      sign * (x / scale - 3) > 75 && Math.abs(y / scale - 140) < 4 && sign * nx > 0.99,
      'A row must pull toward the scan hand.'
    )
  }
}

check(isUntouched(run({})), 'An A-pose scan must be left alone.')
check(isUntouched(run({left: (-70 * Math.PI) / 180})), 'Lowered arms must be left alone.')
for (const degrees of [-70, -85]) {
  check(
    isUntouched(run({left: (degrees * Math.PI) / 180}, {extra: bar})),
    'A bar behind lowered arms must not raise them.'
  )
}
// The synthetic A-pose is the template itself and never seeds, so the arms here are lowered.
check(
  isUntouched(
    run(
      {left: (-70 * Math.PI) / 180},
      {
        extra: {
          positions: [...bar.positions, ...disc(105, 50).positions],
          triangles: [...bar.triangles, ...disc(105, 50).triangles.map(id => id + bar.positions.length / 3)]
        }
      }
    )
  ),
  'A bar over a tutu must not raise lowered arms.'
)
{
  const result = run({left: 0, right: rest})
  check(
    isSeeded(result, 0) && result.state[2] === 0 && result.rows.length === 1,
    'Only the raised arm moves.'
  )
}

// A wide hat reaches farther than the arms and higher than them, but its edge is deep.
check(isUntouched(run({}, {extra: disc(170, 90)})), 'A hat must not count as a raised arm.')
check(run({left: 0}, {extra: disc(0, 100)}).rows.length === 2, 'A floor must not hide a T-pose.')

check(isUntouched(run({left: 0}, {angles: {}})), 'A locked reference pose keeps its start.')
check(isUntouched(run({left: 0}, {alignBody: false})), 'A fit without body alignment keeps its start.')
check(isUntouched(run({left: 0}, {free: 0})), 'Locked arm controls keep their start.')
check(isUntouched(run({left: 0}, {kind: 4})), 'Only a body stage can move the arms.')
