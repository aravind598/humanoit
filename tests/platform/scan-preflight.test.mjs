import test from 'node:test'
import assert from 'node:assert/strict'
import {writeGlb} from '../../src/rig/sparse.js'
import {parseScan} from '../../src/conform/scan.js'
import {commands} from '../../src/automation/fit-protocol.js'

const schema = commands.humanoit_fit_mesh.outputSchema,
  preflight = schema.shape.preflight.unwrap()

test('preflight describes the selected primitive without assigning anatomical meaning',async()=>{
  const positions=new Float32Array([0,0,0,1,0,0,0,1,0])
  const bin=new Uint8Array(positions.buffer)
  const doc={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0,1]}],
    nodes:[{name:'Fitted body',mesh:0},{name:'Other',mesh:1},{name:'Inactive',mesh:1}],
    meshes:[{primitives:[{attributes:{POSITION:0},material:0,targets:[{POSITION:0}]}]},
      {primitives:[{attributes:{POSITION:0},material:1}]}],
    materials:[{},{}],buffers:[{byteLength:bin.length}],bufferViews:[{buffer:0,byteLength:bin.length}],
    accessors:[{bufferView:0,componentType:5126,type:'VEC3',count:3,min:[0,0,0],max:[1,1,0]}]}
  const mesh = await parseScan(writeGlb(doc, bin)),
    report = preflight.parse(mesh.preflight),
    warnings = report.warnings.join(' ')
  assert.deepEqual(report, mesh.preflight)
  assert.deepEqual(
    {...report, warnings: undefined},
    {
      selectedSurface: 'Fitted body',
      surfaceCount: 2,
      materialCount: 2,
      skinnedSurfaces: 0,
      morphedSurfaces: 1,
      selectedMorphTargets: 1,
      selectedSkinJoints: 0,
      originalPoints: 3,
      originalFaces: 1,
      workingPoints: 3,
      workingFaces: 1,
      warnings: undefined
    }
  )
  assert.match(warnings, /Only one triangle surface/u)
  assert.match(warnings, /Morph target deformation is not read/u)
  assert.match(warnings, /do not identify anatomy/u)
  assert.ok(mesh.positions instanceof Float32Array)
  assert.deepEqual(
    Array.from(mesh.positions),
    Array.from(positions, value => value * 100)
  )
  const fit = {
    fitId: globalThis.crypto.randomUUID(),
    axis: 'y',
    units: 'm',
    heightCm: 100,
    faceFitted: false,
    initialRmsMm: 0,
    fittedRmsMm: 0,
    finalRmsMm: 0,
    gaps: {rmsMm: 0, p95Mm: 0, maxMm: 0, over5mm: 0, samples: 3}
  }
  assert.deepEqual(schema.parse(fit), fit)
  assert.deepEqual(schema.parse({...fit, preflight: report}).preflight, report)
  assert.equal(schema.safeParse({...fit, preflight: {...report, surfaceCount: 0}}).success, false)
})

test('OBJ preflight counts geometry without guessing GLB metadata',async()=>{
  const source = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n',
    mesh = await parseScan(new globalThis.TextEncoder().encode(source)),
    report = preflight.parse(mesh.preflight)
  assert.equal(report.originalFaces, 1)
  assert.equal(report.workingFaces, 1)
  assert.equal(report.surfaceCount, undefined)
  assert.equal(report.materialCount, undefined)
  assert.equal(report.warnings.length, 1)
})
