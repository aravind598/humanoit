type Point = readonly number[]
interface Sample {
  readonly wrist: Point
  readonly prop: Point
  readonly patch: readonly Point[]
  readonly leftSole: Point
  readonly rightSole: Point
}
const times = Object.freeze(Array.from({length: 241}, (_, i) => i / 240))
const smooth = (t: number): number => t * t * (3 - 2 * t)
const ratio = 0.75

/** Continuous reference in metres, independent of the sampled GLB and joint matrices. */
function expected(t: number): Sample {
  const u = Math.max(0, Math.min(1, (t - 0.2) / 0.6))
  const reach = Math.sin(Math.PI * 0.85 * t) ** 2
  const upper = -0.57 + 0.34 * reach,
    angle = upper + 0.3 + (Math.PI / 3) * reach,
    roll = 0.45 * Math.PI * reach
  const x = 0.19 * ratio * smooth(t) + 0.24 * Math.cos(upper)
  const y = 1.1 - 0.06 * ratio * Math.sin(t * Math.PI) ** 2 + 0.24 * Math.sin(upper)
  function place(length: number, height: number, depth: number, twist: number): Point {
    const cross = height * Math.cos(twist) - depth * Math.sin(twist)
    return [
      x + length * Math.cos(angle) - cross * Math.sin(angle),
      y + length * Math.sin(angle) + cross * Math.cos(angle),
      0.17 + height * Math.sin(twist) + depth * Math.cos(twist)
    ]
  }
  function blend(length: number, height: number, turn: number): Point {
    const next = place(length, height, 0, turn + roll / 2)
    return place(length, height, 0, turn).map((v, i) => (v + (next[i] ?? Number.NaN)) / 2)
  }
  return {
    wrist: place(0.22, 0, 0, 0),
    prop: place(0.305, 0.06, 0.038, roll),
    patch: [blend(0.055, 0.036, 0), place(0.11, -0.033, 0, roll / 2), blend(0.165, 0.03, roll / 2)],
    leftSole: [-0.048, 0, 0.095],
    rightSole: [0.055 + 0.24 * ratio * smooth(u), 0.105 * ratio * Math.sin(Math.PI * u) ** 2, -0.095]
  }
}

function distance(a: Point, b: Point): number {
  const error = Math.hypot(...a.map((v, i) => v - (b[i] ?? Number.NaN))) * 1000
  if (a.length !== 3 || b.length !== 3 || !Number.isFinite(error)) {
    throw new Error('Invalid point')
  }
  return error
}

type Peak = Readonly<{mm: number; time: number}>
type Metric = 'wrist' | 'prop' | 'patch' | 'stance' | 'swing'
type Report = Readonly<{maxima: Readonly<Record<Metric, Peak>>; passed: boolean}>
/** Measure world errors at keys and between them. Report maxima in millimetres and seconds. */
function measure(read: (time: number) => Sample, order: readonly number[] = times): Report {
  const peak = (): Peak => ({mm: 0, time: 0})
  const maxima = {wrist: peak(), prop: peak(), patch: peak(), stance: peak(), swing: peak()}
  if (
    order.length !== times.length ||
    new Set(order).size !== times.length ||
    order.some(t => !times.includes(t))
  ) {
    throw new Error('Incomplete sample schedule')
  }
  for (const time of order) {
    const actual = read(time),
      ideal = expected(time)
    const record = (key: Metric, a: Point, b: Point): void => {
      const mm = distance(a, b)
      if (mm > maxima[key].mm) {
        maxima[key] = {mm, time}
      }
    }
    record('wrist', actual.wrist, ideal.wrist)
    record('prop', actual.prop, ideal.prop)
    record('stance', actual.leftSole, ideal.leftSole)
    record(time > 0.2 && time < 0.8 ? 'swing' : 'stance', actual.rightSole, ideal.rightSole)
    if (actual.patch.length !== ideal.patch.length) {
      throw new Error('Missing patch vertices')
    }
    for (const [i, p] of ideal.patch.entries()) {
      record('patch', actual.patch[i] ?? [], p)
    }
  }
  return {maxima, passed: Object.values(maxima).every(v => v.mm < 1)}
}
export {expected, measure, times}
export type {Sample}
