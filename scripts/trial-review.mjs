import {lstat, realpath} from 'node:fs/promises'
import {basename, dirname, join, resolve, sep} from 'node:path'
import {Matrix4, Vector3} from 'three'

// Resolve the nearest existing ancestor, including a linked destination itself.
async function exists(path) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

export async function evidenceFolder(folder, checkout) {
  let parent = resolve(folder)
  const missing = []
  while (!(await exists(parent))) {
    if (parent === dirname(parent)) {
      throw Error('Missing output root')
    }
    missing.unshift(basename(parent))
    parent = dirname(parent)
  }
  parent = await realpath(parent)
  const out = join(parent, ...missing),
    root = await realpath(checkout)
  if ((out + sep).toLowerCase().startsWith((root + sep).toLowerCase())) {
    throw Error('Keep trial evidence outside source')
  }
  for (let dir = parent; ; dir = dirname(dir)) {
    if (await exists(join(dir, '.git'))) {
      throw Error('Keep trial evidence outside source repositories')
    }
    if (dir === dirname(dir)) {
      return out
    }
  }
}

export function projectMarkers(cameras, markers) {
  return Object.fromEntries(
    Object.entries(cameras).map(([view, key]) => {
      const [w, h, ...values] = key.split(',').map(Number)
      if (w !== 512 || h !== 512 || values.length !== 32 || !values.every(Number.isFinite)) {
        throw Error('Invalid capture camera')
      }
      const matrix = new Matrix4().fromArray(values, 16).multiply(new Matrix4().fromArray(values).invert())
      const points = []
      for (const {xyz, ...mark} of markers) {
        const {x, y, z} = new Vector3(...xyz).applyMatrix4(matrix)
        if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) <= 1) {
          points.push({...mark, x: 256 * (1 + x), y: 256 * (1 - y)})
        }
      }
      return [view, points]
    })
  )
}

// Targets exist only for points manually confirmed visible in all three images.
export function residuals(before, after, targets) {
  const rows = new Map()
  for (const a of before) {
    const t = targets[a.id],
      b = after.find(p => p.id === a.id)
    if (!b || !t || !(t.confidence > 0 && t.confidence <= 1)) {
      continue
    }
    const region = a.region
    if (!rows.has(region)) {
      rows.set(region, {region, count: 0, weight: 0, baseline: 0, candidate: 0})
    }
    const row = rows.get(region)
    row.count++
    row.weight += t.confidence
    row.baseline += t.confidence * Math.hypot(a.x - t.x, a.y - t.y)
    row.candidate += t.confidence * Math.hypot(b.x - t.x, b.y - t.y)
  }
  return Array.from(rows.values(), ({region, count, weight, baseline, candidate}) => ({
    region,
    count,
    weight,
    baseline: baseline / weight,
    candidate: candidate / weight
  }))
}

export function reviewPage(template, report) {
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
