import regionBindingProblem from './region-binding.ts'
import {checkWardrobeSize, wardrobeBudget} from './wardrobe-size.js'
import {meshComparison, sameComparison} from './mesh-snapshot.js'
import {normalizeWardrobe, packWardrobe, selectedGarment, setBaseCoverage} from './wardrobe.js'
import {decodeGarmentImage, mapHeaderProblem, mapSizeProblem} from './garment-image.ts'
import {checkRigidObject} from './project-geometry.js'
import {hasSurfaceAttachment, requireUnlinked} from './surface-attachment.ts'
import {materialFields} from './shader-settings.js'

// The wardrobe reader owns the packet format. These fields are used only after native validation.
interface Layer {
  id: string
  name: string
  visible: boolean
  readonly type: string
  readonly geometry?: {readonly anchor?: string}
  readonly baseCoverage?: 'top' | 'bottom' | 'both'
  // Rigid fit uses percent scale and degrees. Fitted mesh vertices are already in the spread-arm frame.
  readonly regions: {readonly whole: {fit: Readonly<{scale?: number; turn?: number}>}}
}

interface Wardrobe {
  readonly version: number
  readonly selected: string | null
  readonly items: readonly Layer[]
}

type View<Value> = {readonly [Key in keyof Value]: View<Value[Key]>}
type Packet = Readonly<Pick<File, 'name' | 'size' | 'text'>>
type Commit = (proposal: View<Wardrobe>) => void
type PrepareReplacement = (file: Packet, commit?: Commit) => Promise<View<Wardrobe>>
type ProjectMesh = Layer & {readonly geometry: NonNullable<Layer['geometry']>}

interface Project {
  readonly engine: string
  wardrobe: View<Wardrobe>
}

type Picker = (filter: string) => Promise<unknown>
interface Action {
  readonly icon: string
  readonly label: string
  readonly run: () => Promise<void>
}

interface Editor {
  readonly [field: string]: unknown
  readonly tab: string
  readonly clothing: {readonly showOutfit: () => void}
  readonly edit: (write: () => void, phase: 'commit', options: Readonly<{panel: true}>) => void
  readonly error: (reason: unknown) => void
  readonly notify: (message: string) => void
}

class PartReplacementError extends Error {
  public override name = 'PartReplacementError'
}

const record = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null

const isProject = (value: unknown): value is Project =>
  record(value) && value.engine === 'epic' && record(value.wardrobe) && Array.isArray(value.wardrobe.items)

const canCommit = (value: unknown): value is Editor =>
  record(value) &&
  value.tab === 'Clothing' &&
  record(value.clothing) &&
  typeof value.clothing.showOutfit === 'function' &&
  typeof value.edit === 'function' &&
  typeof value.error === 'function' &&
  typeof value.notify === 'function'

const projectMesh = (item: View<Layer> | undefined): item is View<ProjectMesh> => {
  if (!item) {
    return false
  }
  return Boolean(item.geometry) && (item.type === 'projectProp' || item.type === 'projectGarment')
}

const embeddedMap = (map: string): readonly [header: string, binary: string] => {
  const [header = '', payload = ''] = map.split(',')
  try {
    return [header, globalThis.atob(payload)]
  } catch {
    throw new PartReplacementError('Invalid garment image format.')
  }
}

const packetMesh = (data: unknown): ProjectMesh => {
  const wardrobe: Wardrobe | undefined = normalizeWardrobe(data)
  if (!wardrobe) {
    throw new PartReplacementError('Choose a saved garment packet.')
  }
  const [item] = wardrobe.items
  if (wardrobe.items.length !== 1 || !projectMesh(item)) {
    throw new PartReplacementError('Choose a saved garment containing one project mesh.')
  }
  const problem = regionBindingProblem(data, item.regions)
  if (problem !== undefined) {
    throw new PartReplacementError(problem)
  }
  // Check the deduplicated, active maps only. Opening an old project still uses the native reader.
  const maps: readonly string[] = packWardrobe(wardrobe)?.maps ?? []
  for (const map of maps) {
    const [, binary] = embeddedMap(map)
    const mapProblem = mapHeaderProblem(binary, 'replacement', 0)
    if (mapProblem !== undefined) {
      throw new PartReplacementError(mapProblem)
    }
  }
  return item
}

// Normalization may replace a malformed texture with an empty default. As in the MCP importer,
// compare the authored values against the active shader. Unused fields are not active maps.
const droppedTexture = (source: unknown, normalized: unknown): boolean => {
  if (!record(source) || !record(source.material) || !record(normalized) || !record(normalized.material)) {
    return false
  }
  const original = source.material
  const {material} = normalized
  const fields: readonly unknown[] = materialFields(material.shader, material.knitVersion) ?? []
  return fields.some(field => {
    if (!record(field) || field.type !== 'texture' || typeof field.key !== 'string') {
      return false
    }
    const value = original[field.key]
    return value !== undefined && value !== null && value !== '' && material[field.key] === ''
  })
}

const checkDeclaredMaps = (data: unknown, regions: View<Layer['regions']>): void => {
  const layer: unknown = record(data) && Array.isArray(data.items) ? data.items[0] : undefined
  if (!record(layer) || !record(layer.regions)) {
    return
  }
  for (const [name, normalized] of Object.entries(regions)) {
    if (droppedTexture(layer.regions[name], normalized)) {
      throw new PartReplacementError('Use embedded PNG, JPEG or WebP maps. Check the texture and retry.')
    }
  }
}

const readMesh = async (file: Packet): Promise<ProjectMesh> => {
  if (file.size > wardrobeBudget || !/\.json$/iu.test(file.name)) {
    throw new PartReplacementError('Choose one .garment.json project mesh up to 32 MB.')
  }
  const text = await file.text()
  try {
    const data: unknown = JSON.parse(text)
    const item = packetMesh(data)
    checkDeclaredMaps(data, item.regions)
    return item
  } catch (error) {
    // Native geometry errors explain the invalid field. A JSON parser may echo private file contents.
    if (error instanceof SyntaxError) {
      throw new PartReplacementError('Choose a valid .garment.json file.')
    }
    throw error
  }
}

const isMesh = (value: unknown): value is ProjectMesh =>
  record(value) &&
  record(value.geometry) &&
  record(value.regions) &&
  (value.type === 'projectProp' || value.type === 'projectGarment')

// The native importer checks rigid labels. The file may use a different name from the worn slot.
const rigidChecked = <Item extends View<ProjectMesh>>(item: Item): Item => {
  if (item.type === 'projectProp') {
    checkRigidObject(item)
  }
  return item
}

const requireReplaceable = (wardrobe: unknown, id: string): void => {
  try {
    requireUnlinked(wardrobe, id)
  } catch (error) {
    throw new PartReplacementError('Unbind the surface attachment before replacing this mesh.', {
      cause: error
    })
  }
}

/**
 * The slot swap rules, shared by the native chooser and the MCP upload.
 * @param {unknown} target - Worn layer. It is not changed.
 * @param {unknown} incoming - Normalized layer from a new packet. It is changed to take the slot's identity.
 * @returns {Layer} The incoming layer.
 */
const replacementLayer = (target: unknown, incoming: unknown): Layer => {
  if (!isMesh(target) || !isMesh(incoming)) {
    throw new PartReplacementError('Choose a worn project mesh and one saved project mesh.')
  }
  if (hasSurfaceAttachment(target) || hasSurfaceAttachment(incoming)) {
    throw new PartReplacementError('Unbind the surface attachment before replacing this mesh.')
  }
  rigidChecked(incoming)
  if (incoming.type !== target.type || incoming.geometry.anchor !== target.geometry.anchor) {
    throw new PartReplacementError('Choose the same project mesh type and joint for replacement.')
  }
  // This layer came from a new packet and has no references in the live wardrobe.
  if (incoming.type === 'projectProp') {
    incoming.regions.whole.fit = globalThis.structuredClone(target.regions.whole.fit)
  } else {
    setBaseCoverage(incoming, target.baseCoverage ?? 'none')
  }
  Object.assign(incoming, {id: target.id, name: target.name, visible: target.visible})
  return rigidChecked(incoming)
}

const replacementFor = async (target: View<ProjectMesh>, file: Packet): Promise<Layer> => {
  const next = replacementLayer(target, await readMesh(file))
  // Node tools read the same packets without a DOM. The browser owns these temporary bitmaps.
  if (typeof globalThis.createImageBitmap !== 'function' && !('document' in globalThis)) {
    return next
  }
  // readMesh checked the headers. Decode one distinct map at a time on the detached layer.
  // startReplacement rechecks the selected slot after this last await.
  const maps: readonly string[] = packWardrobe({items: [next]})?.maps ?? []
  await maps.reduce(async (previous: Readonly<Promise<void>>, map: string) => {
    await previous
    const [header, binary] = embeddedMap(map)
    const result = await decodeGarmentImage(binary, header)
    if (typeof result === 'string') {
      throw new PartReplacementError(result)
    }
    const problem = mapSizeProblem(result.width, result.height, 'replacement', 0)
    if (problem !== undefined) {
      throw new PartReplacementError(problem)
    }
  }, Promise.resolve())
  return next
}

const selection = (wardrobe: View<Wardrobe>): View<Layer> | undefined => {
  const selected: unknown = selectedGarment(wardrobe)
  return wardrobe.items.find(item => item === selected)
}

/**
 * Snapshot the selected slot before opening the native chooser. Paired clients may
 * edit buffers in place, so object identity alone cannot authorize a late swap.
 * @param {View<Wardrobe>} wardrobe - Live native outfit, borrowed until file reading finishes.
 * @returns {PrepareReplacement} Validate one packet. Supply the editor commit callback when applying it.
 */
const startReplacement = (wardrobe: View<Wardrobe>): PrepareReplacement => {
  const target = selection(wardrobe)
  // The native inspector falls back to the first item when an ID goes stale. A swap needs an exact ID.
  if (!projectMesh(target) || wardrobe.selected !== target.id) {
    throw new PartReplacementError('Select a worn project mesh first.')
  }
  requireReplaceable(wardrobe, target.id)
  const slot = {wardrobe: {items: [target]}}
  const before = meshComparison(slot)
  return async (file, commit) => {
    requireReplaceable(wardrobe, target.id)
    const next = await replacementFor(target, file)
    // A link can appear during the file read or the image decode. Only synchronous code follows.
    requireReplaceable(wardrobe, target.id)
    if (
      wardrobe.selected !== target.id ||
      selectedGarment(wardrobe) !== target ||
      sameComparison(before, meshComparison(slot)) !== true
    ) {
      throw new PartReplacementError(
        'The mesh changed. Review the selection and choose the replacement again.'
      )
    }
    // Use the latest stack order and sibling edits. Packing counts shared texture maps only once.
    const items = [...wardrobe.items]
    items[items.indexOf(target)] = next
    const proposal = {items, selected: target.id, version: wardrobe.version}
    checkWardrobeSize(proposal)
    // Awaiting between the final comparison and commit could discard a concurrent change.
    if (commit) {
      commit(proposal)
    }
    return proposal
  }
}

interface PatternControls {
  readonly importGarment: (append: boolean) => Promise<void>
}

const canAppend = (value: unknown): value is PatternControls =>
  record(value) && typeof value.importGarment === 'function'

const appendAction = (clothing: unknown): Action | false => {
  if (!canAppend(clothing)) {
    return false
  }
  return {
    icon: 'Plus',
    label: 'Add block to pattern',
    run: async (): Promise<void> => {
      await clothing.importGarment(true)
    }
  }
}

const chooseMesh = async (ctx: Editor, selected: View<ProjectMesh>, readFile: Picker): Promise<void> => {
  const project = ctx.s
  if (!isProject(project) || selectedGarment(project.wardrobe) !== selected) {
    return
  }
  const {wardrobe} = project
  const prepare = startReplacement(wardrobe)
  const file = await readFile('.json')
  if (!(file instanceof globalThis.File)) {
    return
  }
  await prepare(file, proposal => {
    if (
      ctx.s !== project ||
      ctx.tab !== 'Clothing' ||
      project.engine !== 'epic' ||
      project.wardrobe !== wardrobe
    ) {
      return
    }
    ctx.edit(
      () => {
        project.wardrobe = proposal
        ctx.clothing.showOutfit()
      },
      'commit',
      {panel: true}
    )
    // A busy editor can decline an edit. Report success only after a real commit.
    if (ctx.s === project && project.wardrobe === proposal) {
      ctx.notify('Replaced selected mesh. Undo to restore it.')
    }
  })
}

/**
 * Keep native pattern append alongside one optional replacement action.
 * @param {unknown} ctx - Current Clothing editor and project.
 * @param {Picker} readFile - Native chooser, called synchronously on click.
 * @returns {Action | false} The action for this selection, if supported.
 */
const importAction = (ctx: unknown, readFile: Picker): Action | false => {
  if (!record(ctx) || !isProject(ctx.s)) {
    return false
  }
  const selected = selection(ctx.s.wardrobe)
  if (!selected) {
    return false
  }
  if (selected.type === 'custom') {
    return appendAction(ctx.clothing)
  }
  if (!projectMesh(selected) || ctx.s.wardrobe.selected !== selected.id || !canCommit(ctx)) {
    return false
  }
  return {
    icon: 'FileJson2',
    label: 'Replace selected mesh',
    run: async (): Promise<void> => {
      try {
        await chooseMesh(ctx, selected, readFile)
      } catch (error) {
        ctx.error(error)
      }
    }
  }
}

export type {Wardrobe}
export {PartReplacementError, importAction, readMesh, replacementLayer, requireReplaceable, startReplacement}
