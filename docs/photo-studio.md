# Photo Studio for local Petite sessions

This experimental source-only viewer renders the current editable character without a manual model download. The regular editor, Companion and public web builds do not enable it.

## Start

Use the repository's normal development setup and authorized local Petite assets. From the repository root, run the following commands once for dependencies and tests.

```sh
npm ci --ignore-scripts --prefix photo-studio
node --test photo-studio/*.test.mjs
```

Start with `node photo-studio/start.mjs`. Open http://127.0.0.1:5952/editor in a WebGPU-capable browser. Keep the server on loopback and use only trusted projects. Stop the server to return to the usual workflow. The main editor keeps its own Three.js version.

1. Open **Export → Photo Studio**. The editor uses its standard posed GLB operation including publisher and hair permissions. Cancel to stop before transfer. Restricted characters require the same permissions as a manual GLB. No terms are accepted automatically.
2. Drag to orbit. Release to progressively trace 48 samples at 512 or 1024 pixels. Choose **Portrait** or **Full figure** to reset the view, then **Save preview** for a PNG. The viewer does not save or modify the project. Photo Studio opens in the editor tab. Close it with the header button or **Escape** and reopen to refresh the snapshot. If a still is open, Escape dismisses the still first.
3. The embedded GLB stays in browser memory for preview. There is no external render service. If WebGPU fails, return to the editor and choose **Viewport image**. A still needs an initialized preview.

## Portrait look

Tick **Portrait look** in the normal view for a real-time studio portrait. It is unticked each time the viewer opens. It lights the pose with the editor's Portrait study lamps (key, fill, edge, back and sky/ground ambient, half a stop darker), uses a 20 degree lens from further back for the same framing, and smooths edges with 4x sampling. The key and the two rear lamps cast soft shadows from every opaque surface, so rear light no longer shines through the head; each has a 1024 texel map fitted to what is framed (at least 0.2 m half-width) and a 4 mm penumbra radius at every framing, and the maps are redrawn only when the framing or target changes; blended cards such as lashes receive shadows but cast none, except fitted hair. Ambient occlusion darkens only the sky/ground light, around nostrils, lips, eyelids and contacts; it is computed at half resolution to save frame time. The eyeballs of the editor's export (material **Cornea and iris**, with **Character surface** skin around them) show the iris under the cornea, shade from the lids and a catchlight for each lamp, using the editor's default iris size. Skin (the standard material **Character surface**, and no other) lets red light wrap furthest past the shadow edge, adds a second, tighter highlight and fine pore relief, and rolls off its brightest parts instead of clipping. Where the two eyeballs and the colour map place them with confidence, the lips are glossier up to the map's own lip border, the dark line along each upper lid is lifted towards the skin colour, the upward-facing edge of each lower lid has no highlight, and light from behind comes through the ears as red; an area that is not found is drawn like the rest of the skin. Lashes (material **Lashes**) are drawn darker with little highlight. All other materials are unchanged. The picture is drawn once per change at screen density, between the chosen size and 1536 px. **Save preview** writes a PNG at the chosen size.

Short fitted hair (the editor's **Fitted cards** whose longest side, in their own frame, is under 3.85 times the distance between the eyeballs, so head pose and size do not matter) covers the scalp with fuller cards, has its own highlight along the strands with light passing through from behind, and casts a soft shadow. Longer cuts stack many more layers of the same cards, so their solid parts are drawn opaque with only the front one lit, the soft rest is blended where nothing solid covers it. So that the hair does not flicker as the view turns, every card is lit as if it faced out from the head, with diffuse light only, and takes no shadow; the hair still casts one from its solid parts, and where the cards carry tangents darker hair has the strand highlight too. Any other fitted hair is drawn without its anisotropic highlight, which these lamps would turn into white and grey patches. Turning on **Advanced RT** or live reflections unticks the box first, and the OptiX still is disabled while it is ticked. Untick to get the classic lamps, 31 degree camera, output size and progressive still back. Blended brow and lash ribbons (materials **Eyebrows** and **Lashes** of the editor's export) thinner than about a pixel are widened to it and made as much fainter, so they do not speckle.

## Advanced RT

In **Export → Photo Studio**, Classic opens first. Select **Advanced RT** for soft portrait lighting and path-traced orbit. Choose **Neon** for colored side lighting. Adjust the rotation or key size, then release to refine. **Reset lights** restores Soft portrait, 0° and 100%. Turn Advanced RT off for Classic, live reflections or an available local still. These preview settings last only for this viewer session. No additional installation is needed.

**Motion target** trades pixel count and path work for responsiveness while dragging. The 30 and 60 FPS options are best effort. The controller uses the 95th percentile of 20 completed frames after four warm-up frames. It leaves headroom for presentation and waits for sustained fast frames before increasing work. Maximum quality fixes the moving preview at its cap, up to 640 px on desktop or 256 px for small screens and coarse pointers, bounded by the selected output. Release to resume the regular 48 samples at full output size. A warning appears above the controls when a 30 or 60 FPS target is still missed for two measurement windows at 80 px, or, in any mode, when five frames in a row each take over 200 ms. It suggests Classic, and 30 FPS when another target is selected. The missed-target warning clears after a window that meets the target, and the slow-frame warning once a window is back to 200 ms or less. Both clear when the preview restarts; in Maximum quality that is the only way. Nothing is switched for you.

**Reduce grain** filters the finished preview and PNG. In motion it also compares world positions, material contrast and previous camera projection. Transparent, cutout and multi-material meshes disable motion filtering for that snapshot. Rapid motion can still show noise and thin-edge artifacts. WebGPU computes paths on the existing snapshot BVH. Browser adapter choice and hardware ray-tracing acceleration are not guaranteed. If an Advanced RT error restores Classic, reopen to retry. Device loss can stop the entire preview.

For regression testing, use the clothed fixture below. Compare identical portrait framing before and after switching lights. Reset after changing Neon, key size and rotation. Drag under both targets, release, change output size, then turn Advanced RT off and on. Check the controls and shadows return, Save waits for refinement and no previous camera history remains. Repeat with live reflections installed and at a narrow viewport. Close mid-frame, verify editor focus and reopen in Classic.

To check device loss in desktop Microsoft Edge, run `node photo-studio/motion-budget.test.mjs --device-loss`. It destroys the GPU device of the synthetic preview, then expects the disconnect message and hidden controls. Physical phones are still unchecked.

## Repeat previews during development

Keep the editor tab open. After you review and accept an applicable notice, close **Photo Studio** with **Escape**, make your edits and reopen **Export → Photo Studio** in that tab. Each preview gets a new snapshot. The editor can reuse the same version of the accepted notice. Character and hair notices are separate.

For unattended runs use the synthetic benchmark in [Check Advanced RT frame pacing](#check-advanced-rt-frame-pacing). In the editor, a character covered by the package terms needs your own decision once per tab session and address, and portrait hair under research terms asks separately. A fitted character with no covered source opens without a character notice.

Keep the same protocol, host and port. If you restart the development server, save your work first and reload the same tab at the original address. Starting a fresh browser context for each run loses the session. The editor uses session storage when available and otherwise remembers the decision only in the loaded page.

For a regression check, use a disposable browser context and a synthetic notice with a test-only key. Cancel first and verify the next attempt still prompts. Accept only the synthetic notice and repeat in the same tab. Expect no second prompt. Change the publisher or version key, or start a clean session, and expect a new prompt. Never automate acceptance of publisher terms or copy consent records between sessions.

## Optional local still

Before starting, set the process environment variable `HUMANOIT_PHOTO_BLENDER` to the absolute path of a trusted installed Blender 4.5 executable. Optionally set `HUMANOIT_PHOTO_GPU` to the exact NVIDIA device name. Otherwise the first OptiX device is selected. No installer runs.

**Render OptiX still** sends the posed GLB and camera to the local server. Blender runs offline with factory settings, auto-execution disabled, four threads, four bounces and 64 samples. Its log must confirm OptiX. On failure or cancellation the preview remains available. Only one job can run at a time. The worker uses a fresh temporary directory for the GLB, view and PNG and removes it after the job. A process or machine crash can leave temporary files. No caller-specified paths are accepted. The request limit is 192 MB, with embedded PNG or JPEG images, a single binary buffer and no animation. These checks are not a sandbox for hostile models.

## Portability and limits

The experimental WebGPU path tracer uses GPU compute. The browser chooses the adapter. No RT-core use is established for this path. Local Cycles uses a separate OptiX device. Do not infer adapter choice from the installed graphics card.

The shared contract is posed glTF in metres, Y up, sRGB base color, linear roughness (green) and metalness (blue), and tangent-space normal maps. Both views use a square 31-degree camera, black environment and the three directional lights in `contract.js`. Blender converts (x,y,z) to (x,-z,y), uses Standard color management and reads the glTF materials through its importer. The browser and Cycles differ in BRDF, exposure response, transparency and sampling. At 48 samples fine hair and shadows can show aliasing and grain. Eye names or material labels guide portrait framing, with an upper-body estimate as fallback. Unlabelled scenery, unusual poses and nonhuman proportions can defeat that estimate.

Custom GLSL, physical skin diffusion, eye layers, groom curves, cloth dynamics and Anime grading do not transfer faithfully. Keep the editor for styled looks. For a future cross-engine material contract, carry explicit IOR, skin RGB scattering distances in millimetres, separate cornea and iris, and strand tangent and opacity. In Cycles use Principled Random Walk with millimetres converted to metres. In UE5 import at 100 cm per metre, disable sRGB for scalar maps, convert the tangent normal green channel once for DirectX, and configure Subsurface Profile, Eye and Hair materials with matching light directions and manual exposure. Those translations and UE5 parity are unverified.

## Regression checks

Use an original clothed test scene with visible eyes, a floor and a tall backdrop. Verify that a face is visible, orbit invalidates Save, refinement resumes on release, and a local still frames the same subject. Close during startup, cancel a still and reopen. Separately edit an unsaved project and cancel at its native publisher prompt. Compare the before and after project snapshots and check that no viewer request or file download occurred. Do not use restricted assets as fixtures.

## Optional live reflections

A local experimental mode for orbiting a posed snapshot at 512 px. The normal editor and default Photo Studio installation keep their current render paths. After the standard setup above, use these commands in PowerShell from the repository root.

```powershell
npm ci --ignore-scripts --prefix photo-studio/live
$env:HUMANOIT_PHOTO_LIVE='1'
node photo-studio/start.mjs
```

Open **Export → Photo Studio** and complete only the existing publisher steps you are authorized to complete. At 1024 px, eligible scenes show a disabled checkbox with a reminder to switch to 512 px. At 512 px select **Live reflections · preview only** and drag to orbit. Clear the checkbox for the progressive still, PNG save, 1024 px or local OptiX. To return to the standard launch, stop the process and clear the variable with `Remove-Item Env:HUMANOIT_PHOTO_LIVE` in that shell.

The companion modules are bundled locally with the viewer only for opted-in sessions. Checking the box constructs a second scene acceleration structure. Screen-space rays use a BVH fallback for off-screen and occluded surfaces, with half-resolution tracing, temporal denoising and no baked probe. Live mode uses the existing directional lights. The experimental area-light presets are excluded because the BVH backend only gathers directional and hemisphere lighting for reflected hits. The browser selects a WebGPU compute device. Hardware RT-core use is unverified. A black environment has little to reflect unless other surfaces are present. Expect differences in contact shadows, hair and thin edges versus the progressive still.

The control is hidden without the optional installation and for scenes over 256 meshes or 500,000 triangles. These are conservative trial limits, not a memory guarantee. Missing BVH support or a caught effect error returns to the ordinary preview and hides the option until you reopen the viewer. Device loss or an uncaptured WebGPU error can stop the entire preview. Return to the editor and use Viewport image or reopen Photo Studio. Camera cuts clear both histories. The effect stops after twelve settling frames and is disposed on exit. The snapshot is immutable. Reopen after material, pose or geometry edits to rebuild from the new snapshot under the normal permissions.

Run `node --test photo-studio/*.test.mjs` after standard installation. For visual QA, use an original curved metal fixture and move an off-screen colored panel. Check the reflection against screen space alone and the progressive still. Reopen with a different panel material, then without the panel. Check orbit, portrait reset, leaving live mode, closing while loading, and ordinary startup without the optional installation.

## Check Advanced RT frame pacing

From the repository root with Node 24, install the locked root and Photo Studio dependencies once with `npm ci --ignore-scripts` and `npm ci --ignore-scripts --prefix photo-studio`.

Run `node --test photo-studio/motion-budget.test.mjs` for deterministic load, recovery, mode limits and pacing checks. This needs no GPU. A deliberately starved second must fail scoring even when the overall average clears 30 FPS.

For a local hardware check with Microsoft Edge installed, run the following on a clean checkout. Record the revision and both browser result lines.

```sh
git rev-parse HEAD
node photo-studio/motion-budget.test.mjs --orbit
```

The optional run serves an in-memory synthetic subject to the real viewer in headless Edge. It intercepts all page requests, opens no project, and never handles publisher terms. It runs twice, each time in a newly launched browser on a different port (5952, then 5953), so it needs no stored consent or earlier session. Nothing listens on those ports. It checks Classic, Advanced RT defaults, compact Maximum and 60 FPS transitions, then restores desktop adaptive 30 for a seven-second warm-up and 15 seconds of orbit. Release must finish refinement and return to Classic. Keep the machine idle and compare like adapters, browsers and viewports.

Each launch prints its own result line. It includes browser version, adapter vendor as reported by the viewer, viewport, grain reduction, completed frames per resolution and work level, navigation to first Classic still and release to settled RT in milliseconds. These are wall measurements. Each Tracing status follows WebGPU queue completion. The score requires at least 30 FPS overall and in every full second, with the nearest-rank 95th percentile gap at most 1000/30 ms. Gaps include the two window boundaries. Misses count gaps over budget. Each completed frame carries its own resolution. The missesAtFloor count includes only late gaps ending at 80 px. A trailing gap has no completed frame to attribute. A failed target or incomplete preview fails the command.

This fixture checks frame pacing and transitions. It cannot establish character fidelity, physical phone thermals, exact GPU model or hardware ray acceleration. Keep real-device checks opt-in.

Add `--large` to the `--orbit` command to select 1024 px output, so adaptive motion can climb to 640 px. A pass does not show that 640 px was held: check the share of 640 px frames in `levels`. In the result, `output` gives the size of the settled still that `settleMs` times. Without the flag, results stay comparable with earlier 512 px runs.

`msByLevel` gives the milliseconds spent at each resolution and `p95ByLevel` the nearest-rank 95th percentile gap there. Each gap counts toward the frame that ends it. Motion reaches 640 px only with `--large`. Without it the cap is 512 px, or 256 px in a compact viewport. Add `--max` to time Maximum quality in a separate run. Its pacing is reported against 30 FPS but does not fail the command. The run fails unless the control shows Maximum and every timed frame used 8× work. The result line names the target the control shows.
