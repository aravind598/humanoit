import {HEAD} from './archive.js'

// The welded template starts with the portrait (including the collar seam).
// Classify in template space so a taller character or a head turn cannot
// move a vertex into or out of the physics fingerprint.
export const portraitVertex=(anchor,i)=>anchor[i*3+1]>=1.46
const necks=new WeakMap()
export function bodySurface(points,anchor,collar=true){
  if(!anchor||!points||points.length!==anchor.length||points.length<=HEAD*3)return points
  if(!collar)return points.subarray(3*HEAD)
  let neck=necks.get(anchor)
  if(!neck){
    neck=[]
    for(let i=0;i<3*HEAD;i+=3)if(!portraitVertex(anchor,i/3))neck.push(i)
    necks.set(anchor,neck)
  }
  const out=new Float32Array(points.length-3*HEAD+3*neck.length)
  let j=0
  for(const i of neck){
    // The face solver can change a seam coordinate by one float ULP.
    // Use the garment fitter's 0.1 mm precision and normalize signed zero.
    for(let k=i;k<i+3;k++)out[j++]=(Math.round(points[k]*10000)||0)/10000
  }
  out.set(points.subarray(3*HEAD),j)
  return out
}

/**
 * Sand follows the body and collar, not the unrelated portrait. Use template
 * classification so a real body or neck pose remains observable without
 * allocating a filtered buffer for each frame.
 * @param {unknown} body
 * @param {unknown} item
 * @param {unknown} points
 */
export function sandMovementFilter(body,item,points){
  if(typeof body!=='object'||body===null||!('engine' in body)||body.engine!=='epic'||
      !('anchor' in body)||!(body.anchor instanceof Float32Array)||typeof item!=='object'||item===null||
      !('type' in item)||(item.type!=='sandTop'&&item.type!=='sandShorts')||!(points instanceof Float32Array)||
      points.length!==body.anchor.length||points.length<=HEAD*3){
    return undefined
  }
  const anchor=body.anchor
  return (/** @type {number} */ index)=>index>=HEAD*3||!portraitVertex(anchor,Math.floor(index/3))
}
