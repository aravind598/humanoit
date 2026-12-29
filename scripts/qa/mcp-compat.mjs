// Compare two trusted, installed checkouts. No pairing or editor calls.
import {isDeepStrictEqual} from 'node:util'
import {realpath} from 'node:fs/promises'
import {resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'

export function listedContracts(prompts,templates){
  if(prompts.nextCursor||templates.nextCursor)throw Error('Incomplete prompt or resource template catalog')
  const entries=new Map()
  for(const {name,arguments:args=[]} of prompts.prompts){
    const key='prompt:'+name
    // MCP prompt arguments are strings. Reuse the optional-input comparison.
    const properties=Object.fromEntries(args.map(arg=>[arg.name,{type:'string'}]))
    if(entries.has(key)||Object.keys(properties).length!==args.length)throw Error('Duplicate prompt or argument '+name)
    const required=args.filter(arg=>arg.required).map(arg=>arg.name).sort()
    entries.set(key,{inputSchema:{properties,required}})
  }
  for(const {name,uriTemplate,mimeType} of templates.resourceTemplates){
    const key='template:'+uriTemplate
    if(entries.has(key))throw Error('Duplicate resource template '+uriTemplate)
    entries.set(key,{name,mimeType})
  }
  return entries
}

async function catalog(root){
  const {permission,wizardNeedsFiles}=await import(pathToFileURL(resolve(root,'src/automation/protocol.js')))
  const client=new Client({name:'compat-'+crypto.randomUUID(),version:'1'})
  try{
    await client.connect(new StdioClientTransport({command:process.execPath,cwd:root,
      args:['mcp/server.mjs','http://127.0.0.1:6196']}))
    const entries=listedContracts(await client.listPrompts(),await client.listResourceTemplates())
    const {tools,nextCursor}=await client.listTools()
    if(nextCursor||!tools.length)throw Error('Incomplete tool catalog')
    for(const {name,inputSchema,outputSchema,annotations} of tools){
      // Sample routing only. Editor enforcement (including combined grants) needs behavioral tests.
      const grants=name==='humanoit_pair'?[]:[{}, {source:'pose.glb'}, {id:'layer'}, {point:{}},
        {event:{type:'scan'}},{event:{type:'fitPhotos',refitOnCopy:true}}]
        .map(args=>[permission(name,args),wizardNeedsFiles(name,args)])
      if(entries.has(name))throw Error('Duplicate tool '+name)
      entries.set(name,{inputSchema,outputSchema,annotations,grants})
    }
    const {resources,nextCursor:more}=await client.listResources()
    if(more||!resources.length)throw Error('Incomplete resource catalog')
    for(const {uri,mimeType} of resources){
      if(entries.has(uri))throw Error('Duplicate resource '+uri)
      if(mimeType==='text/markdown'){
        const {contents}=await client.readResource({uri})
        if(!contents.some(c=>c.uri===uri&&c.text?.trim()))throw Error('Missing guide '+uri)
      }
      entries.set(uri,{mimeType})
    }
    return entries
  }finally{await client.close()}
}

// Ignore documentation edits, including inside nested schemas. Keep fields named "description".
function schema(value,fields=false){
  if(Array.isArray(value))return value.map(v=>schema(v))
  if(!value||typeof value!=='object')return value
  return Object.fromEntries(Object.entries(value)
    .filter(([key])=>fields||!['description','title','examples'].includes(key))
    .map(([key,v])=>[key,!fields&&['default','const','enum'].includes(key)?v:schema(v,!fields&&['properties','$defs'].includes(key))]))
}

/**
 * True when the only annotation change is a tool turning destructive. That just makes a client ask more,
 * so it is reported and not flagged.
 * @param {string} field - Compared field.
 * @param {unknown} before - Baseline value. Annotation values are primitives.
 * @param {unknown} after - Candidate value.
 * @returns {boolean} Whether to report instead of flag.
 */
function turnedDestructive(field, before, after) {
  if (field !== 'annotations' || !(before instanceof Object) || !(after instanceof Object)) {
    return false
  }
  const next = new Map(Object.entries(after))
  const old = new Map(Object.entries(before))
  return (
    old.get('destructiveHint') === false &&
    next.get('destructiveHint') === true &&
    [...new Set([...old.keys(), ...next.keys()])].every(
      key => key === 'destructiveHint' || old.get(key) === next.get(key)
    )
  )
}

/**
 * @param {unknown} value - Any JSON value.
 * @returns {value is Record<string, unknown>} Whether it is an object with named members.
 */
function isMembers(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * @param {unknown} schema - Tool schema.
 * @returns {Record<string, unknown>} Its properties, or none.
 */
function properties(schema) {
  if (isMembers(schema) && isMembers(schema.properties)) {
    return schema.properties
  }
  return {}
}

/**
 * An input that only accepts more listed values keeps every old call working. Such a list is reported
 * and put back to its old value in the candidate, so the comparison flags every other change.
 * @param {unknown} name - Tool name, for the report.
 * @param {unknown} before - Baseline input schema.
 * @param {unknown} after - Candidate input schema, a copy that is changed in place.
 */
function setAsideAddedChoices(name, before, after) {
  const old = properties(before)
  for (const [key, property] of Object.entries(properties(after))) {
    const baseline = old[key]
    if (isMembers(baseline) && isMembers(property)) {
      /** @type {unknown} */
      const listed = baseline.enum
      /** @type {unknown} */
      const next = property.enum
      const grown = Array.isArray(listed) && Array.isArray(next) && next.length > listed.length
      if (grown && listed.every(value => next.includes(value))) {
        globalThis.console.log(String(name), 'input', key, 'accepts more values')
        property.enum = listed
      }
    }
  }
}

/*
 * Strict clients may reject an added output field, so each one needs the owner's approval. This one was
 * approved in #313 with exactly this schema.
 */
const approvedWarnings = {
  type: 'array',
  minItems: 1,
  maxItems: 8,
  items: {type: 'string', minLength: 1, maxLength: 120}
}

/**
 * The approved optional output property is reported and added to the baseline, so the comparison still
 * flags a different schema, a required entry and every other change.
 * @param {unknown} name - Tool name.
 * @param {unknown} before - Baseline output schema, a copy that is changed in place.
 * @param {unknown} after - Candidate output schema.
 */
function setAsideApprovedOutput(name, before, after) {
  const old = properties(before)
  const added =
    Object.hasOwn(properties(after), 'coverageWarnings') && !Object.hasOwn(old, 'coverageWarnings')
  if (name === 'humanoit_fit_mesh' && added) {
    globalThis.console.log(name, 'adds output coverageWarnings')
    old.coverageWarnings = approvedWarnings
  }
}

export function compare(before,after){
  const changes=[]
  for(const [name,old] of before){
    const next=after.get(name)
    if(!next){changes.push(name+' removed');continue}
    for(const field of Object.keys(old)){
      const a=schema(old[field]),b=schema(next[field])
      if(field==='inputSchema'&&b?.properties){
        setAsideAddedChoices(name, a, b)
        for(const key of Object.keys(b.properties)){
          if(!Object.hasOwn(a.properties??{},key)&&!b.required?.includes(key)&&b.properties[key]?.default===undefined)delete b.properties[key]
        }
      }
      if (field === 'outputSchema') {
        setAsideApprovedOutput(name, a, b)
      }
      if (turnedDestructive(field, a, b)) {
        globalThis.console.log(name, 'is now marked destructive')
        continue
      }
      if(!isDeepStrictEqual(a,b))changes.push(name+' changed '+field)
    }
  }
  return changes
}

if(import.meta.main??(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))){
  if(process.argv.length!==3)throw Error('Usage: node scripts/qa/mcp-compat.mjs <trusted-baseline-directory>')
  const root=await realpath(resolve(import.meta.dirname,'../..'))
  const baseline=await realpath(process.argv[2])
  if(root===baseline)throw Error('Choose a separate clean baseline checkout.')
  const before=await catalog(baseline)
  const after=await catalog(root)
  const changes=compare(before,after)
  for(const name of after.keys())if(!before.has(name))console.log('Added',name)
  console.log('Compared',before.size,'baseline entries. Review flags:',changes.length)
  for(const change of changes)console.error(change)
  if(changes.length)process.exitCode=1
}
