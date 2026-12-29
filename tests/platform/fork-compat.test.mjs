import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {build} from 'esbuild'
import {strToU8,zipSync} from 'fflate'
import {compare,listedContracts} from '../../scripts/qa/mcp-compat.mjs'
import {preference} from '../../src/app/preferences.js'
import {commands,permission} from '../../src/automation/protocol.js'
import {editorSession} from '../../src/automation/session.js'

test('discovery allows documentation, new tools and optional inputs but flags public drift',()=>{
  const inputSchema={type:'object',properties:{description:{type:'string'}}}
  const tool={inputSchema,outputSchema:{type:'object'},grants:['control'],annotations:{readOnlyHint:true}}
  const base=new Map([['fit',tool],['humanoit://guide',{mimeType:'text/markdown'}]])
  const next=structuredClone(base),fit=next.get('fit')
  next.set('new',{})
  fit.inputSchema.description='Clarification'
  fit.inputSchema.properties.extra={type:'number'}
  assert.deepEqual(compare(base,next),[])
  fit.inputSchema.properties.extra.default=3
  assert.deepEqual(compare(base,next),['fit changed inputSchema'])
  delete fit.inputSchema.properties.extra.default
  fit.inputSchema.required=['extra']
  fit.outputSchema.type='string'
  fit.annotations.readOnlyHint=false
  fit.grants=['files']
  next.delete('humanoit://guide')
  assert.deepEqual(compare(base,next),['fit changed inputSchema','fit changed outputSchema',
    'fit changed grants','fit changed annotations','humanoit://guide removed'])
  next.delete('fit')
  assert.ok(compare(base,next).includes('fit removed'))
  // A hint may turn destructive, never back, and hides no other annotation change.
  const safe = new Map([['save', {annotations: {destructiveHint: false, readOnlyHint: false}}]])
  const unsafe = new Map([['save', {annotations: {destructiveHint: true, readOnlyHint: false}}]])
  const mixed = new Map([['save', {annotations: {destructiveHint: true, readOnlyHint: true}}]])
  assert.deepEqual(compare(safe, unsafe), [])
  assert.deepEqual(compare(unsafe, safe), ['save changed annotations'])
  assert.deepEqual(compare(safe, mixed), ['save changed annotations'])
  // An input may accept more listed values. Removing or swapping one still flags.
  const pairs = (/** @type {readonly number[]} */ choices) =>
    new Map([['pair', {inputSchema: {properties: {port: {enum: choices}}}}]])
  assert.deepEqual(compare(pairs([1, 2]), pairs([1, 2, 3])), [])
  assert.deepEqual(compare(pairs([1, 2]), pairs([1])), ['pair changed inputSchema'])
  assert.deepEqual(compare(pairs([1, 2]), pairs([1, 3])), ['pair changed inputSchema'])
  const outputs = (/** @type {readonly number[]} */ choices) =>
    new Map([['pair', {outputSchema: {properties: {port: {enum: choices}}}}]])
  assert.deepEqual(compare(outputs([1, 2]), outputs([1, 2, 3])), ['pair changed outputSchema'])
  // Only the fit tool's approved optional coverageWarnings output is allowed, with exactly its schema.
  const warnings = {
    type: 'array',
    minItems: 1,
    maxItems: 8,
    items: {type: 'string', minLength: 1, maxLength: 120}
  }
  const reply = (
    /** @type {Readonly<Record<string, unknown>>} */ added,
    /** @type {readonly string[]} */ required = ['rms'],
    name = 'humanoit_fit_mesh'
  ) =>
    new Map([
      [name, {outputSchema: {type: 'object', properties: {rms: {type: 'number'}, ...added}, required}}]
    ])
  const flagged = ['humanoit_fit_mesh changed outputSchema']
  assert.deepEqual(compare(reply({}), reply({coverageWarnings: {...warnings, description: 'Notes'}})), [])
  assert.deepEqual(compare(reply({}), reply({coverageWarnings: {...warnings, maxItems: 9}})), flagged)
  assert.deepEqual(
    compare(reply({}), reply({coverageWarnings: warnings}, ['rms', 'coverageWarnings'])),
    flagged
  )
  assert.deepEqual(compare(reply({}), reply({coverageWarnings: warnings, extra: warnings})), flagged)
  assert.deepEqual(compare(reply({}), reply({otherWarnings: warnings})), flagged)
  assert.deepEqual(compare(reply({coverageWarnings: warnings}), reply({})), flagged)
  assert.deepEqual(
    compare(reply({}, ['rms'], 'other'), reply({coverageWarnings: warnings}, ['rms'], 'other')),
    ['other changed outputSchema']
  )
})

test('prompt and template discovery protects names and required arguments, ignoring prose',()=>{
  const template={name:'item',uriTemplate:'test://{id}',mimeType:'text/plain'}
  const list=(args=[],name='hair',templates=[template])=>listedContracts(
    {prompts:[{name,arguments:args}]},{resourceTemplates:templates})
  const base=list([{name:'view',description:'Before'}])
  assert.deepEqual(compare(base,list([{name:'style'},{name:'view',description:'After'}])),[])
  assert.deepEqual(compare(base,list([{name:'view',required:true}])),['prompt:hair changed inputSchema'])
  assert.deepEqual(compare(list(),list([{name:'style',required:true}])),['prompt:hair changed inputSchema'])
  assert.deepEqual(compare(base,list()),['prompt:hair changed inputSchema'])
  assert.deepEqual(compare(base,list([],'cut',[])),['prompt:hair removed','template:test://{id} removed'])
})

test('geometry inspection validates query shape, result units and access',()=>{
  const name='humanoit_inspect_geometry'
  const {inputSchema,outputSchema,readOnly}=commands[name]
  const query=inputSchema.parse({id:'body',vertices:[0]})
  assert.equal(readOnly,true)
  assert.equal(permission(name,query),'control')
  for(const args of [{path:'file.glb'},{vertices:['0']},{point:[0,1]},{vertices:Array(9).fill(0)}])
    assert.equal(inputSchema.safeParse(args).success,false)
  const result={version:1,source:'editor',units:'m',axes:'XYZ',confidence:'sample',count:0,next:null,rows:[]}
  assert.deepEqual(outputSchema.parse(result),result)
  assert.equal(outputSchema.safeParse({...result,units:'mm'}).success,false)
})

test('a clean editor grants nothing and retains native export defaults',()=>{
  globalThis.window=new EventTarget()
  try{
    const session=editorSession({})
    for(const key of ['enabled','control','files','capture'])assert.equal(session[key],false,key)
    for(const [key,value] of Object.entries({units:'cm',textureSize:2048,captureSize:0,boneNames:'plain',transparentPNG:false}))
      assert.equal(preference(key),value,key)
  }finally{delete globalThis.window}
})

test('the Photo Studio entry is compiled out for production and an explicitly absent flag',async()=>{
  for(const [dev,flag,expected] of [[true,undefined,false],[true,false,false],[false,true,false],[true,true,true]]){
    const define={'import.meta.env.DEV':String(dev)}
    define.__HUMANOIT_PHOTO__=String(flag)
    const result=await build({entryPoints:['src/app/dialogs.js'],bundle:true,format:'esm',external:['*'],
      define,write:false,metafile:true,minifySyntax:true})
    const imports=Object.values(result.metafile.outputs).flatMap(file=>file.imports)
    assert.equal(imports.some(entry=>entry.path.endsWith('/photo-studio.js')),expected)
  }
})

/** @returns {Promise<void>} Run inside the loader hooks registered by the test below. The fake dialog only cancels, so no terms are accepted. */
async function cancelPreview() {
  let prompts = 0
  const ignore = () => false
  const dialog = {
    onclose: ignore,
    remove: ignore,
    returnValue: 'cancel',
    setAttribute: ignore,
    showModal: () => {
      prompts += 1
      globalThis.queueMicrotask(() => {
        dialog.onclose()
      })
    }
  }
  const page = {body: {append: ignore}, createElement: () => dialog}
  Object.defineProperty(globalThis, 'window', {configurable: true, value: new globalThis.EventTarget()})
  Object.defineProperty(globalThis, 'document', {configurable: true, value: page})
  try {
    const {photoStudio} = await import('../../src/app/photo-studio.js')
    const state = {attachments: {}, engine: 'epic', look: {}, name: 'Synthetic'}
    const session = {
      modal: () => assert.fail('cancelled publisher prompt still opened the viewer'),
      origin: '',
      runtime: {root: {}},
      s: state,
      snapshot: () => state,
      get stage() {
        return assert.fail('cancelled publisher prompt still read the character')
      },
      /**
       * @param {string} title - Unused progress label.
       * @param {() => Promise<ArrayBuffer | undefined>} work - Snapshot step.
       * @returns {Promise<ArrayBuffer | undefined>} The snapshot, if any.
       */
      task: async (title, work) => {
        const bytes = await work()
        return bytes
      }
    }
    await photoStudio(session, state, '', JSON.stringify(state))
    await photoStudio(session, state, '', JSON.stringify(state))
    // The second attempt asks again, so a cancelled prompt leaves nothing behind.
    assert.equal(prompts, 2)
  } finally {
    Reflect.deleteProperty(globalThis, 'window')
    Reflect.deleteProperty(globalThis, 'document')
  }
}

test('a synthetic v3 Petite archive migrates and reopens without changing its look or pose',async()=>{
  // Same empty runtime fixtures as pose-mcp. Exercise storage without licensed models.
  const hooks=registerHooks({load(url,ctx,next){
    if(url.endsWith('/src/posing/solver-data.js'))return {format:'module',shortCircuit:true,
      source:'export const drivers=[],twists={},count=0,rows=[],columns=[],basis=[],packed=null,predictor=null'}
    if(url.endsWith('/src/epic/tables.js'))return {format:'module',shortCircuit:true,source:'export default {}'}
    return next(url,ctx)
  }})
  try{
    const {readProject,bundle}=await import('../../src/app/storage.js')
    const {project}=await import('../../src/app/models.js')
    const initial=project('neutral')
    assert.deepEqual([initial.pose,initial.amount,initial.correctives],['relaxed',100,true])
    assert.deepEqual([initial.look.shade,initial.look.light,initial.look.skinLibrary],['studio','nocturne','procedural'])
    const pose={pose:'t',amount:61,correctives:false,angles:{upperarm_l:[-12,26,3],lowerarm_r:[7,-4,18]},translations:{pelvis:[0,.02,0]}}
    const old={version:3,engine:'epic',preset:'petite',name:'Legacy',...pose,head:{scale:1.25},look:{skin:'#123456'}}
    function verify(state){
      assert.deepEqual([state.preset,state.name,state.head.scale,state.look.skin],['asian','Legacy',1.25,'#123456'])
      for(const key of Object.keys(pose))assert.deepEqual(state[key],pose[key],key)
    }
    const opened=await readProject(zipSync({'project.json':strToU8(JSON.stringify(old))}))
    verify(opened)
    verify(await readProject(await bundle(opened)))
    await cancelPreview()
  }finally{hooks.deregister()}
})
