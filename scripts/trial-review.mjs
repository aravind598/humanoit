import {lstat,realpath} from 'node:fs/promises'
import {basename,dirname,join,resolve,sep} from 'node:path'
import {Matrix4,Vector3} from 'three'

// Resolve the nearest existing ancestor, including a linked destination itself.
async function exists(path){
  try{await lstat(path);return true}
  catch(error){if(error.code==='ENOENT')return false;throw error}
}

export async function evidenceFolder(folder,checkout){
  let parent=resolve(folder)
  const missing=[]
  while(!await exists(parent)){
    if(parent===dirname(parent))throw Error('Missing output root')
    missing.unshift(basename(parent))
    parent=dirname(parent)
  }
  parent=await realpath(parent)
  const out=join(parent,...missing),root=await realpath(checkout)
  if((out+sep).toLowerCase().startsWith((root+sep).toLowerCase()))throw Error('Keep trial evidence outside source')
  for(let dir=parent;;dir=dirname(dir)){
    if(await exists(join(dir,'.git')))throw Error('Keep trial evidence outside source repositories')
    if(dir===dirname(dir))return out
  }
}

/** @typedef {Readonly<{id: string, region?: string, label?: string, xyz: readonly [number, number, number]}>} ReviewMarker */
/** @typedef {Readonly<Omit<ReviewMarker, 'xyz'> & {x: number, y: number}>} ProjectedMarker */
/** @typedef {Readonly<Record<string, string>>} CaptureCameras */
/** @typedef {Readonly<{x: number, y: number, confidence: number}>} ReferenceTarget */
/** @typedef {{region: string | undefined, count: number, weight: number, baseline: number, candidate: number}} WeightedRegion */
/** @typedef {Readonly<Record<string, readonly ProjectedMarker[]>>} ReviewViews */

/**
 * Map visible world-space markers into the existing 512px capture frame.
 * @param {CaptureCameras} cameras - Serialized capture size and world/projection matrices.
 * @param {readonly ReviewMarker[]} markers - World-space landmarks in metres.
 * @returns {Record<string, ProjectedMarker[]>} Visible markers in image pixels.
 */
export function projectMarkers(cameras,markers){
  /** @type {Array<readonly [string, ProjectedMarker[]]>} */
  const projected = []
  for (const [view, key] of Object.entries(cameras)) {
    const [width, height, ...values] = key.split(',').map(Number)
    if (
      width !== 512 ||
      height !== 512 ||
      values.length !== 32 ||
      !values.every(value => Number.isFinite(value))
    ) {
      throw new Error('Invalid capture camera')
    }
    const matrix = new Matrix4().fromArray(values, 16).multiply(new Matrix4().fromArray(values).invert())
    /** @type {ProjectedMarker[]} */
    const points = []
    for (const {xyz, ...marker} of markers) {
      const {x, y, z} = new Vector3(...xyz).applyMatrix4(matrix)
      if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) <= 1) {
        points.push({...marker, x: 256 * (1 + x), y: 256 * (1 - y)})
      }
    }
    projected.push([view, points])
  }
  return Object.fromEntries(projected)
}

/**
 * Compare points manually confirmed visible in all three images.
 * Keep this function self-contained: its source is embedded in the standalone review.
 * @param {readonly ProjectedMarker[]} before - Baseline projected points.
 * @param {readonly ProjectedMarker[]} after - Candidate projected points.
 * @param {Readonly<Record<string, ReferenceTarget | undefined>>} targets - Confirmed reference points.
 * @returns {WeightedRegion[]} Confidence-weighted pixel errors per region.
 */
export function residuals(before,after,targets){
  /** @type {Map<string | undefined, WeightedRegion>} */
  const rows = new Map()
  for (const original of before) {
    const target = targets[original.id],
      candidate = after.find(point => point.id === original.id)
    if (candidate && target && target.confidence > 0 && target.confidence <= 1) {
      const region = original.region
      let row = rows.get(region)
      if (!row) {
        row = {region, count: 0, weight: 0, baseline: 0, candidate: 0}
        rows.set(region, row)
      }
      row.count += 1
      row.weight += target.confidence
      row.baseline += target.confidence * Math.hypot(original.x - target.x, original.y - target.y)
      row.candidate += target.confidence * Math.hypot(candidate.x - target.x, candidate.y - target.y)
    }
  }
  return Array.from(
    rows.values(),
    (/** @type {Readonly<WeightedRegion>} */ {region, count, weight, baseline, candidate}) => ({
      region,
      count,
      weight,
      baseline: baseline / weight,
      candidate: candidate / weight
    })
  )
}

/**
 * Embed only the existing review fields and escape script-closing markup.
 * @param {string} template - Local review document.
 * @param {Readonly<{baselineReview: Readonly<{views: ReviewViews}>, candidateReview: Readonly<{views: ReviewViews}>, cameras: CaptureCameras, preview: Readonly<{animeFaceActive?: boolean}>}>} report - Matched trial report.
 * @returns {string} Standalone review document.
 */
export function reviewPage(template,report){
  const data = {
    baseline: report.baselineReview.views,
    candidate: report.candidateReview.views,
    cameras: report.cameras,
    illustrated: report.preview.animeFaceActive
  }
  return template
    .replace('REVIEW_FUNCTION', () => residuals.toString())
    .replace('REVIEW_DATA', () => JSON.stringify(data).replaceAll('<', '\\u003c'))
}
