import {WebGLRenderTarget} from 'three'

/**
 * Give the diffuse capture the beauty frame's sample count. The diffusion shader
 * compares the two depth buffers, so different sample positions lose the effect.
 */
export function matchSamples(capture: unknown, beauty: unknown): void {
  if (!(capture instanceof WebGLRenderTarget) || !(beauty instanceof WebGLRenderTarget)) {
    throw new TypeError('Skin diffusion needs render targets')
  }
  if (capture.samples !== beauty.samples) {
    // Three.js allocates a new sample count only after a dispose.
    capture.dispose()
    capture.samples = beauty.samples
  }
}
