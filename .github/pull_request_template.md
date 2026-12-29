<!-- Confirm the target repository and base branch. This fork reviews changes against main. Upstream uses dev for submissions. Light PR (see AGENTS.md): keep only the first two sections. -->

## What changed and why?

<!-- Use Fix: or Feature: and the matching label. See AGENTS.md for other types.
Replace N with the one tracking issue. Use Fixes or Closes only for a complete resolution. -->
Refs #N

<!-- Explain the problem, approach, scope and non-goals. -->

## How did you test it?

<!-- State the commit and environment once. Use one bullet per goal or criterion with exact test/command, expected and observed result, PASS/FAIL/SKIP with reason and a safe evidence link where useful. -->

## Assets and compatibility

<!-- Mention changes to saved projects, exports or dependencies. Link sources and licenses for new third-party material. Keep private files and restricted assets out of this PR. Give a reason for N/A. -->

## Change impact and upstream compatibility

<!-- Follow docs/fork-compatibility.md. Summarize benefit vs no change, costs, failure scope, security evidence, affected contracts, detection, rollback and limits. Include the upstream preview SHA for upstream edits and a real client task for MCP changes. Follow each N/A with the reason on the same line. -->

## Agent retrospective

**Lesson applied to this PR** <!-- Link the earlier issue or lesson, or explain why none applies. -->

<!-- Agent-authored work only. Summarize goal and outcome, biggest friction with evidence (retries, calls, elapsed time or measured tokens), lesson, reuse or proposal, and decision or next action. Report early strict-gate feedback per docs/fork-compatibility.md#early-strict-gate-feedback. If nothing material, give the outcome and say so. Sanitize per AGENTS.md. -->

## Skills used

<!-- One line, all four parts. Each says used, or n/a with the reason. "Others" means the other folders under skills/. Example:
Skills: first gate run: 3 findings. strict-typescript: used. ponytail: used. Others: humanoit-hands used. -->

Skills: first gate run: <count, or not run and why>. strict-typescript: <used, or n/a and why>. ponytail: <used, or n/a and why>. Others: <names used, or none apply>.

## Review gate

Check each box only after assessment. Replace each prompt with GO, NO-GO or N/A followed by evidence or a reason, like this: `- [x] 1. **Value** — GO saves agents a retry per PR.` Give the overall decision after independent review.

- [ ] 1. **Value** — Which user task improves? Compare doing nothing, benefit, code size, upkeep and dependency security audit.
- [ ] 2. **Criteria** — Verify every issue goal against the test evidence above. Where can this design be reused today without speculative machinery?
- [ ] 3. **Reuse** — Record the required Nanolize/Ponytail audit, affected callers and evidence for removals. What exists, why is the change necessary and what can be simplified safely?
- [ ] 4. **Isolation** — List each upstream edit, why needed, its stable interface and how to remove or rebase it. Note optional flags and fallback. Show native UI reuse, accessibility and browser evidence. Justify any separate window or new UI framework.
- [ ] 5. **Proof** — Give focused positive, malformed input, error and regression results, skips and limitations. Are public contracts, units, invariants and failure paths documented where needed?
- [ ] 6. **Fit** — Show adjacent code, the language standard and a maintained example. Record lint, format, type and build results. Identify unchanged inherited debt with baseline evidence. Every new finding blocks except style findings, which are reported: Oxfmt outside the fork's own files, and [the style list](../scripts/qa/language/style.json), which in those files is cut to [own-style.json](../scripts/qa/language/own-style.json).
- [ ] 7. **Cost** — Compare timings, memory or complexity with the original path. Verify ownership, cleanup and cancellation. Report applicable playbook items, measured results and skip reasons. Explain any parallel implementation.
- [ ] 8. **Integrity** — Audit the final diff, controls and entry points. Give a short example of tracing the change and reproducing tests without chat context. Link each user inline comment to its verified resolution. Record settings as old → new → reason and approval, or give evidence of no drift. Check saved data, permissions, undo and export. Record tested base SHA/time, head, combined tree and independent reviewer. Apply the runbook's final conflict and overlap check, refreshing affected checks and review when required. Record the expected merge tree and verify the fetched tree matches.
- [ ] 9. **Strong typing** — Are input, return and error contracts precise? Show strict boundary validation and typed contract tests. Verify no new `any`, unchecked casts, moved debt or suppressions.

See `AGENTS.md` and `docs/fork-compatibility.md`.
