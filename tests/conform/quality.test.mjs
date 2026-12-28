import {Bone, BufferAttribute, BufferGeometry, Group, Mesh, MeshBasicMaterial, Texture} from 'three'
import {compareRun, componentFindings, historySchema} from '../../src/automation/quality-protocol.js'
import assert from 'node:assert/strict'
import fixture from '../fixtures/uv-binding.json' with {type: 'json'}
import {inspectFigure} from '../../src/automation/inspect-figure.js'
import {inspectGLB} from '../../scripts/inspect-glb.mjs'
import {linearPng} from '../../src/platform/linear-png.js'
import samples from '../fixtures/component-findings.json' with {type: 'json'}
import {writeGlb} from '../../src/rig/sparse.js'
import {z} from 'zod'

// Node runs this synchronous module as a single test. A failed binding names the exact fixture case.
const {height, width} = fixture,
  cost = z.object({materialScanTruncated: z.boolean(), unresolvedBaseColor: z.boolean()}),
  dimensions = z.array(z.number()),
  /** @type {(finding: Readonly<{faces: readonly number[], vertices: readonly number[]}>) => number[]} */
  listed = finding => [...finding.vertices, ...finding.faces],
  maps = z.object({baseColorTexture: dimensions.nullish()}),
  pixels = new Uint8Array(width * height),
  png = linearPng(pixels, width, height),
  positions = new Float32Array(fixture.positions),
  rawUv = z.object({texelsPerMetre: z.number().nullable()}),
  rootNode = 0,
  row = z.object({audit: z.object({cost, uv0: rawUv}), finishes: z.unknown(), material: z.object({maps})}),
  schema = z.object({rows: z.tuple([row])}),
  uv = new Float32Array(fixture.uv),
  uvEnd = positions.byteLength + uv.byteLength,
  vertexStream = new Uint8Array(uvEnd + png.length)
vertexStream.set(new Uint8Array(positions.buffer))
vertexStream.set(new Uint8Array(uv.buffer), positions.byteLength)
vertexStream.set(png, uvEnd)
for (const {attributes, density, finishes, materials, missing, primitive, slot, truncated} of fixture.cases) {
  const context = JSON.stringify({attributes, materials, slot}),
    data = writeGlb(
      {
        accessors: fixture.accessors,
        asset: {version: '2.0'},
        bufferViews: [
          {buffer: 0, byteLength: positions.byteLength},
          {buffer: 0, byteLength: uv.byteLength, byteOffset: positions.byteLength},
          {buffer: 0, byteLength: png.length, byteOffset: uvEnd}
        ],
        buffers: [{byteLength: vertexStream.length}],
        extensionsUsed: ['KHR_texture_transform'],
        images: [{bufferView: 2, mimeType: 'image/png'}],
        materials: materials ?? [{pbrMetallicRoughness: {baseColorTexture: slot}}],
        meshes: [{primitives: [primitive ?? {attributes, material: 0}]}],
        nodes: [{mesh: 0}],
        scene: 0,
        scenes: [{nodes: [rootNode]}],
        textures: [{source: 0}]
      },
      vertexStream
    ),
    report = schema.parse(inspectGLB(data, {audit: true, id: 'node:0/primitive:0'})),
    [surface] = report.rows
  if (Array.isArray(slot)) {
    z.null().parse(surface.material.maps.baseColorTexture)
  } else if (slot) {
    assert.deepEqual(surface.material.maps.baseColorTexture, [width, height], context)
  }
  assert.equal(surface.audit.uv0.texelsPerMetre !== null, density, context)
  assert.equal(surface.audit.cost.unresolvedBaseColor, missing, context)
  assert.equal(surface.audit.cost.materialScanTruncated, truncated === true, context)
  assert.deepEqual(surface.finishes, finishes, context)
}

// Component findings, from real editor and GLB reports.
{
  const loose = z.looseObject({}),
    /** @type {Map<string, object>} */
    reports = new Map()
  for (const {against, id, meshes, name, zone} of samples.cases) {
    const figure = {group: new Group()}
    for (const entry of meshes) {
      const {index, map, materials, points, uvs, weights} = entry,
        {live} = z.object({live: z.record(z.string(), loose).prefault({})}).parse(entry),
        geometry = new BufferGeometry(),
        material = Object.assign(new MeshBasicMaterial(), live.fields),
        mesh = new Mesh(
          geometry,
          Array.from({length: materials}, () => material)
        )
      geometry.setAttribute('position', new BufferAttribute(new Float32Array(points), samples.size.position))
      if (index.length > samples.size.none) {
        geometry.setIndex(index)
      }
      if (uvs.length > samples.size.none) {
        geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), samples.size.uv))
      }
      Object.assign(mesh, live.mesh)
      Object.assign(new Object(material.color), live.rgb)
      Object.assign(geometry.attributes, live.attributes)
      if (map) {
        material.map = new Texture()
      }
      if (weights.length > samples.size.none) {
        const bones = ['hand_l', 'hand_r'].map(bone => Object.assign(new Bone(), {name: bone})),
          // A weight in the second lane follows the right hand.
          joints = Uint16Array.from(weights, (_unused, lane) => lane % bones.length),
          lanes = samples.size.skin
        Object.assign(mesh, {skeleton: {bones}})
        geometry.setAttribute('skinIndex', new BufferAttribute(joints, lanes))
        geometry.setAttribute('skinWeight', new BufferAttribute(new Float32Array(weights), lanes))
      }
      // The first mesh plays the fitted body.
      if (!('mesh' in figure)) {
        Object.assign(figure, {geometry, mesh})
      }
      figure.group.add(mesh)
    }
    figure.group.updateMatrixWorld()
    assert.ok(!JSON.stringify(inspectFigure({body: {}, stage: {figure}}, {id})).includes('finishes'), name)
    reports.set(
      name,
      loose.parse(inspectFigure({body: {}, stage: {figure}}, {against, audit: true, id, zone}))
    )
  }
  for (const {codes, found = [], name, unknown} of samples.cases) {
    const {components, findings} = componentFindings([{report: reports.get(name)}]),
      carried = findings.flatMap(finding => [finding.materials, finding.faces].flat())
    assert.deepEqual(
      [components.map(part => 'codes' in part && [part.source, part.codes, part.unknown]), carried],
      [[['editor', codes, unknown]], found],
      name
    )
  }

  {
    const data = writeGlb(samples.glb.json, new Uint8Array(new Float32Array(samples.glb.floats).buffer)),
      glb = z.looseObject({fingerprint: z.string()}).parse(inspectGLB(data, samples.glb.query)),
      {partId} = samples.expected.weightsOnly,
      requests = [
        {report: glb},
        {report: {}},
        {report: loose.parse(inspectGLB(data, {audit: true, id: 'node:9'}))},
        {expectedPartId: 'stale', report: glb}
      ],
      sent = JSON.stringify(requests),
      [weights, ...rejected] = componentFindings(requests).components,
      {findings} = componentFindings([{expectedPartId: partId, report: glb}]),
      // A GLB-sourced copy of a real report, with the null part ID of an incompatible file.
      sourced = JSON.stringify(reports.get('plane'))
        .replaceAll('"editor"', '"glb"')
        .replace('"path"', '"partId":null,"path"'),
      twin = loose.parse(JSON.parse(sourced))
    reports.set('glbPlane', twin)
    for (const [name, {floats, query}] of Object.entries(samples.glbVariants)) {
      const variant = writeGlb(samples.glb.json, new Uint8Array(new Float32Array(floats).buffer))
      reports.set(name, loose.parse(inspectGLB(variant, query)))
    }
    assert.deepEqual(componentFindings([{report: twin}]).components, [samples.expected.glbPlane])
    assert.equal(JSON.stringify(requests), sent)
    assert.deepEqual(weights, samples.expected.weightsOnly)
    assert.deepEqual(rejected, samples.expected.unavailable)
    assert.equal(findings.length, samples.counts.matched)

    {
      const bad = {report: reports.get('bad')},
        capped = componentFindings([bad, bad, bad, {report: glb}]),
        {counts, expected} = samples,
        mixed = componentFindings([
          {report: reports.get('bad'), unexpected: true},
          {report: reports.get('sharedUv')},
          {report: reports.get('collapsed')},
          {report: reports.get('unweighted')}
        ]),
        owned = capped.components.map(part => 'codes' in part && [part.codes.length]),
        rejection = expected.unavailable.at(samples.size.none),
        rows = [{audit: {unavailable: 'x'.repeat(counts.longId)}, id: 'a'}],
        [clipped] = componentFindings([{report: {rows, source: 'glb', version: 1}}]).components,
        wordy = {rows: [], source: 'glb', unavailable: 'x'.repeat(counts.longId), version: 1}
      assert.deepEqual(componentFindings([{report: wordy}]).components, [rejection])
      assert.ok(!JSON.stringify(clipped).includes('x'.repeat(counts.longId)))
      for (const key of ['id', 'partId', 'fingerprint']) {
        const padded = JSON.stringify(glb).replace(`"${key}":"`, `$&${'x'.repeat(counts.longId)}`),
          report = loose.parse(JSON.parse(padded))
        assert.deepEqual(componentFindings([{report}]).components, [rejection])
      }
      // A face in two example pairs is listed once, while observed still counts the pairs.
      assert.deepEqual(
        mixed.findings.map(found => [
          found.code,
          found.component,
          found.request,
          found.severity,
          found.confidence,
          found.unit,
          found.vertices,
          found.observed,
          found.faces,
          found.pairs
        ]),
        expected.details
      )
      assert.equal(mixed.omitted, samples.size.none)
      assert.equal(capped.findings.length, counts.listed)
      assert.equal(capped.omitted, counts.omitted)
      // The cap limits listed findings only. Every component keeps all of its codes.
      assert.deepEqual(owned, counts.kept)
      assert.throws(() => componentFindings([]))
      assert.throws(() => componentFindings(Array.from({length: counts.tooMany}, () => bad)))
    }
  }

  {
    // One ID checked against two neighbors stays tied to its request and scope.
    const {components, findings} = componentFindings(
      ['zoned', 'farSide', 'twoContacts', 'inside'].map(name => ({report: reports.get(name)}))
    )
    assert.deepEqual(
      findings.map(found => [
        found.code,
        found.request,
        found.severity,
        found.confidence,
        found.unit,
        found.observed,
        found.lowerBound,
        found.faces,
        found.pairs,
        found.vertices
      ]),
      samples.expected.neighbors
    )
    assert.deepEqual(
      components.map(part => 'scope' in part && part.scope),
      samples.expected.scopes
    )
  }

  // One field of a real report changes, to values its producer emits or must never emit.
  for (const {base, from, outcome, to} of samples.variants) {
    const edited = JSON.stringify(reports.get(base)).replace(from, to),
      {components, findings} = componentFindings([{report: loose.parse(JSON.parse(edited))}])
    assert.deepEqual(
      [
        components.map(part => [
          'unknown' in part && part.unknown,
          'unavailable' in part && part.unavailable
        ]),
        findings.map(found => [found.code, found.observed, found.lowerBound, listed(found)])
      ],
      outcome,
      `${base} ${to}`
    )
  }

  // Comparing runs, scripted in the fixture. A refused step keeps the history, as a caller would.
  {
    const none = {added: [], cleared: [], firstMeasured: [], returned: []},
      sourced = JSON.stringify(reports.get('glbPlane')).replaceAll('"body"', '"node:0/primitive:0"'),
      step = z.strictObject({
        changes: loose.default({}),
        given: z.unknown().optional(),
        last: loose.optional(),
        patch: loose.default({}),
        reason: z.unknown().default(false),
        run: z.string(),
        stated: z.boolean().optional(),
        status: z.string().default('compared')
      })
    for (const [name, text] of Object.entries({
      glbScoped: sourced,
      glbZoned: sourced.replace('"zone":null', '"zone":"leftHand"'),
      printed: JSON.stringify(reports.get('plane')).replace('{', '{"fingerprint":"a",')
    })) {
      reports.set(name, loose.parse(JSON.parse(text)))
    }
    for (const script of z.array(z.array(step)).parse(samples.compare)) {
      /** @type {{history?: object}} */
      const kept = {}
      for (const entry of script) {
        const {changes, last, patch, reason, run, stated, status} = entry,
          asked = run.split(' ').map(name => ({report: reports.get(name)})),
          component = componentFindings(asked).components.pop() ?? {unavailable: 'No report.'},
          {given = kept.history && Object.assign(loose.parse(kept.history), patch)} = entry,
          inputs = JSON.stringify([component, given]),
          message = JSON.stringify(entry),
          result = compareRun(component, {history: given, sameComponent: stated})
        assert.deepEqual([result.status, 'reason' in result && result.reason], [status, reason], message)
        assert.equal(JSON.stringify([component, given]), inputs, message)
        assert.equal('history' in result, status === 'first' || status === 'compared', message)
        if (result.status === 'compared') {
          assert.deepEqual(result.changes, Object.assign(loose.parse(none), changes), message)
        }
        if ('history' in result) {
          // The next step reads what survives JSON.
          const text = JSON.stringify(result.history)
          kept.history = historySchema.parse(JSON.parse(text))
          assert.deepEqual(kept.history, result.history, message)
          if (last) {
            assert.deepEqual(result.history.runs, [last], message)
          }
        }
      }
    }
  }
}
