# Numerical inspection

Start with `humanoit_inspect` in a paired editor. With control enabled and the editor idle, call `humanoit_inspect_geometry` with `{}`. Follow `next` as the next `offset` until null. No capture or project file grant is needed. The tool reads the figure tree, including hidden nodes, without rendering, posing, opening files or changing the camera.
For a visible worn project mesh with motion stopped, take its ID and version from `humanoit_list_outfit`. Call `humanoit_resolve_layer_components({id, version})` to get its current mesh component IDs (up to 256), even when names and topology match another layer. An empty list with `unavailable` means no safe live association is available; hidden layers may retain stale fitted meshes, so report them as unavailable until they are shown. Do not change visibility merely to identify a layer. Use the returned IDs with `humanoit_inspect_geometry` or `humanoit_audit_character`. The path can be reused by another layer after removal; the layout token only describes mesh topology, not its owner. Re-list and re-resolve after any edit or scene change before using the IDs again. The tool needs control, but neither capture nor project-file access and does not select or edit the layer.

For an explicitly selected local GLB, pipe its bytes into the repository CLI with Node 22.12 or newer. Use only a user-selected file or an authorized project file. The CLI reads stdin only. Keep all reports local.

```sh
node scripts/inspect-glb.mjs < selected.glb
node scripts/inspect-glb.mjs '{"id":"node:0/primitive:0","vertices":[0,1]}' < selected.glb
```

On PowerShell 7.4 or newer, use a binary pipeline.

```powershell
Get-Content -LiteralPath .\selected.glb -AsByteStream -Raw | node scripts/inspect-glb.mjs
```

The local command can also measure the model at one moment of a clip. The MCP tool does not accept this field.

```sh
node scripts/inspect-glb.mjs '{"id":"node:0/primitive:0","vertices":[0,1],"animation":{"clip":0,"time":0.625}}' < selected.glb
```

`clip` counts from zero and `time` is seconds from the start of the clip. A time before the first key or after the last key uses that key. Only LINEAR and STEP sampling work. The limits are 2048 channels, 256 morph targets and 4,000,000 numbers per sample, so long dense clips are rejected. The decoder also limits each accessor to 800,000 elements. Without `animation` the report does not advance any clip. An invalid clip, time, channel or interpolation prints the command's general error message and no report. An unknown ID or unreadable component still returns a report with `unavailable`. The report repeats the queried `animation`, while `fingerprint` identifies only the file.

### Several parts and times

A query with `components` checks one to four parts, at rest and at up to eight times of one clip.

```sh
node scripts/inspect-glb.mjs '{"components":[{"id":"node:0/primitive:0","against":"node:1/primitive:0","limits":{"attachment":{"vertex":0,"joint":"head","maxDistance":0.02}}}],"animation":{"clip":0,"times":[0,0.5,1]}}' < selected.glb
```

Each entry needs an `id` and may add `against`, `zone` and `limits`, as in [diagnostic queries](#diagnostic-queries). Every entry is audited. `animation` takes `clip` and `times` in seconds; without it only the static report is printed. A query with any other field is refused.

The result has `components`, `findings` and `omitted` as in [component findings](#component-findings), measured without a clip, plus `clip`, `frames`, `source`, `units` and `version`. Each frame has its `time` and its own `components`, `findings` and `omitted`. Every measured entry adds these fields, in metres:

- `id` and `bounds`, the world bounds.
- `contact`: whether triangles of the part and `against` intersect or touch.
- `sampledDepth`: the largest sampled penetration into `against`, or zero when nothing touches and no sample is inside.
- `degenerateFaces`: the number of collapsed faces.
- `maxEdgeLengthChange`: the largest edge length change from the base shape. It is measured only for a skinned part and is null otherwise; compare `bounds` for one without a skin.
- `attachmentDistance`, only when that limit was asked.
- `role`, only in the static list: `extras.role` of the node, then of its mesh. Unsafe text reads as null.

A null value was not measured. Read it, and every code under `unknown`, as unknown and never as clear. No comparison with a reference part is made. A part that cannot be measured is listed as `unavailable` without affecting the others. A frame with an invalid or unsupported clip, time or channel is `{"time":…,"unavailable":…}`, later times are skipped and the static report stays. Times between the samples are not checked, so brief contact can be missed.

## Preview the parts

Look at a local GLB and pick the part to convert. Nothing is written and the file does not change. Parts should be exported at Global size 1.

```sh
npx vite scripts/fit --config scripts/fit/part-review.config.ts
```

Open `http://127.0.0.1:5851/part-review.html` and choose the file. The bytes go only to this local server, which runs the inspector above, so the part `id` and `partId` match the CLI and [the part packet command](../scripts/fit/room.md#convert-one-glb-part). Pick a part in the list or in the view. Drag, or press Shift and an arrow key in the view, to turn. The wheel, a pinch, or the plus and minus keys in the view zoom.

The camera frames the sphere around every part, selected or not, so it fits at any rotation and screen shape. **Explode** spreads the parts apart, so a hidden one can be picked, and **Reset** returns them exactly and reframes them from the current angle. A part can also be picked in the list, which is easier for very small ones. Bounds are the assembled drawn triangles of each part, in metres; unused positions in a shared accessor do not extend the outline or exploded spacing. Default morph weights are not applied, and animation is not played. A file without part IDs can be viewed but not converted. A file with a line, point or unreadable part is refused.

### Pick faces for a mask

To split a fused part, select it, turn on **Pick faces** and tap triangles. A second tap removes one. By keyboard, type the numbers in **Face numbers**, separated by spaces or commas. Use plain whole numbers (no fractions, exponents or leading zeroes). They count from zero in the source order. Valid picked faces turn teal. Invalid text must be corrected before picking more faces or saving a mask. A tap on another part changes nothing. **Clear faces** starts again. **Reset** only moves the view.

**Check mask** reads the file again and applies the rules of [the part packet command](../scripts/fit/room.md#split-a-fused-part). It shows how many triangles are on each side and how many vertices they share. Turn the view and look at both sides, then choose **Save mask**. Any change of file, part or faces removes the link, so check again. Convert both sides with the saved file.

Close-up picking follows the visible surface, not the geometry clipped by the camera. If no surface is visible under the pointer, the prior part or face selection stays unchanged.

To review a proposed mask from the part packet command, select its original part and choose **Open proposed mask** (the complete local JSON file, up to 2 MB). The preview checks the original ID and face list against the exact GLB before painting or offering the original file to save. An invalid or stale proposal leaves the current selection and any previous checked mask intact. Editing faces starts a new selection that must be checked again.

## Measure and compare

Select a mesh ID from the inventory. Apart from `animation`, both entry points accept the same query.

```json
{"id":"body","vertices":[0,1],"point":[0,1,0],"region":[[-0.1,0.9,-0.1],[0.1,1.1,0.1]]}
```

- Read world positions in metres, Y up. Matrices are column-major. Region bounds include only vertices inside the box. Up to eight vertex indices return landmarks in request order. Exactly two also return their straight-line distance. A world point returns the nearest valid triangle and unsigned distance across the selected surface. Pass `nearest.indices` as `vertices` to inspect the three corners of the closest face without knowing their IDs in advance. For a clearance sample, use a landmark on one part as the point on another.
- Compare the same query before and after an authorized change. Check IDs, parent, name, vertex order and triangle counts first. Subtract corresponding landmark coordinates or distances and multiply by 1000 for millimetres. Editor IDs are child-index paths except for `body`. Re-enumerate after hierarchy changes. GLB IDs use source node and primitive indices. For compatible static files, `partId` uses the assembly convention of a source digest prefix and depth-first mesh ordinal. Re-exporting changes the digest. Never infer editability from an ID.
- The native fitted body uses current positions before render seams and trimming, compared with the fitted rest positions. Other editor meshes use the current CPU buffers and cached transforms. Shader offsets, simulation on the GPU, draw ranges and texture uniforms may differ. GLB local bounds use base positions. World bounds apply default morph weights and skinning or node transforms. They do not advance animation unless the local GLB command is given an `animation` field. The coordinateDelta field states its reference frames. With `animation`, a mesh without a skin is compared with its base shape under the same sampled node transform, so coordinateDelta and maxEdgeLengthChange show only morph changes and stay zero for a part that only moves, turns or scales. To measure motion, compare landmarks or bounds with a report that has no `animation`. A rigid parent translation can change bind-local to posed-world coordinates without stretching anything. Use maxEdgeLengthChange in detail queries for the largest absolute edge-length change in metres. It includes scale and excludes skipped or degenerate triangles. A zero value cannot rule out bending. Morph ranges are signed component extrema in metres, not slider limits.
- Topology counts use shared indices per primitive or editor mesh. Edges with one face may be seams, open clothing or hair cards. More than two faces indicate non-manifold edges. Invalid faces and triangles of area at most 1e-14 square metres are excluded from edge and distance checks. Bounds and sampled distances cannot establish collision freedom. Use visual review for likeness, shading and appearance.
- Missing, null or unavailable fields mean the data was absent, unsupported or over budget. Pages contain up to eight entries and 1.5 million vertices. Detailed topology stops at 400,000 triangles. GLB limits include 128 MiB, one embedded buffer, no image URIs, 800,000 vertices per primitive and 256 targets within a deformation budget. The default scene is used, or all roots when unspecified. Only uncompressed triangles are measured. Embedded PNG and common JPEG dimensions are read from headers. Detail lists show up to 32 GLB joints and morphs, 16 editor groups and morphs and eight editor materials. This is a geometry probe, not a full glTF validator. A file with a malformed node transform (a non-number, a rotation that is not unit length, `matrix` beside `translation`, `rotation` or `scale`, or a matrix that is not affine) is refused as a whole.
## Diagnostic queries

Add `audit: true` to a component query. The editor and GLB CLI share the following fields. Results are in `rows[0].audit`. Page the inventory first to discover component IDs. Each GLB primitive has its own ID. In the editor `body` means the untrimmed native CPU surface. Choose another visible mesh ID from the same inventory for comparisons.

### Is a sleeve clear of the body?

Replace the example source ID with the sleeve ID.

```json
{"id":"figure/2/0","against":"body","budget":{"triangles":25000,"estimatedDraws":3,"rgba8Bytes":16777216}}
```

- `clearance.triangleContact` tests triangle intersections using private BVHs. Touching and coplanar overlap count. The first four face pairs are examples. A null result means the search ran out of its 150,000 candidate budget before finding contact.
- `nearest` is the closest of up to 256 evenly sampled referenced source vertices to the target surface. Its unsigned distance can exceed the true gap. `nearRegion` uses the dominant joint of the first vertex on the target face.
- For targets with two faces per indexed edge, `insideSamples` counts sample points with odd ray parity in two directions. A ray through an edge or corner gives way to a spare direction. `deepest` gives the largest such sampled distance and both world points. Open targets have no inside estimate. The same applies when any sample is undecided: after 500,000 ray-triangle tests per comparison, with more than 128 intersections on one ray, where surfaces facing the same way coincide, or when a ray and its spare both meet an edge or corner. Flipped, overlapping, self-intersecting and nested shells can make parity unreliable. A contained patch can be inside without touching a triangle. With no contact and no sample inside, `insideSamples` is null when any shell of the other part (triangles sharing vertex indices) has every corner within the audited surface's bounds and, if that surface is closed, no corner found outside it. Check from the other part's side. A surface with boundary, non-manifold or degenerate edges or faces, including split seams, counts as open. Neither zero samples inside nor an absence of contact proves a fit.
- Budget values are optional per-component ceilings. `cost.exceeded` lists exceeded estimates. Draws assume one pass and material groups. Memory sums known standard map slots at four bytes per pixel, without mipmaps, shader uniforms or deduplication. Shared maps may count more than once. A true materialScanTruncated flag means only the first 16 editor material slots were scanned, or the GLB primitive's material does not exist or is not an object. Check `unresolvedMaps` and `unresolvedBaseColor` before interpreting a low total. An untextured material can be intentional.
- In a GLB audit, `unresolvedBaseColor` also flags missing or unreadable texture coordinates. A `KHR_texture_transform` override selects the UV set before the material default. Image dimensions can still be known. The density estimate uses untransformed UV0 only.

### Where does a bend cause trouble?

Start with `{"id":"body","audit":true}`. Use names from `rig.regions`, then choose a joint from `rig.joints` for that zone. Substituting a garment as the target holds it fixed while the selected body moves.

```json
{"id":"body","zone":"leftHand","against":"figure/2/0","poses":[{"joint":"hand_l","axis":"z","degrees":15},{"joint":"hand_l","axis":"z","degrees":-15}]}
```

- Regions are heuristic groups of dominant skin joints. The waist and shoulders are approximate. A zone limits joint listings and restricts clearance to complete source faces in that zone. Other diagnostics still describe the whole component. A missing rig or unrecognized naming scheme can leave regions unavailable.
For a highlightable region, query one component using `{"id":"body","audit":true,"zone":"leftForearm"}` (use the actual component ID and a listed zone). `audit.zoneFaces` gives `source`, `id`, `layout`, `zone`, `method`, `completeFaces` (all three dominant-weight corners match), `mixedFaces` (some but not all corners match), the first eight original face `examples`, and `partial` when more complete faces exist. A listed region can have zero complete faces. Missing rigs, unknown zones and invalid resident skin weights return an explicit unavailable reason instead of zero; malformed GLB inputs may be refused before an audit. Ordinary audits without a zone do not include this field.

For an editor result only, call `humanoit_highlight_faces` with the returned `id`, `expectedLayout` set to `zoneFaces.layout`, and `faces` set to the nonempty examples. Choose the component before the zone: identical joints may drive skin and several garments. A changed layout or missing control is refused. GLB face IDs belong to that GLB, not the live editor. Mixed faces are not examples, and dominant-weight membership is only a localization heuristic; never author a cut or infer material ownership from this sample.
- Each of up to four probes independently rotates the current surface around one joint on a world axis by up to 120 degrees. Descendant weights determine the blend. `affected` counts influenced vertices. `worst.ratio` is the edge length after rotation divided by its initial length, chosen by greatest deviation from one. `collapsed` counts faces below 5% of their initial area. These are screening tests. They omit cloth simulation, animation playback, nonlinear correctives and motion of the other surface.
- `rig.invalid` counts invalid or unnormalized vertices. `weakDominance` means no single weight reaches 40%. `bilateral` means at least 10% influence from each recognized side. Check the listed examples with `vertices`. Neither heuristic alone means a rig is faulty.
- On the native Epic editor body, `anatomy` uses the existing posed survey for height, chest, waist and hip girths in metres, waist-to-hip ratio, signed left-minus-right shoulder height and world landmarks. Poses affect these readings. Generic GLBs have no assumed human landmark correspondence.

### What changed?

Save the short `audit.snapshot` in the calling agent. After a separately authorized change, repeat the same query with that object as `baseline`. No history is stored by the editor. `change` gives current minus previous bounds, matching landmark vectors and named metrics. Keep `vertices` in the query to track specific points.

The comparison rejects mismatched component IDs, zones and index layouts. `changedRegions` uses a 32-bit summary of vertex membership and world coordinates rounded to 0.1 mm. It can flag changes outside the intended region, including a whole-model move. Rounding, hash collisions and reordered or replaced vertices limit this check. Confirm correspondence before comparing re-exports.

### Inspect disconnected pieces and UVs

`connectivity` counts islands connected by shared vertex indices. It lists representatives of the six largest and the smallest island. A UV seam can split one physical piece, and a welded bridge can join two. No geometry is split or edited.

`defects` appears only when the topology counts show a collapsed face or an edge with more than two faces. `degenerate` lists up to eight collapsed faces. `nonManifold` lists up to eight faces on such an edge. Faces are numbered from zero and listed lowest first. A `zone` does not narrow either list.

`uv0` checks the first UV channel for invalid coordinates, collapsed faces, out-of-tile faces and positive-area overlaps. Shared borders are excluded. Repeated tiles or mirrored UVs may be deliberate. The maximum singular-value ratio measures distortion, with 1 meaning isotropic mapping. Texels per metre is an area-based estimate using the base color texture. Overlap checks stop at 150,000 candidates and skip charts over 60,000 faces. Check `complete` before using the count.

Audits support up to 250,000 vertices and 200,000 triangles per surface. Unsupported inputs and unavailable measurements must be treated as unknown. Keep reports local.

## Your own limits

Add `limits` to an `audit: true` query, or pass `limits` keyed by component ID to `humanoit_audit_character` or `humanoit_observe_playback`, to compare measurements with values you chose. Without a limit nothing is judged, and there is no default body proportion. Lengths are metres.

```json
{"id":"figure/2/0","audit":true,"against":"body","limits":{"attachment":{"vertex":12,"joint":"head","maxDistance":0.02},"minThickness":0.002,"jointMargin":0.05}}
```

| Limit | Finding code | Exceeded when | Unknown when |
| --- | --- | --- | --- |
| `attachment` `{vertex, joint, maxDistance}` | `attachment` | the vertex is farther from the joint origin | the vertex, a uniquely named joint or its position is missing |
| `minThickness` | `thinShell` | the shortest sampled chord is shorter | the surface is open (a UV or normal seam that splits vertices counts) or has no usable chord |
| `jointMargin` | `jointOutsideBounds` | a joint lies farther outside the component bounds on some axis | there are no joints, or a joint has no position and no other one exceeds |
| `shoulderTolerance` | `shoulderAsymmetry` | the shoulder heights differ by more | there is no body survey |
| `waistHipRange` `[min, max]` | `proportion` | the waist to hip ratio is outside | there is no ratio, or the range is reversed |

`attachment` measures on the rig of `against` when the query has one, otherwise on the component's own. `jointMargin` uses the component's own rig. The last two need the native fitted body.

Results are in `audit.limits`: `requested`, and one `checks` entry per limit with `observed`, `exceeded` and the vertex, faces or joints behind it (at most six joints, farthest first; `lowerBound` if another joint could be farther). An unmeasured check has `observed: null` and `exceeded: null`, which is unknown, never a pass. A component that cannot be audited returns only `unavailable`, which is unknown too. A value on the limit passes, and so does one within 0.000001 past it, because stored coordinates cannot hold most decimals.

A pass is not proof. Thickness samples at most 128 faces, so a thinner place can be missed, and overlapping or nested shells can hide one. `zone` does not narrow any limit. The joint margin is a heuristic: a part may cover only some of a skeleton on purpose. `componentFindings` turns exceeded limits into findings with `limit` and any `joints`, lists unknown ones under `unknown` and leaves out limits you did not ask for.

## Component findings

`componentFindings` in `src/conform/character-quality.js` turns one to four single-component `audit: true` reports into a short list of things to check. It only reads the reports. Run this from the repository root.

```sh
node --input-type=module -e "import {readFileSync} from 'node:fs'
import {inspectGLB} from './scripts/inspect-glb.mjs'
import {componentFindings} from './src/conform/character-quality.js'
const report = inspectGLB(readFileSync('selected.glb'), {id: 'node:0/primitive:0', audit: true})
console.log(JSON.stringify(componentFindings([{report}])))"
```

At most eight findings are listed, errors first, and `omitted` counts the rest. Each component's `codes` is never capped. A code under `unknown` was not measured, so do not read it as clear. `nonManifold` and `degenerate` findings list the example faces in the audit's `defects` field. An older report without the field lists none. `nonManifold` counts edges by shared vertex index, so split seams can hide some. A mesh without a skin lists `invalidWeights` as unknown. `lowerBound` marks a value that may be higher. `unresolvedMaps` covers the map slots the inspector reads. Base color coordinates are checked for GLB files only. With `against` in the inspection query, findings also cover triangle contact and sampled penetration, and `scope` names the neighbor and zone. The contact value counts the example pairs, not all of them. Penetration is unknown when triangles touch but no sampled vertex is inside. It is also unknown when the neighbor may lie inside this component, so check from the neighbor's side. No contact and no sampled depth do not certify clearance. A zone limits the check to that region's faces. Contact in pose probes is not read. See [your own limits](#your-own-limits) for the limit codes and `scope.limits`. Unsampled vertices and nested or overlapping shells can hide penetration. A GLB with invalid weights has no `scope` and lists contact, penetration and every limit code as unknown, because its report does not name what was asked. Set `expectedPartId` to reject a report for a different part. Only static GLB files with no extension but `KHR_texture_transform` have a part ID. For other GLB files compare `revision`.

Three checks judge each material on its own. `invalidPbr` is a metallic, roughness, opacity or color factor that is not a number from 0 to 1. `ignoredAlpha` is an opacity below 1 on a material that is drawn opaque. `textureWithoutUV` is a texture whose selected UV set is missing or unusable, after any `KHR_texture_transform` override. The editor checks that the set exists and matches the vertex count. The GLB reader also checks that its values are finite. `materials` lists up to eight offending slots, fields and factors, with `null` for a factor that is not finite. Only the first eight slots are read. Shader materials keep their factors and maps in uniforms, so their slots are not read. A GLB slot is also not read when `extensions` or one of its members is not an object. With more than eight slots, or with a slot that cannot be read, a check that finds nothing is unknown and a finding is a `lowerBound`. Maps that `onBeforeCompile` injects are not read. Only direct `...Texture` fields of an extension are checked. Emissive factors, extension factors such as clearcoat and the image sizes of extension textures are not checked.

### Compare runs

`compareRun` in `src/automation/quality-protocol.js` compares one entry of `components` with a history that you keep. It stores nothing.

```js
import {compareRun, componentFindings} from './src/automation/quality-protocol.js'

const [component] = componentFindings([{report}]).components
const result = compareRun(component, {history, sameComponent})
```

Leave out `history` on the first run. `status` is `first`, `compared`, `notComparable` (with a `reason`) or `malformedHistory`. Keep the returned `history` for `first` and `compared`. For `notComparable`, keep your old one. After `malformedHistory`, leave out `history` to start again. The current component stays valid. A history survives JSON and has the shape of `historySchema`.

A `compared` result has `changes`:

- `added`: found now, clear before.
- `returned`: found now, clear in the latest run and found in an earlier kept one.
- `cleared`: found before, clear now.
- `firstMeasured`: found now and never measured before, so it may not be new.

An unchanged finding is not listed. An unknown check keeps its last state, so it is not cleared and is not added when it reappears.

`cleared` is not proof of a repair. For example, a new UV seam can hide `nonManifold`. The last entry of `history.runs` lists every check last known `open` or `clear`. A code in `open` but not in the component's `codes` was found earlier and not measured this time.

The source, component ID, neighbor, zone and limits must match. Changed, added or removed limits are `notComparable`, so raising a limit does not read as a repair; an empty `limits` object differs from none. Two reports of the same GLB `revision` compare by themselves. For another file, or any editor report, set `sameComponent: true` to state that the component and neighbor correspond. A GLB with invalid weights has no `scope`: it fits any neighbor, zone and limits, and keeps earlier limit states. A re-export that renumbers nodes needs a new history. The `animation` clip and time must match too, except for that invalid-weights report, so keep a separate history for each sampled moment.

A history keeps eight runs. A finding last seen more than eight runs ago reads as `added`.

## Compare two parts

`compareParts` in `src/conform/quality-profile.js` compares two parts from `measurePart`, candidate minus reference, without reading files. Bounds changes and `displacement` are in metres, Y up; `scaleRatio` is unitless and compares world bounding-box sizes, so turning a part changes it and mirroring does not. An extent within 1e-6 of the largest absolute bounds coordinate of the two parts counts as flat: the ratio is 1 where both are flat, 0 where only the candidate is and `'unknown'` where only the reference is. Move thin parts that are far from the origin near it before comparing. `material` names the changed factors (`baseColor`, `metallic`, `roughness`, `emissive`, `alphaMode`, `alphaCutoff`, `doubleSided`, `normalScale`, `occlusionStrength`) and the texture channels whose UV set or `KHR_texture_transform` changed, was added or was removed. Omitted settings equal the glTF defaults, a primitive that names no material uses the glTF default material, and `alphaCutoff` counts only when a side uses `MASK`. Image content, texture index and samplers are not compared, so an empty result does not prove an identical look. Factors are compared at 32-bit precision, and a base color alpha change is listed even where `OPAQUE` ignores it. Material is unknown for a material index that points to no material, with `COLOR_n` attributes, for any primitive, material, `pbrMetallicRoughness` or other texture-slot extension, and for a missing or unreadable image or UV set. An area listed in `unknown` was not measured. Displacement and `attributes` need parts without skin or morph targets, with equal vertex counts and indices. Vertex order is assumed, not checked. Indexed bounds, region counts, displacement and matched attributes use only distinct vertex IDs referenced by the selected triangles. The reported storage vertex count stays unchanged, and face/landmark indices keep their original numbering. Shared accessor values outside the selected primitive are not movement samples. Invalid face correspondence is unknown. A mesh over 400,000 triangles is entirely unknown, bounds included. The inspector refuses a file with any primitive in the active scene that lacks `POSITION`, so it throws whichever part you ask for.

To compare two local GLB files, run `scripts/compare-glb.mjs` from the repository root. Its only argument selects one `node:N/primitive:M` component per file. The two IDs may differ. Send the candidate file first and the approved reference second on stdin.

```sh
cat changed.glb approved.glb | node scripts/compare-glb.mjs '{"candidate":"node:0/primitive:0","reference":"node:0/primitive:0"}'
```

On PowerShell 7.4 or newer, use a binary pipeline with the files in the same order.

```powershell
Get-Content -LiteralPath .\changed.glb, .\approved.glb -AsByteStream -Raw | node scripts/compare-glb.mjs '{"candidate":"node:0/primitive:0","reference":"node:0/primitive:0"}'
```

The command prints the comparison as one line of JSON and exits with code 0. A well-formed ID that its file does not list also exits with code 0: `attributes`, `bounds`, `counts`, `displacement`, `distanceToCandidate`, `distanceToReference`, `material` and `outline` are all listed in `unknown` with a reason that names the side. A missing or invalid query, input that is not exactly two complete files, a file over 128 MiB, more than 256 MiB of input, an unreadable stdin or an invalid or unsupported file exits with code 1, writes a fixed message to stderr and prints no result. Each file needs embedded binary data. External buffer and image URIs are refused, not opened.

The result also has:

- `attributes`: per glTF name (`NORMAL`, `TANGENT`, `TEXCOORD_0` to `TEXCOORD_7`), the `maximum` and `rms` distance between matched values and the number of `vertices`, or its own `unknown` reason. UVs are raw unitless coordinates; `KHR_texture_transform` is listed under `material`. Normals and tangents are compared as world-space unit directions, so turning a part changes them; the distance is not an angle. It runs from 0 to 2 for directions. The tangent `w` sign counts too: a flip alone gives 2, and tangents can reach about 2.83. No tolerance applies: float32 round-off and re-encoding as normalized integers can give tiny nonzero values. An attribute that neither part has is left out, and one that a single part lacks is unknown, as are values that are unreadable, not finite, of zero length or not one per vertex, and, under the one key `TEXCOORD_8+`, any UV set above 7.
- `outline`: `front` (along Z), `side` (along X) and `top` (along Y) overlap from 0 to 1, as intersection over union of 32 by 32 cell masks. Each part is centred and scaled by its largest extent first, so a move or a uniform resize keeps a high value: read `boundsDelta` and `scaleRatio` beside it. A view that covers no cell centre in either part, such as the side of a flat part, is `'unknown'`. Details thinner than a cell can be missed.
- `counts`: `reference` and `candidate` numbers of `vertices`, `triangles`, `joints`, `morphs` and `uvSets`, and 0 or 1 for `normals`, `tangents` and `materials`. These are measured for skinned and morphed parts too.
- `distanceToReference` and `distanceToCandidate`: the distance in metres from at most 512 vertices of one part, evenly spaced among those its faces use, to the nearest surface of the other. Each has `maximum`, `rms`, the number of `samples`, and the `vertex` index of the maximum on the sampled part. Vertex and face order do not matter. Only vertices are sampled, so zero does not prove that the surfaces are equal: added or removed faces between them can go unseen.

Outlines and distances are unknown for skin or morph targets and for more than 200,000 triangles or 250,000 vertices.

A measured side is plain data, so you can save it as JSON and pass it back later without the approved file. A kept side has no surface: `attributes` and `displacement` are unknown, and as the reference so is `distanceToReference`. `compareParts` throws for data that is not a side, but it cannot tell whether saved values were edited. The command takes GLB files only, so keep a side from a script. Run this from the repository root:

```sh
node --input-type=module -e "import {readFileSync, writeFileSync} from 'node:fs'
import {inspectGLB} from './scripts/inspect-glb.mjs'
import {compareParts, measurePart} from './src/conform/quality-profile.js'
const id = 'node:0/primitive:0', part = bytes => measurePart({bytes, id, inspect: inspectGLB})
writeFileSync('approved.json', JSON.stringify(part(readFileSync('approved.glb'))))
const approved = JSON.parse(readFileSync('approved.json', 'utf8'))
console.log(JSON.stringify(compareParts(approved, part(readFileSync('changed.glb')))))"
```

Image content is not compared yet.

## Local shape and depth

`inspectShape` and `samplePenetration` in `src/conform/spatial-quality.js` measure up to 128 chosen faces of a surface `{world, index}`: a Float32Array or Float64Array of XYZ positions in metres, and triangle indices or null. Face IDs are original triangle numbers. `inspectShape` takes up to 128 evenly spaced faces when they are omitted; `samplePenetration` requires them. Non-finite coordinates, bad indices and bad selections return only `unavailable`. Limits are 250,000 vertices and 200,000 faces per surface. The `minThickness` limit calls `inspectShape`; nothing calls `samplePenetration` yet. Run this from the repository root.

```sh
node --input-type=module -e "import {inspectShape, samplePenetration} from './src/conform/spatial-quality.js'
const body = {world: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), index: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]}
const patch = {world: new Float32Array([0.1, 0.2, 0.2, 0.2, 0.2, 0.2, 0.1, 0.3, 0.2])}
console.log(JSON.stringify([inspectShape(body, [3]), samplePenetration(patch, body, [0])]))"
```

- `topology` counts edges by shared vertex index. Coincident vertices are not welded, so split seams make a solid look open. `crease` is the largest angle in degrees between a face normal and a neighbor's, over the `measuredEdges` edges shared with exactly one other sound face. No `crease` means unknown.
- `wall.minSpan` is the shortest sampled chord through the solid, in metres, along a selected face's normal from a point off its centre. It needs a closed surface and a chord for every selected face.
- `contact` is triangle contact of the chosen faces only; null means its search budget ran out. An undecided inside test (work limit or ambiguous geometry) returns `unavailable`, never a partial minimum.
- `inside` counts sampled vertices (at most 256) within a closed target. `inside: 0` only says no sampled vertex tested inside: overlapping target shells can hide or invent depth. `deepest.depth` is the unsigned distance in metres from a sample to the target.

`selectFaces(surface, filter)` finds faces to pass to the two probes above. Filters combine, and collapsed faces never match. `vertex` keeps the island joined to that vertex by shared vertex indices, so split seams separate islands. `material` keeps a slot of `surface.groups` (three.js geometry groups, counted in corners, 1 to 256 of them; more is unavailable). `near: {point, radius}` is a distance in metres from a world point. `creaseDegrees` keeps faces whose largest neighbor angle is at least that, and drops faces with no measurable crease. It returns `matches`, up to 12 `examples` with face and vertex IDs, and `faces`: up to 128 evenly spaced matches.

`estimateInsideArea(surface, target)` estimates how many square metres of the source lie inside a closed target, with `totalSquareMetres`, `samples` and up to eight inside `faces`. It places 1024 repeatable probes by area. It is an estimate, not a volume or proof of clearance: small overlaps can be missed, flush surfaces count as outside, and overlapping target shells can hide or invent area. Error and the effect of reordering faces are typically within 3% of the total source area (not of the inside area); rare repeating face orders reach about 7%. An open target or an undecided inside test is `unavailable`, never a partial area.

## Live component audit

With control enabled, `humanoit_audit_character` runs the same audit and `componentFindings` on one to four components of the open editor. Take the IDs from `humanoit_inspect_geometry`. `against` and `zone` are optional.

```json
{"components":[{"id":"figure/2/0","against":"body"},{"id":"body"}]}
```

The result lists `components` in request order, then `findings` and `omitted`. A component that could be audited has its `unknown` checks, world `bounds` in metres and a `layout`. Pass that `layout` back to learn whether the mesh at the ID still has the same one.

```json
{"components":[{"id":"figure/2/0","against":"body","expectedLayout":"LAYOUT_FROM_THE_LAST_RESULT"}]}
```

Each finding also has `positions`, one entry for each number in `faces` and in the same order: `{"face": 0, "vertices": [0, 1, 2], "world": [[x, y, z], [x, y, z], [x, y, z]]}`. `vertices` are the corner vertex numbers of that mesh and `world` their positions in metres, read in the same call as the finding. Both are `null` for a face that could not be read. A finding without faces has an empty list. The neighbor's face numbers in contact `pairs` have no position. Only this live audit and playback observation give positions, not the GLB reports.

An audit is unavailable when the named component or its `against` neighbor is a facial fiber layer posed on the GPU, even while idle. The CPU cache may contain zero positions or a previous pose. This also applies to position-dependent `humanoit_inspect_geometry` audits; a raw geometry read still describes the CPU buffer, not the rendered pose. An unavailable result is not a clean result. No audit refreshes that cache.

A different layout makes only that component unavailable. The call reads one moment and changes nothing. The layout covers the vertex count and index order only, so two meshes with the same layout look alike. An unknown check is not clear. Open seams, contact and sampling have the limits described above.

## Playback observation

While a clip plays, `humanoit_observe_playback` runs the live component audit at later moments of it. These are not consecutive rendered frames. It requires control. It never starts, stops or seeks the clip.

The `frames` argument asks for one to six samples, three by default. The result has the `clip` ID and, for each sample in `frames`, the clip `time`, the `components` read at that moment, `findings` with their `positions` at that moment and `omitted`. A looping clip can return to an earlier time.

Each component also has `maxEdgeLengthChange` in metres. `null` means not measured: only a body with rest positions has it. A component is unavailable when the mesh of it, or of its `against` neighbor, has a shader material or is a facial fiber layer posed on the GPU (brows, lashes, facial hair), because the positions read on the CPU do not follow the clip. `body` is always read from its CPU surface. A component is also unavailable when the mesh of it, or of its `against` neighbor, is hidden, itself or through a parent. A baked take hides the garment layers it replaces and draws moving copies, so list the inventory again during playback and use the IDs with `visible: true`. `body` is exempt. `humanoit_audit_character` still measures hidden meshes, during playback too. Some shaders only adjust the view, such as widening fine brow hairs on screen or shifting the tear line toward the camera, and are not counted as motion. A recorded take can still show the previous pose while it decodes the next one. An unknown or unavailable check is not clear.

The observation ends early, with a `reason` and the samples already read, when playback stops, shows no other time for two seconds, changes clip, or a component's layout changes or the component, or its neighbor, is gone or becomes hidden. Without a playing clip it is refused. Revoking control stops it.

Pass `limits` keyed by component ID, such as `{"figure/2/0": {...}}`, with [your own limits](#your-own-limits). Each sample judges them at its own moment, and a component with an `attachment` limit also reports `attachmentDistance` in metres, `null` when it could not be measured. An unavailable component has no `attachmentDistance`. A key that names no requested component is refused. `humanoit_audit_character` does the same for its one moment.

## Temporary face highlight

`humanoit_highlight_faces` outlines triangles of one component above the editor view. It requires control. Give `id`, `expectedLayout` and `faces` together: the ID and its `layout` from `humanoit_audit_character`, and one to eight different face numbers. Face numbers are local to that mesh. Call it with `{}` to clear.

The result `shown` counts the triangles that project into the view at the first draw. At full-body zoom one face is only a small dot, so zoom in to see its shape. A partly visible triangle counts. A triangle that crosses the near or far plane does not. It cannot tell whether another surface covers a triangle. Brows, lashes and facial hair are posed on the GPU, so their outline can be off. Two meshes with the same layout look alike to this check, so audit again after replacing one.

The outline follows the camera. It disappears after 15 seconds, on `{}`, when a new highlight replaces it, when a clip plays, when the mesh is hidden or replaced, when a highlighted corner, its index or the mesh transform changes, or when control is revoked or the assistant is turned off. A refused request leaves the earlier outline as it was. The scene, view, Undo and saved project are not changed.
