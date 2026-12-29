import {WebGLRenderTarget} from 'three'
import {matchSamples} from '../../src/studio/diffusion-samples.ts'

/** @type {(label: string, passed: boolean) => void} */
const verify = (label, passed) => {
  if (!passed) {
    throw new Error(label)
  }
}
const capture = new WebGLRenderTarget(1, 1),
  beauty = new WebGLRenderTarget(1, 1, {samples: 4})
let disposed = 0
capture.addEventListener('dispose', () => {
  disposed += 1
})
matchSamples(capture, beauty)
matchSamples(capture, beauty)
verify('the capture takes the new sample count', capture.samples === beauty.samples)
verify('a changed sample count releases the old buffers once', disposed === 1)
