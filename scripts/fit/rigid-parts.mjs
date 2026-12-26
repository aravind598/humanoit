import {readFile,stat,writeFile} from 'node:fs/promises'
import {evidenceFolder} from '../trial-review.mjs'
import {inspectParts,maxSourceBytes} from './part-source.js'

const [file,id,anchor,name,out,mask,side,...extra]=process.argv.slice(2)
if(!file||extra.length||id&&!(anchor&&name&&out)||mask&&!['selected','rest'].includes(side))
  throw Error('Usage: node scripts/fit/rigid-parts.mjs source.glb [partId joint|garment label new.garment.json [faces.json selected|rest]]')
if((await stat(file)).size>maxSourceBytes)throw Error('Choose a GLB up to 32 MB.')
const parts=await inspectParts(await readFile(file))
if(!id)console.log(JSON.stringify({warning:'Unverified boundaries. Index islands can be UV seams.',parts},null,2))
else{
  let part=parts.find(p=>p.id===id)
  if(!part||'blocked' in part)throw Error('Unknown, stale or unsupported part. Inspect the source again.')
  if(mask){
    if((await stat(mask)).size>2_000_000)throw Error('Use a compact JSON mask up to 2 MB.')
    const selection=JSON.parse(await readFile(mask,'utf8'))
    if(!part.partition||selection?.id!==id)throw Error('Mask must match the source primitive.')
    const split=await part.partition(selection.faces)
    console.error('Shared vertices:',split.sharedVertices,'Check open seams and attachment before use.')
    part=side==='selected'?split.selected:split.rest
  }
  const path=await evidenceFolder(out,new URL('../../',import.meta.url))
  await writeFile(path,JSON.stringify(part.packet(anchor,name)),{flag:'wx'})
}
