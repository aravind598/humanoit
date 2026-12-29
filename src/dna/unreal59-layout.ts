/*
 * The layer framing of an Unreal Engine 5.9 MetaHuman body file (#406). DNA 2.8
 * adds two layers to the nine of 2.5. Both held the same bytes in every body
 * checked and their meaning is unknown, so anything else is refused rather than
 * dropped unread. Kept free of imports: the DNA reader uses it.
 */
interface Layer {
  revision: unknown
  payload: Uint8Array
}

// The two layers 2.8 adds, both revision 1.0.
const ADDED = new Map([
  ['mlbe', new Uint8Array(20)],
  ['dsce', Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0)]
])
const REVISION = 0x1_00_00
// The layers of 2.5, whose revisions the importer checks itself.
const BASE = ['desc', 'defn', 'bhvr', 'geom', 'mlbh', 'rbfb', 'rbfe', 'jbmd', 'twsw']

const isLayer = (value: unknown): value is Layer =>
  typeof value === 'object' &&
  value !== null &&
  'revision' in value &&
  'payload' in value &&
  value.payload instanceof Uint8Array

/** The stored layer itself, so that a caller can replace its payload. */
const layerOf = (layers: unknown, key: string): Layer | null => {
  if (!(layers instanceof Map)) {
    return null
  }
  const value: unknown = layers.get(key)
  if (isLayer(value)) {
    return value
  }
  return null
}

/** Whether the layers are exactly the eleven of a 5.9 body. */
const isBodyLayout = (layers: unknown): boolean => {
  if (!(layers instanceof Map) || layers.size !== BASE.length + ADDED.size) {
    return false
  }
  if (!BASE.every(key => layers.has(key))) {
    return false
  }
  for (const key of ADDED.keys()) {
    const found = layerOf(layers, key)
    if (found?.revision !== REVISION || found.payload.join(',') !== ADDED.get(key)?.join(',')) {
      return false
    }
  }
  return true
}

/** The load message for a body that kept its file's pose data, otherwise null. */
const poseNote = (result: unknown): string | null => {
  if (typeof result !== 'object' || result === null || !('info' in result)) {
    return null
  }
  const {info} = result
  if (
    typeof info !== 'object' ||
    info === null ||
    !('approximatePose' in info) ||
    info.approximatePose !== true
  ) {
    return null
  }
  return 'Body loaded · pose data is the Unreal 5.9 file’s own, within 0.04° of Humanoit’s'
}

/** What the editor applies after loading a 5.9 head, or null for any other result. */
const loadedFace = (state: unknown, result: unknown): object | null => {
  if (typeof result !== 'object' || result === null || !('info' in result) || !('name' in result)) {
    return null
  }
  const {info, name} = result
  if (typeof info !== 'object' || info === null || !('unreal59' in info) || info.unreal59 !== true) {
    return null
  }
  return {state, tab: 'Face', message: `Face loaded · ${String(name)} · expressions use Humanoit’s rig`}
}

export {isBodyLayout, layerOf, loadedFace, poseNote}
