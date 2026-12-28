// Shared input limits for the isolated viewer and the local worker.
export const limit = 192000000
const fail = () => {
  throw Error('Expected a self-contained, posed GLB with embedded PNG or JPEG images.')
}
export function checkGLB(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 28 || bytes.length > limit) {
    fail()
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const word = i => view.getUint32(i, true),
    end = 20 + word(12)
  if (
    word(0) !== 0x46546c67 ||
    word(4) !== 2 ||
    word(8) !== bytes.length ||
    word(16) !== 0x4e4f534a ||
    end % 4 ||
    end > 16000020 ||
    end + 8 > bytes.length ||
    word(end + 4) !== 0x004e4942 ||
    end + 8 + word(end) !== bytes.length
  ) {
    fail()
  }
  const doc = JSON.parse(
    new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(20, end)),
    (key, value) => {
      if (key === 'uri' || key === '__proto__' || key === 'constructor' || key === 'prototype') {
        fail()
      }
      return value
    }
  )
  if (
    doc.asset?.version !== '2.0' ||
    !Array.isArray(doc.buffers) ||
    doc.buffers.length !== 1 ||
    doc.buffers[0].byteLength > word(end) ||
    !Array.isArray(doc.meshes) ||
    !doc.meshes.length ||
    doc.animations?.length ||
    doc.extensionsUsed?.includes('KHR_lights_punctual')
  ) {
    fail()
  }
  for (const v of doc.bufferViews) {
    const start = v.byteOffset ?? 0
    if (
      v.buffer !== 0 ||
      !Number.isSafeInteger(start) ||
      start < 0 ||
      !Number.isSafeInteger(v.byteLength) ||
      v.byteLength < 1 ||
      start + v.byteLength > word(end)
    ) {
      fail()
    }
  }
  for (const image of doc.images ?? []) {
    if (
      !Number.isInteger(image.bufferView) ||
      !doc.bufferViews[image.bufferView] ||
      !['image/png', 'image/jpeg'].includes(image.mimeType)
    ) {
      fail()
    }
  }
}

export function checkCamera(data) {
  const {size, position, target} = data
  const point = v =>
    Array.isArray(v) && v.length === 3 && v.every(n => Number.isFinite(n) && Math.abs(n) <= 20)
  if (
    ![512, 1024].includes(size) ||
    !point(position) ||
    !point(target) ||
    Math.hypot(...position.map((x, i) => x - target[i])) < 0.01 ||
    Object.keys(data).length !== 3
  ) {
    throw Error('Invalid camera')
  }
  return {size, position, target}
}
/** @type {[string, number, [number, number, number]][]} */
export const lamps = [
  ['#fff1dc', 2.65, [-1.65, 2, 3]],
  ['#dce7ff', 1.06, [2, 1, 1]],
  ['#ffdeb9', 2.25, [1.2, 1, -2]]
]
