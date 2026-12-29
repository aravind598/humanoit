// The editor build may be skipped only while its inputs and output match the last completed build.
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  rmdir,
  symlink,
  truncate,
  utimes,
  writeFile
} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {buildEditor} from '../../scripts/editor-build.mjs'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const archive = 'synthetic companion',
  sha = createHash('sha256').update(archive).digest('hex'),
  zip = `humanoit-companion-cli-${sha.slice(0, 16)}.zip`,
  release = {
    arch: 'any',
    file: zip,
    installerSha256: sha,
    platform: 'cli',
    sha256: sha,
    size: archive.length
  },
  /** @type {Readonly<Record<string, string>>} */
  made = {
    'companion/manifest.json': JSON.stringify({downloads: [release], protocol: 1}),
    [`companion/${zip}`]: archive,
    'editor.html': 'page'
  },
  /** @type {(file: string, text?: string) => Promise<void>} */
  put = async (file, text = file) => {
    await mkdir(path.dirname(file), {recursive: true})
    await writeFile(file, text)
  },
  build = async () => {
    await rm('output/web', {force: true, recursive: true})
    await Promise.all(
      Object.keys(made).map(async file => {
        await put(`output/web/${file}`, made[file])
      })
    )
    return {
      output: Object.keys(made).map(fileName => ({
        fileName,
        source: String(made[fileName]),
        type: /** @type {const} */ ('asset')
      }))
    }
  },
  /** @type {(run?: typeof build, mode?: string) => Promise<boolean>} Whether the build ran. */
  start = async (run = build, mode = 'web') => {
    let built = false
    await buildEditor(
      async () => {
        built = true
        const result = await run()
        return result
      },
      {mode}
    )
    return built
  },
  /** @typedef {readonly [name: string, change: () => unknown]} Change */
  /** @type {(changes: readonly Change[]) => Promise<void>} Each rebuilds once, then is reused. */
  rebuildEach = async changes => {
    await changes.reduce(async (/** @type {Readonly<Promise<void>>} */ previous, [name, change]) => {
      await previous
      await change()
      assert.equal(await start(), true, name)
      assert.equal(await start(), false, `${name}, unchanged`)
    }, Promise.resolve())
  },
  /** @type {() => Promise<void>} */
  scenario = async () => {
    const inputs = [
        'src/app.js',
        'vite.config.js',
        '.env.local',
        'package-lock.json',
        'node_modules/pkg/index.js',
        'node_modules/.package-lock.json',
        'scripts/build.mjs',
        'skills/guide/SKILL.md'
      ],
      published = `${globalThis.process.env['HUMANOIT_HOME']}/Companion/.local/manifest.json`
    await Promise.all(
      [...inputs, 'docs/note.md'].map(async file => {
        await put(file)
      })
    )
    assert.equal(await start(), true, 'first start')
    await appendFile('src/app.js', '!')
    // A competing start must leave the first build's partial page and lock untouched.
    await start(async () => {
      await put('output/web/editor.html', 'partial')
      await assert.rejects(start(), /Another editor start may be building/u)
      assert.equal(await readFile('output/web/editor.html', 'utf8'), 'partial')
      await assert.rejects(start(), /Another editor start may be building/u)
      const result = await build()
      return result
    })
    // An interrupted owner may leave a lock even when output looks reusable.
    const lock = 'output/web-build.lock'
    await mkdir(lock)
    await assert.rejects(start(), /Another editor start may be building/u)
    await assert.rejects(mkdir(lock), {code: 'EEXIST'})
    await rmdir(lock)
    assert.equal(await start(), false, 'second start')
    // Undone before the build returns: the text matches again, but the build may have read the edit.
    await utimes('src/app.js', 0, 0)
    await appendFile('src/app.js', '!')
    const began = globalThis.performance.now()
    await start(async () => {
      assert.ok(globalThis.performance.now() - began >= 90, 'the build waits for a new file time')
      const text = await readFile('src/app.js', 'utf8')
      await writeFile('src/app.js', 'edited')
      const result = await build()
      await writeFile('src/app.js', text)
      return result
    })
    assert.equal(await start(), true, 'after an edit undone during the build')
    await put('docs/note.md', 'the build does not read this')
    await rm(published, {force: true})
    assert.equal(await start(), false, 'unused folder')
    assert.equal(await readFile(published, 'utf8'), made['companion/manifest.json'], 'Companion published')

    const page = 'output/web/editor.html'
    await rebuildEach([
      ...inputs.map(
        file =>
          /** @type {Change} */ ([
            file,
            async () => {
              await appendFile(file, '!')
            }
          ])
      ),
      [
        'missing output',
        async () => {
          await rm(page)
        }
      ],
      [
        'partial output',
        async () => {
          await truncate(page, 1)
        }
      ],
      [
        'altered output',
        async () => {
          await appendFile(page, '!')
        }
      ],
      [
        'extra output',
        async () => {
          await put('output/web/extra.js')
        }
      ],
      [
        'added file',
        async () => {
          await put('src/added.js')
        }
      ],
      [
        'removed file',
        async () => {
          await rm('src/added.js')
        }
      ],
      [
        'bad stamp',
        async () => {
          await put('output/web-build.json', 'junk')
        }
      ],
      ['Node version', () => Object.defineProperty(globalThis.process, 'version', {value: 'v0.0.0'})],
      ...['src/app.js', 'node_modules/pkg/index.js'].map(
        file =>
          /** @type {Change} */ ([
            `same size and date: ${file}`,
            async () => {
              // A whole date can be put back exactly, which leaves only ctime to tell.
              await utimes(file, 0, 0)
              await start()
              await writeFile(file, (await readFile(file, 'utf8')).toUpperCase())
              await utimes(file, 0, 0)
            }
          ])
      ),
      ...['ESBUILD', 'HUMANOIT', 'NODE', 'ROLLUP', 'vite'].map(
        prefix =>
          /** @type {Change} */ ([
            `${prefix} variable`,
            () => (globalThis.process.env[`${prefix}_SYNTHETIC`] = '1')
          ])
      )
    ])
    assert.equal(await start(build, 'other'), true, 'build options')

    // A build that fails, or whose inputs move under it, leaves nothing to reuse.
    await appendFile('src/app.js', '!')
    await assert.rejects(
      start(async () => {
        await put('output/web/editor.html', 'half')
        throw new Error('interrupted')
      }),
      /interrupted/u
    )
    assert.equal(await start(), true, 'after a failed build')
    // Gone again before the next start, so only the check after the build can notice it.
    await appendFile('src/app.js', '!')
    await start(async () => {
      await put('src/during.js')
      return build()
    })
    await rm('src/during.js')
    assert.equal(await start(), true, 'after a file that only the build saw')
    // The stamp describes what the build returned, not what was on disk when it finished.
    await appendFile('src/app.js', '!')
    await start(async () => {
      const result = await build()
      await appendFile(page, 'another build')
      return result
    })
    assert.equal(await start(), true, 'after another build wrote the output')
    await rm('node_modules/.package-lock.json')
    assert.deepEqual([await start(), await start()], [true, true], 'no npm record')
    await put('node_modules/.package-lock.json')

    // Junctions need no privilege on Windows. Neither input can be checked, so every start builds.
    await mkdir('elsewhere')
    await symlink(path.resolve('elsewhere'), 'node_modules/linked', 'junction')
    assert.deepEqual([await start(), await start()], [true, true], 'linked package')
    await rm('node_modules/linked')
    await symlink(path.resolve('missing'), 'src/dangling', 'junction')
    assert.deepEqual([await start(), await start()], [true, true], 'unreadable input')
  }

test('an editor start reuses only a complete build of the current inputs', async () => {
  const scratch = await mkdtemp(`${os.tmpdir()}/editor-build-`),
    home = globalThis.process.cwd()
  try {
    await mkdir(`${scratch}/checkout`)
    globalThis.process.chdir(`${scratch}/checkout`)
    globalThis.process.env['HUMANOIT_HOME'] = `${scratch}/home`
    await scenario()
  } finally {
    globalThis.process.chdir(home)
    await rm(scratch, {force: true, recursive: true})
  }
}).catch((/** @type {unknown} */ error) => {
  throw error
})
