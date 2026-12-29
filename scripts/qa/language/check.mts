import {changedLines, formatting, lint as oxlint} from './oxc.mts'
import {ESLint} from 'eslint'
import {defineConfig} from 'eslint/config'
import {execFileSync} from 'node:child_process'
import globals from 'globals'
import js from '@eslint/js'
import path from 'node:path'
import {readFileSync, realpathSync} from 'node:fs'
import ownStyle from './own-style.json' with {type: 'json'}
import style from './style.json' with {type: 'json'}
import ts from 'typescript'
import tseslint from 'typescript-eslint'

// Comments that would hide a lint or formatting finding.
const suppression = /(?:\/\/|\/\*)\s*(?:(?:es|ox)lint-disable|(?:prettier|oxfmt)-ignore)/gu

/** A diagnostic on a one-based line in a repository-relative file. Only Oxlint sets a column. */
interface Finding {
  readonly file: string
  readonly line: number
  readonly column?: number
  readonly rule: string
  readonly message: string
  readonly source: string
}

function git(worktreePath: string, ...args: readonly string[]): string {
  return execFileSync('git', ['-C', worktreePath, ...args], {encoding: 'utf8'})
}

function createTypeProgram(root: string, files: readonly string[], exact = true): ts.Program {
  const program = ts.createProgram(
    files.map(file => path.resolve(root, file)),
    {
      allowImportingTsExtensions: true,
      allowJs: true,
      checkJs: true,
      exactOptionalPropertyTypes: exact,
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
      // Print union and literal members in one order whichever files are in the program.
      stableTypeOrdering: true,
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

type Reporter = (line: number, rule: string, message: string, column?: number) => void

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
    const report: Reporter = (line, rule, text, column = 0) => {
      // Match diagnostics across checkouts with different absolute paths.
      const message = text.replaceAll(rootPrefix, '<root>')
      findings.push({column, file, line, message, rule, source: lines[line - 1] ?? ''})
    }
    // Oxlint honours inline directives, so a new one would otherwise hide its finding.
    // The whole text is searched because a directive can start on a later line of its comment.
    for (const match of source.text.matchAll(suppression)) {
      const {line} = source.getLineAndCharacterOfPosition(match.index + match[0].length)
      report(line + 1, 'lint-suppression', 'Remove the lint suppression comment')
    }
    for (const issue of diagnostics.get(absolute) ?? []) {
      const [label = {span: {column: 0, line: 1}}] = issue.labels
      report(label.span.line, `oxlint/${issue.code}`, issue.message, label.span.column)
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

// Rules whose message carries a measured size, so a smaller size is an improvement.
const size = /(?<=complexity of |too many lines \(|nested too deeply \()\d+/u

function priorLargerFinding(finding: Finding, baseline: readonly Finding[]): Finding {
  const current = size.exec(finding.message)
  const prior = baseline.find(
    item =>
      item.file === finding.file &&
      item.rule === finding.rule &&
      item.source === finding.source &&
      item.line === finding.line &&
      item.message.replace(size, '') === finding.message.replace(size, '')
  )
  return current && prior && Number(current[0]) < Number(size.exec(prior.message)?.[0]) ? prior : finding
}

// Type-aware Oxlint shortens long types, and the part it keeps differs between equal runs.
// Matches only that type text: quoted, or ending an unquoted "parameter of type" message.
const shortened = /(?<=of type '|parameter of type )[^'\n]*(?:\.\.\. \d+ more \.\.\.|\| \.\.\.)[^'\n]*/gu
const stableText = ({rule, message}: Finding): string =>
  rule.startsWith('oxlint') ? message.replaceAll(shortened, '') : message
// Without its type, a shortened message names too little: it must also sit at the same position.
function fingerprint(finding: Finding, byLine: boolean): string {
  const {file, line, column, rule, message, source} = finding
  const text = stableText(finding)
  const place = text === message ? byLine && line : [line, column]
  return JSON.stringify([file, place, rule, text, source])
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
  const inheritedCounts = new Map<string, number>()
  // Ignored local copies are not part of the baseline, even if their text matches.
  const trackedBasePaths = new Set(git(baseRoot, 'ls-files', '-z').split('\0'))
  const existingPaths = modulePaths.filter(file => trackedBasePaths.has(file))
  const baseline = await inspect(baseRoot, existingPaths)
  for (const finding of baseline) {
    const identity = fingerprint(finding, byLine)
    inheritedCounts.set(identity, (inheritedCounts.get(identity) ?? 0) + 1)
  }

  const origins = new Map<string, (line: number) => number>()
  const candidateFindings = inspected ?? (await inspect(candidateRoot, modulePaths))
  return candidateFindings.filter(finding => {
    // This shortcut would compare the candidate's line number, so it cannot run by position.
    const ordinary = !byLine && !size.test(finding.message) && stableText(finding) === finding.message
    if (
      !trackedBasePaths.has(finding.file) ||
      (ordinary && !inheritedCounts.has(fingerprint(finding, byLine)))
    ) {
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
    const original = {...finding, line: origin(finding.line)}
    let identity = fingerprint(original, byLine)
    if ((inheritedCounts.get(identity) ?? 0) === 0) {
      identity = fingerprint(priorLargerFinding(original, baseline), byLine)
    }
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

// These two guard the fork's calculation folders. Upstream files there already use the browser.
const forkOnly = /^oxlint\/eslint\(no-restricted-(?:globals|imports)\)$/u

// The other listed rules block on new lines in fork-owned files: not hit in recent merges, or worth the cost.
const ownStyleRules = new Set(ownStyle.map(code => `oxlint/${code}`))
function blocksInFork(rule: string, file: string): boolean {
  // Long test functions are mostly tables of cases.
  if (rule === 'oxlint/eslint(max-lines-per-function)' && /^tests\/|\.test\.[cm]?[jt]sx?$/u.test(file)) {
    return false
  }
  return rule === 'oxfmt' || (rule.startsWith('oxlint/') && !ownStyleRules.has(rule))
}

// Upstream files owe only the type errors they would have without exactOptionalPropertyTypes.
function exactOnly(root: string, files: readonly string[], findings: readonly Finding[]): readonly Finding[] {
  const typed = findings.filter(finding => finding.rule.startsWith('TS') && files.includes(finding.file))
  if (typed.length === 0) {
    return []
  }
  const program = createTypeProgram(root, files, false)
  return typed.filter(({file, line}) => {
    // By line alone: the setting can change the code of an error that exists without it.
    const loose: number[] = []
    const source = program.getSourceFile(path.resolve(root, file))
    if (source) {
      reportTypes(program, source, at => {
        loose.push(at)
      })
    }
    return !loose.includes(line)
  })
}

/*
 * An upstream sync also passes the findings that are new against the upstream commit. One counts
 * only when both lists hold it, so untouched upstream lines pass.
 */
function reportFindings(
  own: readonly string[],
  relaxed: readonly Finding[],
  moduleCount: number,
  findings: readonly Finding[],
  upstream = findings
): void {
  const reported = new Set(upstream)
  const shared = findings.filter(finding => reported.has(finding))
  let blocking = 0
  for (const finding of shared) {
    const {file, line, rule, message} = finding
    // Upstream files keep every style rule report-only, so they stay easy to sync.
    const style = styleRules.has(rule) && !(own.includes(file) && blocksInFork(rule, file))
    const upstreamUi = forkOnly.test(rule) && !own.includes(file)
    const marker = style || upstreamUi || relaxed.includes(finding) ? 'style: ' : ''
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
  const upstreamModules = changedModulePaths.filter(file => !own.includes(file))
  const relaxed = exactOnly(candidateWorktreePath, upstreamModules, findings)
  reportFindings(own, relaxed, changedModulePaths.length, findings, upstreamFindings)
}

export {changedModules, check}
