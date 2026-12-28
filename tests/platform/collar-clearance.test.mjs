import {bodyColliders} from '../../src/clothing/cloth-contact.js'
import {clearCollar} from '../../src/clothing/collar-clearance.ts'
import {createGarment} from '../../src/clothing/wardrobe.js'
import {cutPanels} from '../../src/clothing/stretch-fit.js'
import {sweaterBody} from '../../src/clothing/sweater-body.js'
import {sweaterSleeves} from '../../src/clothing/sweater-sleeves.js'
import {z} from 'zod'

/** @type {(label: string, passed: boolean) => void} */
const verify = (label, passed) => {
  if (!passed) {
    throw new Error(label)
  }
}

const points = z.instanceof(Float32Array),
  cutShape = z.object({
    groups: z.array(z.object({count: z.number(), name: z.string(), start: z.number()})),
    indices: z.instanceof(Uint32Array),
    positions: points,
    regions: z.array(z.string())
  }),
  // The contact tree stores the nearest offset and face normal on itself.
  /** @typedef {Readonly<{closest: (x: number, y: number, z: number, limit: number, exclude: null) => boolean, dx: number, dy: number, dz: number, nx: number, ny: number, nz: number}>} Tree */
  /** @type {z.ZodType<Tree>} */
  treeShape = z.custom(value => typeof value === 'object' && value !== null && 'closest' in value),
  colliderShape = z.tuple([z.object({tree: treeShape})]),
  /** @type {unknown} */
  sweater = createGarment('sweater'),
  shoulder = 0.164,
  body = {
    jointNames: ['neck_01', 'upperarm_l', 'lowerarm_l', 'hand_l', 'upperarm_r', 'lowerarm_r', 'hand_r']
  },
  // Height and depth along an arm, from the shoulder to the wrist.
  /** @type {(along: number) => [number, number]} */
  axis = along => [1.292 + 0.02 * along * (1.5 - along), -0.001 - 0.022 * along]

// A synthetic wearer in the T pose, in metres: an elliptic torso and two round arms.
/** @type {(armLength: number, armRadius: number) => unknown} */
const wearer = (armLength, armRadius) => {
  const joints = [0, 1.3735, 0],
    positions = []
  for (let row = 0; row <= 40; row += 1) {
    for (let column = 0; column < 48; column += 1) {
      const turn = (column / 24) * Math.PI
      positions.push(0.14 * Math.sin(turn), 0.95 + 0.01 * row, 0.09 * Math.cos(turn))
    }
  }
  for (const side of [1, -1]) {
    for (const along of [0, 0.505, 1]) {
      joints.push(side * (shoulder + armLength * along), ...axis(along))
    }
    for (let row = 0; row <= 40; row += 1) {
      const [y, depth] = axis(row / 40)
      for (let column = 0; column < 24; column += 1) {
        const turn = (column / 12) * Math.PI
        positions.push(
          side * (shoulder + (armLength * row) / 40),
          y + armRadius * Math.cos(turn),
          depth + armRadius * Math.sin(turn)
        )
      }
    }
  }
  return {joints: new Float32Array(joints), positions: new Float32Array(positions), stature: 170}
}

/** @type {(frame: unknown) => z.infer<typeof cutShape>} */
const cutSweater = frame => cutShape.parse(cutPanels(body, frame, sweater, [sweaterBody, sweaterSleeves]))

// The least gap in millimetres from the outer face of the collar's shoulder to the sleeve. Negative is inside.
/** @type {(cut: unknown) => number} */
const leastGap = cut => {
  const {groups, indices, positions, regions} = cutShape.parse(cut),
    sleeves = groups.find(group => group.name === 'sleeves') ?? {count: 0, start: 0},
    triangles = indices.slice(sleeves.start, sleeves.start + sleeves.count),
    [{tree}] = colliderShape.parse(bodyColliders({triangles}, {positions})),
    first = regions.indexOf('neckline')
  let least = Infinity
  for (let ring = 0; ring < 256; ring += 1) {
    for (let turn = 4; turn < 9; turn += 1) {
      const at = 3 * (first + ring * 20 + turn),
        [x = 0, y = 0, depth = 0] = positions.subarray(at, at + 3)
      if (x > shoulder && tree.closest(x, y, depth, 0.03, null)) {
        const gap = tree.dx * tree.nx + tree.dy * tree.ny + tree.dz * tree.nz
        least = Math.min(least, 1000 * gap)
      }
    }
  }
  return least
}

const slim = wearer(0.4, 0.035),
  full = wearer(0.52, 0.055),
  drawn = cutSweater(full),
  lifted = cutSweater(full),
  clear = cutSweater(slim)
verify('the fuller sleeve pokes through the drawn collar', leastGap(drawn) < -5)
clearCollar(sweater, lifted, body, full)
verify('the collar clears the fuller sleeve', leastGap(lifted) > 0)
verify(
  'only the collar moves',
  lifted.positions.every(
    (value, index) => value === drawn.positions[index] || lifted.regions[Math.floor(index / 3)] === 'neckline'
  )
)
clearCollar(sweater, clear, body, slim)
verify(
  'a collar that clears its sleeve is unchanged',
  clear.positions.join(',') === cutSweater(slim).positions.join(',')
)
