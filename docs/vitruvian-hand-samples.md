# Compact hand pose samples

[HandSamples](../src/extremities/hand-samples.ts) reads an optional preview table in memory.
The editor has no dependency on this reader. It does not select gestures, move joints,
check contact, load a donor or enable a character base.

## Try it with two synthetic vertices

From the repository root, run `node --test tests/platform/hand-samples.test.mjs` on Node 24.
To run either example separately, pipe the code block to `node --expose-gc --input-type=module`.

```js
import HandSamples from './src/extremities/hand-samples.ts'
import assert from 'node:assert/strict'

const bytes = new Uint8Array(48)
bytes[30] = 1 // Slot 1, left X
bytes[33] = 2 // Slot 1, right X
const reader = new HandSamples(bytes, Uint8Array.of(1, 0), 2)
const saved = reader.sample(1, 0).slice()
assert.deepEqual(saved, Float32Array.of(0.000002, 0, 0, 0, 0, 0))
assert.deepEqual(reader.sample(0, 1), Float32Array.of(0, 0, 0, 0.000004, 0, 0))
```

## Input and ownership

Supply ordinary, unshared `Uint8Array` views from the current realm. Subviews can begin at any
byte offset. Verify package identity, vertex order, side assignment, coordinate frame and slot
order before construction. Limit decompression to the expected size **before** invoking the
reader. Every residual bit pattern is valid. Layout checks alone cannot detect a different
source, reordered vertices or corrupted residuals.

- Supply one side tag per vertex, `1` for the character's left and `0` for right. Include both.
- Let `V` be the vertex count (2–16,384), `W = 3V` and `S` the integer slot count (1–256).
  The inflated view must be exactly `4W + 2WS` bytes, with no prefix or trailing bytes.
- The constructor copies the centres and tags and restores the offsets. Release the source
  views after construction. Dropping the reader and any borrowed result releases its storage
  for garbage collection. There are no workers, caches, resources to close or pending tasks.
- `sample(left, right)` accepts two integer indices in `[0, S)`. It writes a single borrowed
  `Float32Array` of XYZ triples in vertex order, in metres. Use it synchronously. Copy it before
  retaining, transferring or awaiting. A later successful call overwrites all coordinates.
- Invalid view types or shared storage throw `TypeError`. Bad sizes, centres, tags or indices
  throw `RangeError`. Both indices are checked before writing. A rejected sample preserves the
  previous result. A caller that cannot validate a table should keep native hands available.

## Layout

| Byte offset | Bytes | Meaning |
| --- | --- | --- |
| 0 | `4W` | Little-endian float32 centre for each coordinate, finite with absolute value at most 2.9 m |
| `4W` | `WS` | Low bytes of the second differences, slot first, then XYZ in vertex order |
| `4W + WS` | `WS` | Corresponding high bytes in the same order |

For each coordinate independently, treat slots before zero as zero. At coordinate `j` in
slot `t`, read both planes at `tW + j`. Restore the signed 16-bit offset with wraparound.

```text
d[t] = low + 256 * high
q[t] = int16(d[t] + 2 * q[t-1] - q[t-2])
metres[t] = float32(centre[j] + 0.000002 * q[t])
```

A writer must reject out-of-range offsets before differencing. Only the differences may wrap.
The local study used 249 slots. Slots 0–100 store integer Grip, 101–201 store integer Pinch,
202–247 store full Pinch with 0–45° more index PIP bend, and 248 stores Fist. The study
selected 101 for neutral and 202 for ordinary full Pinch. Resolving the live controls,
including the distinction between Grip 100 and Fist, belongs to the caller.

## Check the storage cost

Opening costs `O(WS)`. Each read costs `O(W)` with no new pose allocation. The reader keeps
`4W + 2WS` bytes for the table, `4W` for output and `V` for tags. The caller's inflated input
also exists during construction. A dense float32 table alone needs `4WS` bytes.

For the synthetic size below, expect 12,443,648 bytes for the reader versus 24,477,696 bytes
for a dense table alone. Run this in a fresh Node process. Array buffer accounting excludes
object overhead and can vary if unrelated buffers are collected.

```js
import HandSamples from './src/extremities/hand-samples.ts'

const vertices = 8192
const slots = 249
const width = 3 * vertices
const tags = new Uint8Array(vertices)
tags.fill(1, 0, vertices / 2)
const bytes = new Uint8Array(width * (4 + 2 * slots))
global.gc()
const before = process.memoryUsage().arrayBuffers
const table = new HandSamples(bytes, tags, slots)
global.gc()
const retained = process.memoryUsage().arrayBuffers - before
console.log({retained, expected: bytes.length + tags.length + table.sample(0, 0).byteLength})
```
