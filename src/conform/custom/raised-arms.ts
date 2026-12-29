import {influenceOf, scanSurface} from './missed-scan.ts'

/*
 * The scan fit starts from the rig's A-pose. A T-pose scan's arms are then never matched, and the template
 * arms fold into the torso. For each arm the scan holds clearly higher than the template, this starts the
 * upper arm and elbow raised and keeps the arm's end pulled toward the scan's. Lengths are centimetres.
 */
type Numbers = Readonly<ArrayLike<number>>
type Template = Readonly<{base: Numbers; jointNames: readonly string[]; vertexCount: number}>
type Stage = Readonly<{kind: number; values: Numbers}>
type Fit = Readonly<{
  alignBody?: unknown
  angles?: unknown
  flip?: unknown
  stages: readonly Stage[]
  target: unknown
  weld?: unknown
}>
/** Solver values such as the state and the penalties, edited in place. */
type Values = Numbers & Readonly<{fill: (value: number, start: number, end: number) => unknown}>
type State = Numbers & Readonly<{set: (values: Numbers, at?: number) => void; slice: () => State}>
type Evaluate = (state: State) => Readonly<{centers: Numbers; positions: Numbers}>
/** The closest scan point of a position, with its `distance`. */
type Closest = (positions: Numbers, at: number) => unknown
/** Keeps the seeded arms' ends on the scan's for one solver iteration. */
type Pull = (active: Numbers, penalty: Values, icp: unknown, add: unknown) => void
/** Direction of an arm from its shoulder, and how deep its far end is for its length. */
type Reach = Readonly<{angle: number; depth: number; out: number}>
type Arm = Readonly<{elbow: number; raise: number; shoulderX: number; shoulderY: number; sign: number}>
type Seed = Readonly<{distance: number; positions: Numbers; state: State}>
/** One seeded arm: its raise control and the template vertex pulled to a scan point. */
type Row = Readonly<{
  control: number
  goal: readonly [number, number, number]
  normal: readonly [number, number]
  vertex: number
}>
type Scene = Readonly<{
  body: Template
  closest: Closest
  points: Numbers
  rest: ReturnType<Evaluate>
  evaluate: Evaluate
  state: State
}>

const axes = 3,
  // Body controls start at this index of a stage's values.
  controls = 28,
  // Solver state: shoulder translation (metres) and body scale.
  translation = 444,
  bodyScale = 580,
  // A scan arm this much above the template's is missed by the fit.
  minRaise = (40 * Math.PI) / 180,
  elbows = [0, 0.2, 0.4, 0.6, 0.8],
  // Points this close to the farthest one sideways are the arm's end.
  band = 0.95,
  // A deeper end is a hat, skirt or floor, not a hand.
  maxDepth = 0.35,
  // A hanging arm passes this share of its length outside the shoulder, between these depths below it.
  beside = 0.02,
  waistTop = 0.4,
  waistBottom = 0.65,
  // A seeded pose must at least halve the arm's distance to the scan.
  gain = 0.5,
  none = 0,
  valueAt = (values: Numbers, at: number): number => values[at] ?? none,
  isObject = (value: unknown): value is object => typeof value === 'object' && value !== null,
  isCall = (value: unknown): value is (...args: readonly unknown[]) => unknown => typeof value === 'function',
  isTemplate = (value: unknown): value is Template =>
    isObject(value) && 'base' in value && 'jointNames' in value && 'vertexCount' in value,
  isFit = (value: unknown): value is Fit => isObject(value) && 'stages' in value && 'target' in value,
  // Triangle corners of the welded scan without its stand.
  corners = (fit: Fit): Numbers => {
    const surface: unknown = scanSurface(fit.target, fit.weld === true, fit.flip === true)
    if (
      !isObject(surface) ||
      !('positions' in surface) ||
      !('triangles' in surface) ||
      !(surface.positions instanceof Float32Array) ||
      !(surface.triangles instanceof Uint32Array || surface.triangles instanceof Int32Array)
    ) {
      throw new TypeError('Missing scan surface.')
    }
    const {positions, triangles} = surface
    return [...new Set(triangles)].flatMap(vertex =>
      [0, 1, 2].map(axis => positions[axes * vertex + axis] ?? none)
    )
  },
  reachOf = (points: Numbers, {shoulderX, shoulderY, sign}: Arm): Reach => {
    let out = 0,
      height = 0,
      count = 0,
      low = Infinity,
      high = -Infinity
    for (let at = 0; at < points.length; at += axes) {
      out = Math.max(out, sign * ((points[at] ?? none) - shoulderX))
    }
    for (let at = 0; at < points.length; at += axes) {
      if (sign * ((points[at] ?? none) - shoulderX) > out * band) {
        height += points[at + 1] ?? none
        count += 1
        low = Math.min(low, points[at + 2] ?? none)
        high = Math.max(high, points[at + 2] ?? none)
      }
    }
    return {angle: Math.atan2(height / count - shoulderY, out), depth: (high - low) / out, out}
  },
  // Whether anything stands beside the waist just outside the shoulder, where a hanging arm passes. The
  // scan's arm may then be lowered, and what reaches out above be a wing or a held bar. The arm's length is
  // the template's, because a wing makes the scan's reach longer. A skirt or a torso wider than the
  // shoulders also counts, so such a scan is left as it is.
  hangsBelow = (points: Numbers, {shoulderX, shoulderY, sign}: Arm, length: number): boolean => {
    for (let at = 0; at < points.length; at += axes) {
      const sideways = sign * ((points[at] ?? none) - shoulderX),
        below = shoulderY - (points[at + 1] ?? none)
      if (sideways > length * beside && below > length * waistTop && below < length * waistBottom) {
        return true
      }
    }
    return false
  },
  // Summed distance of the arm's template vertices to the scan.
  missOf = (vertices: readonly number[], positions: Numbers, closest: Closest): number => {
    let sum = 0
    for (const vertex of vertices) {
      const hit = closest(positions, axes * vertex)
      if (!isObject(hit) || !('distance' in hit) || typeof hit.distance !== 'number') {
        throw new TypeError('Missing scan distance.')
      }
      sum += hit.distance
    }
    return sum
  },
  // The raised pose, over a few elbow bends, that lands closest to the scan.
  seedOf = (scene: Scene, arm: Arm, target: number, side: string): Seed | undefined => {
    const {body, closest, evaluate, rest, state} = scene,
      vertices = influenceOf(body, `(?:upperarm|lowerarm|hand)_${side}`).flatMap((share, vertex) =>
        share > gain ? [vertex] : []
      )
    let least = gain * missOf(vertices, rest.positions, closest),
      best: Seed | undefined = undefined
    for (const bend of elbows) {
      const trial = state.slice()
      trial.set([bend], arm.elbow)
      const turn = reachOf(evaluate(trial).positions, arm).angle - target
      trial.set([valueAt(state, arm.raise) + turn], arm.raise)
      const {positions} = evaluate(trial),
        distance = missOf(vertices, positions, closest)
      if (distance < least) {
        least = distance
        best = {distance, positions, state: trial}
      }
    }
    return best
  },
  // The vertex farthest along the arm's direction, on the arm's side of the shoulder.
  tipOf = (points: Numbers, {shoulderX, shoulderY, sign}: Arm, angle: number): number => {
    const across = Math.cos(angle) * sign,
      up = Math.sin(angle)
    let tip = 0,
      farthest = -Infinity
    for (let at = 0; at < points.length; at += axes) {
      const sideways = (points[at] ?? none) - shoulderX,
        along = sideways * across + ((points[at + 1] ?? none) - shoulderY) * up
      if (along > farthest && sign * sideways > 0) {
        farthest = along
        tip = at / axes
      }
    }
    return tip
  },
  armOf = (scene: Scene, names: readonly string[], side: string): Arm => {
    const {body, rest, state} = scene,
      joint = axes * body.jointNames.indexOf(`upperarm_${side}`),
      scale = valueAt(state, bodyScale),
      at = (axis: number): number =>
        scale * ((rest.centers[joint + axis] ?? none) + 100 * (state[translation + axis] ?? none))
    return {
      elbow: names.indexOf(`pose_driver_lowerarm_${side}.rz`),
      raise: names.indexOf(`pose_driver_upperarm_${side}.ry`),
      shoulderX: at(0),
      shoulderY: at(1),
      sign: side === 'l' ? 1 : -1
    }
  },
  // Seed one side where the scan holds its arm raised; its state change goes into the shared state.
  raiseSide = (scene: Scene, arm: Arm, side: string): Row | undefined => {
    const {points, rest, state} = scene,
      scan = reachOf(points, arm),
      template = reachOf(rest.positions, arm),
      length = template.out / Math.cos(template.angle),
      raised = scan.angle - template.angle
    if (!(raised >= minRaise && scan.depth < maxDepth) || hangsBelow(points, arm, length)) {
      return undefined
    }
    const seed = seedOf(scene, arm, scan.angle, side)
    if (!seed) {
      return undefined
    }
    state.set(seed.state)
    const tip = axes * tipOf(points, arm, scan.angle)
    return {
      control: arm.raise,
      goal: [points[tip] ?? none, points[tip + 1] ?? none, points[tip + 2] ?? none],
      normal: [Math.cos(scan.angle) * arm.sign, Math.sin(scan.angle)],
      vertex: tipOf(seed.positions, arm, scan.angle)
    }
  },
  // Only the arms some body stage may move.
  freeSides = (fit: Fit, names: readonly string[]): readonly string[] =>
    ['l', 'r'].filter(side =>
      [`pose_driver_upperarm_${side}.ry`, `pose_driver_lowerarm_${side}.rz`].every(name =>
        fit.stages.some(
          ({kind, values}) => kind === 0 && (values[controls + names.indexOf(name)] ?? none) > 0
        )
      )
    ),
  // Seed every side that needs it and collect what to pull.
  seeded = (scene: Scene, names: readonly string[], sides: readonly string[]): readonly Row[] => {
    const rows: Row[] = []
    for (const side of sides) {
      const row = raiseSide(scene, armOf(scene, names, side), side)
      if (row) {
        rows.push(row)
      }
    }
    return rows
  },
  pullOf =
    (rows: readonly Row[]): Pull =>
    (active, penalty, icp, add) => {
      if (!isCall(add)) {
        throw new TypeError('Missing scan solver.')
      }
      for (const {control, goal, normal, vertex} of rows) {
        if (icp !== 0 && (active[control] ?? none) > 0) {
          penalty.fill(0, control, control + 1)
          add(vertex, ...goal, 1, ...normal, 0)
        }
      }
    },
  /**
   * Start a fit of a scan with raised arms from raised arms. Edits the state; a fit without a raised arm is
   * left untouched. The untyped solver's values arrive as unknown.
   * @param {unknown} body - Template with joint influences.
   * @param {unknown} fit - Prepared fit: target surface and stages.
   * @param {readonly string[]} names - Control names, in state order.
   * @param {State} state - Aligned solver state; edited in place.
   * @param {Evaluate} evaluate - Poses the template for a state.
   * @param {Closest} closest - Closest scan point of a position.
   * @returns {Pull} The pull on the raised arms, to call once per solver iteration.
   */
  raiseArms = (
    body: unknown,
    fit: unknown,
    names: readonly string[],
    state: State,
    evaluate: Evaluate,
    closest: Closest
  ): Pull => {
    if (!isTemplate(body) || !isFit(fit)) {
      throw new TypeError('Missing raised arm input.')
    }
    // A locked pose or a fit without body alignment keeps its start.
    const isLocked = Boolean(fit.angles),
      sides = fit.alignBody === true && !isLocked ? freeSides(fit, names) : []
    if (sides.length === 0) {
      return pullOf([])
    }
    const scene = {body, closest, evaluate, points: corners(fit), rest: evaluate(state), state}
    return pullOf(seeded(scene, names, sides))
  }

export {raiseArms}
