// Local server of the part preview: npx vite scripts/fit --config scripts/fit/part-review.config.ts
import {budget, readStaticPart, splitFaces} from './part-source.ts'
import {inspectGLB} from '../inspect-glb.mjs'
import {z} from 'zod'

type Request = Readonly<AsyncIterable<unknown> & {headers: unknown}>
type Response = Readonly<{
  end: (text: string) => unknown
  writeHead: (status: number, headers: Readonly<Record<string, string>>) => unknown
}>
type Reader = (body: unknown) => string

const accepted = z.object({'content-type': z.literal('model/gltf-binary')}),
  // A mask sent with its source counts towards this too.
  bytesLimit = 134_217_728,
  glbLength = 8,
  named = z.looseObject({id: z.string()}),
  page = z.object({
    fingerprint: z.string(),
    next: z.number().nullable(),
    rows: z.array(z.looseObject({id: z.string()}))
  }),
  reviewed = z.object({
    id: z.string(),
    mask: z.string().max(budget.maskBytes),
    proposal: z.boolean().optional()
  }),
  /**
   * The inspector stays the only source of IDs, so the browser never recomputes them.
   * @param {Uint8Array} source - Complete GLB, held in memory only.
   * @returns {string} JSON with every inventory row and the source fingerprint.
   */
  // ponytail: reparses the file once per eight rows, add an unpaged inspector mode if large files feel slow.
  inventory = (source: unknown): string => {
    const rows = []
    let fingerprint = '',
      offset: number | null = 0
    while (offset !== null) {
      const part: z.infer<typeof page> = page.parse(inspectGLB(source, {offset}))
      rows.push(...part.rows)
      ;({fingerprint, next: offset} = part)
    }
    return JSON.stringify({fingerprint, rows})
  },
  /**
   * Check a face mask with the same reader and split as the part packet command.
   * @param {Uint8Array} body - Complete GLB, then JSON with the component address and the mask text.
   * @returns {string} JSON with the triangles on each side and the vertices they share.
   */
  review = (body: unknown): string => {
    const bytes = z.instanceof(Uint8Array).parse(body),
      // A GLB states its own length in bytes 8 to 11. The reader refuses a wrong one.
      size = new DataView(bytes.buffer, bytes.byteOffset).getUint32(glbLength, true),
      {id, mask, proposal} = reviewed.parse(
        JSON.parse(new globalThis.TextDecoder().decode(bytes.subarray(size)))
      ),
      {id: partId} = named.parse(JSON.parse(mask)),
      {triangles} = readStaticPart(bytes.subarray(0, size), {id, partId}),
      {faces, rest, selected, sharedVertices} = splitFaces({partId, triangles: [...triangles]}, mask)
    return JSON.stringify({
      rest: rest.length / 3,
      selected: selected.length / 3,
      sharedVertices,
      ...(proposal === true && {faces})
    })
  },
  receive = async (request: Request, read: Reader): Promise<string> => {
    accepted.parse(request.headers)
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let size = 0
    for await (const chunk of request) {
      const bytes = new Uint8Array(z.instanceof(Uint8Array).parse(chunk))
      size += bytes.length
      if (size > bytesLimit) {
        throw new Error('Use a GLB up to 128 MiB.')
      }
      chunks.push(bytes)
    }
    return read(new Uint8Array(await new globalThis.Blob(chunks).arrayBuffer()))
  },
  answer = async (request: Request, response: Response, read: Reader = inventory): Promise<void> => {
    let status = 200,
      text = JSON.stringify({error: 'Unsupported GLB. Use embedded binary data up to 128 MiB.'})
    try {
      text = await receive(request, read)
    } catch (error) {
      status = 400
      if (read === review) {
        // The mask rules explain themselves. Schema errors are long JSON lists, others are internal.
        let reason = 'Select a part that the part packet command can read.'
        if (error instanceof Error && error.name === 'Error') {
          reason = error.message
        }
        text = JSON.stringify({error: reason})
      }
    }
    response.writeHead(status, {'Content-Type': 'application/json'})
    response.end(text)
  }

export {answer, review}

export default {
  plugins: [
    {
      configureServer: ({
        middlewares
      }: Readonly<{
        middlewares: Readonly<{
          use: (path: string, handler: (request: Request, response: Response) => void) => unknown
        }>
      }>): void => {
        for (const [path, read] of Object.entries({'/inventory': inventory, '/mask': review})) {
          middlewares.use(path, (request, response) => {
            answer(request, response, read).catch(() => {
              response.end('{}')
            })
          })
        }
      },
      name: 'part-inventory'
    }
  ],
  publicDir: false,
  server: {
    fs: {allow: ['.', '../../src/conform', '../../node_modules']},
    hmr: false,
    host: '127.0.0.1',
    port: 5851,
    strictPort: true
  }
}
