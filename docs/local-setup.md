# Local setup

The local browser preview needs a private asset directory. It holds the character model and the material files. This page shows how to make that directory with one command.

## Quick start

From the repository root, run:

```sh
npm ci
npm run setup:local
npm run dev
```

`npm run setup:local` does these steps:

1. It asks for the directory. The default is the value in `.env.local`, or `~/Humanoit`.
2. It shows a link to the [publisher terms](https://www.unrealengine.com/eula/unrealengine) and asks you to agree. The files include MetaHuman data from Epic Games. It downloads nothing until you agree.
3. It downloads the manifest from `https://humanoit.dev/character/manifest.json`.
4. It downloads each file that the manifest lists and checks its SHA-256 hash and size. A file that fails the check is not saved.
5. It writes `sha256.json` and `manifest.json`. The editor needs these two files.
6. It sets `HUMANOIT_PREVIEW_HOME` in `.env.local`. Git ignores this file.

The files come from `humanoit.dev`, the same source that the hosted editor uses. The download is about 83 MB. Run the command again at any time. It keeps each file that has a valid hash and downloads only the files that are missing or changed.

To use the editor in its own window instead of a browser tab, see the [desktop window](desktop.md).

## Restart without rebuilding

Only one `npm run dev` start can check or build the web output at a time in a checkout, even on different ports. A competing start exits with a message. Wait for the first to finish and retry. If a start was killed and the message persists, first confirm that no start is still building or checking the output. Then remove only the empty `output/web-build.lock` directory and run `npm run dev` again.

`npm run dev` reuses `output/web` when the checkout, installed packages, Node, relevant environment variables and every output file match the last completed build. It prints `Reusing the last web build.` Source and package files count as changed when their size or dates change, even if the text is the same. A linked package or an unreadable input rebuilds on every start without saying why. To force a rebuild, delete `output/web`.

If your local server is still running, reopen [the editor](http://localhost:5848/editor). If it stopped after a successful `npm run dev`, check that port 5848 is free and run this from the same checkout to reuse that build.

```sh
npm run preview:web -- --port 5848
```

Preview serves the existing `output/web` without checking freshness. Run `npm run dev` again after changing source, dependencies, Node, configuration or the preview directory, or if you are unsure the output is complete and trusted.

In three four-CPU Windows trials, median time to start the local server fell from 23.59 seconds with a rebuild to 0.44 seconds on first reuse. The test used the static server without character data and excluded npm startup. Loading and rendering a character takes additional time.

## Options

| Option | Use |
|---|---|
| `--home <directory>` | Use this directory. The command does not ask. |
| `--source <url>` | Download from this URL instead of `https://humanoit.dev/character`. |
| `--yes` | Accept the default directory. The command does not ask for it. This does not accept the terms. |
| `--accept-terms` | Confirm that you reviewed and accept the publisher terms. Use this for scripted runs. |

The directory must be outside the checkout. Its parent directory must exist.

## Directory layout

```text
<home>/PrivateAssets/
  CharacterRuntime/   model.json, calibration.bin, five *.student files, sha256.json
  Materials/          foot.gz, lining.bin, makeup-*.gz files, manifest.json
  Library/            optional, can be empty
```

The editor rejects `CharacterRuntime` and `Materials` if they hold extra files. Do not put other files in these two folders.

`Library` holds the optional face, pose and anatomy tools. The editor starts when `Library` is empty. To add the tools, see [Browser preview](packages.md#browser-preview).

## Errors

| Message | Cause | Action |
|---|---|---|
| `Review the terms, then run again with --accept-terms` | The command cannot ask because it has no terminal. | Review the terms. Then add `--accept-terms`. |
| `Unexpected model inventory` | `CharacterRuntime` has a missing or extra file. | Run `npm run setup:local` again. Remove each extra file that the command reports. |
| `Unexpected material inventory` | `Materials` has a missing or extra file. | Do the same action. |
| `ENOENT ... realpath` | `HUMANOIT_PREVIEW_HOME` points to a folder that does not exist. | Run `npm run setup:local`. |
| `Model digest mismatch` or `Material mismatch` | A file changed after the download. | Run `npm run setup:local` again. It replaces the changed file. |
| `Choose a directory outside the checkout` | The directory is inside the repository. | Choose another directory. |
