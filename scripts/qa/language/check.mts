import {changedLines, formatting, inspectionMetric, lint as oxlint} from './oxc.mts'
import {ESLint} from 'eslint'
import {defineConfig} from 'eslint/config'
import {execFileSync} from 'node:child_process'
import globals from 'globals'
import js from '@eslint/js'
import path from 'node:path'
import {readFileSync, realpathSync} from 'node:fs'
import style from './style.json' with {type: 'json'}
import ts from 'typescript'
import tseslint from 'typescript-eslint'

// Comments that would hide a lint or formatting finding.
const suppression = /(?:\/\/|\/\*)\s*(?:(?:es|ox)lint-disable|(?:prettier|oxfmt)-ignore)/gu

/** A diagnostic on a one-based line in a repository-relative file. */
interface Finding {
  readonly file: string
  readonly line: number
  readonly rule: string
  readonly message: string
  readonly source: string
}

function git(worktreePath: string, ...args: readonly string[]): string {
  return execFileSync('git', ['-C', worktreePath, ...args], {encoding: 'utf8'})
}

function createTypeProgram(root: string, files: readonly string[]): ts.Program {
  const program = ts.createProgram(
    files.map(file => path.resolve(root, file)),
    {
      allowImportingTsExtensions: true,
      allowJs: true,
      checkJs: true,
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noEmit: true,
      // Truncation counts the checkout path, so equal errors can differ between roots.
      noErrorTruncation: true,
      noFallthroughCasesInSwitch: true,
      noImplicitOverride: true,
      noImplicitReturns: true,
      noUncheckedIndexedAccess: true,
      strict: true,
      target: ts.ScriptTarget.ES2023,
      typeRoots: [path.resolve(import.meta.dirname, 'node_modules/@types')],
      types: ['node']
    }
  )
  const errors = [...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()]
  if (errors.length > 0) {
    throw new Error(
      errors.map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')).join('\n')
    )
  }
  return program
}

// Pass the same program to typed rules so imports resolve exactly as they do for checkJs.
function createTypedLinter(root: string, program: ts.Program): ESLint {
  return new ESLint({
    allowInlineConfig: false,
    cwd: root,
    overrideConfig: defineConfig(
      {
        extends: [js.configs.recommended],
        files: ['**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}'],
        languageOptions: {
          globals: {...globals.browser, ...globals.node},
          parserOptions: {ecmaFeatures: {jsx: true}}
        },
        plugins: {'@typescript-eslint': tseslint.plugin},
        rules: {
          eqeqeq: ['error', 'always', {null: 'ignore'}],
          'no-implicit-coercion': 'error',
          'no-nested-ternary': 'error',
          'no-sequences': 'error',
          'no-shadow': 'error'
        }
      },
      {
        extends: [tseslint.configs.strictTypeChecked],
        files: ['**/*.{ts,mts,cts,tsx}'],
        languageOptions: {parserOptions: {programs: [program]}},
        rules: {
          '@typescript-eslint/no-shadow': 'error',
          '@typescript-eslint/no-unsafe-type-assertion': 'error',
          'no-shadow': 'off'
        }
      },
      {
        rules: {
          '@typescript-eslint/ban-ts-comment': [
            'error',
            {
              'ts-expect-error': true,
              'ts-ignore': true,
              'ts-nocheck': true
            }
          ]
        }
      }
    ),
    overrideConfigFile: true
  })
}

type Reporter = (line: number, rule: string, message: string) => void

function reportTypes(program: ts.Program, source: ts.SourceFile, report: Reporter): void {
  for (const issue of [
    ...program.getSyntacticDiagnostics(source),
    ...program.getSemanticDiagnostics(source)
  ]) {
    const line = source.getLineAndCharacterOfPosition(issue.start ?? 0).line + 1
    report(line, `TS${String(issue.code)}`, ts.flattenDiagnosticMessageText(issue.messageText, ' '))
  }
}

// ESLint's TS rules don't see type nodes inside JavaScript comments.
function checkJsDoc(source: ts.SourceFile, report: Reporter): void {
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword || node.kind === ts.SyntaxKind.JSDocAllType) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
      report(line, 'jsdoc-any', 'Use a concrete type or narrow unknown at the boundary')
    }
    for (const child of node.getChildren(source)) {
      visit(child)
    }
  }
  visit(source)
}

async function reportLint(lint: ESLint, source: ts.SourceFile, report: Reporter): Promise<void> {
  const [result] = await lint.lintText(source.text, {filePath: source.fileName, warnIgnored: true})
  if (!result) {
    throw new Error(`ESLint skipped ${source.fileName}`)
  }
  for (const issue of result.messages) {
    report(issue.line, issue.ruleId ?? 'eslint', issue.message)
  }
}

// Use the same compiler and policy on both trees before matching baseline debt.
async function inspect(root: string, files: readonly string[]): Promise<Finding[]> {
  if (files.length === 0) {
    return []
  }
  const diagnostics = oxlint(root, files)
  const program = createTypeProgram(root, files)
  const lint = createTypedLinter(root, program)
  const findings: Finding[] = []
  const rootPrefix = root.replaceAll('\\', '/')

  async function inspectFile(file: string): Promise<void> {
    const absolute = path.resolve(root, file)
    const source = program.getSourceFile(absolute)
    if (!source) {
      throw new Error(`Missing input ${file}`)
    }
    const lines = source.text.split(/\r?\n/u)
    const report: Reporter = (line, rule, text) => {
      // Match diagnostics across checkouts with different absolute paths.
      const message = text.replaceAll(rootPrefix, '<root>')
      findings.push({file, line, message, rule, source: lines[line - 1] ?? ''})
    }
    // Oxlint honours inline directives, so a new one would otherwise hide its finding.
    // The whole text is searched because a directive can start on a later line of its comment.
    for (const match of source.text.matchAll(suppression)) {
      const {line} = source.getLineAndCharacterOfPosition(match.index + match[0].length)
      report(line + 1, 'lint-suppression', 'Remove the lint suppression comment')
    }
    for (const issue of diagnostics.get(absolute) ?? []) {
      const [label = {span: {line: 1}}] = issue.labels
      report(label.span.line, `oxlint/${issue.code}`, issue.message)
    }
    for (const line of await formatting(file, source.text)) {
      report(line, 'oxfmt', 'Check formatting')
    }
    if (/\.[cm]?jsx?$/u.test(file)) {
      checkJsDoc(source, report)
    }
    await reportLint(lint, source, report)
    reportTypes(program, source, report)
  }

  // Bound memory and keep the diagnostic order stable.
  for (const file of files) {
    await inspectFile(file)
  }
  return findings
}

const inspector = 'scripts/inspect-glb.mjs'

function primitiveAt(baseline: readonly Finding[], line: number): boolean {
  return baseline.some(
    item =>
      item.file === inspector &&
      item.line === line &&
      item.rule === 'oxlint/eslint(complexity)' &&
      Number.isSafeInteger(inspectionMetric(item.rule, item.source, item.message))
  )
}

function priorInspectionFinding(
  finding: Finding,
  baseline: readonly Finding[],
  origin: (line: number) => number
): Finding {
  if (finding.file !== inspector) {
    return finding
  }
  const current = inspectionMetric(finding.rule, finding.source, finding.message)
  if (!Number.isSafeInteger(current)) {
    return finding
  }
  const matches = baseline.filter(
    item => item.file === inspector && item.rule === finding.rule && item.source === finding.source
  )
  const [prior] = matches
  if (matches.length !== 1 || !prior || origin(finding.line) !== prior.line) {
    return finding
  }
  const previous = inspectionMetric(prior.rule, prior.source, prior.message)
  const shifted = finding.rule === 'no-shadow'
  if (
    (shifted && origin(current) === previous && primitiveAt(baseline, previous)) ||
    (!shifted && current < previous)
  ) {
    return prior
  }
  return finding
}

/**
 * Compare tracked JS/TS paths in two installed, trusted checkout roots.
 * Missing inputs, invalid tools or failed diffs throw.
 * @param baseRoot - Clean checkout of the reviewed base.
 * @param candidateRoot - Checkout containing the proposed changes.
 * @param modulePaths - Tracked paths relative to each root.
 * @param inspected - The candidate's findings, passed when a second baseline judges them too.
 * Matching then also requires the original line: by count alone, each baseline can forgive a
 * different copy of the same line, which hides a new defect.
 * @returns Findings left after matching unchanged occurrences once each.
 */
async function check(
  baseRoot: string,
  candidateRoot: string,
  modulePaths: readonly string[],
  inspected?: readonly Finding[]
): Promise<Finding[]> {
  const byLine = Boolean(inspected)
  const fingerprint = ({file, line, rule, message, source}: Finding): string =>
    JSON.stringify([file, byLine && line, rule, message, source])
  const inheritedCounts = new Map<string, number>()
  // Ignored local copies are not part of the baseline, even if their text matches.
  const trackedBasePaths = new Set(git(baseRoot, 'ls-files', '-z').split('\0'))
  const existingPaths = modulePaths.filter(file => trackedBasePaths.has(file))
  const baseline = await inspect(baseRoot, existingPaths)
  for (const finding of baseline) {
    const identity = fingerprint(finding)
    inheritedCounts.set(identity, (inheritedCounts.get(identity) ?? 0) + 1)
  }

  const origins = new Map<string, (line: number) => number>()
  const candidateFindings = inspected ?? (await inspect(candidateRoot, modulePaths))
  return candidateFindings.filter(finding => {
    // This shortcut would compare the candidate's line number, so it cannot run by line.
    const ordinary = !byLine && finding.file !== inspector
    if (!trackedBasePaths.has(finding.file) || (ordinary && !inheritedCounts.has(fingerprint(finding)))) {
      return true
    }
    let origin = origins.get(finding.file)
    if (!origin) {
      origin = changedLines(baseRoot, candidateRoot, finding.file)
      origins.set(finding.file, origin)
    }
    if (origin(finding.line) === 0) {
      return true
    }
    const prior = priorInspectionFinding(finding, baseline, origin)
    const identity = fingerprint(prior === finding ? {...finding, line: origin(finding.line)} : prior)
    const remaining = inheritedCounts.get(identity) ?? 0
    if (remaining === 0) {
      return true
    }
    inheritedCounts.set(identity, remaining - 1)
    return false
  })
}

function requireWorktreeRoot(directory: string): string {
  const absolutePath = realpathSync(directory)
  const repositoryRoot = realpathSync(git(absolutePath, 'rev-parse', '--show-toplevel').trim())
  if (repositoryRoot !== absolutePath) {
    throw new Error(`Expected a worktree root: ${directory}`)
  }
  return repositoryRoot
}

/*
 * Baseline diagnostics come from disk but the diff starts at HEAD. A dirty
 * baseline would let uncommitted edits change which errors the gate accepts.
 */
function readBaseCommit(baseWorktreePath: string, candidateWorktreePath: string): string {
  if (baseWorktreePath === candidateWorktreePath) {
    throw new Error('The PR base must be a separate worktree')
  }
  if (git(baseWorktreePath, 'status', '--porcelain', '--untracked-files=normal')) {
    throw new Error('The PR base has tracked or untracked changes')
  }
  return git(baseWorktreePath, 'rev-parse', 'HEAD').trim()
}

/**
 * @param trackedPaths - NUL-separated Git output with whitespace preserved.
 * @returns JS and TS paths at every depth, including JSX and TSX.
 */
function changedModules(trackedPaths: string): string[] {
  return trackedPaths.split('\0').filter(file => /\.(?:[cm]?[jt]s|[jt]sx)$/u.test(file))
}

function listChangedModules(candidateWorktreePath: string, baseCommit: string): string[] {
  /*
   * Include staged additions and tracked edits. A rename is a new path and
   * cannot inherit diagnostics from the old location. Deleted files have no source.
   */
  const trackedPaths = git(
    candidateWorktreePath,
    'diff',
    '--name-only',
    '--no-renames',
    '--diff-filter=AMT',
    '-z',
    baseCommit,
    '--'
  )
  return changedModules(trackedPaths)
}

// Only listed rules are reported without failing, so an unclassified rule blocks.
// The strict ESLint set reports shadowing and nested ternaries under its own names.
const styleRules = new Set([
  'oxfmt',
  'no-shadow',
  'no-nested-ternary',
  '@typescript-eslint/no-shadow',
  ...style.map(code => `oxlint/${code}`)
])

// The fork owns the files that the saved upstream commit lacks. A missing commit fails the gate.
function ownedByFork(root: string, files: readonly string[]): readonly string[] {
  const commit = readFileSync(path.join(root, 'scripts/qa/language/upstream-base.txt'), 'utf8').trim()
  const upstream = new Set(git(root, 'ls-tree', '-r', '-z', '--name-only', commit).split('\0'))
  return files.filter(file => !upstream.has(file))
}

/*
 * An upstream sync also passes the findings that are new against the upstream commit. One counts
 * only when both lists hold it, so untouched upstream lines pass.
 */
function reportFindings(
  own: readonly string[],
  moduleCount: number,
  findings: readonly Finding[],
  upstream = findings
): void {
  const reported = new Set(upstream)
  const shared = findings.filter(finding => reported.has(finding))
  let blocking = 0
  for (const {file, line, rule, message} of shared) {
    // Formatting blocks in fork-owned files only, so upstream files stay easy to sync.
    const marker = styleRules.has(rule) && !(rule === 'oxfmt' && own.includes(file)) ? 'style: ' : ''
    blocking += marker ? 0 : 1
    process.stderr.write(`${marker}${file}:${String(line)} ${rule} ${message}\n`)
  }
  const styleCount = shared.length - blocking
  process.stdout.write(
    `${String(moduleCount)} changed files, ${String(blocking)} new diagnostics, ${String(styleCount)} style\n`
  )
  if (blocking > 0) {
    process.exitCode = 1
  }
}

if (import.meta.main) {
  const firstUserArgument = 2
  const [baseArgument = '', ...upstreamArguments] = process.argv.slice(firstUserArgument)
  if (baseArgument === '' || upstreamArguments.length > 1) {
    throw new Error('Usage: check.mts <clean-base-worktree> [<clean-upstream-worktree>]')
  }

  const baseWorktreePath = requireWorktreeRoot(baseArgument)
  const candidateWorktreePath = requireWorktreeRoot(process.cwd())
  const baseCommit = readBaseCommit(baseWorktreePath, candidateWorktreePath)
  const changedModulePaths = listChangedModules(candidateWorktreePath, baseCommit)
  // Type-aware Oxlint messages can differ between runs, so both baselines judge one inspection.
  const inspected =
    upstreamArguments.length > 0 ? await inspect(candidateWorktreePath, changedModulePaths) : undefined
  const findings = await check(baseWorktreePath, candidateWorktreePath, changedModulePaths, inspected)
  let upstreamFindings = findings
  // An upstream sync judges the same files against the upstream commit being merged, too.
  for (const upstreamPath of upstreamArguments.map(argument => requireWorktreeRoot(argument))) {
    readBaseCommit(upstreamPath, candidateWorktreePath)
    upstreamFindings = await check(upstreamPath, candidateWorktreePath, changedModulePaths, inspected)
  }
  const own = ownedByFork(candidateWorktreePath, changedModulePaths)
  reportFindings(own, changedModulePaths.length, findings, upstreamFindings)
}

export {changedModules, check}
