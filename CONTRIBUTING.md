# Contributing to Humanoit

[Avetis Zakharyan](AUTHORS) maintains Humanoit. Bug reports, documentation fixes and pull requests are welcome.

Use the [private reporting process](SECURITY.md) for security issues.

## Reproduce the problem

Include the steps, expected result, actual result, browser and operating system. Say whether you used localhost or a hosted editor, and which Companion packages the issue needs. Use a minimal example you can share. Remove personal paths, keys, pairing codes and private character data from logs and screenshots.

## Submit a change

**For this fork**, start your branch from the latest [`main` in `aravind598/humanoit`](https://github.com/aravind598/humanoit/tree/main). On GitHub, set **base repository** to `aravind598/humanoit` and **base** to `main`. Check the diff and the [fork’s submission requirements](AGENTS.md#issues-and-pull-requests).

**Upstream** [`azakhary/humanoit`](https://github.com/azakhary/humanoit/tree/dev) uses `dev` for contributions and reserves `main` for releases.

1. Keep the change focused and add a regression test for a bug fix where practical.
2. Use **Node.js 24** for this fork’s checks. From the repository root, run `npm ci` and then `npm run test:public`. Public checks can skip tests that need optional character packages. Some tests import TypeScript directly. Try `node --test tests/platform/part-layout.test.mjs` for a quick example.
3. Describe what changed, how you tested it and any checks you couldn't run. For visible changes, include a screenshot if you have permission to share everything in it.

## Run and test the editor

The [editor preview](README.md#run-locally) supports Node.js 22.12 or newer. With the local packs installed, run `npm test` for the full suite.

- `npm run dev` starts the browser editor. The separate `npm run dev:backend` profile gives the editor direct access to local packages and provider settings. Keep it on loopback.
- With the development server running, use `node scripts/qa/settings.mjs` to check Settings with mock credentials or `node scripts/qa/cloth-cache.mjs` to exercise Dynamic previews in an isolated Chrome profile.
- `npm run build` writes to `dist/`. To host the editor with Companion, set `HUMANOIT_EDITOR_ORIGIN` to the exact HTTPS origin, run `npm run build:web` and serve only `output/web/`. See [build and verification](docs/companion.md#build-and-verify) and the [release checklist](docs/packages.md#release-review). [Railway publishing](docs/companion.md#railway-releases) is a separate maintainer task.

## Share a preset or character

You don't need to write code to add hands, feet, lower legs, accessories or a whole character. Export it from the editor as one JSON file and propose it with a pull request. Once merged, it ships with the next release of the editor. See the [community preset guide](community/README.md).

## Code and assets

By submitting original code or documentation, you agree to license your contribution under the [MIT License](LICENSE). You keep your copyright. Submit only work you have the right to contribute.

- For third-party material, identify its source, version, license and any changes. Preserve the original notices and update [LICENSES.md](LICENSES.md). If redistribution rights are unclear, link to the source in the discussion and leave the material out of the patch.
- Keep downloaded models, converted packs, private projects, credentials and generated exports out of Git. Use synthetic fixtures for tests. Follow the [Companion package guidelines](AGENTS.md#add-external-assets-through-companion) when a feature needs external assets.
- For guide screenshots, check that everything shown can be shared and remove any personal data. The repository lists each approved image path in `.gitignore` and checks its SHA-256 in [the package audit](scripts/package-audit.mjs).
- After changing dependencies or the project license, run `npm run licenses:generate`, review the generated notices and run `npm run licenses:check`. Run `npm run packages:audit -- --source-only` to check for known private files.
