import {inspectGLB} from '../../scripts/inspect-glb.mjs'
import {readGlb} from './work-folder.ts'
import {validSourceName} from './read-contract.ts'
import {z} from 'zod'

type Grant = Parameters<typeof readGlb>[0]
const id = z.string().regex(/^node:\d+(?:\/primitive:\d+)?$/u),
  fingerprint = z.string().regex(/^[\da-f]{16}$/u),
  point = z.tuple([z.number(), z.number(), z.number()]),
  query = z
    .strictObject({
      file: z.string().refine(validSourceName),
      id: id.optional(),
      offset: z.int().min(0).max(100000).optional(),
      expectedFingerprint: fingerprint.optional()
    })
    .refine(
      ({id: selected, offset, expectedFingerprint}) =>
        (selected === undefined || offset === undefined) &&
        ((selected === undefined && offset === undefined) || expectedFingerprint !== undefined)
    ),
  row = z.object({
    id,
    parent: id.nullable().optional(),
    partId: z
      .string()
      .regex(/^p[\da-f]{16}-\d+$/u)
      .nullish(),
    vertices: z.int().nonnegative().optional(),
    triangles: z.int().nonnegative().optional(),
    worldBounds: z.tuple([point, point]).nullish()
  }),
  output = z.object({
    fingerprint,
    units: z.literal('m'),
    axes: z.literal('Y up'),
    count: z.int().nonnegative(),
    next: z.int().nonnegative().nullable(),
    rows: z.array(row).max(8)
  })

const inspectTool = {
  name: 'parts_addon_inspect_glb',
  description:
    'Inspect a GLB basename in the launcher-granted local work folder. Read-only; use next and expectedFingerprint to continue on the same source. Does not inspect the open editor.',
  inputSchema: z.toJSONSchema(query, {target: 'draft-7', io: 'input'}),
  outputSchema: z.toJSONSchema(output, {target: 'draft-7', io: 'output'}),
  annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false}
}

async function inspect(
  grant: Grant,
  input: unknown,
  signal: Readonly<AbortSignal>
): Promise<z.infer<typeof output>> {
  const {file, id: selected, offset, expectedFingerprint} = query.parse(input),
    bytes = await readGlb(grant, file, signal),
    report = output.parse(inspectGLB(bytes, {id: selected, offset}))
  // Strip arbitrary metadata through the whitelist; a changed source invalidates earlier IDs.
  if (
    (expectedFingerprint !== undefined && report.fingerprint !== expectedFingerprint) ||
    (selected !== undefined && report.rows.length !== 1)
  ) {
    throw new Error('Inspect the source again.')
  }
  signal.throwIfAborted()
  return report
}

export {inspect, inspectTool}
export type {Grant}
