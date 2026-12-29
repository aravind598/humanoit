/** @typedef {readonly [number, number, number]} CameraPoint */

/**
 * @param {unknown} value - Coordinate received from the camera request.
 * @returns {value is number} Whether it is finite and inside the existing bound.
 */
function cameraCoordinate(value) {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 20
}

/**
 * @param {unknown} value - Untrusted JSON position or target.
 * @returns {value is CameraPoint} A complete, bounded XYZ point.
 */
function cameraPoint(value) {
  if (!Array.isArray(value) || value.length !== 3) {
    return false
  }
  /** @type {readonly unknown[]} */
  const entries = value
  // Check every coordinate explicitly so a sparse direct caller cannot skip a slot.
  return cameraCoordinate(entries[0]) && cameraCoordinate(entries[1]) && cameraCoordinate(entries[2])
}

// Shared input limits for the isolated viewer and the local worker.
export const limit=192000000
const fail=()=>{throw Error('Expected a self-contained, posed GLB with embedded PNG or JPEG images.')}
export function checkGLB(bytes){
  if(!(bytes instanceof Uint8Array)||bytes.length<28||bytes.length>limit)fail()
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length)
  const word=i=>view.getUint32(i,true),end=20+word(12)
  if(word(0)!==0x46546c67||word(4)!==2||word(8)!==bytes.length||word(16)!==0x4e4f534a||
    end%4||end>16000020||end+8>bytes.length||word(end+4)!==0x004e4942||end+8+word(end)!==bytes.length)fail()
  const doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(20,end)),(key,value)=>{
    if(key==='uri'||key==='__proto__'||key==='constructor'||key==='prototype')fail()
    return value
  })
  if(doc.asset?.version!=='2.0'||!Array.isArray(doc.buffers)||doc.buffers.length!==1||
    doc.buffers[0].byteLength>word(end)||!Array.isArray(doc.meshes)||!doc.meshes.length||
    doc.animations?.length||doc.extensionsUsed?.includes('KHR_lights_punctual'))fail()
  for(const v of doc.bufferViews){
    const start=v.byteOffset??0
    if(v.buffer!==0||!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(v.byteLength)||
      v.byteLength<1||start+v.byteLength>word(end))fail()
  }
  for(const image of doc.images??[]){
    if(!Number.isInteger(image.bufferView)||!doc.bufferViews[image.bufferView]||
      !['image/png','image/jpeg'].includes(image.mimeType))fail()
  }
}

/**
 * Validate the local worker's camera-only request before it receives a snapshot.
 * @param {unknown} data - Decoded x-view JSON.
 * @returns {Readonly<{size: 512 | 1024, position: CameraPoint, target: CameraPoint}>} Checked camera.
 */
export function checkCamera(data){
  if (
    typeof data !== 'object' ||
    data === null ||
    !('size' in data) ||
    !('position' in data) ||
    !('target' in data)
  ) {
    throw new Error('Invalid camera')
  }
  const {size, position, target} = data
  if ((size !== 512 && size !== 1024) || !cameraPoint(position) || !cameraPoint(target)) {
    throw new Error('Invalid camera')
  }
  const distance = Math.hypot(position[0] - target[0], position[1] - target[1], position[2] - target[2])
  if (distance < 0.01 || Object.keys(data).length !== 3) {
    throw new Error('Invalid camera')
  }
  return {size, position, target}
}
/** @type {[string, number, [number, number, number]][]} */
export const lamps=[
  ['#fff1dc',2.65,[-1.65,2,3]],
  ['#dce7ff',1.06,[2,1,1]],
  ['#ffdeb9',2.25,[1.2,1,-2]]
]
