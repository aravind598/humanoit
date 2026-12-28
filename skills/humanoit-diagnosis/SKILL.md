---
name: humanoit-diagnosis
description: Find and locate mesh faults on the open Humanoit character through MCP, at rest or while a clip plays. Use for broken or overlapping geometry, contact between a garment and the body, material faults and stretching. For likeness use humanoit-fitting.
---

# Diagnose a mesh

These tools need editor control and no open dialog, bake or unfinished edit. They need no capture or file permission and change no project data. Lengths are metres, Y up.

## Order

1. **List.** Call `humanoit_inspect_geometry` with `{}`. Pass `next` as `offset` until it is null. Note the `id` of each part you need. The fitted body is `body`. Other IDs are positions in the scene, such as `figure/2/0`, not persistent layer identities. For a visible worn project mesh with motion stopped, get its ID and current version from `humanoit_list_outfit`, then call `humanoit_resolve_layer_components({id, version})`. Use the returned mesh paths for auditing or highlighting that layer. If unavailable, wait for the live fit or report the limit; do not change visibility just to identify a layer. Never infer ownership from name, order or layout.
2. **Audit.** Call `humanoit_audit_character` with one to four parts. Add `against` to check contact with another part. Without it, contact and penetration are not checked and not listed.

   ```json
   {"components":[{"id":"figure/2/0","against":"body"},{"id":"body"}]}
   ```

   Read `findings`, then `unknown` of every part. `omitted` counts findings beyond the eight listed; each part's `codes` lists them all. Keep each `layout`.
3. **Locate.** Each finding's `positions` gives, for every number in `faces`, the corner `vertices` and their `world` coordinates, read at the same moment. `null` means the face could not be read. If the finding lists only `vertices`, query that part with `humanoit_inspect_geometry` and those numbers for world positions. A world `point` gives the nearest surface. Add `"audit":true` for the raw measurements, or `poses` to test a bend.
4. **Show.** If the scene changed, re-resolve the worn ID with the latest version, or list again for other components, and refresh the finding. To point a person at the place, call `humanoit_highlight_faces` with `id`, the kept `layout` as `expectedLayout` and one to eight face numbers from the finding. If a finding lists only `vertices`, query one for its world position, pass that as `point` to `humanoit_inspect_geometry` and highlight `nearest.triangle`. The outline lasts 15 seconds. `{}` clears it. It is refused while a clip plays or the part is hidden.
5. **Watch motion.** Ask the user to play the clip, then call `humanoit_observe_playback` with the same `components`. It takes one to six samples, three by default, and never starts, stops or seeks the clip. A `reason` means it ended early; the samples it has still count.
6. **Repeat after a fix.** For a worn project layer, read the latest outfit version and re-resolve its worn ID before auditing the current paths. Otherwise, relist the scene. Re-audit the current components with the prior `expectedLayout` only as a layout check; if paths or layouts changed, refresh the audit before comparing. Never treat a matching path and layout as proof of the same worn layer.

## Your own limits

Nothing is judged against a size or proportion unless you give `limits`, keyed by component ID, to the audit or the observation:

```json
{"components":[{"id":"figure/2/0","against":"body"}],"limits":{"figure/2/0":{"minThickness":0.002}}}
```

The others are `attachment` (`vertex`, `joint`, `maxDistance`), `jointMargin`, `shoulderTolerance` and `waistHipRange`. `attachment` is measured on the rig of `against` when one is given. The last two need the fitted body of an Epic character.

## What unknown means

A code under `unknown` was not measured. It is neither a pass nor a fault. The same holds for `null`, a missing field and a part marked `unavailable`. Report it as not checked and say why if the result does. Usual causes are a missing UV set, rig or readable material, an open surface, a search that ran out of budget and a mesh above 250,000 vertices or 200,000 triangles. `lowerBound` means the true value may be higher.

## What these tools cannot tell

- **Clearance.** No contact and no penetration is not proof of a fit. Penetration is sampled at up to 256 points. If a neighbor may sit wholly inside a part, audit from the neighbor's side too.
- **Separate or split faces.** Edges are matched by vertex number, so a UV or normal seam can look like an opening and can hide a bad edge.
- **What the GPU moves.** Positions are read on the CPU. During playback a part with a shader material, and brows, lashes and facial hair, are unavailable.
- **Every moment.** Playback samples are separate moments. A brief fault between them can be missed. `maxEdgeLengthChange` is null except on a body with rest positions.
- **Same mesh.** `layout` covers vertex count and order only. Two meshes may have the same layout, and a moved vertex does not change it. Neither path nor layout proves layer identity.
- **Visibility.** `shown` counts outlined triangles inside the view, even behind another surface.
- **Looks.** Likeness, shading and fabric need `humanoit_capture` and your eyes.
