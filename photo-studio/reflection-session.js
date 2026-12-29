import {Mesh, InstancedMesh} from 'three/webgpu'

/**
 * Mesh geometry follows the Three.js BufferGeometry contract. Traversal also
 * visits non-mesh objects, which do not contribute to the BVH budget.
 * @param {unknown} object
 * @returns {object is Mesh}
 */
function isMesh(object) {
  return object instanceof Mesh
}

/**
 * Bound the optional second BVH using visible geometry, including repeated instances.
 * @param {Readonly<{traverseVisible: (visitor: (object: unknown) => void) => void}>} root
 */
function fitsLiveBudget(root) {
  let meshes = 0
  let triangles = 0
  root.traverseVisible(object => {
    if (!isMesh(object)) {
      return
    }
    /** @type {Readonly<Partial<import('three/webgpu').BufferGeometry['attributes']>>} */
    const attributes = object.geometry.attributes
    const count = object.geometry.index?.count ?? attributes.position?.count
    const copies = object instanceof InstancedMesh ? object.count : 1
    if (
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count <= 0 ||
      count % 3 !== 0 ||
      !Number.isSafeInteger(copies) ||
      copies < 0
    ) {
      triangles = Infinity
      return
    }
    meshes += 1
    triangles += (count / 3) * copies
  })
  return meshes > 0 && meshes <= 256 && triangles > 0 && triangles <= 500000
}

/**
 * @param {boolean} allowed
 * @param {number} px
 * @param {boolean} building
 */
function liveControlState(allowed, px, building) {
  return {hidden:!allowed,disabled:!allowed||building||px!==512,hint:!!allowed&&px!==512}
}

// The scene is immutable. Closing or replacing it invalidates even a still-pending build.
/** @typedef {Pick<import('./live/adapter.js').LiveEffect,'ssr'|'hybrid'|'render'|'dispose'>} Effect */
function reflectionSession() {
  /** @type {Effect|null} */
  let effect=null
  let version=0,closed=false,remaining=0
  function stop(){
    version++
    remaining=0
    const old=effect
    effect=null
    old?.dispose()
  }
  function reset(){
    if(!effect)return
    // Color history and the denoiser retain different buffers across camera cuts.
    effect.ssr.resetHistory()
    effect.hybrid.resetHistory()
    remaining=12
  }
  return {
    get active(){return !!effect},
    get remaining(){return remaining},
    /** @param {()=>Promise<Effect>} build */
    async start(build){
      if(closed)return false
      stop()
      const stamp=version
      const next=await build()
      if(closed||stamp!==version){next.dispose();return false}
      effect=next
      reset()
      return true
    },
    move(){if(effect)remaining=12},
    /** @param {import('three/webgpu').PerspectiveCamera} camera */
    frame(camera){
      if(!effect||remaining===0)return false
      effect.render(camera)
      remaining--
      return true
    },
    reset,stop,
    close(){closed=true;stop()}
  }
}

export {fitsLiveBudget, liveControlState, reflectionSession}
