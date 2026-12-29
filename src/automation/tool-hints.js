/**
 * The MCP `destructiveHint` of every tool that is not read-only.
 * True when one successful call can delete, replace or reset work that already exists: a saved file, a worn
 * layer or its pattern, drape, maps or finish, a hairstyle, facial hair, brush work, a fitted shape, a whole
 * pose, or a New Human step or its published image. False when a call only adds, changes a setting of
 * something that stays, or touches just the view, a preview or a running job. Being undoable changes nothing.
 * @type {Readonly<Partial<Record<string, boolean>>>}
 */
export const destructiveTools = {
  humanoit_adjust_garment: true,
  humanoit_apply_fit: true,
  humanoit_apply_hair_design: true,
  humanoit_apply_hairstyle: true,
  humanoit_apply_head_fit: true,
  humanoit_apply_variation: false,
  humanoit_attach_decoration: true,
  humanoit_bake_garment: true,
  humanoit_cancel_garment_bake: false,
  humanoit_capture_garment_detail: true,
  humanoit_check_garment_motion: true,
  humanoit_clear_face_groom: true,
  humanoit_create_garment_maps: true,
  humanoit_curl_hair: false,
  humanoit_export: false,
  humanoit_fit_hair_groups: false,
  humanoit_fit_head: true,
  humanoit_fit_mesh: false,
  humanoit_groom_hair: false,
  humanoit_head_overview: true,
  humanoit_highlight_faces: false,
  humanoit_import_beard_fit: true,
  humanoit_import_garment: true,
  humanoit_open_panel: false,
  humanoit_open_project: false,
  humanoit_paint_face_hair: true,
  humanoit_redo_edit: true,
  humanoit_remove_garment: true,
  humanoit_restore_layer: true,
  humanoit_save_project: true,
  humanoit_set_controls: false,
  humanoit_set_garment_color: false,
  humanoit_set_garment_map: true,
  humanoit_set_hair_color: false,
  humanoit_set_outfit_visibility: false,
  humanoit_set_pattern: true,
  humanoit_set_pose: true,
  humanoit_set_preview: false,
  humanoit_smooth_face: true,
  humanoit_undo_edit: true,
  humanoit_wear_garment: false,
  humanoit_wizard_publish: true,
  humanoit_wizard_update: true
}
