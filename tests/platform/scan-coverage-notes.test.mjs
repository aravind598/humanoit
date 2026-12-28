import {BoxGeometry} from 'three'
import {commands} from '../../src/automation/fit-protocol.js'
import {coverageLines, coverageNotes} from '../../src/conform/scan-coverage.ts'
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
  /** @type {(boxes: readonly (readonly number[])[], variant?: string, skin?: unknown) => {notes: readonly string[], rms: number}} */
  measured = (boxes, variant = 'combined', skin = body) => {
    const scan = joined(boxes),
      target = {positionsCm: scan.positions, triangles: scan.triangles, variant},
      distances = scanDistance(fit.positions, target, fit.triangles)
    return {
      notes: coverageNotes(skin, {reconstructedPositionsCm: fit.positions}, target, distances),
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

check(measured([torso, stub(1, 4, 1), stub(-1, 4, 1)]).notes.length === 0, 'A covered scan shows nothing.')
check(
  measured([torso, [20, 20, 20]]).notes.length === 0,
  'Surface inside the fit, such as a mouth cavity, shows nothing.'
)
check(measured([torso, stub(1, 5.9, 2), stub(-1, 4, 2)]).notes.length === 0, 'A gap of 19 mm shows nothing.')
check(measured(longer, 'body').notes.length === 0, 'A body scan is not measured in reverse.')
check(measured(longer, 'head').notes.length === 0, 'A separate head scan is not checked.')

// Bad input gives no note rather than a failed fit.
for (const skin of [undefined, {}, {...body, offsets: undefined}]) {
  check(measured(longer, 'combined', skin ?? {}).notes.length === 0, 'Missing skin data shows nothing.')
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
