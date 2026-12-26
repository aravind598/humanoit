# Select and swap project meshes

Use an authorized disposable GLB and a copy of the project. Keep local inputs, packets, masks, project archives and screenshots outside Git. No model upload or external AI service is involved. This is a development workflow.

## From a GLB to a layer

Start the local Vite editor as usual. Open `/scripts/fit/part-review.html` on the same loopback origin. Choose a GLB, drag to orbit, use Explode or Assemble, and tap a mesh or use the keyboard-accessible list. The preview uses separate geometry and Anime.js, with immediate transitions for reduced motion. Export always uses assembled coordinates. Amber marks the selected primitive and teal marks the proposed face mask. The preview omits lighting. Its assembled and exploded views produce the same packet. The editor remains the place to apply the packet.

Use authored primitives first. Names are suggestions from the file and may be wrong. Confirm each label and coordinate frame. For a single rigid joint, supply a model already expressed relative to that joint in the rest pose. For a garment use absolute spread-arm coordinates. GLB meters become project millimeters. World transforms are baked, including mirrored winding. UV0 and flat base color transfer. Native project materials, normals and garment fitting replace GLB shading and hierarchy. Use the original asset for rigged, animated, textured, translucent, instanced or morphing content. Do not strip weights to force import.

For a fused surface, enable face picking and tap triangles to toggle, or enter zero-based face numbers and preview the mask. Check from both sides. Shared index counts flag a possible seam. Zero shared indices can still mean coincident UV seams. No geometry is capped or welded. Save the mask, then export the masked faces and remainder separately with matching frames. Do not also wear the whole primitive. Check edges in motion, especially for separately fitted garments. If uncertain, retain the whole primitive.

The local CLI includes optional indexed islands and accepts the same masks. Review up to 32 MB, 256 primitives and 400,000 triangles per source. Each primitive must fit the native budget of 40,000 vertices and 80,000 triangles. Use ordinary embedded accessors. Masks are limited to 2 MB. With Node 24, run from the checkout, using existing private output directories. Outputs are create-only.

```sh
node scripts/fit/rigid-parts.mjs source.glb
node scripts/fit/rigid-parts.mjs source.glb PART_ID head Cross ../private/cross.garment.json
node scripts/fit/rigid-parts.mjs source.glb PART_ID garment Sleeve ../private/sleeve.garment.json faces.json selected
node scripts/fit/rigid-parts.mjs source.glb PART_ID garment Body ../private/body.garment.json faces.json rest
```

## Shared identity and agent workflow

* Primitive IDs are `p` + first 16 lowercase hex digits of SHA-256 over exact GLB bytes + `-` + zero-based Three.js mesh ordinal in default scene traversal. Multiple material primitives become separate meshes. Indexed islands append `-N` in first-index encounter order. They are optional candidates, never automatic cuts. Unindexed primitives do not imply disconnected faces.
* A mask is `{"id":"PRIMITIVE_ID","faces":[0,1]}`. Faces refer to original triangle order. Both sides must be nonempty. Selected and remainder IDs append `-m` or `-r` and the first 12 hex digits of SHA-256 over ascending, comma-joined decimal face numbers. These short IDs are identifiers only. Reinspect changed bytes. Source IDs travel as project region keys. An agent can suggest a mask and label from local evidence, state uncertainty and request visual confirmation before export.
* Import each approved packet once via Clothing → Import or `humanoit_import_garment`. Record the returned **added** UUID. Use `humanoit_list_parts` for the current version, UUID, regions, anchor and selection. Project mesh labels are returned only with project files access. Use `humanoit_edit_part` with version, id, select=true and/or label. Use `humanoit_adjust_garment` with version, id and visible for visibility. Refresh the version after each change.
* To swap, select the layer and choose Clothing → Import → Replace selected mesh. Or call `humanoit_replace_part` with .garment.json bytes and the same worn `id` and version on every chunk. The receipt returns **id**. Type and rigid joint must match. Layer order, ID, visibility, label, rigid fit and garment coverage stay in place. Incoming geometry and materials replace the previous ones. Use editor Undo or call `humanoit_restore_part` once with the latest replacement id and version in the same grant before further edits. This restore is transient.
* Use native Save As on a copy. With project files permission, use `humanoit_save_project` with a fresh name and `humanoit_open_project` with the saved filename. Verify the reopened outfit, attachment, silhouette and seam before accepting it.

## Check the proposed repair

Start with [geometry inspection](geometry-inspection.md) where available. Match the GLB `partId` to the exact source primitive. Triangle numbers are zero-based in this source, before packet remapping or winding changes. Local GLB measurements are in meters. Source bounds here are in assembled millimeters, Y up. Re-enumerate the posed editor after a change. Keep the worn UUID separate from source region keys and temporary editor paths.

For a review, record the role, wearer side, parent or anchor, pose, measured bounds, reference, affected faces, adjacent surfaces and remaining uncertainty. The synthetic test illustrates two possible review outcomes.

* **Retry** — Cross on the head joint, bar faces 2 and 3. Width is 56 mm against the approved 76 mm. The stem position matches. Highlight those faces and replace only the cross. Confirm the same joint, 76 mm width, unchanged neighbors, movement and reopened state.
* **Unresolved** — A shared sleeve material alone cannot distinguish left fabric from right fabric or skin. Request a highlighted wearer-left arm view or an approved face mask. A zero shared-index count does not prove a closed surface. Leave the mesh intact when evidence is insufficient.

For color or texture alone, use `humanoit_inspect_garment_material` first. Target the exact worn ID and isolated region with `humanoit_adjust_garment` for dye and `humanoit_create_garment_maps` or `humanoit_set_garment_map` for project maps. A whole-layer edit can change every panel. Verify active bindings, UVs and neighboring materials after reopening. Use Clothing's native garment export when handing a textured project layer to another local process. The GLB viewer accepts flat colors only.

Report objective differences separately from visual judgment. Mark unsampled clearance, collision, anatomy and hidden seams as uninspected. A stylized proportion or asymmetric design needs a reference before it can be called a defect.

## Compatibility

The four new project-part tools are opt-in. Existing import, adjustment and listing calls retain their strict 1.3 schemas. Replacement is a separate menu action for the selected project mesh. All edits use the existing wardrobe fields and native undo history. No preference, file format, rig setting or permission default changes. A project saved with isolated parts needs only the existing projectProp and projectGarment readers. Per-session restore history is never serialized.

The narrow integration points are the Clothing menu and workspace, the project-layer replacement function in wardrobe, and the existing garment-import command group. Removing these hooks and the four added commands leaves native imports and saved projects readable. The separate development page uses the pinned Anime.js 4.2.2 [MIT package](https://github.com/juliangarnier/anime). Vite excludes it from dependency optimization so opening the page cannot invalidate the editor's dependency cache. Remove that exclusion and the dev dependency with the page.

## Verification

Run `node --test tests/clothing/parts.test.mjs tests/platform/mcp-discovery.test.mjs tests/platform/mcp.test.mjs`. With a local development editor running, set HUMANOIT_URL to its loopback origin and BROWSER_CHANNEL to chrome or msedge. Run `node scripts/qa/parts.mjs` for a disposable browser, a real stdio pairing on QA port 25867 and synthetic before/after screenshots under ignored output/qa/parts. The test compares a short bar against its reference and checks the exploded mask, export invariance, invalid mixed-slot upload, typed MCP results, replacement, restore, UI Undo and archive decoding. The default test writes no project files.

To test actual disk persistence, set PARTS_DISK_TEST=1, HUMANOIT_HOME to the installed petite runtime home, and BROWSER_CHANNEL as above. Run the same script. It starts a separate loopback QA server on port 5976 with the native Projects middleware rooted in a new temporary directory. Only this server gets a project file grant. It saves a copy, checkpoints it, hides the part, opens the checkpoint via MCP, checks the GET and complete wardrobe, and measures the rigid cross against its head joint in three decoded poses. It also times the same nine tiny replacements via native remove and import, which loses layer identity. Cleanup removes the temporary projects and MCP profile.
