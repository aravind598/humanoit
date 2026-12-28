import {BoxGeometry} from 'three'
import {commands} from '../../src/automation/fit-protocol.js'
import {coverageLines, coverageNotes, readyNotice, withCoverage} from '../../src/conform/scan-coverage.ts'
import {scanDistance} from '../../src/conform/scan-error.js'

/*
 * A torso box with two thumb stubs along x, in centimetres. Each piece is weighted to one joint. A scan is the
 * same boxes with longer stubs, as when a fit collapses the thumbs.
 */
const joints = ['spine_01', 'thumb_03_l', 'thumb_03_r'],
  /**
   * Boxes as [width, height, depth, x, segments].
   * @type {(boxes: readonly (readonly number[])[]) => {positions: Float32Array, triangles: Uint32Array, pieces: number[]}}
   */
  joined = boxes => {
    /** @type {number[]} */
    const pieces = [],
      /** @type {number[]} */
      positions = [],
      /** @type {number[]} */
      triangles = []
    for (const [piece, [width, height, depth, x = 0, segments = 1]] of boxes.entries()) {
      const box = new BoxGeometry(width, height, depth, segments, segments, segments).translate(x, 0, 0),
        first = positions.length / 3,
        points = Array.from(box.getAttribute('position').array)
      positions.push(...points)
      triangles.push(...Array.from(box.index?.array ?? [], id => id + first))
      pieces.push(...Array.from({length: points.length / 3}, () => piece))
    }
    return {pieces, positions: Float32Array.from(positions), triangles: Uint32Array.from(triangles)}
  },
  torso = [40, 40, 40, 0, 2],
  /** @type {(side: number, length: number, segments: number) => readonly number[]} */
  stub = (side, length, segments) => [length, 3, 3, side * (30 + length / 2), segments],
  fit = joined([torso, stub(1, 4, 1), stub(-1, 4, 1)]),
  body = {
    jointIds: Uint16Array.from(fit.pieces),
    jointNames: joints,
    offsets: Uint32Array.from({length: fit.pieces.length + 1}, (_value, vertex) => vertex),
    triangles: fit.triangles,
    weights: new Float32Array(fit.pieces.length).fill(1)
  },
  /** @type {(boxes: readonly (readonly number[])[], variant?: string, skin?: unknown, fitted?: Readonly<ArrayLike<number>>) => {notes: readonly string[], rms: number}} */
  measured = (boxes, variant = 'combined', skin = body, fitted = fit.positions) => {
    const scan = joined(boxes),
      target = {positionsCm: scan.positions, triangles: scan.triangles, variant},
      positions = Float32Array.from(fitted),
      distances = scanDistance(positions, target, fit.triangles)
    return {
      notes: coverageNotes(skin, {reconstructedPositionsCm: positions}, target, distances),
      rms: distances.rms
    }
  },
  longer = [torso, stub(1, 9, 2), stub(-1, 8, 2)],
  /** @type {(passed: boolean, message: string) => void} */
  check = (passed, message) => {
    if (!passed) {
      throw new Error(message)
    }
  },
  expected = [
    'Left thumb: up to 50 mm of the scan is not covered.',
    'Right thumb: up to 40 mm of the scan is not covered.'
  ]

{
  const {notes, rms} = measured(longer)
  check(rms < 0.001, 'Every fitted point must touch the scan.')
  check(String(notes) === String(expected), `Both short thumbs must be named: ${String(notes)}`)
  check(
    String(coverageLines({coverageNotes: notes}).slice(0, 2)) === String(expected),
    'Stored notes must read back.'
  )
}

// A fit wound inward still tells outside from inside.
{
  const inward = {...body, triangles: fit.triangles.toReversed()}
  check(String(measured(longer, 'combined', inward).notes) === String(expected), 'Winding must not matter.')
}

// A collapsed digit can be inside out: its own winding must not hide the miss.
{
  const triangles = Uint32Array.from(fit.triangles)
  for (let at = 0; at < triangles.length; at += 3) {
    if (fit.pieces[triangles[at] ?? 0] === 1) {
      triangles.subarray(at, at + 3).reverse()
    }
  }
  const {notes} = measured(longer, 'combined', {...body, triangles})
  check(String(notes) === String(expected), `An inside-out stub must be named: ${String(notes)}`)
}

// A tip pushed back into itself, past the base of its stub.
{
  const pushed = joined([torso, stub(1, -2, 1), stub(-1, 4, 1)]),
    {notes} = measured([torso, stub(1, 5, 2), stub(-1, 4, 2)], 'combined', body, pushed.positions)
  check(
    String(notes) === 'Left thumb: up to 50 mm of the scan is not covered.',
    `Pushed tip: ${String(notes)}`
  )
}

// Scan surface between two parts, as with an arm folded beside the body, is outside the fit.
check(String(measured([torso, [2, 2, 2, 24]]).notes).startsWith('Torso:'), 'Surface between parts is named.')

check(measured([torso, stub(1, 4, 1), stub(-1, 4, 1)]).notes.length === 0, 'A covered scan shows nothing.')
check(measured([torso, [20, 20, 20]]).notes.length === 0, 'A fit larger than the scan shows nothing.')

// An inner surface seen through a small opening, as through parted lips, is still inside.
{
  const open = joined([[40, 40, 40, 0, 8], stub(1, 4, 1), stub(-1, 4, 1)]),
    scan = joined([
      [40, 40, 40, 0, 8],
      [6, 6, 6]
    ]),
    skin = {
      jointIds: Uint16Array.from(open.pieces),
      jointNames: joints,
      offsets: Uint32Array.from({length: open.pieces.length + 1}, (_value, vertex) => vertex),
      triangles: open.triangles.slice(6),
      weights: new Float32Array(open.pieces.length).fill(1)
    },
    target = {positionsCm: scan.positions, triangles: scan.triangles, variant: 'combined'},
    distances = scanDistance(open.positions, target, skin.triangles),
    notes = coverageNotes(skin, {reconstructedPositionsCm: open.positions}, target, distances)
  check(notes.length === 0, `A mouth cavity shows nothing: ${String(notes)}`)
}
check(measured([torso, stub(1, 5.9, 2), stub(-1, 4, 2)]).notes.length === 0, 'A gap of 19 mm shows nothing.')
check(measured(longer, 'body').notes.length === 0, 'A body scan is not measured in reverse.')
check(measured(longer, 'head').notes.length === 0, 'A separate head scan is not checked.')

// Bad input gives no note rather than a failed fit.
for (const skin of [undefined, {}, {...body, offsets: undefined}]) {
  check(measured(longer, 'combined', skin ?? {}).notes.length === 0, 'Missing skin data shows nothing.')
}
// A failing check leaves the fit alone.
{
  const broken = {
    ...body,
    get triangles() {
      throw new Error('Synthetic failure.')
    }
  }
  check(measured(longer, 'combined', broken).notes.length === 0, 'A throw must give no notes.')
}
// The stored copy keeps the measurement and the status keeps its count.
{
  const distances = {above5: 7},
    stored = withCoverage(body, {}, {}, distances)
  check(
    String(Object.keys(distances)) === 'above5' && String(Object.keys(stored)) === 'above5,coverageNotes',
    'Measured distances stay as they were.'
  )
  /** @type {unknown} */
  const unmeasured = null
  check(withCoverage(body, {}, {}, unmeasured) === unmeasured, 'A failed measurement stays failed.')
  check(
    readyNotice({above5: 1234, coverageNotes: expected}) ===
      `Ready for review. 1,234 points are over 5 mm from the scan. ${String(expected[0])}`,
    'The status keeps the count and adds the first warning.'
  )
}
check(coverageLines(undefined).length === 0 && coverageLines({coverageNotes: []}).length === 0, 'No notes.')

// The optional reply field: old replies still parse, and it holds one to eight short warnings.
{
  const {outputSchema} = commands.humanoit_fit_mesh,
    reply = {
      axis: 'y',
      faceFitted: false,
      finalRmsMm: 0,
      fitId: '00000000-0000-4000-8000-000000000000',
      fittedRmsMm: 0,
      gaps: {maxMm: 0, over5mm: 0, p95Mm: 0, rmsMm: 0, samples: 3},
      heightCm: 180,
      initialRmsMm: 1,
      units: 'cm'
    },
    accepts = (/** @type {readonly string[]} */ coverageWarnings) =>
      outputSchema.safeParse({...reply, coverageWarnings}).success
  check(outputSchema.safeParse(reply).success, 'A reply without warnings must still parse.')
  check(accepts(measured(longer).notes), 'The measured notes must fit the field.')
  check(!accepts([]) && !accepts(Array.from({length: 9}, () => 'note')), 'Zero or nine warnings fail.')
  check(!accepts(['x'.repeat(121)]) && !accepts(['']), 'A warning is 1 to 120 characters.')
}
