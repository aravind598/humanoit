/** Skip the web build only while its inputs and output still match the last completed build. */
import {mkdir, readFile, readdir, rm, rmdir, stat, writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import path from 'node:path'
import {stageLocalCompanion} from './local-companion.mjs'

const site = 'output/web'
// Beside the site, never inside it: everything in output/web is served and shipped.
const stamp = 'output/web-build.json'
/*
 * The build reads none of these, and none of scripts/qa. Anything else counts, including private
 * folders such as Renders/ and new ones, so a doubt causes a rebuild. Change this list if the
 * build ever reads from one of these.
 */
const unused = new Set([
  'desktop',
  'dist',
  'docs',
  'external',
  'node_modules',
  'output',
  'photo-studio',
  'tests',
  'tmp'
])
/** Milliseconds, about three times the coarsest file time step seen on Windows. */
const clockStep = 100

const sha256 = () => createHash('sha256')

/** @param {readonly string[]} rows */
const digest = rows => sha256().update(rows.toSorted().join('\n')).digest('hex')

/** @typedef {Readonly<import('node:fs').Dirent>} Entry */

/** @param {string} folder */
async function filesIn(folder) {
  const entries = await readdir(folder, {recursive: true, withFileTypes: true})
  return entries
    .filter((/** @type {Entry} */ entry) => !entry.isDirectory())
    .map((/** @type {Entry} */ entry) => path.join(entry.parentPath, entry.name).replaceAll('\\', '/'))
}

/*
 * Inputs can be large and can change while the build reads them, so compare metadata, not bytes.
 * A write moves ctime even when the text, size and mtime are put back, but not always within the
 * same clock step. buildEditor waits a step out before the build reads anything.
 */
/** @param {readonly string[]} names */
async function hashMetadata(names) {
  const rows = names.map(async name => {
    const info = await stat(name)
    // Only a link can lead to a folder here, and the walk does not check what is behind it.
    if (info.isDirectory()) {
      throw new Error(`Linked folder ${name}`)
    }
    return `${name} ${String(info.size)} ${String(info.mtimeMs)} ${String(info.ctimeMs)}`
  })
  return digest(await Promise.all(rows))
}

async function hashSources() {
  const entries = await readdir('.', {withFileTypes: true})
  const folders = await Promise.all(
    entries
      .filter(
        (/** @type {Entry} */ entry) =>
          entry.isDirectory() && !entry.name.startsWith('.') && !unused.has(entry.name)
      )
      .map(async (/** @type {Entry} */ entry) => {
        const names = await filesIn(entry.name)
        return names
      })
  )
  const top = entries
    .filter((/** @type {Entry} */ entry) => !entry.isDirectory())
    .map((/** @type {Entry} */ entry) => entry.name)
  return hashMetadata([...top, ...folders.flat()].filter(name => !name.startsWith('scripts/qa/')))
}

async function hashPackages() {
  // Without npm's own record, packages may resolve from a parent folder that is not walked.
  await stat('node_modules/.package-lock.json')
  const names = await filesIn('node_modules')
  // Vite's own cache changes while the editor runs.
  return hashMetadata(names.filter(name => !name.startsWith('node_modules/.vite')))
}

/**
 * @param {string} settings
 * @returns {Promise<string>} Empty when the inputs cannot be checked, which always rebuilds.
 */
async function hashInputs(settings) {
  try {
    return digest([settings, await hashSources(), await hashPackages()])
  } catch {
    return ''
  }
}

/** @returns {Promise<string>} Empty when there is no readable output. */
async function hashOutput() {
  try {
    const names = await filesIn(site)
    const rows = names.map(async name => {
      const bytes = await readFile(name)
      return `${name} ${sha256().update(bytes).digest('hex')}`
    })
    return digest(await Promise.all(rows))
  } catch {
    return ''
  }
}

/**
 * @typedef {Readonly<{mode: string, build?: Readonly<{outDir: string, emptyOutDir: boolean,
 *   copyPublicDir: boolean}>}>} Options The settings the editor build passes to Vite.
 * @typedef {Readonly<{fileName: string} & ({type: 'chunk', code: string} |
 *   {type: 'asset', source: string | Uint8Array})>} BuiltFile
 * @typedef {Readonly<{output: readonly BuiltFile[]}> | readonly object[] |
 *   Readonly<{close: () => Promise<void>}>} Built What Vite's build() returns.
 */

/**
 * @param {(options: Options) => Promise<Built>} build - Vite build function.
 * @param {Options} options - Web output settings.
 */
async function prepareEditor(build, options) {
  const {env, version, platform, arch} = globalThis.process
  // Read the settings once, before the build: Vite sets NODE_ENV while it runs.
  const settings = JSON.stringify([
    version,
    platform,
    arch,
    options,
    Object.keys(env)
      .filter(name => /^(?:ESBUILD|HUMANOIT|NODE|ROLLUP|VITE)_/iu.test(name))
      .toSorted()
      .map(name => [name, env[name]])
  ])
  const before = await hashInputs(settings)
  const saved = await readFile(stamp, 'utf8').catch(() => '')
  if (before !== '' && saved === `${before} ${await hashOutput()}`) {
    // A build also publishes its Companion for local pages, and another checkout may replace it.
    await stageLocalCompanion(site)
    globalThis.process.stdout.write(`Reusing the last web build. Delete ${site} to force a rebuild.\n`)
    return
  }
  // Removed first, so a failed or interrupted build is never reused.
  await rm(stamp, {force: true, recursive: true})
  /*
   * Windows moves file times in steps of up to about 32 ms, so a write in the step just checked can
   * look unchanged. After this wait the build reads that write, and any later one has a new time.
   */
  await new Promise(resolve => {
    globalThis.setTimeout(resolve, clockStep)
  })
  const result = await build(options)
  // An edit during the build may be missing from the output, so record nothing.
  if (before !== '' && 'output' in result && (await hashInputs(settings)) === before) {
    // Hash what this build made, not the disk, so another build writing there is noticed.
    const made = []
    for (const item of result.output) {
      const bytes = item.type === 'chunk' ? item.code : item.source
      made.push(`${site}/${item.fileName} ${sha256().update(bytes).digest('hex')}`)
    }
    // A missing stamp only costs a rebuild next time.
    await writeFile(stamp, `${before} ${digest(made)}`).catch(String)
  }
}

/**
 * Reject a competing start before either output or its verification stamp can be changed.
 * Leave output/web built from the current checkout, which must be the working directory.
 * @param {(options: Options) => Promise<Built>} build - Vite build function.
 * @param {Options} options - Web output settings.
 */
export async function buildEditor(build, options) {
  // Claim before checking the stamp. Reuse reads the same files a rebuild empties.
  const lock = 'output/web-build.lock'
  await mkdir('output', {recursive: true})
  try {
    await mkdir(lock)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      throw new Error(
        'Another editor start may be building. Retry when it finishes. ' +
          'If no build is running, remove the empty output/web-build.lock directory.',
        {cause: error}
      )
    }
    throw error
  }
  try {
    await prepareEditor(build, options)
  } finally {
    // Only the owner releases the lock. Never recursively delete anything at this path.
    await rmdir(lock)
  }
}
