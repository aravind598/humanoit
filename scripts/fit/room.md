# Private fitting room

Run from the repository root in Node 24. The lead needs the installed local character packages used by the Epic body solver. Use a saved copy of the approved wearer. Keep the project, packet, pieces and outputs in a private directory outside every checkout and synced folder. The packet includes the wearer's full body geometry. Never commit, publish or upload it.

```sh
work="$HOME/PrivateFit"
node scripts/fit/room.mjs packet "$work/model.humanoit" "$work/body.json"
node scripts/fit/room.mjs render "$work/body.json" "$work/pass1" "$work/shirt.garment.json" "$work/belt.garment.json"
node scripts/fit/room.mjs render "$work/body.json" "$work/detail1" "$work/shirt.garment.json" --ids=shirt --angles=0,45,90,180 --view=0,1200,0,600
```

Create the private parent directory first. Each output must be new. The CLI reads local files without starting a server or contacting the editor. Generate one packet per wearer revision and point all local workers at that same file. Compare the packet `id` with `body` in each output's `inspection.json`. Regenerate after body or solver changes.

## Author against version 1

The packet uses the editor's neutral spread-arm fittingPose. Coordinates are world millimetres, +Y up, +Z forward, +X toward the wearer's left. `positions` is flat XYZ and `indices` contains zero-based triangle triples. Each joint has `name`, `xyz` and world quaternion `xyzw`. Dimensions include bounding-box `min`, `max`, `size`, solver `stature` and `waistY`. Each horizontal section every 20 mm stores `y` and flat `segments` in x1,z1,x2,z2 order. Segments are unsorted and include all intersecting limbs. Use triangles for finer measurements.

Provide one or more .garment.json wardrobe envelopes with unique item IDs. The command cuts projectGarment (absolute XYZ mm), projectShoes and projectProp (their usual local frames). It draws all supplied pieces regardless of visibility unless filtered by comma-separated IDs. For example, a tiny synthetic test panel uses

```json
{"version":1,"items":[{"id":"shirt","type":"projectGarment","geometry":{"version":1,"parts":[{"region":"panel","positions":[-100,1100,220,100,1100,220,0,1300,220],"indices":[0,1,2]}]}}]}
```

## Convert one GLB part

Turn one primitive of a local GLB into a `.garment.json` for import or replacement. List its
`id` and `partId` first. Keep the source and the output outside every checkout.
Parts should be exported at Global size 1.

```sh
node scripts/inspect-glb.mjs < "$work/model.glb"
node scripts/inspect-glb.mjs '{"offset":8}' < "$work/model.glb"
node scripts/fit/rigid-parts.mts "$work/model.glb" node:0/primitive:0 PART_ID head "Crown" "$work/crown.garment.json"
```

The inspector lists 8 rows per page. A null `partId` means the file has animation, an extension other than
`KHR_texture_transform`, a non-triangle primitive or no default scene, and cannot be converted.

The arguments are the source, both ids, a joint or `garment`, a label of up to 80 characters and a new
output file. A joint (`head`, `neck_01`, `spine_03`, `pelvis`, `hand_l`, `hand_r`, `foot_l` or
`foot_r`) writes a rigid `projectProp`. Author it around that joint for a 169 cm wearer, since it scales
with stature. Its axes are the world axes of the fitting pose, not the joint's rotation. `garment` writes a
fitted `projectGarment` in the absolute spread-arm frame above. Author the GLB in metres, +Y up and +Z
forward. Node transforms are applied and the packet is written in millimetres.

Geometry, UV0, flat colour, metalness, roughness and one base color texture carry over. Normals do not, and
the native woven finish applies. Limits are 40,000 vertices, 80,000 triangles, 128 MiB, 2 m from the origin
on each axis and UVs within ±100. The command refuses transparent or emissive materials, vertex colours,
skins, morph targets, sparse accessors, other extensions, degenerate triangles, clothing labels on a joint
and a `partId` from older bytes. Then import the file, or replace a fitted layer as below.

The texture must be an embedded PNG or JPEG on UV0, at most 512 px per side and 1,124,982 bytes, with linear
magnification. Resize larger ones first. The image is copied unchanged, and the packet's UVs already include
any `KHR_texture_transform` offset and scale. Rotation is refused. Native maps repeat, so clamped or mirrored
wrap is accepted only when every UV stays half a texel inside the image (smaller mipmaps can still bleed). A
truncated image is refused, but pixels are not decoded, so other damage shows up when the editor loads it.

Normal, occlusion, metallic-roughness and unused emissive maps are named on stderr and left out. If its map is left out,
metalness is written as 0, or the part would turn metallic.

## Take one island

A primitive can hold separate pieces under one material. List them, then export one by its island `id`.

```sh
node scripts/fit/rigid-parts.mts "$work/model.glb" node:0/primitive:0 PART_ID
node scripts/fit/rigid-parts.mts "$work/model.glb" node:0/primitive:0 ISLAND_ID head "Gem" "$work/gem.garment.json"
```

The list prints one line per island in order of its first triangle, with its `triangles` count and
`worldBounds` as `[min, max]` in world metres. Triangles belong to one island when they share a vertex
index, directly or through others. Positions are never welded and no cut is inferred, so an island is not
a semantic part. UV seams and hard edges repeat vertices, so one visible object can list as several
islands (a plain cube can list as six). A bridging triangle joins its neighbors into one. Use a mask when
islands do not match the piece you want.

An island ID is `PART_ID-m` plus the same hash a mask of its faces would get, so it stops working when the
source changes. A part that is one island lists and exports under `PART_ID`. Listing or exporting an island
is refused above 1,000 islands. An island ID cannot be combined with a mask.

## Split a fused part

A fused decoration has no authored boundary. Write the triangles to take into a private mask file, or
[pick them in the part preview](../../docs/geometry-inspection.md#pick-faces-for-a-mask). Then run the converter once for each side. Give each side its own label, joint and new output.

```json
{"id":"PART_ID","faces":[0,1]}
```

```sh
node scripts/fit/rigid-parts.mts "$work/model.glb" node:0/primitive:0 PART_ID head "Crown" "$work/crown.garment.json" "$work/mask.json" selected
node scripts/fit/rigid-parts.mts "$work/model.glb" node:0/primitive:0 PART_ID garment "Body" "$work/body.garment.json" "$work/mask.json" rest
```

`id` is the inspector's `partId`. `faces` are zero-based triangles in the primitive's original order, in any
listed order. The mask holds only these two keys, each written once, with plain integers, up to 2 MB. The
command refuses an id from another part or older bytes, repeated or out-of-range faces, and a mask that
leaves either side empty. A refused run writes nothing.

To propose a mask instead of typing it, give a rule and a new `.mask.json` path.

```sh
node scripts/fit/rigid-parts.mts "$work/model.glb" node:0/primitive:0 PART_ID propose '{"box":[[-0.1,1.5,-0.1],[0.1,1.7,0.1]]}' "$work/crown.mask.json"
node scripts/fit/rigid-parts.mts "$work/model.glb" node:0/primitive:0 PART_ID propose '{"seed":120,"degrees":30}' "$work/crown.mask.json"
```

`box` is `[min, max]` in the world metres of the island list and takes each face whose centroid is inside.
`seed` starts at one face and grows over every edge that bends by at most `degrees`. Growth stops at an open
edge, an edge of three or more faces and a face without area. On flat areas allow a degree or so, because
`degrees` 0 can miss coplanar faces through rounding. For both rules, vertices at exactly the same
position count as one, so UV seams do not stop growth. A small box finds a seed: read a number from its mask.

The command writes only the mask and prints its region `id`, `triangles`, `worldBounds`, `pieces`,
`boundaryMetres` (length of the cut) and `sharedVertices`. It refuses an empty or whole selection, over 1,000
pieces, and an unknown or combined rule. The rule is yours and nothing checks its meaning, so review the mask
before you export. A smooth transition has no crease, so growth leaks across it. Use a box there.
Do not take face numbers from Blender's glTF importer. It drops degenerate and duplicate faces, which
renumbers the rest without a warning.

Run **both** sides with the same mask. Together they hold every original triangle once, with nothing welded
or capped. Each run prints its region `id`, `triangles` and `sharedVertices`. The id is `PART_ID-m` (selected)
or `PART_ID-r` (rest) plus the first 12 hex digits of SHA-256 over the ascending, comma-joined face numbers.
`sharedVertices` counts vertex indices used by both sides. Zero does not prove there is no seam, because
UV seams duplicate vertices. Wear the two pieces instead of the whole primitive, and check the edge in motion.

## Replace a fitted layer

In **Clothing → Outfit**, select the layer, then choose **Import → Replace selected mesh**.
Use one local `.garment.json` containing the same kind of fitted mesh. A `projectProp` must use
the same joint and local frame. A `projectGarment` must use the spread-arm frame above.
The packet supplies the geometry, UVs and region materials, including dye and texture maps.
The slot keeps its ID, name, order, visibility and rigid fit or Studio base coverage.

Cancel to keep the outfit. If the selected layer changes during import, check the selection
and try again. Use Undo for the entire swap. Save a copy and reopen it to compare the fit in motion.
This replaces the full selected layer. It cannot cut a region from a fused mesh.

## Inspect

Default 1280 px orthographic PNGs use the wearer's bounds alone. Positive yaw moves the camera from front toward +X. Use the same `--view=x,y,z,span` in mm for every detail comparison. Increase span to include oversized pieces. The report records each piece's bounds and triangle count plus the camera and angles.

Use these opaque flat-shaded cuts for geometry, registration and rough overlap checks. The tool omits stretch contact correction, drape, motion, base coverage, hair, material maps and Studio lighting. It cannot certify clearance, construction or photographic fidelity. Follow the clothing guide for final editor review.
