import {materialFields, shaderDefaults, validMaterialValue} from './shader-settings.js'
import {fabrics} from './wardrobe.js'

const record = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// A recognized shader or fabric is a choice even if it matches the default. Metadata and
// invalid values disappear on load, so they cannot justify losing a different region's paint.
const hasFinish = (value: unknown): boolean => {
  if (!record(value)) {
    return false
  }
  if (typeof value.fabric === 'string' && Object.hasOwn(fabrics, value.fabric)) {
    return true
  }
  if (record(value.zfab) && record(value.zfab.values)) {
    return true
  }
  const {material} = value
  if (!record(material)) {
    return false
  }
  const defaults: unknown = shaderDefaults(material.shader)
  if (!record(defaults)) {
    return false
  }
  if (typeof material.shader === 'string' && material.shader === defaults.shader) {
    return true
  }
  const fields: readonly unknown[] = materialFields(defaults.shader, material.knitVersion) ?? []
  return fields.some(field => {
    if (!record(field) || typeof field.key !== 'string' || typeof field.type !== 'string') {
      return false
    }
    const declared = material[field.key]
    // An unused region never reached map lookup. Flag its reference even if the image is missing.
    if (field.type === 'texture' && typeof declared === 'string' && declared.startsWith('@map:')) {
      return true
    }
    return validMaterialValue({type: field.type}, declared) === true
  })
}

/**
 * A replacement may leave a part unpainted or reuse a region on several parts. Only an unused
 * finish together with a part lacking one makes the binding ambiguous. Never guess a pairing.
 * @param {unknown} data - Raw packet after native geometry validation, before discarding the original keys.
 * @param {Readonly<Record<string, unknown>>} active - Normalized regions, including whole and one entry per distinct geometry key.
 * @returns {string | undefined} A retry instruction with a zero-based part index, never a name supplied by the file.
 */
const regionBindingProblem = (
  data: unknown,
  active: Readonly<Record<string, unknown>>
): string | undefined => {
  const layer: unknown = record(data) && Array.isArray(data.items) ? data.items[0] : undefined
  if (
    !record(layer) ||
    !record(layer.regions) ||
    !record(layer.geometry) ||
    !Array.isArray(layer.geometry.parts)
  ) {
    return undefined
  }
  const {regions} = layer
  const parts: readonly unknown[] = layer.geometry.parts
  const missing = parts.findIndex(
    part => record(part) && typeof part.region === 'string' && !hasFinish(regions[part.region])
  )
  if (missing === -1) {
    return undefined
  }
  const unused = Object.keys(regions).some(key => !Object.hasOwn(active, key) && hasFinish(regions[key]))
  if (unused) {
    return `Check geometry.parts[${String(missing)}].region. Match its key in regions or remove the unused finish, then retry.`
  }
  return undefined
}

export default regionBindingProblem
