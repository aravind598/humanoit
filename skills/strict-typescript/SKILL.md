---
name: strict-typescript
description: Write or edit JS/TS that passes Humanoit's strict language gate on the first run. Covers Rust-style unions, parsing, typed failures and readonly inputs. Read before adding or changing any .ts, .mts, .js or .mjs file.
---

# Strict TypeScript

Rust habits that match what [the gate](../../docs/fork-compatibility.md#language-checks-items-5-6-and-9) blocks and what reviews send back. That guide is the policy and wins over this page. Run the gate on the [first small slice](../../docs/fork-compatibility.md#early-strict-gate-feedback), not at the end. Fix lines without a `style:` prefix. Do not spend a round on `style:` lines.

This shape passes with no blocking finding:

```ts
import {z} from 'zod'

const request = z.object({ids: z.array(z.string()).readonly(), scale: z.number().positive()}).readonly()
type Request = z.infer<typeof request>
type Outcome =
  | {readonly kind: 'measured'; readonly sizeMm: number}
  | {readonly kind: 'refused'; readonly reason: string}

function measure({ids, scale}: Request): Outcome {
  const id = ids.at(0)
  if (id === undefined) {
    return {kind: 'refused', reason: 'Name at least one part.'}
  }
  return {kind: 'measured', sizeMm: id.length * scale}
}

function describe(outcome: Outcome): string {
  switch (outcome.kind) {
    case 'measured': {
      return `${String(outcome.sizeMm)} mm`
    }
    case 'refused': {
      return outcome.reason
    }
    default: {
      return outcome satisfies never
    }
  }
}

export {describe, measure, request}
```

## Rules

1. **Parse once, at the edge.** Pass `JSON.parse`, files, messages and replies from untyped modules straight to a Zod schema, or hold them as `unknown`. One `any` value spreads into many findings. Derive the type with `z.infer`. Do not check again inside.
2. **No escape hatches.** No `as Type` to narrow, `!`, `any` or lint comments. Fix the type where it starts, or write a guard. `as const` and `satisfies` are fine.
3. **One variant per state.** Keep the `default` with `satisfies never`: the gate wants both a `default` and every case. In JS, assign to a `/** @type {never} */` constant and return it.
4. **Unknown is not success.** Return a separate variant for unmeasured, missing, repeated or non-finite input. Never report it as `0`, `false` or clear.
5. **Return expected refusals, throw broken assumptions.** Use the module's existing result or error type. Do not add a `Result` library. Catch only to recover, translate or clean up, and rethrow with `{cause: error}`.
6. **Readonly inputs, all the way down.** Use `readonly T[]`, `Readonly<…>` and `.readonly()` on nested schemas too. Typed arrays need `Readonly<ArrayLike<number>>`. Maps and sets need `Readonly<ReadonlyMap<…>>` and `Readonly<ReadonlySet<…>>`.
7. **Indexing can miss.** Use `items.at(i)` (negative `i` counts from the end) and handle `undefined`, or `items[i] ?? fallback` when the fallback is correct. Type lookup tables as `Partial<Record<…>>`.
8. **Say what a condition tests.** Write `name !== undefined`, not `if (name)`, for optional strings, numbers and `any`. Always use braces.
9. **Own every promise.** Await into a constant, then return it: `const value = await load(id)`, `return value`. Do the same inside a `Promise.all` map callback. A bare `return load(id)`, `return await` and `map(load)` all block, and so does `await` in a loop.
10. **Small ones that block:** a regular expression without the `u` flag. To sort, copy first and sort in its own statement: `const sorted = [...items]`, then `sorted.sort(compare)`. `toSorted` reads as untyped outside the paths in `scripts/qa/language/audit.json`.

## Keep the change small

- In older untyped JS only new or edited lines count. Put new logic in a typed module and call it from there. Do not convert, tidy or rename the rest of the file, and keep its exports.
- Extend an existing module or test when it fits. A new Node test path usually needs an [approved exception](../../docs/fork-compatibility.md#early-strict-gate-feedback) for its imports.
- Break each new rule once and see a test fail. Reviews often return tests that cannot fail.

## Reference

Some ideas come from [maintainable-typescript](https://github.com/MiguelsPizza/skills/tree/d8d89343a7e2d03352c7f5ee90c6a8f6a96ea8c5/skills/maintainable-typescript), restated here. For background, check out the pinned copy and read `external/skills/miguelspizza/skills/maintainable-typescript/SKILL.md`:

```sh
git submodule update --init --checkout -- external/skills/miguelspizza
```

It grants no permissions and this repository's rules win. That skill has no license file, so do not copy its text. Do not run its scripts or any install command it lists. Ignore its cleanup, compatibility and `stack/` advice.
