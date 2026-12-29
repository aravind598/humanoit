# Desktop window

An optional Electron window for the local editor, tried on Windows only. The browser editor does not change and nothing is packaged or installed system-wide.

Do the [quick start](local-setup.md#quick-start) first, with the `HUMANOIT_HOME` variable set or `HUMANOIT_PREVIEW_HOME` saved in `.env.local`. Then, once:

```sh
npm --prefix desktop run setup
```

It installs Electron in `desktop/`, builds the editor if it changed, opens it once so this computer prepares the skin shaders, and closes it. It waits for the full skin with feet and hands, which can take a few minutes after the editor looks ready. It is safe to run again. If an interrupted build leaves a lock behind, see [errors](local-setup.md#restart-without-rebuilding). After that:

```sh
npm --prefix desktop start
```

The window title shows how long each step took and whether the saved skin was reused. The same line goes to `launch-times.log` in the app's data folder.

The saved skin is prepared again after some updates, such as a changed skin shader or a newer Electron. That launch is slow. Run setup again after updating the checkout, because `start` opens the last build without checking it.

Run `start` again while it is open to get another copy. Each copy is a window with its own settings, drafts and pairings, up to as many as your memory allows, at about 1 GB each. A closed copy's number and settings are used by the next one. The copies share one app, one local server and one graphics process, so a crash of the app or of graphics affects all of them. Extra copies are timed from the moment you run `start`, the first one from app start.

For a copy whose browser storage is never saved, add `-- --memory`:

```sh
npm --prefix desktop start -- --memory
```

It works for the first copy and for extra ones. Closing it loses its settings, drafts, browser saves, assistant pairing and the ids of unfinished hair jobs, and the projects folder has to be picked again each time. Only browser storage stays in memory. Projects saved to a folder, exported files, downloaded characters, API keys and the server's own files still reach disk, and Windows may page memory to disk. It is numbered apart from the other copies and writes no launch time to the log.

It does not use the skin `setup` saved. Started on its own, it prepares the full skin with feet and hands again each time: 116 and 140 s on a busy PC, with the editor usable sooner on the plain skin. Started while a saved copy is open, it was done in 4 s. It took about 1.4 GB of memory.

The server takes the first unused port of 5872, 5850 and 5848. Browser storage belongs to an address, so settings saved on one port do not show on another. Set `HUMANOIT_DESKTOP_PORT` to insist on one.

## What it gains, and what it does not

Measured on 2026-12-28 on one busy Windows PC, so read these as rough. The later-launch and memory figures are from before the faster first launch was added:

- `setup` does the slow first skin compiles ahead of time, so your first `start` is already a later launch. With feet and hands compiling after the editor is ready, it took 196 and 335 s on the busy PC, and the `start` after it had them ready in 16 and 13 s.
- Later launches are about as fast as a browser that has opened the editor before: 6.7, 8.3 and 7.2 s to ready in the app, 5.9, 6.4 and 7.1 s in Edge.
- Ten copies used 9.8 GB of memory, about 0.9 GB for each extra copy.
- Not checked yet: whether the saved skin survives a reboot, an app update or an Electron update, and the system folder picker.

If you stop `setup` while it is building, wait until no build is running, delete the empty `output/web-build.lock` folder and run it again. Stopped later, running it again is enough.

The goals the owner dropped are recorded on [#468](https://github.com/aravind598/humanoit/issues/468).
