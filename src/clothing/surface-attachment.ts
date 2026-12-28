import {meshRegions, readProjectGeometry} from './project-geometry.js'
import {projectObjectFit} from './project-object-fit.ts'
import {z} from 'zod'

const safeName = (name: string): boolean => !Object.hasOwn(Object.prototype, name) && name !== 'prototype',
  id = z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,80}$/u)
    .refine(safeName),
  regionName = z
    .string()
    .regex(/^[A-Za-z][\w-]{0,39}$/u)
    .refine(name => safeName(name) && name !== 'whole'),
  digest = z.string().regex(/^[a-f0-9]{64}$/u),
  index = z.int().nonnegative().max(39_999),
  sites = z
    .tuple([index, index, index])
    .readonly()
    .refine(corners => new Set(corners).size === 3),
  unitTolerance = 1e-6,
  maxTranslationMetres = 10,
  metre = z.number().min(-maxTranslationMetres).max(maxTranslationMetres),
  restOffset = z
    .strictObject({
      translation: z.tuple([metre, metre, metre]).readonly(),
      rotation: z
        .tuple([z.number(), z.number(), z.number(), z.number()])
        .readonly()
        .refine(rotation => Math.abs(Math.hypot(...rotation) - 1) <= unitTolerance)
    })
    .readonly(),
  attachmentRecord = z
    .strictObject({
      version: z.literal(1),
      owner: id,
      source: z.strictObject({parent: digest, child: digest}).readonly(),
      region: regionName,
      part: z.int().nonnegative().max(23),
      triangle: z.int().nonnegative().max(79_999),
      sites,
      restOffset
    })
    .readonly()

type SurfaceAttachment = z.infer<typeof attachmentRecord>

const effectiveField = (item: unknown, key: string): unknown => {
    if (typeof item === 'object' && item !== null) {
      const value: unknown = Reflect.get(item, key)
      return value
    }
    return undefined
  },
  ownField = (item: unknown, key: string): unknown =>
    typeof item === 'object' && item !== null && Object.hasOwn(item, key)
      ? effectiveField(item, key)
      : undefined,
  nativeId = (item: unknown): unknown => ownField(item, 'id'),
  hasSurfaceAttachment = (item: unknown): boolean =>
    typeof item === 'object' && item !== null && Object.hasOwn(item, 'surfaceAttachment'),
  // Even a malformed marker must not allow an affected slot or its named parent to be destroyed.
  isSurfaceAttachmentRelated = (items: readonly unknown[], id: string): boolean =>
    items.some(
      item =>
        hasSurfaceAttachment(item) &&
        (effectiveField(item, 'id') === id ||
          effectiveField(ownField(item, 'surfaceAttachment'), 'owner') === id)
    ),
  wardrobeItems = (wardrobe: unknown): readonly unknown[] => {
    const items = effectiveField(wardrobe, 'items')
    return Array.isArray(items) ? items : []
  },
  wardrobeHasSurfaceAttachment = (wardrobe: unknown): boolean =>
    wardrobeItems(wardrobe).some(item => hasSurfaceAttachment(item)),
  requireUnlinked = (wardrobe: unknown, id: unknown): void => {
    if (typeof id === 'string' && isSurfaceAttachmentRelated(wardrobeItems(wardrobe), id)) {
      throw new Error('Unbind the surface attachment before editing this layer.')
    }
  }

// The schema validates values, but inherited or accessor fields are not an authored record.
const ownData = (value: Readonly<object>, key: PropertyKey): boolean => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    return descriptor !== undefined && Object.hasOwn(descriptor, 'value')
  },
  plainFields = (value: unknown, fields: readonly string[]): boolean => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return false
    }
    const prototype: unknown = Object.getPrototypeOf(value)
    return (prototype === Object.prototype || prototype === null) && fields.every(key => ownData(value, key))
  },
  ownTuple = (value: unknown, length: number): boolean =>
    Array.isArray(value) &&
    value.length === length &&
    Array.from({length}, (_, index) => ownData(value, index)).every(Boolean),
  recordFields = Object.keys(attachmentRecord.unwrap().shape),
  ownAttachmentRecord = (value: unknown): boolean => {
    if (!plainFields(value, recordFields)) {
      return false
    }
    const source = ownField(value, 'source'),
      offset = ownField(value, 'restOffset')
    return (
      plainFields(source, ['parent', 'child']) &&
      plainFields(offset, ['translation', 'rotation']) &&
      ownTuple(ownField(value, 'sites'), 3) &&
      ownTuple(ownField(offset, 'translation'), 3) &&
      ownTuple(ownField(offset, 'rotation'), 4)
    )
  },
  readSurfaceAttachment = (value: unknown): SurfaceAttachment => {
    if (!ownAttachmentRecord(value)) {
      throw new Error('Invalid surface attachment record.')
    }
    const parsed = attachmentRecord.safeParse(value)
    if (!parsed.success) {
      throw new Error('Invalid surface attachment record.')
    }
    return parsed.data
  }

// Type the existing native buffers without cloning them in this boundary schema. Native creation checks
// aggregate limits, all indices and triangles, UV arity, anchor and fit, not just the selected face.
const buffer = z.custom<readonly unknown[]>(value => Array.isArray(value) && !Object.hasOwn(value, 'toJSON')),
  mesh = z
    .strictObject({
      version: z.literal(1),
      anchor: z.string().optional(),
      parts: z
        .array(
          z
            .strictObject({
              region: regionName,
              positions: buffer,
              indices: buffer,
              uv: buffer.optional()
            })
            .readonly()
        )
        .readonly()
    })
    .readonly(),
  rigidFit = z.strictObject({
    scale: z.number().min(projectObjectFit.scale.bounds[0]).max(projectObjectFit.scale.bounds[1]),
    turn: z.number().min(projectObjectFit.turn.bounds[0]).max(projectObjectFit.turn.bounds[1])
  }),
  emptyFit = z.strictObject({}),
  fitRegion = z.object({fit: z.record(z.string(), z.union([z.number(), z.boolean()])).readonly()}).readonly(),
  placement = z
    .object({
      id,
      type: z.enum(['projectProp', 'projectGarment']),
      geometry: mesh,
      regions: z.record(z.string(), fitRegion).readonly(),
      surfaceAttachment: z.unknown().optional(),
      // The native stretch-fit templates do not retain authored drapes.
      drape: z.never().optional()
    })
    .readonly()

type Placement = z.infer<typeof placement>

// Canonicalize object keys but never array order. Only normalized authored placement is fingerprinted.
const byKey = (_key: string, value: unknown): unknown => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return value
    }
    const keys = Object.keys(value)
    keys.sort()
    return Object.fromEntries(
      keys.map(key => {
        const entry: unknown = Reflect.get(value, key)
        return [key, entry]
      })
    )
  },
  projection = ({id: owner, type, geometry, regions}: Readonly<Placement>): string => {
    const fit = Object.fromEntries(
      Object.entries(regions).map(([key, {fit: value}]: readonly [string, z.infer<typeof fitRegion>]) => [
        key,
        value
      ])
    )
    return JSON.stringify(
      {domain: 'humanoit.surfaceAttachment.source', version: 1, id: owner, type, geometry, fit},
      byKey
    )
  },
  checkedSource = (item: unknown): Readonly<{placement: Placement; text: string}> => {
    const parsed = placement.safeParse(item)
    if (!parsed.success) {
      throw new Error('Choose a normalized undraped project mesh attachment source.')
    }
    const authored = parsed.data
    if (authored.type === 'projectGarment' && hasSurfaceAttachment(item)) {
      throw new Error('The parent must be a flexible project garment.')
    }
    const normalized = mesh.safeParse(readProjectGeometry(authored.type, authored.geometry)),
      text = projection(authored)
    if (!normalized.success || text !== projection({...authored, geometry: normalized.data})) {
      throw new Error('The surface attachment source is not normalized.')
    }
    const names: ReadonlySet<unknown> = meshRegions({shoe: undefined, parts: normalized.data.parts}),
      {regions} = authored
    if (
      !Object.hasOwn(regions, 'whole') ||
      Object.keys(regions).length !== names.size + 1 ||
      !Object.entries(regions).every(([name, {fit}]: readonly [string, z.infer<typeof fitRegion>]) => {
        const schema = name === 'whole' && authored.type === 'projectProp' ? rigidFit : emptyFit
        return (name === 'whole' || names.has(name)) && schema.safeParse(fit).success
      })
    ) {
      throw new Error('The surface attachment source is not normalized.')
    }
    return {placement: authored, text}
  },
  hashText = async (text: string): Promise<string> => {
    const bytes = new globalThis.TextEncoder().encode(text),
      hash = await globalThis.crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  }

/** Synchronous, checked placement snapshot for the final native commit guard. */
const attachmentPlacement = (item: unknown): string => checkedSource(item).text

/** Fingerprint the normalized placement source, not paint, name, selection, visibility or solver state. */
async function attachmentSource(item: unknown): Promise<string> {
  const fingerprint = await hashText(attachmentPlacement(item))
  return fingerprint
}

const resolveSurfaceAttachment = (
  child: unknown,
  items: readonly unknown[],
  attachment: SurfaceAttachment
): Readonly<{parent: unknown; parentText: string; childText: string}> => {
  const source = checkedSource(child),
    children = items.filter(item => nativeId(item) === source.placement.id),
    parents = items.filter(item => nativeId(item) === attachment.owner),
    parent = parents.at(0)
  if (
    children.length !== 1 ||
    children.at(0) !== child ||
    source.placement.type !== 'projectProp' ||
    parents.length !== 1 ||
    parent === child
  ) {
    throw new Error('Choose the current rigid object and one distinct project garment.')
  }
  const owner = checkedSource(parent),
    part = owner.placement.geometry.parts.at(attachment.part)
  if (owner.placement.type !== 'projectGarment') {
    throw new Error('Choose the current rigid object and one distinct project garment.')
  }
  if (
    !part ||
    part.region !== attachment.region ||
    !Object.hasOwn(owner.placement.regions, attachment.region) ||
    !attachment.sites.every((site, corner) => part.indices.at(3 * attachment.triangle + corner) === site)
  ) {
    throw new Error('The reviewed garment face has changed.')
  }
  return {parent, parentText: owner.text, childText: source.text}
}

/** Recheck actual layer references and source values after hashing. The live caller also checks outfit version before commit. */
async function verifySurfaceAttachment(
  child: unknown,
  items: readonly unknown[],
  input: unknown
): Promise<SurfaceAttachment> {
  const attachment = readSurfaceAttachment(input),
    before = resolveSurfaceAttachment(child, items, attachment),
    [parentHash, childHash] = await Promise.all([hashText(before.parentText), hashText(before.childText)]),
    after = resolveSurfaceAttachment(child, items, attachment)
  if (
    parentHash !== attachment.source.parent ||
    childHash !== attachment.source.child ||
    after.parent !== before.parent ||
    after.parentText !== before.parentText ||
    after.childText !== before.childText
  ) {
    throw new Error('The surface attachment source has changed.')
  }
  return attachment
}

export {
  type SurfaceAttachment,
  attachmentPlacement,
  attachmentSource,
  hasSurfaceAttachment,
  isSurfaceAttachmentRelated,
  readSurfaceAttachment,
  verifySurfaceAttachment,
  requireUnlinked,
  wardrobeHasSurfaceAttachment
}
