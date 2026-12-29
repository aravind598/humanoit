# Preview mapped motion locally

Append `?rig-preview=1` (or `&rig-preview=1`) to the editor URL. Open **Animation → Library → Preview mapped GLBs**. Without the flag the button stays hidden and the preview code stays unloaded.

1. Select a source GLB containing a saved clip, a neutral receiver GLB without animation and a joint map JSON file. Enter the zero-based clip index.
2. Choose **Load preview**. The preview checks authored keys and 241 evenly spaced times. An unsupported pose at another time stops playback with an error.
3. Compare the source on the left and the receiver on the right at the same scale. The camera frames the first pose. Long travel can leave the view. Use **Play**, **Pause** or the time slider. **Reset** returns to the start. **Close** or Escape releases the preview. Selecting another file clears it.

Only self-contained GLBs up to 16 MiB each with one skin, unit scale, indexed triangles, simple materials, up to 128 nodes and no external data, images or extensions are supported. Use right-handed Y-up metres, XYZW rotations and seconds. The source can have up to eight clips. Use LINEAR or STEP root translation and mapped joint rotations with at most 600 distinct key times per clip. The flat-foot solver expects the ground at Y=0. Wrist motion is axial roll within a single signed half turn. There is no finger, face or garment transfer.

The [JSON map](../src/rig-preview/map.ts) is limited to 64 KiB. Use `axis` = `Y-up`, `root` = `translation`, positive `scale` (receiver leg length divided by source leg length), left and right knee direction triples in `poles` and all 13 `pairs` from the [example](../tests/rig-preview/poses.ts). Each pair gives the source and receiver GLB node indices, independent of display names and joint palette order. Include `helper` only for a receiver forearm twist joint, with its receiver node index and `split` from 0 to 1.

To try the original synthetic example, run this from the checkout using Node 24, then select the three files in the printed temporary folder with clip index 0.

```sh
node --input-type=module -e "import {rigFixture} from './tests/rig-preview/fixture.ts'; import {mkdtempSync,writeFileSync} from 'node:fs'; import {tmpdir} from 'node:os'; import {join} from 'node:path'; const dir=mkdtempSync(join(tmpdir(),'rig-demo-')); const {source,receiver,map}=rigFixture(); writeFileSync(join(dir,'source.glb'),source); writeFileSync(join(dir,'receiver.glb'),receiver); writeFileSync(join(dir,'map.json'),JSON.stringify(map)); console.log(dir)"
```

The files remain local. The preview works on disposable copies. It offers no native morph controls or export for the receiver.
