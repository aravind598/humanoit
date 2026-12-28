import {isTop,conflicts,garmentSlot} from './definitions.js'
import {normalizeWardrobe} from './wardrobe.js'
import {wardrobeHasSurfaceAttachment} from './surface-attachment.ts'

/**
 * @param {unknown} state - Current character state.
 * @param {unknown} packed - Raw requested outfit, before the native reader can discard a link.
 */
function requireUnlinkedOutfit(state, packed) {
  if (typeof state === 'object' && state !== null && 'wardrobe' in state && wardrobeHasSurfaceAttachment(state.wardrobe)) {
    throw new Error('Unbind surface attachments before replacing the outfit.')
  }
  if (wardrobeHasSurfaceAttachment(packed)) {
    throw new Error('An outfit containing a surface attachment cannot be worn yet.')
  }
}

/**
 * Refuse a conflicting swap before the Library remembers the previous outfit or starts native history.
 * @param {unknown} editor - Existing native Clothing editor.
 * @param {unknown} packed - Raw requested outfit.
 * @returns {boolean} Whether it is safe to proceed to the normal reader.
 */
export function preflightOutfit(editor, packed) {
  if (typeof editor !== 'object' || editor === null || !('s' in editor) || !('error' in editor) || typeof editor.error !== 'function') {
    return false
  }
  try {
    requireUnlinkedOutfit(editor.s, packed)
    return true
  } catch (error) {
    // The existing editor reports refusals, without entering its pending gesture transaction.
    Reflect.apply(editor.error, editor, [error])
    return false
  }
}

// The outfit owns only the editable clothing stack. Preserve the character,
// including imported assets that remain available in the imported meshes panel.
export function wearOutfit(state,packed){
  requireUnlinkedOutfit(state, packed)
  const next=normalizeWardrobe(packed)
  if(!next?.items.some(item=>item.visible))throw Error('Choose an outfit with a visible piece.')
  state.wardrobe=next
  Object.assign(state.look,{shade:'studio',clothing:true,outer:'none',bottom:'none',
    skirt:false,stockings:0})
}

export function changeTop(wardrobe,id){
  const top=wardrobe.items.find(i=>i.id===id)
  if(!top||!isTop(top))throw Error('Select a tailored top.')
  for(const item of wardrobe.items){
    if(garmentSlot(item.type)===garmentSlot(top.type)||conflicts(top.type,item.type))item.visible=item===top
  }
  wardrobe.selected=top.id
}

export function outfitName(wardrobe){
  const visible=wardrobe?.items.filter(i=>i.visible)
  return visible?.length?visible.slice(0,2).map(i=>i.name).join(' + ').slice(0,64):''
}
