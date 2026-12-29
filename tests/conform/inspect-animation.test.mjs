import {Matrix4, Vector3} from 'three'
import assert from 'node:assert/strict'
import fixture from '../fixtures/inspect-animation.json' with {type: 'json'}
import {compareRun, componentFindings} from '../../src/automation/quality-protocol.js'
import {geometryQuery} from '../../src/automation/controls-protocol.js'
import {glbScene} from '../../src/conform/geometry.js'
import {inspectGLB} from '../../scripts/inspect-glb.mjs'
import {inspectSelection} from '../../scripts/inspect-clip.mjs'
import {sampleAnimation} from '../../scripts/inspect-animation.mjs'
import {spawn} from 'node:child_process'
import {writeGlb} from '../../src/rig/sparse.js'
import {z} from 'zod'

/*
 * Node runs this module as one test. Keys sit at 0.25, 1 and 2 seconds, the second rotation
 * is a negated 90 degree turn (negative dot product), and node 1 is a child one unit along X.
 * The shared fixture operations are methods, so that their JSDoc types apply.
 */
const helpers = {
  /**
   * @param {Readonly<object>} sampling - Fields added to every sampler.
   * @param {Readonly<Record<string, unknown>>} edits - Replacements keyed by dotted path.
   * @returns {Uint8Array} Synthetic GLB with its own copy of the fixture.
   */
  build(sampling, edits) {
    const {data, document} = globalThis.structuredClone(fixture),
      tree = {data, document}
    for (const {samplers} of document.animations) {
      for (const sampler of samplers) {
        Object.assign(sampler, sampling)
      }
    }
    for (const edit of Object.entries(edits)) {
      helpers.patch(tree, edit)
    }
    return helpers.pack(document, Object.values(data).flat())
  },
  /**
   * @param {Readonly<{sampling?:object,edits?:Readonly<Record<string, unknown>>,query:object,input?:() => Uint8Array}>} request - Input.
   * @param {(result:Readonly<{status:number|null,stderr:string,stdout:string}>)=>void} verify - Runs after exit.
   */
  command({sampling = {}, edits = {}, query, input}, verify) {
    const args = ['scripts/inspect-glb.mjs', JSON.stringify(query)],
      child = spawn(globalThis.process.execPath, args),
      errors = z.array(z.string()).parse([]),
      output = z.array(z.string()).parse([])
    child.stdout.on('data', chunk => {
      output.push(String(chunk))
    })
    child.stderr.on('data', chunk => {
      errors.push(String(chunk))
    })
    child.on('close', status => {
      verify({status, stderr: errors.join(''), stdout: output.join('')})
    })
    child.stdin.end(input?.() ?? helpers.build(sampling, edits))
  },
  /**
   * @param {readonly number[]} actual - Observed values.
   * @param {readonly number[]} wanted - Authored values.
   * @param {string} label - Case name.
   */
  near(actual, wanted, label) {
    const tolerance = 1e-6,
      within = actual.every((value, at) => Math.abs(value - Number(wanted[at])) < tolerance)
    assert.equal(actual.length, wanted.length, label)
    assert.ok(within, `${label}: ${actual.join(', ')} differs from ${wanted.join(', ')}`)
  },
  /**
   * @param {Readonly<object>} document - GLB JSON.
   * @param {readonly unknown[]} values - Every float of the binary chunk, including "NaN" text.
   * @returns {Uint8Array} Encoded file.
   */
  pack(document, values) {
    const floats = Float32Array.from(values, Number)
    return writeGlb(document, new Uint8Array(floats.buffer))
  },
  /**
   * @param {Readonly<object>} tree - Fixture to corrupt.
   * @param {readonly [string, unknown]} edit - Dotted path and replacement; null deletes the field.
   */
  patch(tree, [path, value]) {
    const keys = path.split('.'),
      last = String(keys.pop()),
      objectSchema = z.instanceof(Object)
    let target = tree
    for (const key of keys) {
      target = objectSchema.parse(Reflect.get(target, key))
    }
    Reflect.set(target, last, value)
    if (value === null) {
      Reflect.deleteProperty(target, last)
    }
  },
  /**
   * @param {Readonly<{sampling:object,edits:Readonly<Record<string, unknown>>,query:object}>} request - Input.
   * @param {(report:Readonly<{fingerprint:string,rows:readonly unknown[]}>)=>void} verify - Receives a successful report.
   */
  report(request, verify) {
    helpers.command(request, ({status, stderr, stdout}) => {
      const schema = z.object({fingerprint: z.string(), rows: z.array(z.unknown())})
      assert.deepEqual({status, stderr}, fixture.command.success, JSON.stringify(request.query))
      verify(schema.parse(JSON.parse(stdout)))
    })
  },
  /**
   * @param {unknown} source - Decoded glTF document.
   * @returns {{raw:object,reads:readonly unknown[]}} A view that records every property read.
   */
  watch(source) {
    const reads = z.array(z.unknown()).parse([]),
      spy = {
        /** @type {(target: Readonly<object>, key: string | symbol) => unknown} */
        get(target, key) {
          const value = z.unknown().parse(Reflect.get(target, key))
          reads.push(key)
          if (value instanceof Object && typeof value === 'object') {
            return new Proxy(value, spy)
          }
          return value
        }
      }
    return {raw: new Proxy(z.instanceof(Object).parse(source), spy), reads}
  }
}

// Every authored time gives the authored pose, with slightly non-unit rotations normalized.
for (const {sampling, edits, samples} of fixture.runs) {
  for (const {time, pose} of samples) {
    const coordinates = z.array(z.number()),
      label = `${JSON.stringify(sampling)} at ${String(time)}`,
      poses = new Map(Object.entries(fixture.poses)),
      scene = glbScene(helpers.build(sampling, edits)),
      target = z.array(z.unknown()).parse(scene.nodes)[fixture.world.node],
      wanted = poses.get(pose)
    sampleAnimation(scene, {clip: fixture.world.clip, time})
    assert.ok(wanted, label)
    for (const [property, values] of Object.entries(wanted)) {
      const actual = coordinates.parse(Reflect.get(z.instanceof(Object).parse(target), property))
      helpers.near(actual, values, `${label} ${property}`)
    }
  }
}

// The pose reaches world matrices, including a child's, and leaves the source bytes alone.
{
  const bytes = helpers.build({}, {}),
    {child, clip, parent, time} = fixture.world,
    original = new Uint8Array(bytes),
    scene = glbScene(bytes)
  sampleAnimation(scene, {clip, time})
  for (const [index, position] of [parent, child].entries()) {
    const matrix = z.instanceof(Matrix4).parse(scene.matrix(index)),
      translation = new Vector3().setFromMatrixPosition(matrix).toArray()
    helpers.near(translation, position, `world position of node ${String(index)}`)
  }
  assert.deepEqual(bytes, original)
}

// Shared arrays are read once per sample, however many channels and nodes use them.
{
  const {clip, time} = fixture.world,
    scene = glbScene(helpers.build({}, fixture.shared)),
    {raw, reads} = helpers.watch(scene.raw)
  // The decoder keeps the original document, so only the sampler's own reads are recorded.
  sampleAnimation(Object.assign(scene, {raw}), {clip, time})
  assert.deepEqual(
    reads.filter(key => key === 'accessors' || key === 'primitives'),
    ['accessors', 'primitives']
  )
}

// Each corrupted file is rejected with the expected error.
for (const {error, edits} of fixture.rejections) {
  const bytes = helpers.build({}, edits),
    {clip, time} = fixture.world,
    wanted = {message: new RegExp(error, 'u')}
  assert.throws(
    () => {
      sampleAnimation(glbScene(bytes), {clip, time})
    },
    wanted,
    JSON.stringify(edits)
  )
}

// Bad clip indices and sample times throw a RangeError.
for (const {error, clip, time} of fixture.calls) {
  const bytes = helpers.build({}, {}),
    wanted = {message: new RegExp(error, 'u'), name: 'RangeError'}
  assert.throws(
    () => {
      // Reflect passes a non-numeric clip as a JavaScript caller could.
      Reflect.apply(sampleAnimation, globalThis, [glbScene(bytes), {clip, time: Number(time)}])
    },
    wanted,
    `${error} ${String(clip)} ${String(time)}`
  )
}

// An emptied case list would pass without running anything.
{
  const filled = z.array(z.unknown()).nonempty(),
    group = z.object({poses: filled}),
    groups = z.array(group).nonempty()
  z.object({groups, rejections: filled}).parse(fixture.command)
}

// The shared MCP query must not accept the command-only field.
{
  const {clip, time} = fixture.world,
    query = {animation: {clip, time}}
  assert.equal(geometryQuery.safeParse(query).success, false)
}

// The command reports morphs, node transforms and skin at the requested instant, and the rest pose without one.
for (const {id, sampling, rest, poses} of fixture.command.groups) {
  const {command} = fixture,
    base = Object.assign(globalThis.structuredClone(command.query), {id}),
    point = z.array(z.number()),
    row = z.object({landmarks: z.array(point)}),
    rows = z.tuple([row])
  helpers.report({edits: command.edits, query: base, sampling}, still => {
    const [before] = rows.parse(still.rows)
    helpers.near(before.landmarks.flat(), rest.flat(), `rest ${id}`)
    for (const {time, landmarks} of poses) {
      const animation = {clip: command.clip, time},
        label = `${id} ${JSON.stringify(sampling)} at ${String(time)}`,
        query = Object.assign(globalThis.structuredClone(base), {animation})
      helpers.report({edits: command.edits, query, sampling}, shown => {
        const [after] = rows.parse(shown.rows)
        helpers.near(after.landmarks.flat(), landmarks.flat(), label)
        assert.equal(shown.fingerprint, still.fingerprint, label)
      })
    }
  })
}

// A bad instant or clip gives the command's one generic message and no report.
for (const {animation, edits = {}} of fixture.command.rejections) {
  const {command} = fixture,
    merged = Object.assign(globalThis.structuredClone(command.edits), edits),
    query = Object.assign(globalThis.structuredClone(command.query), {animation})
  helpers.command({edits: merged, query, sampling: {}}, result => {
    assert.deepEqual(result, command.failure, JSON.stringify({animation, edits}))
  })
}

// Limits need an audit and finite, known, non-negative values.
for (const refused of fixture.command.refused) {
  assert.equal(geometryQuery.safeParse(refused).success, false, JSON.stringify(refused))
}

// The command measures skinned vertex 1, one metre from the only joint, against the caller's distance.
for (const {exceeded, limit} of fixture.command.attachments) {
  const {command} = fixture,
    edits = Object.assign(globalThis.structuredClone(command.edits), {'document.nodes.0.name': 'root'}),
    query = Object.assign(globalThis.structuredClone(command.query), {
      audit: true,
      id: 'node:1/primitive:0',
      limits: {attachment: {joint: 'root', maxDistance: limit, vertex: 1}, minThickness: 1}
    })
  helpers.report({edits, query, sampling: {}}, ({rows}) => {
    const text = JSON.stringify(rows)
    assert.ok(text.includes(`"code":"attachment","exceeded":${exceeded},`), text)
    assert.ok(text.includes(`"limit":${limit},"observed":1,`), text)
    assert.ok(text.includes('"code":"thinShell","exceeded":null,"limit":1,"observed":null'), text)
  })
}

// Several components at several instants, through the same command.
{
  const {sweep} = fixture,
    {control, moving, still} = sweep
  /** @type {(weight: number) => Uint8Array} - Encodes the boxes, with this first skin weight. */
  const assemble = weight => {
    const numbers = z.array(z.number()).parse([])
    for (const {kind, values} of sweep.arrays) {
      let typed = new Float32Array(values.map(value => (kind === 'Float32' && values.length === 32 ? value * weight : value)))
        .buffer
      if (kind === 'Uint16') {
        typed = new Uint16Array(values).buffer
      } else if (kind === 'Uint32') {
        typed = new Uint32Array(values).buffer
      }
      for (const byte of new Uint8Array(typed)) {
        numbers.push(byte)
      }
    }
    return writeGlb(sweep.document, new Uint8Array(numbers))
  }
  const bytes = assemble(1),
    component = z.looseObject({
      bounds: z.unknown().optional(),
      codes: z.array(z.string()).optional(),
      contact: z.boolean().nullish(),
      degenerateFaces: z.number().nullish(),
      maxEdgeLengthChange: z.number().nullish(),
      sampledDepth: z.number().nullish(),
      role: z.string().nullish(),
      unavailable: z.string().optional(),
      unknown: z.array(z.string()).optional()
    }),
    components = z.array(component),
    frame = z.looseObject({components: components.optional(), time: z.number()}),
    answer = z.looseObject({components, frames: z.array(frame).optional()})
  /**
   * @typedef {Readonly<{bounds?: unknown, codes?: readonly string[] | undefined, contact?: boolean | null | undefined, degenerateFaces?: number | null | undefined, maxEdgeLengthChange?: number | null | undefined, role?: string | null | undefined, sampledDepth?: number | null | undefined, unavailable?: string | undefined, unknown?: readonly string[] | undefined}>} Part
   * @typedef {Readonly<{components: readonly Part[], frames?: ReadonlyArray<Readonly<{components?: readonly Part[] | undefined, time: number}>> | undefined}>} Answer
   */
  /**
   * @param {object} query - Command query.
   * @param {(report: Answer) => void} verify - Receives the parsed report.
   */
  const run = (query, verify) => {
    helpers.command({input: () => bytes, query}, ({status, stderr, stdout}) => {
      assert.deepEqual({status, stderr}, fixture.command.success, JSON.stringify(query))
      verify(answer.parse(JSON.parse(stdout)))
    })
  }

  // The part touches its neighbor only between its end points, so the static report has no contact.
  const {frames, limit, times} = sweep.crossing,
    part = {against: still, id: moving, limits: {attachment: limit}}
  run({animation: {clip: 0, times}, components: [part]}, report => {
    assert.equal(report.components.at(0)?.contact, false)
    assert.equal(report.components.at(0)?.role, 'earring')
    assert.equal(report.components.at(0)?.codes?.includes('contact'), false)
    assert.equal(report.frames?.length, frames.length)
    for (const [at, wanted] of frames.entries()) {
      const shown = z
        .looseObject({
          attachmentDistance: z.number(),
          bounds: z.array(z.array(z.number())),
          contact: z.boolean(),
          sampledDepth: z.number()
        })
        .parse(report.frames.at(at)?.components?.at(0))
      assert.equal(shown.contact, wanted.contact)
      helpers.near(
        [shown.sampledDepth, shown.attachmentDistance, ...shown.bounds.flat()],
        [wanted.depth, wanted.distance, ...wanted.bounds.flat()],
        `crossing frame ${String(at)}`
      )
    }
  })

  // A skinned part reports its stretch; an unskinned one cannot, but its bounds show the motion.
  run({animation: {clip: 1, times: [1]}, components: [{id: still}, {id: control}, {id: 'node:0/primitive:7'}]}, report => {
    const [skinned, rigid, missing] = report.frames?.at(0)?.components ?? [],
      bounds = JSON.stringify(rigid?.bounds)
    helpers.near([Number(skinned?.maxEdgeLengthChange)], [2], 'skinned edge change')
    assert.equal(rigid?.maxEdgeLengthChange, null)
    // Without a neighbor, depth is unknown and never zero.
    assert.equal(rigid.sampledDepth, null)
    assert.notEqual(bounds, JSON.stringify(report.components.at(1)?.bounds))
    assert.equal(typeof missing?.unavailable, 'string')
    // Node roles win over mesh roles, and unsafe text is dropped.
    const roles = []
    for (const {role} of report.components) {
      roles.push(role)
    }
    // An ID that names no part gets no role, whatever node its digits point at.
    assert.deepEqual(roles, [null, 'stud', undefined])
  })

  // A part with invalid skin weights is reported as a fault and costs its neighbors nothing.
  const unweighted = assemble(0)
  helpers.command({input: () => unweighted, query: {components: [{id: moving}, {id: still}]}}, result => {
    assert.deepEqual({status: result.status, stderr: result.stderr}, fixture.command.success)
    const [healthy, faulty] = answer.parse(JSON.parse(result.stdout)).components
    assert.notEqual(healthy?.bounds, null)
    assert.equal(faulty?.bounds, null)
    assert.equal(faulty.codes?.includes('invalidWeights'), true)
  })

  // Collapsed faces are counted, and checks they prevent are unknown rather than clear.
  run({animation: {clip: 2, times: [1]}, components: [{id: control}]}, report => {
    const [shown] = report.frames?.at(0)?.components ?? []
    assert.equal(shown?.degenerateFaces, 12)
    assert.equal(shown.unknown?.includes('nonManifold'), true)
  })

  // A bad sample keeps the static report and earlier samples, and stops later ones.
  run({components: [{id: moving}]}, fixed => {
    for (const {clip, kept, times: asked} of sweep.stopped) {
      run({animation: {clip, times: asked}, components: [{id: moving}]}, report => {
        assert.deepEqual(report.components, fixed.components)
        assert.equal(report.frames?.length, kept + 1)
        assert.deepEqual(report.frames.at(-1), {time: asked[kept], unavailable: sweep.unavailable})
      })
    }
  })

  for (const query of sweep.rejected) {
    helpers.command({input: () => bytes, query}, result => {
      assert.deepEqual(result, fixture.command.failure, JSON.stringify(query))
    })
  }

  // The input stays as it was, and the ordinary report gains no field.
  const copy = new Uint8Array(bytes)
  inspectSelection(bytes, {animation: {clip: 0, times}, components: [part]}, inspectGLB)
  assert.deepEqual(bytes, copy)
  const plain = JSON.stringify(inspectSelection(bytes, {audit: true, id: moving}, inspectGLB))
  assert.equal(plain, JSON.stringify(inspectGLB(bytes, {audit: true, id: moving})))
  assert.ok(!/"animation"|"role"|"components":\[\{"id"/u.test(plain), plain)

  // One history holds one moment: another instant, or the rest pose, is refused.
  /** @type {(time?: number) => Parameters<typeof compareRun>[0]} */
  const at = time => {
    const query = {against: still, audit: true, id: moving},
      report = inspectGLB(bytes, Object.assign(query, typeof time === 'number' && {animation: {clip: 0, time}})),
      [shown] = componentFindings([{report}]).components
    assert.ok(shown)
    return shown
  }
  const first = compareRun(at(0), {}),
    history = 'history' in first ? first.history : null
  assert.equal(compareRun(at(0), {history}).status, 'compared')
  for (const moment of [at(0.5), at()]) {
    for (const sameComponent of [false, true]) {
      const result = compareRun(moment, {history, sameComponent})
      assert.equal(result.status, 'notComparable')
      assert.equal('reason' in result && result.reason, 'Different clip or time.')
    }
  }
}
