import {Triangle, Vector3} from 'three'

// A separating edge or a shared border alone is not positive-area overlap.
function overlap(a, b) {
  for (const t of [a, b]) {
    for (let i = 0; i < 6; i += 2) {
      const j = (i + 2) % 6,
        x = t[j + 1] - t[i + 1],
        y = t[i] - t[j]
      const project = (p, k) => p[k] * x + p[k + 1] * y
      const range = p => {
        const u = project(p, 0),
          v = project(p, 2),
          w = project(p, 4)
        return [Math.min(u, v, w), Math.max(u, v, w)]
      }
      const [l, h] = range(a),
        [r, s] = range(b)
      if (Math.min(h, s) - Math.max(l, r) <= 1e-12) {
        return false
      }
    }
  }
  return true
}

function overlaps(faces) {
  faces.sort((a, b) => a.left - b.left)
  let tested = 0,
    pairs = 0
  const examples = []
  for (let i = 0; i < faces.length; i++) {
    const a = faces[i]
    for (let j = i + 1; j < faces.length && faces[j].left < a.right; j++) {
      if (++tested > 150000) {
        return {pairs, examples, complete: false}
      }
      const b = faces[j]
      if (a.top <= b.bottom || b.top <= a.bottom || !overlap(a.p, b.p)) {
        continue
      }
      if (pairs++ < 4) {
        examples.push([a.face, b.face])
      }
    }
  }
  return {pairs, examples, complete: true}
}

export function layout({world, index}) {
  const corners = index?.length ?? world.length / 3
  let hash = 2166136261
  for (let k = 0; k < corners; k++) {
    hash = Math.imul(hash ^ (index ? index[k] : k), 16777619)
  }
  return [world.length / 3, corners, hash >>> 0].join('-')
}

export function surfaceAudit({
  world,
  index,
  uv,
  texture,
  draws = 1,
  maps = [],
  unresolvedBaseColor = false,
  materialScanTruncated = false
}) {
  const n = world.length / 3,
    parent = Int32Array.from({length: n}, (_, i) => i)
  function root(i) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3(),
    tri = new Triangle(a, b, c)
  const charts = [],
    used = new Uint8Array(n)
  let invalidUV = 0,
    collapsedUV = 0,
    outside = 0,
    area = 0,
    uvArea = 0,
    stretch = 0,
    skipped = 0
  const corners = index?.length ?? n
  for (let k = 0; k + 2 < corners; k += 3) {
    const i = index ? index[k] : k,
      j = index ? index[k + 1] : k + 1,
      l = index ? index[k + 2] : k + 2
    if (Math.max(i, j, l) >= n) {
      skipped++
      continue
    }
    a.fromArray(world, i * 3)
    b.fromArray(world, j * 3)
    c.fromArray(world, l * 3)
    const size = tri.getArea()
    if (!Number.isFinite(size) || size <= 1e-14) {
      skipped++
      continue
    }
    used[i] = used[j] = used[l] = 1
    parent[root(j)] = root(i)
    parent[root(l)] = root(i)
    if (!uv) {
      continue
    }
    const p = [uv[2 * i], uv[2 * i + 1], uv[2 * j], uv[2 * j + 1], uv[2 * l], uv[2 * l + 1]]
    if (!p.every(Number.isFinite)) {
      invalidUV++
      continue
    }
    if (p.some(x => x < 0 || x > 1)) {
      outside++
    }
    const u = p[2] - p[0],
      v = p[3] - p[1],
      s = p[4] - p[0],
      t = p[5] - p[1]
    const det = Math.abs(u * t - v * s)
    if (det <= 1e-14) {
      collapsedUV++
      continue
    }
    area += size
    uvArea += det / 2
    // Singular-value ratio of the UV-to-surface Jacobian.
    b.sub(a)
    c.sub(a)
    const trace =
      (t * t + s * s) * b.lengthSq() + (u * u + v * v) * c.lengthSq() - 2 * (t * v + s * u) * b.dot(c)
    const h = Math.max(1, trace / (4 * size * det))
    stretch = Math.max(stretch, h + Math.sqrt(h * h - 1))
    if (charts.length < 60001) {
      charts.push({
        face: k / 3,
        p,
        left: Math.min(p[0], p[2], p[4]),
        right: Math.max(p[0], p[2], p[4]),
        bottom: Math.min(p[1], p[3], p[5]),
        top: Math.max(p[1], p[3], p[5])
      })
    }
  }
  const islands = new Map()
  let unused = 0
  for (let i = 0; i < n; i++) {
    if (!used[i]) {
      unused++
      continue
    }
    const key = root(i)
    islands.set(key, 1 + (islands.get(key) ?? 0))
  }
  const samples = Array.from(islands, ([vertex, vertices]) => ({vertex, vertices})).sort(
    (a, b) => b.vertices - a.vertices
  )
  const pixels = maps.reduce((total, d) => total + (d?.[0] * d?.[1] || 0), 0)
  return {
    layout: layout({world, index}),
    connectivity: {
      islands: islands.size,
      unused,
      skipped,
      largest: samples.slice(0, 6),
      smallest: samples.at(-1) ?? null
    },
    uv0: uv
      ? {
          invalidUV,
          collapsedUV,
          outside,
          maxAspect: stretch || null,
          texelsPerMetre: area && texture ? Math.sqrt((uvArea * texture[0] * texture[1]) / area) : null,
          overlap: charts.length > 60000 ? {complete: false, reason: 'Over 60k UV faces'} : overlaps(charts)
        }
      : null,
    cost: {
      triangles: Math.floor(corners / 3),
      estimatedDraws: draws,
      rgba8Bytes: pixels * 4,
      unresolvedMaps: maps.filter(d => !d).length,
      unresolvedBaseColor,
      materialScanTruncated
    }
  }
}
