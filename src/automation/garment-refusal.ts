import {RigidClothingError} from '../clothing/project-geometry.js'

/*
 * Exact messages of the project mesh and shoe readers and the surface link check. Any other error stays general, because it can
 * quote the file. Keep them in step with project-geometry.js, shoe-sections.js and surface-attachment.ts.
 */
const reasons: ReadonlySet<string> = new Set([
  'A surface attachment does not match its garment face. Unbind it first.',
  'Choose a supported object joint.',
  'Check the heel span, bottom and taper.',
  'Close the first and last shoe section at the centre.',
  'Give each mesh part a valid region name.',
  'Invalid project mesh coordinates.',
  'Invalid shoe sections.',
  'Limit a project mesh to 40,000 vertices and 80,000 triangles before mirroring.',
  'Only projectProp takes an anchor. Only projectShoes takes shoe sections or closed.',
  'Place the heel bottom below the sole at its seat.',
  'Project mesh index is outside its part.',
  'Provide positions and indices for each part.',
  'Provide project mesh parts or shoe sections.',
  'Remove degenerate project mesh triangles.',
  'Remove unused vertices from the project mesh.',
  'Use 3–64 shoe sections from heel to toe.',
  'Use XYZ vertex triples and triangle index triples.',
  'Use [z, half width, height, opening, sole bottom, optional centre] in mm.',
  'Use a boolean for closed footwear.',
  'Use at most 24 project mesh parts.',
  'Use version 1 project geometry.',
  'Wrong number of project mesh coordinates.'
])

/** Whether the message of this error is fixed text that may reach the assistant. */
export const isKnownRefusal = (error: unknown): error is Error =>
  error instanceof RigidClothingError || (error instanceof Error && reasons.has(error.message))
