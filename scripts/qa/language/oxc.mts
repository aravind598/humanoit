import {constants, copyFileSync, lstatSync, unlinkSync} from 'node:fs'
import childProcess from 'node:child_process'
import config from './format.mts'
import {diff} from 'node:util'
import {format} from 'oxfmt'
import path from 'node:path'
import process from 'node:process'
import {z} from 'zod'

const location = z.object({column: z.int(), line: z.int().positive()})
const diagnostic = z.object({
  // Syntax diagnostics can omit the rule code.
  code: z.string().min(1).default('syntax'),
  filename: z.string(),
  labels: z.array(z.object({span: location})),
  message: z.string(),
  severity: z.enum(['error', 'warning'])
})
const report = z.object({
  diagnostics: z.array(diagnostic),
  number_of_files: z.int()
})

function decodeReport(stdout: string, stderr: string): unknown {
  try {
    return JSON.parse(stdout)
  } catch (error) {
    throw new Error(`Invalid Oxlint report: ${stderr}`, {cause: error})
  }
}

type Diagnostics = z.infer<typeof report>['diagnostics']

/**
 * Oxlint can exit 1 for either rule violations or invalid configuration.
 * Only a complete report containing an error can explain a nonzero exit.
 * @param result - UTF-8 process output and termination details.
 * @param expectedFiles - Number of inputs requested, including clean files.
 * @returns Validated diagnostics for baseline comparison.
 */
function readOxlintReport(
  result: Readonly<
    Pick<childProcess.SpawnSyncReturns<string>, 'error' | 'status' | 'signal' | 'stdout' | 'stderr'>
  >,
  expectedFiles: number
): Diagnostics {
  const {error: spawnError, status, signal, stdout, stderr} = result
  if (spawnError || signal || (status !== 0 && status !== 1)) {
    throw new Error(`Oxlint failed (${signal ?? String(status)}): ${stderr}`, {cause: spawnError})
  }

  const output = report.parse(decodeReport(stdout, stderr))
  if (output.number_of_files !== expectedFiles) {
    throw new Error(`Oxlint checked ${String(output.number_of_files)} of ${String(expectedFiles)} files`)
  }
  if (status === 0) {
    return output.diagnostics
  }
  for (const issue of output.diagnostics) {
    if (issue.severity === 'error') {
      return output.diagnostics
    }
  }
  throw new Error(`Oxlint exited without a rule error: ${stderr}`)
}

function executeOxlint(root: string, files: readonly string[], policy: string): Diagnostics {
  if (files.length === 0) {
    return []
  }
  // Resolve the pinned type-aware peer even when linting a separate baseline checkout.
  const tools = path.resolve(import.meta.dirname, 'node_modules/.bin')
  const binary = path.resolve(import.meta.dirname, 'node_modules/oxlint/bin/oxlint')
  const result = childProcess.spawnSync(
    process.execPath,
    [
      binary,
      '--threads=4',
      '--no-ignore',
      '--disable-nested-config',
      '--format=json',
      '--type-aware',
      '--config',
      policy,
      '--',
      ...files
    ],
    {
      cwd: root,
      encoding: 'utf8',
      env: {...process.env, GOMAXPROCS: '4', PATH: `${tools}${path.delimiter}${process.env.PATH ?? ''}`},
      // An upstream sync report has passed 20 MB. A larger one still fails.
      maxBuffer: 64_000_000,
      timeout: 120_000
    }
  )
  return readOxlintReport(result, files.length)
}

/*
 * Oxlint resolves literal override paths from the policy directory. Its
 * type-aware worker discovers tsconfig.json beside the audit sources.
 * Stage the same inputs at each trusted checkout root, exclusively. A
 * pre-existing configuration belongs to the caller and must survive.
 * The project is always staged because its include list holds a glob, which
 * an exact path comparison could not detect. Each file is removed only after
 * its own exclusive copy succeeded, so a collision never deletes the caller's.
 */
function runOxlint(root: string, files: readonly string[]): Diagnostics {
  const policy = path.join(root, '.humanoit-review.json')
  const project = path.join(root, 'tsconfig.json')
  copyFileSync(path.join(import.meta.dirname, 'oxlint.json'), policy, constants.COPYFILE_EXCL)
  try {
    copyFileSync(path.join(import.meta.dirname, 'audit.json'), project, constants.COPYFILE_EXCL)
    try {
      return executeOxlint(root, files, policy)
    } finally {
      unlinkSync(project)
    }
  } finally {
    unlinkSync(policy)
  }
}

/**
 * @param root - Checkout used for import resolution.
 * @param files - Tracked source paths relative to the checkout.
 * @returns Findings indexed by absolute path, or throws if the tool skipped an input or failed.
 */
function lint(root: string, files: readonly string[]): Map<string, Diagnostics> {
  const index = new Map<string, Diagnostics>()
  for (const file of files) {
    const absolute = path.resolve(root, file)
    if (!lstatSync(absolute).isFile()) {
      throw new Error(`Expected a regular file ${file}`)
    }
    index.set(absolute, [])
  }
  // Loading the React plugin for its two hook rules also loads every other React rule.
  const enforced = runOxlint(root, files).filter(
    ({code}: Readonly<{code: string}>) => !code.startsWith('react(')
  )
  for (const issue of enforced) {
    const bucket = index.get(path.resolve(root, issue.filename))
    if (!bucket) {
      throw new Error(`Unexpected Oxlint input ${issue.filename}`)
    }
    bucket.push(issue)
  }
  return index
}

/**
 * @param file - Relative path used to choose the parser.
 * @param source - Original text before formatting.
 * @returns One-based original line numbers affected by Oxfmt edits.
 */
async function formatting(file: string, source: string): Promise<number[]> {
  const result = await format(file, source, config)
  if (result.errors.length > 0) {
    throw new Error(result.errors.map(error => error.message).join('\n'))
  }
  const lines = source.split(/\r?\n/u)
  const changed = new Set<number>()
  // The diff consumes an original line on matches and deletions, but not on insertions.
  let line = 0
  for (const [operation] of diff(lines, result.code.split(/\r?\n/u))) {
    if (operation !== -1) {
      line += 1
    }
    if (operation !== 0) {
      changed.add(Math.max(1, line))
    }
  }
  return [...changed]
}

/*
 * Zero-context Git hunks distinguish added lines from inherited text, even
 * when a new suppression or defect copies the exact wording of an old one.
 */
function sourceDiff(base: string, root: string, file: string): string {
  const result = childProcess.spawnSync(
    'git',
    [
      'diff',
      '--no-index',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--text',
      '--unified=0',
      '--',
      path.resolve(base, file),
      path.resolve(root, file)
    ],
    {encoding: 'utf8'}
  )
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(result.stderr || `Could not compare ${file}`)
  }
  return result.stdout
}

function changedLines(base: string, root: string, file: string): (line: number) => number {
  const added = new Set<number>()
  const edits: {start: number; count: number; removed: number}[] = []
  const hunk = /^@@ -\d+(?:,(?<removed>\d+))? \+(?<start>\d+)(?:,(?<count>\d+))? @@/gmu
  for (const {groups} of sourceDiff(base, root, file).matchAll(hunk)) {
    if (!groups) {
      throw new Error('Missing Git hunk coordinates')
    }
    const count = Number(groups.count ?? 1)
    // A deletion-only hunk names the preceding line, including zero at file start.
    const start = Number(groups.start) + Number(count === 0)
    for (let offset = 0; offset < count; offset += 1) {
      added.add(start + offset)
    }
    edits.push({count, removed: Number(groups.removed ?? 1), start})
  }
  return line => {
    if (added.has(line)) {
      return 0
    }
    let original = line
    for (const {count, removed, start} of edits) {
      if (line < start) {
        break
      }
      original += removed - count
    }
    return original
  }
}

export {changedLines, formatting, lint, readOxlintReport}
