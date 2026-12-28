import {BufferAttribute, BufferGeometry, Group, Matrix4, Mesh} from 'three'
import {
  type SurfaceAttachment,
  attachmentPlacement,
  hashText,
  readSurfaceAttachment
} from './surface-attachment.ts'
import {isCallable, isFields} from './rigid-seat.ts'
import {CommandError} from '../automation/errors.js'
import {SurfaceAttachmentEdit} from '../automation/surface-attachment-edit.ts'
import {bindOffset} from './surface-pose.ts'

type Editor = ConstructorParameters<typeof SurfaceAttachmentEdit>[0]
type Port = Parameters<SurfaceAttachmentEdit['prepare']>[1]
type Layer = Parameters<Port['observe']>[0]
type Face = Pick<SurfaceAttachment, 'owner' | 'region' | 'part' | 'triangle'> &
  Readonly<{sites: readonly number[]}>
// `version` reads the current outfit token at every step. `grant` aborts with editor control.
type Command = Readonly<{
  child: string
  expected: string
  version: () => string
  grant: Readonly<Pick<AbortSignal, 'aborted'>>
}>

// The writable position and index buffers of a layer that is on screen.
const buffers = (layer: unknown): readonly [object, object] | undefined => {
    const group = isFields(layer) ? layer.group : undefined,
      mesh: unknown = group instanceof Group && group.visible ? group.children.at(0) : undefined,
      geometry: unknown = mesh instanceof Mesh ? mesh.geometry : undefined
    if (!(geometry instanceof BufferGeometry)) {
      return undefined
    }
    const position: unknown = geometry.getAttribute('position'),
      indices = geometry.getIndex()?.array
    return position instanceof BufferAttribute && indices ? [position.array, indices] : undefined
  },
  wornItems = ({s}: Editor): readonly unknown[] => {
    const items: unknown = isFields(s) && isFields(s.wardrobe) ? s.wardrobe.items : undefined
    return Array.isArray(items) ? items : []
  },
  // The same face reader and rigid child that playback uses, after the last ordinary solve.
  observe = (session: Editor, face: Face, pair: readonly [Layer, Layer]): ReturnType<Port['observe']> => {
    const [parent, child] = pair,
      {clothing} = session,
      view: unknown =
        isFields(clothing) && isCallable(clothing.liveSurface)
          ? clothing.liveSurface([parent.id, child.id])
          : undefined
    if (!isFields(view) || !Array.isArray(view.layers)) {
      return undefined
    }
    const layers: readonly unknown[] = view.layers,
      [owner, rigid] = pair.map((item, at) => {
        const record = layers.at(at)
        return isFields(record) && record.item === item && isFields(record.instance)
          ? record.instance
          : undefined
      }),
      parentBuffers = buffers(owner),
      childBuffers = buffers(rigid),
      token = globalThis.crypto.randomUUID(),
      review: unknown =
        owner && isCallable(owner.reviewFace)
          ? owner.reviewFace({...face, version: token}, () => ({version: token, items: wornItems(session)}))
          : undefined,
      sample: unknown = isFields(review) && isCallable(review.sample) ? review.sample() : undefined,
      pose: unknown =
        rigid && isCallable(rigid.reviewAttachmentChild)
          ? rigid.reviewAttachmentChild(child, view.frame)
          : undefined
    if (
      !parentBuffers ||
      !childBuffers ||
      !isFields(sample) ||
      !(sample.transform instanceof Matrix4) ||
      !isFields(pose) ||
      !(pose.childFromRest instanceof Matrix4)
    ) {
      return undefined
    }
    return {
      parent,
      child,
      parentBuffers,
      childBuffers,
      parentSource: attachmentPlacement(parent),
      childSource: attachmentPlacement(child),
      parentTransform: sample.transform.toArray(),
      childTransform: pose.childFromRest.toArray()
    }
  },
  control = ({grant, version}: Command): Pick<Port, 'access' | 'version'> => ({
    access: () => (grant.aborted ? undefined : {connection: grant, grant}),
    version
  })

// The write follows a source hash: one native Undo step that the assistant's Undo tool cannot claim.
async function bindDecoration(session: Editor, command: Command & Readonly<{face: Face}>): Promise<void> {
  const {child, expected, face} = command,
    edit = new SurfaceAttachmentEdit(session)
  await edit.prepare(
    {owner: face.owner, child, version: expected},
    {
      ...control(command),
      observe: (parent, rigid) => observe(session, face, [parent, rigid]),
      // Rest offset from the two displayed transforms, so attaching does not move the object.
      build: async source => {
        const bound = bindOffset(
          new Matrix4().fromArray([...source.parentTransform]),
          new Matrix4().fromArray([...source.childTransform])
        )
        if (bound.kind === 'unavailable') {
          throw new CommandError(bound.reason)
        }
        const [parent, rigid] = await Promise.all([
          hashText(source.parentSource),
          hashText(source.childSource)
        ])
        return readSurfaceAttachment({
          ...face,
          sites: [...face.sites],
          version: 1,
          source: {parent, child: rigid},
          restOffset: {
            translation: [...bound.restOffset.translation],
            rotation: [...bound.restOffset.rotation]
          }
        })
      }
    }
  )
  edit.bind()
}

// Synchronous, so the assistant's Undo tool can take the removal back.
function unbindDecoration(session: Editor, command: Command): void {
  new SurfaceAttachmentEdit(session).unbind(command.child, command.expected, control(command))
}

export {bindDecoration, unbindDecoration}
