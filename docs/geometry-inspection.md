# Numerical inspection

Start with `humanoit_inspect` in a paired editor. With control enabled and the editor idle, call `humanoit_inspect_geometry` with `{}`. Follow `next` as the next `offset` until null. No capture or project file grant is needed. The tool reads the figure tree, including hidden nodes, without rendering, posing, opening files or changing the camera.

For an explicitly selected local GLB, pipe its bytes into the repository CLI with Node 22.12 or newer. Use only a user-selected file or an authorized project file. The CLI reads stdin only. Keep all reports local.

```sh
node scripts/inspect-glb.mjs < selected.glb
node scripts/inspect-glb.mjs '{"id":"node:0/primitive:0","vertices":[0,1]}' < selected.glb
```

On PowerShell 7.4 or newer, use a binary pipeline.

```powershell
Get-Content -LiteralPath .\selected.glb -AsByteStream -Raw | node scripts/inspect-glb.mjs
```

## Measure and compare

Select a mesh ID from the inventory. Both entry points accept the same query.

```json
{"id":"body","vertices":[0,1],"point":[0,1,0],"region":[[-0.1,0.9,-0.1],[0.1,1.1,0.1]]}
```

- Read world positions in metres, Y up. Matrices are column-major. Region bounds include only vertices inside the box. Up to eight vertex indices return landmarks in request order. Exactly two also return their straight-line distance. A world point returns the nearest valid triangle and unsigned distance across the selected surface. Pass `nearest.indices` as `vertices` to inspect the three corners of the closest face without knowing their IDs in advance. For a clearance sample, use a landmark on one part as the point on another.
- Compare the same query before and after an authorized change. Check IDs, parent, name, vertex order and triangle counts first. Subtract corresponding landmark coordinates or distances and multiply by 1000 for millimetres. Editor IDs are child-index paths except for `body`. Re-enumerate after hierarchy changes. GLB IDs use source node and primitive indices. For compatible static files, `partId` uses the assembly convention of a source digest prefix and depth-first mesh ordinal. Re-exporting changes the digest. Never infer editability from an ID.
- The native fitted body uses current positions before render seams and trimming, compared with the fitted rest positions. Other editor meshes use the current CPU buffers and cached transforms. Shader offsets, simulation on the GPU, draw ranges and texture uniforms may differ. GLB local bounds use base positions. World bounds apply default morph weights and skinning or node transforms, without advancing animation. The coordinateDelta field states its reference frames. A rigid parent translation can change bind-local to posed-world coordinates without stretching anything. Use maxEdgeLengthChange in detail queries for the largest absolute edge-length change in metres. It includes scale and excludes skipped or degenerate triangles. A zero value cannot rule out bending. Morph ranges are signed component extrema in metres, not slider limits.
- Topology counts use shared indices per primitive or editor mesh. Edges with one face may be seams, open clothing or hair cards. More than two faces indicate non-manifold edges. Invalid faces and triangles of area at most 1e-14 square metres are excluded from edge and distance checks. Bounds and sampled distances cannot establish collision freedom. Use visual review for likeness, shading and appearance.
- Missing, null or unavailable fields mean the data was absent, unsupported or over budget. Pages contain up to eight entries and 1.5 million vertices. Detailed topology stops at 400,000 triangles. GLB limits include 128 MiB, one embedded buffer, no image URIs, 800,000 vertices per primitive and 256 targets within a deformation budget. The default scene is used, or all roots when unspecified. Only uncompressed triangles are measured. Embedded PNG and common JPEG dimensions are read from headers. Detail lists show up to 32 GLB joints and morphs, 16 editor groups and morphs and eight editor materials. This is a geometry probe, not a full glTF validator.
## Diagnostic queries

Add `audit: true` to a component query. The editor and GLB CLI share the following fields. Results are in `rows[0].audit`. Page the inventory first to discover component IDs. Each GLB primitive has its own ID. In the editor `body` means the untrimmed native CPU surface. Choose another visible mesh ID from the same inventory for comparisons.

### Is a sleeve clear of the body?

Replace the example source ID with the sleeve ID.

```json
{"id":"figure/2/0","against":"body","budget":{"triangles":25000,"estimatedDraws":3,"rgba8Bytes":16777216}}
```

- `clearance.triangleContact` tests triangle intersections using private BVHs. Touching and coplanar overlap count. The first four face pairs are examples. A null result means the search ran out of its 150,000 candidate budget before finding contact.
- `nearest` is the closest of up to 256 evenly sampled referenced source vertices to the target surface. Its unsigned distance can exceed the true gap. `nearRegion` uses the dominant joint of the first vertex on the target face.
- For targets with two faces per indexed edge, `insideSamples` counts sample points with odd ray parity in two directions. `deepest` gives the largest such sampled distance and both world points. Open targets have no inside estimate. The same applies after 500,000 ray-triangle tests per comparison or more than 128 intersections on one ray. Flipped, overlapping, self-intersecting and nested shells can make parity unreliable. A contained patch can be inside without touching a triangle. Neither zero samples inside nor an absence of contact proves a fit.
- Budget values are optional per-component ceilings. `cost.exceeded` lists exceeded estimates. Draws assume one pass and material groups. Memory sums known standard map slots at four bytes per pixel, without mipmaps, shader uniforms or deduplication. Shared maps may count more than once. A true materialScanTruncated flag means only the first 16 editor material slots were scanned. Check `unresolvedMaps` and `unresolvedBaseColor` before interpreting a low total. An untextured material can be intentional.

### Where does a bend cause trouble?

Start with `{"id":"body","audit":true}`. Use names from `rig.regions`, then choose a joint from `rig.joints` for that zone. Substituting a garment as the target holds it fixed while the selected body moves.

```json
{"id":"body","zone":"leftHand","against":"figure/2/0","poses":[{"joint":"hand_l","axis":"z","degrees":15},{"joint":"hand_l","axis":"z","degrees":-15}]}
```

- Regions are heuristic groups of dominant skin joints. The waist and shoulders are approximate. A zone limits joint listings and restricts clearance to complete source faces in that zone. Other diagnostics still describe the whole component. A missing rig or unrecognized naming scheme can leave regions unavailable.
- Each of up to four probes independently rotates the current surface around one joint on a world axis by up to 120 degrees. Descendant weights determine the blend. `affected` counts influenced vertices. `worst.ratio` is the edge length after rotation divided by its initial length, chosen by greatest deviation from one. `collapsed` counts faces below 5% of their initial area. These are screening tests. They omit cloth simulation, animation playback, nonlinear correctives and motion of the other surface.
- `rig.invalid` counts invalid or unnormalized vertices. `weakDominance` means no single weight reaches 40%. `bilateral` means at least 10% influence from each recognized side. Check the listed examples with `vertices`. Neither heuristic alone means a rig is faulty.
- On the native Epic editor body, `anatomy` uses the existing posed survey for height, chest, waist and hip girths in metres, waist-to-hip ratio, signed left-minus-right shoulder height and world landmarks. Poses affect these readings. Generic GLBs have no assumed human landmark correspondence.

### What changed?

Save the short `audit.snapshot` in the calling agent. After a separately authorized change, repeat the same query with that object as `baseline`. No history is stored by the editor. `change` gives current minus previous bounds, matching landmark vectors and named metrics. Keep `vertices` in the query to track specific points.

The comparison rejects mismatched component IDs, zones and index layouts. `changedRegions` uses a 32-bit summary of vertex membership and world coordinates rounded to 0.1 mm. It can flag changes outside the intended region, including a whole-model move. Rounding, hash collisions and reordered or replaced vertices limit this check. Confirm correspondence before comparing re-exports.

### Inspect disconnected pieces and UVs

`connectivity` counts islands connected by shared vertex indices. It lists representatives of the six largest and the smallest island. A UV seam can split one physical piece, and a welded bridge can join two. No geometry is split or edited.

`uv0` checks the first UV channel for invalid coordinates, collapsed faces, out-of-tile faces and positive-area overlaps. Shared borders are excluded. Repeated tiles or mirrored UVs may be deliberate. The maximum singular-value ratio measures distortion, with 1 meaning isotropic mapping. Texels per metre is an area-based estimate using the base color texture. Overlap checks stop at 150,000 candidates and skip charts over 60,000 faces. Check `complete` before using the count.

Audits support up to 250,000 vertices and 200,000 triangles per surface. Unsupported inputs and unavailable measurements must be treated as unknown. Keep reports local.

## Diagnose, preview and verify

With control permission, use `humanoit_inspect_geometry` first. Page the figure to identify candidate meshes. An editor path identifies a position in this scene, not the same object after a reload. Request a fresh audit after changes. These tools do not need capture, file or generation permissions.

```json
{"components":[{"id":"body","select":{"near":{"point":[0,1.5,0],"radius":0.025}}}]}
```

Pass this to `humanoit_audit_character`. Choose one to four components and optionally an `against` neighbor per component. The tool reads world space in metres. A report includes local and world matrices, size, parent, rig regions, material factors, measured values and up to eight findings with evidence, expected outcome, confidence, action and vertex or face examples. Check `omitted`, `unknown` and `unavailable`. An empty list cannot certify a fit. A unique dominant region and its side are hints from joint names. An authored GLB role is a label to verify. Inspect only the requested neighbor. For uncertain placement, request a matching front or side close-up of the specific joint and part. Do not infer intent from asymmetry or prescribe body ratios.

- Use `select.componentVertex` for the connected index island, `material` for a material slot, `near` for point distance to a face and `creaseDegrees` for a minimum unsigned dihedral angle. Filters combine. Up to twelve face examples are returned. Geometry selection limits the face list and thickness probes. Topology, peak crease, profiles and paired comparisons still cover the component. A crease indicates a sharp turn, not continuous curvature or an automatic defect.
- Use `minThickness` for a review threshold. Closed indexed surfaces support at most 256 normal rays returning the shortest sampled chord. Internal shells, folds and missed thin spots limit this estimate. For penetration, three probes per sampled triangle estimate source area inside a closed target. One face is drawn by area in each of up to 512 fixed strata, 128 during playback. Treat the deepest observed gap as a sample. The result is neither volume nor a collision guarantee. Open hair and accessories are valid surfaces. A failed parity budget gives unknown.
- Check a mount with `"attachment":{"vertex":0,"joint":"head","maxDistance":0.02}`. This measures the vertex against the target joint origin or the component's own rig when unpaired. Supply tolerances from the approved design. `jointMargin`, `shoulderTolerance` and `waistHipRange` are optional review criteria. Inspect the native rig and matching pose before correcting anything.

### Live highlight

In a stationary editor, pass a report's `highlight` token and up to eight unique triangle IDs from that report to `humanoit_highlight_geometry`, for example `{"highlight":"<fresh token>","faces":[4,5]}`. Send `{}` to clear. This separate control action draws a temporary projected outline outside the scene. `shown` counts projected triangles intersecting the viewport at the first draw. The overlay follows the camera, can show occluded faces and never changes mesh selection or project data. It expires after 15 seconds. A token lasts at most one minute and a new audit replaces the tokens. If the mesh changes, pause and inspect again. A face number is local to this mesh. Do not transfer editor face IDs to a different GLB.

### Compare, edit elsewhere, repeat

Return a prior `profile` as the component's `reference` for before/after and export checks. Use the same pose and axes. Three 32 px masks compare outlines after centering and scaling each model. Pixel rounding can change the score slightly. A high score can hide displacement or uniform scaling, so check bounds deltas and landmarks in the original coordinate frame. Attribute counts and the first eight standard material slots flag potential losses. These checks cannot prove texture content, exact rig fidelity, visual likeness or perceptual quality. Two local GLBs additionally support sampled bidirectional vertex-to-surface distances.

Pass the previous report's `history` back on each call to see newly observed, cleared and recurring issue codes within the same query scope. Eight entries stay with the caller. Missing checks do not clear earlier issues. Confirm correspondence yourself across replacements. When geometry is fused, review the proposed mask on both sides before using the modular editor. Prefer restoring a known good part. Never regenerate an entire character because of a local finding.

```sh
node scripts/inspect-glb.mjs --audit '{"components":[{"id":"node:0/primitive:0"}],"clip":0,"times":[0,0.5]}' < model.glb
cat current.glb reference.glb | node scripts/inspect-glb.mjs --audit '{"components":[{"id":"node:0/primitive:0"}],"referenceIds":["node:0/primitive:0"]}'
```

Use binary stdin in a compatible shell. The CLI never resolves external URIs. For static supported primitives, check `partId` against the modular editor. Pin it with `expectedPartId` before reusing a face mask on the same source. Keep the original, and map the old project item to the replacement region explicitly. Missing IDs mean there is no verified handoff. A matching ID alone does not authorize import.

Use up to eight GLB sample times in seconds for embedded LINEAR or STEP channels. CUBICSPLINE is unsupported. In the editor use `playbackFrames` from 1 to 6 while a clip is running. The audit never starts motion. It observes changing timestamps, component bounds, contact, sampled depth and attachment distance. These are sparse observations. UV, weight, thickness, anatomy and reference checks belong to the stationary report. Replay the same motion after a change and compare matched times.

### Reproduce

Run `node --test tests/conform/quality.test.mjs`. The optional peer test runs when the modular editor module is installed in the same checkout. With the verified development pack and a loopback editor, run `node scripts/qa/mcp-refinement.mjs --quality` using Edge. The additional `--packaged` flag uses a local Companion build staged at `output/quality-package`. The disposable test inspects the body and an accessory, tests live outlines and runs the built-in heel raise.
