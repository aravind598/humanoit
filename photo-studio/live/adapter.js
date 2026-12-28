import {Reflections, createReflectionsRenderer} from '@pmndrs/reflections/three'
import {FfxReflectionDenoiser} from 'denoiser/ffx'

export {createReflectionsRenderer}

/** @typedef {import('@pmndrs/reflections/three').Reflections} LiveEffect */
/**
 * @param {import('three/webgpu').WebGPURenderer} renderer
 * @param {import('three/webgpu').Scene} scene
 * @returns {Promise<LiveEffect>}
 */
export async function buildEffect(renderer, scene) {
  const effect = await Reflections.create(renderer, scene, {
    preset: 'performance',
    probes: false,
    rayTracing: true,
    // FFX uses squared perceptual roughness.
    denoiser: (device, {roughnessThreshold: r}) =>
      new FfxReflectionDenoiser(device, {roughnessThreshold: r * r})
  })
  if (!effect.trace) {
    effect.dispose()
    throw Error('Scene tracing unavailable')
  }
  return effect
}
