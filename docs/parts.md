# GLB part workflow

Take one part out of a GLB, wear it, replace it, or split it, rebuild one side and join it back. The commands and their limits are in [the private fitting room](../scripts/fit/room.md#convert-one-glb-part). To model a part from a picture, start at [Build a rigid accessory from a picture](../skills/humanoit-clothing/SKILL.md#build-a-rigid-accessory-from-a-picture).

## Frame, units and IDs

- A GLB is in metres, +Y up, +Z forward. A `.garment.json` packet is in millimetres on the same axes. A joint packet (`head`, `hand_l`, …) is measured from that joint. A `garment` packet is absolute, in the spread-arm fitting pose.
- A source `partId` (`p…-0`) names one primitive of one exact file. Any new export changes it. `PART_ID-m…` and `PART_ID-r…` name the two sides of a mask.
- A worn layer ID (a UUID) names one layer in the outfit. Import returns it as `added`, and `replace` keeps it. Never pass one kind of ID where the other is asked.
- A live component ID (`figure/6/0`) names the current scene path, not a worn layer. Resolve the worn ID to its current component IDs with `humanoit_resolve_layer_components({id, version})`; re-resolve after edits before inspecting or highlighting that component.
- A mask is `{"id":"PART_ID","faces":[0,1]}` with zero-based faces in source order. Pick them in [the part preview](geometry-inspection.md#preview-the-parts) or propose them with a rule. Explode in the preview never changes face numbers.
- A rigid `projectProp` in a rigged GLB preserves the fitted positions and binds every vertex to its declared joint, including rejoined regions. Export refuses a missing joint rather than guessing nearby skin weights. Fitted garments retain their existing surface binding.

## Limits

A source primitive may hold up to 800,000 vertices and 300,000 triangles, in a GLB up to 128 MiB. A mask may be up to 2 MB. Each output packet, a whole part or one side of a mask, may hold up to 40,000 vertices and 80,000 triangles. For a denser source, follow [work on a dense mesh](../scripts/fit/room.md#work-on-a-dense-mesh): join a working region of up to about 35,000 vertices and wear the rest as separate layers. Nothing is simplified for you.

## Steps

Run `npm ci` once in the checkout. Keep sources, masks and packets in a private folder outside every checkout.

The command does not move the part. For a joint such as `head`, the GLB must have that joint at its origin, as in the example below. To keep a part where it sits on a whole body with its feet at the origin, pass `garment` instead of the joint.

```sh
work="$HOME/PrivateFit"
node scripts/inspect-glb.mjs < "$work/model.glb"
npx vite scripts/fit --config scripts/fit/part-review.config.ts # optional, http://127.0.0.1:5851/part-review.html
node scripts/fit/rigid-parts.mts "$work/model.glb" node:0/primitive:0 PART_ID propose '{"box":[[-0.1,0.1,-0.2],[0.1,0.3,0.2]]}' "$work/top.mask.json"
node scripts/fit/rigid-parts.mts "$work/model.glb" node:0/primitive:0 PART_ID head "Whole" "$work/whole.garment.json"
node scripts/fit/rigid-parts.mts "$work/model.glb" node:0/primitive:0 PART_ID head "Top" "$work/top.garment.json" "$work/top.mask.json" selected
node scripts/fit/rigid-parts.mts "$work/model.glb" node:0/primitive:0 PART_ID head "Rest" "$work/rest.garment.json" "$work/top.mask.json" rest
```

Steps 1 to 5 use a paired editor. `npm run dev` runs the web editor, which needs [Companion and a pairing](browser-and-mcp.md#try-it-locally). Check **Allow editor control**, and **Allow project files** to save. Choose a Projects folder in **Open** or **Save As**, or [serve one from Companion](companion.md#serve-a-projects-folder). Check **Allow project files** again if the folder changes or a reload cleared it.

For test runs, set `HUMANOIT_HOME` to a temporary folder holding a copy of the preview files. `npm run dev` stages its Companion build in that folder’s `Companion/.local`, by default under `~/Humanoit`. Projects and provider keys [stay outside it](companion.md#where-companion-keeps-files).

1. Wear `whole.garment.json` first: `humanoit_list_outfit` for the `version`, then `humanoit_import_garment`. Note `added`.
2. Rebuild one side (next section), then join it to the other.
3. Replace the whole layer with `joined.garment.json`: `humanoit_import_garment` with `replace` set to that layer ID. The layer keeps its ID, order and fit, so you can compare and undo one change.
   Clothing and the import command check that the declared image type matches the bytes and the browser can decode the active maps. If a texture fails, re-export that image in the declared format and retry. The previous layer stays selected unless you switched layers while the image was loading.
4. Read `humanoit_digest_outfit` before and after: only the replaced layer’s digest should differ. Check `fitStatus` in `humanoit_list_outfit`, then look at the seam from several angles and in motion.
5. `humanoit_save_project` with a new name, then `humanoit_open_project` on that file to confirm it reopens.

`humanoit_import_garment` takes the file as base64 `chunk` objects (`offset`, `data`, `final`), not a path. Send them in order from offset 0, each `data` up to 49,152 characters, the next at the returned `nextOffset`, with `final: true` only on the last. Repeat `version`, `format` and `replace` on every call. The file may be up to 32 MB. A large packet takes many calls, so send it from a script that is an MCP client.

## Keep a finish when renaming a region

In a returned `.garment.json`, match each `geometry.parts[i].region` to a key in the same item's `regions` object. Keys are case sensitive. For example, if you rename a region to `patch`, move its finish to `regions.patch`. If another part still uses the old name, keep that entry too. Check the actual faces and print after the change.

Joining or replacing a mesh stops if a part lacks a finish and an unused region carries one. The message gives the first unmatched part index, starting at zero. Correct the key and retry, or remove the unused finish if you want native defaults. Shared regions, `whole`, ordinary imports and reopening an existing project still work.

## Rebuild a side in Blender

Build the mesh from the packet's `items[0].geometry.parts[0]`, so the rim is the one the join expects.

- Divide `positions` by 1000 and map `(x, y, z)` to `(x, -z, y)`, because Blender is Z up. The glTF exporter maps it back.
- If the part has `uv`, divide each value by 1000. Keep U and check how you converted this part from GLB.
  - If the part had a base colour image at conversion or you used `--paint-ready`, keep V. It already starts at the bottom as in Blender.
  - If neither applied, use `1 - v` to convert raw glTF V.
  - Record the choice per part. The packet has no orientation flag and changing a map later leaves the UVs unchanged.
- Weld equal points (`bmesh.ops.remove_doubles`, distance 1e-6).
- Keep the rim still. Rim vertices are those of edges with one face. Move, add and delete only inside it, keep the winding, and triangulate.
- Shade it smooth before export. A flat-shaded export repeats vertices for every face and can have several times as many.
- Give it a material, export a GLB, and convert it with `rigid-parts.mts` using the same joint or `garment` and a new label. If you removed the base image and plan to repaint a part with UV0, append `--paint-ready` on export. Existing packets stay unchanged.
- For one smoothed part (`--smooth-seam`), the two finishes must be equal. Copy the source packet’s `regions.<region>.material` colour, `metalness`, `roughness` and texture into that material, or the join keeps two parts.
- Then join the converted side, here `rebuilt.garment.json`, to the other one: `node scripts/fit/rigid-parts.mts "$work/rest.garment.json" join "$work/rebuilt.garment.json" head "Joined" "$work/joined.garment.json"`

A rebuilt triangle that occupies the same three geometric positions as a remainder triangle after seam snapping is refused, even if its winding or UVs differ. Rebuild the missing side, rather than laying another face on the remainder; the refused join writes no packet.

A closed ring of triangles around one indexed vertex cannot share that vertex with a disconnected fan. The join refuses this pinch before writing, even when every edge is paired. With `--smooth-seam`, it also checks the final welded indices. A UV split can repeat neighbouring positions, so the check connects those neighbours by exact position without merging separate centre indices. Open link fragments alone do not prove a pinch across regions.

Original converter split packets from different sources or masks are also refused. The join report distinguishes matching split tags from unchecked provenance (for example externally rebuilt parts); zero open edges alone cannot demonstrate that every closed component was retained. Compare both sides with the original whole.

### If a returned texture fails

Check the material on the affected region. Leave an optional map empty for an unpainted surface. Otherwise supply an embedded PNG, JPEG or WebP image, or a valid `@map:N` pointing to its zero-based entry in the packet's `maps` array. Clothing and the join command refuse a supplied texture that the material reader would drop.

The join also decodes the first frame of every distinct active map, including maps on the original surface if supplied. It checks the declared format and writes the original encoded bytes unchanged. If it refuses a file, re-export the damaged image and retry with a new destination. A successful decode cannot confirm that the picture is on the intended region.

Painted joins require the development packages installed by `npm ci`, including the optional native binary for your platform. The decoder loads locally when a join has maps. It is outside the browser bundle.

## Undo

`humanoit_restore_layer` puts back the last replaced layer, with the `version` that the replacement returned, only before any other outfit change. After that, use **Undo** in the editor: one step per import or replacement. A version from before a change is refused, so list the outfit again.

## Stop and ask

- The file has no `partId`, or a command refuses it. Do not repair the source without permission.
- A scale, a hidden depth or the intended cut is a guess.
- The result needs a change to the source file, a new package, or a request to an outside service.

## Known gaps

- A box cut can zigzag, because it takes whole triangles by their centres. Look at the edge before you rebuild.
- Flat-shaded meshes repeat every vertex, so a mesh of up to 1,000 islands lists them per face unless you add `--join-edges` to the list command ([#351](https://github.com/aravind598/humanoit/issues/351)). Touching parts then merge, and a mask separates them.
- A joined curved surface can show a shading line along the cut. With the whole surface and equal finishes, join with `--smooth-seam` ([how](../scripts/fit/room.md#join-a-rebuilt-part)). The line stays between different finishes ([#315](https://github.com/aravind598/humanoit/issues/315)).

## What stays uninspected

The commands check file rules, triangle counts and open edges. They do not judge the cut's meaning, likeness, shading, collisions or motion. `fitStatus` tests vertices only. Say which views you did not look at.

## Run the whole workflow

On synthetic files only. The first command needs Node 24. The second also needs Edge, the Petite model under `HUMANOIT_HOME`, and free ports 15893, 25867 and 5851. It uses a temporary Projects folder.

```sh
bash scripts/qa/parts.sh
HUMANOIT_HOME="/path/to/your/Humanoit" bash scripts/qa/parts.sh browser
```
