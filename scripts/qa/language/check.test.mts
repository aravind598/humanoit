import {changedModules, check} from './check.mts'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {lint, readOxlintReport} from './oxc.mts'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import modules from './modules.fixture.json' with {type: 'json'}
import path from 'node:path'
import process from 'node:process'
import ownStyle from './own-style.json' with {type: 'json'}
import style from './style.json' with {type: 'json'}
import test from 'node:test'
import {tmpdir} from 'node:os'
import {z} from 'zod'

const motionSuite = 'photo-studio/motion-budget.test.mjs'
const {candidates, inherited, inspection, nodeFixture} = modules
function fixtureDirectory(context: test.TestContext, prefix: string): string {
  const directory = mkdtempSync(path.join(tmpdir(), prefix))
  context.after(() => {
    rmSync(directory, {force: true, recursive: true})
  })
  return directory
}

await test('Oxlint distinguishes findings from broken or incomplete runs', () => {
  const expectedPair = 2
  const clean = {signal: null, status: 0, stderr: '', stdout: '{"number_of_files":1,"diagnostics":[]}'}
  assert.deepEqual(readOxlintReport(clean, 1), [])
  const issue = {code: 'rule', filename: 'sample.ts', labels: [], message: 'bad', severity: 'error'}
  const stdout = JSON.stringify({diagnostics: [issue], number_of_files: 1})
  assert.deepEqual(readOxlintReport({...clean, status: 1, stdout}, 1), [issue])
  assert.throws(() => readOxlintReport({...clean, status: 1}, 1), /without a rule error/u)
  assert.throws(() => readOxlintReport({...clean, stdout: 'bad config'}, 1), /Invalid Oxlint/u)
  assert.throws(() => readOxlintReport({...clean, stdout: '{}'}, 1), /number_of_files/u)
  assert.throws(() => readOxlintReport(clean, expectedPair), /1 of 2/u)
  assert.throws(() => readOxlintReport({...clean, signal: 'SIGTERM', status: null}, 1), /SIGTERM/u)
  assert.throws(() => readOxlintReport({...clean, error: new Error('timeout')}, 1), /Oxlint failed/u)
})

await test('nested source directories are checked and an empty diff selects nothing', () => {
  const files = ['src/private/api.js', 'src/output/feature.ts', 'src/generated/labels.mjs', 'vendor/ui.jsx']
  assert.deepEqual(changedModules([...files, 'README.md', ''].join('\0')), files)
  assert.deepEqual(changedModules(''), [])
})

await test('line shifts preserve old findings while new JS and TS errors fail', async context => {
  const base = fixtureDirectory(context, 'language-base-with-a-much-longer-checkout-name-')
  const root = fixtureDirectory(context, 'language-root-')
  for (const [directory, files] of Object.entries({[base]: inherited, [root]: candidates})) {
    for (const [file, contents] of Object.entries(files)) {
      writeFileSync(path.join(directory, file), contents)
    }
  }
  childProcess.execFileSync('git', ['init', '--quiet'], {cwd: base})
  childProcess.execFileSync('git', ['add', '--force', '--', ...Object.keys(inherited)], {cwd: base})
  assert.deepEqual(await check(base, root, []), [])

  const issues = await check(base, root, Object.keys(candidates))
  const hasFinding = (file: string, rule: string): boolean =>
    issues.some(issue => issue.file === file && issue.rule === rule)
  await context.test('type, lint and format findings retain their source', () => {
    assert.ok(issues.some(issue => issue.rule === 'oxlint/typescript(no-floating-promises)'))
    assert.ok(hasFinding('unreachable.js', 'oxlint/eslint(no-unreachable)'))
    assert.ok(hasFinding('unreachable.js', 'oxfmt'))
    assert.ok(hasFinding('move.js', 'TS7006'))
    assert.ok(issues.some(issue => issue.rule === '@typescript-eslint/no-unsafe-type-assertion'))
    assert.ok(!issues.some(issue => issue.file === 'valid.d.ts'))
    assert.ok(hasFinding('contract.d.ts', 'oxlint/import(no-named-export)'))
    assert.ok(hasFinding('broken.d.ts', 'TS2304'))
    assert.ok(hasFinding('any.js', 'jsdoc-any'))
  })
  await context.test('suppressions and moved lines remain visible', () => {
    for (const file of ['hidden.ts', 'ignored.js', 'unchecked.ts']) {
      assert.ok(hasFinding(file, '@typescript-eslint/ban-ts-comment'), file)
    }
    assert.ok(!issues.some(issue => issue.file === 'valid.js'))
    // New issues only: grouping on the unchanged old.js line and the TS7053 appended to long.js.
    const located = issues.map(issue => `${issue.file}:${String(issue.line)} ${issue.rule}`)
    const exact = located.filter(entry => /^(?:old\.js:2 |long\.js:\d+ TS7053$)/u.test(entry))
    assert.deepEqual(exact, ['long.js:5 TS7053', 'old.js:2 oxlint/import(group-exports)'])
    const rules = new Set(issues.map(issue => issue.rule))
    for (const rule of ['TS7006', 'TS2322', 'no-nested-ternary', '@typescript-eslint/no-explicit-any']) {
      assert.ok(rules.has(rule), rule)
    }
  })
})

await test('CLI requires a clean independent base and checks staged paths with spaces', async context => {
  const scratch = fixtureDirectory(context, 'language cli-')
  const base = path.join(scratch, 'base')
  const candidate = path.join(scratch, 'candidate')
  const checker = path.resolve(import.meta.dirname, 'check.mts')
  const git = (...args: readonly string[]): void => {
    childProcess.execFileSync('git', args, {cwd: scratch, stdio: 'pipe'})
  }
  const run = (...args: readonly string[]): childProcess.SpawnSyncReturns<string> =>
    childProcess.spawnSync(process.execPath, [checker, ...args], {cwd: candidate, encoding: 'utf8'})

  git('init', 'base')
  writeFileSync(path.join(base, '.gitignore'), 'src/output/\n')
  git('-C', base, 'add', '.gitignore')
  const identity = ['-c', 'user.email=test@example.invalid', '-c', 'user.name=Fixture']
  writeFileSync(path.join(base, 'legacy.js'), 'export const kept = 1\n')
  mkdirSync(path.join(base, 'src/conform'), {recursive: true})
  writeFileSync(path.join(base, 'src/conform/old.js'), 'export const kept = 1\n')
  writeFileSync(path.join(base, 'legacy.tsx'), 'export const kept = 1\n')
  git('-C', base, 'add', 'legacy.js', 'legacy.tsx', 'src/conform/old.js')
  git('-C', base, ...identity, '-c', 'commit.gpgSign=false', 'commit', '-m', 'Upstream')
  const upstream = childProcess.execFileSync('git', ['-C', base, 'rev-parse', 'HEAD'], {encoding: 'utf8'})
  mkdirSync(path.join(base, 'scripts/qa/language'), {recursive: true})
  writeFileSync(path.join(base, 'scripts/qa/language/upstream-base.txt'), upstream)
  git('-C', base, 'add', 'scripts')
  git('-C', base, ...identity, '-c', 'commit.gpgSign=false', 'commit', '-m', 'Baseline')
  git('clone', '--local', base, candidate)
  await context.test('missing and self-referential baselines fail, empty diff passes', () => {
    assert.match(run().stderr, /Usage:/u)
    assert.match(run(candidate).stderr, /separate worktree/u)
    const empty = run(base)
    assert.equal(empty.status, 0, empty.stderr)
    assert.match(empty.stdout, /0 changed files/u)
  })
  const stage = (file: string, source: string): childProcess.SpawnSyncReturns<string> => {
    writeFileSync(path.join(candidate, file), source)
    git('-C', candidate, 'add', '--', file)
    return run(base)
  }
  await context.test('style findings are printed without failing', () => {
    const styled = stage('styled.js', 'const a = 1\nconst b = 2\nexport {a, b}\n')
    assert.equal(styled.status, 0, styled.stderr)
    assert.match(styled.stderr, /^style: styled\.js:2 oxlint\/eslint\(one-var\)/mu)
    assert.match(styled.stdout, /^1 changed files, 0 new diagnostics, [1-9]\d* style$/mu)
  })
  await context.test('formatting fails in fork files and only reports in upstream files', () => {
    const kept = stage('legacy.js', 'export const kept = 1\nexport const added  = 2\n')
    assert.equal(kept.status, 0, kept.stderr)
    assert.match(kept.stderr, /^style: legacy\.js:2 oxfmt /mu)
    const own = stage('own.js', 'export const own  = 1\n')
    assert.equal(own.status, 1, own.stderr)
    assert.match(own.stderr, /^own\.js:1 oxfmt /mu)
    git('-C', candidate, 'rm', '--quiet', '--force', '--', 'own.js')
    git('-C', candidate, 'checkout', '--quiet', 'HEAD', '--', 'legacy.js')
  })
  await context.test('listed rules that recent merges did not hit block in fork files', () => {
    const kept = stage('legacy.js', 'export const kept = 1\nlet total = 0\ntotal++\nexport {total}\n')
    assert.match(kept.stderr, /^style: legacy\.js:3 oxlint\/eslint\(no-plusplus\) /mu)
    const own = stage('own.js', 'let total = 0\ntotal++\nexport {total}\n')
    assert.equal(own.status, 1, own.stderr)
    assert.match(own.stderr, /^own\.js:2 oxlint\/eslint\(no-plusplus\) /mu)
    git('-C', candidate, 'rm', '--quiet', '--force', '--', 'own.js')
    git('-C', candidate, 'checkout', '--quiet', 'HEAD', '--', 'legacy.js')
  })
  await context.test('calculation folders reject UI code in fork files', () => {
    const source = "import {panel} from '../app/panel.js'\nexport const size = [panel, window.innerWidth]\n"
    const own = stage('src/conform/own.js', source)
    assert.match(own.stderr, /^src\/conform\/own\.js:1 oxlint\/eslint\(no-restricted-imports\) /mu)
    assert.match(own.stderr, /^src\/conform\/own\.js:2 oxlint\/eslint\(no-restricted-globals\) /mu)
    git('-C', candidate, 'rm', '--quiet', '--force', '--', 'src/conform/own.js')
    const old = stage('src/conform/old.js', 'export const kept = 1\nexport const width = window.innerWidth\n')
    assert.match(old.stderr, /^style: src\/conform\/old\.js:2 oxlint\/eslint\(no-restricted-globals\) /mu)
    git('-C', candidate, 'checkout', '--quiet', 'HEAD', '--', 'src/conform/old.js')
  })
  await context.test('exact optional types block in fork files only', () => {
    const source = [
      '/** @param {{a?: string}} value */',
      'export const take = value => value',
      'export const sent = take({a: undefined})\n'
    ].join('\n')
    const kept = stage('legacy.js', `export const kept = 1\n${source}`)
    assert.match(kept.stderr, /^style: legacy\.js:4 TS2379 /mu)
    assert.match(stage('own.js', source).stderr, /^own\.js:3 TS2379 /mu)
    // An ordinary mismatch still blocks when the setting renames its error.
    const mixed = [
      '/** @param {{a?: string, b: string}} value */',
      'export const take = value => value',
      '/** @type {{a: undefined, b: number}} */',
      'const wrong = {a: undefined, b: 1}',
      'export const sent = take(wrong)\n'
    ].join('\n')
    assert.match(stage('legacy.js', `export const kept = 1\n${mixed}`).stderr, /^legacy\.js:6 TS2379 /mu)
    git('-C', candidate, 'rm', '--quiet', '--force', '--', 'own.js')
    git('-C', candidate, 'checkout', '--quiet', 'HEAD', '--', 'legacy.js')
  })
  await context.test('long functions block in fork files but not in fork tests', () => {
    const long = `export function sum() {\n  let total = 0\n${'  total += 1\n'.repeat(60)}  return total\n}\n`
    const rule = 'oxlint\\/eslint\\(max-lines-per-function\\) '
    assert.match(stage('long.js', long).stderr, new RegExp(`^long\\.js:1 ${rule}`, 'mu'))
    assert.match(stage('long.test.js', long).stderr, new RegExp(`^style: long\\.test\\.js:1 ${rule}`, 'mu'))
    git('-C', candidate, 'rm', '--quiet', '--force', '--', 'long.js', 'long.test.js')
  })
  await context.test('a smaller measured size is inherited and a larger one is not', () => {
    const branches = (count: number): string =>
      `export function pick(value) {\n${'  if (value) {\n    return 1\n  }\n'.repeat(count)}  return 0\n}\n`
    writeFileSync(path.join(base, 'sized.js'), branches(25))
    git('-C', base, 'add', 'sized.js')
    git('-C', base, ...identity, '-c', 'commit.gpgSign=false', 'commit', '-m', 'Sized')
    git('-C', candidate, 'pull', '--quiet', '--ff-only')
    const blocked = /^sized\.js:1 oxlint\/eslint\(complexity\) /mu
    assert.doesNotMatch(stage('sized.js', branches(23)).stderr, blocked)
    assert.match(stage('sized.js', branches(27)).stderr, blocked)
    git('-C', candidate, 'checkout', '--quiet', 'HEAD', '--', 'sized.js')
  })
  await context.test('hook rules check JSX and no other React rule does', () => {
    const hook = [
      "import {useState} from 'react'",
      'export function Panel({open}) {',
      '  if (open) {',
      '    useState(0)',
      '  }',
      '  return <b />',
      '}\n'
    ].join('\n')
    const panel = stage('panel.jsx', hook)
    assert.match(panel.stderr, /^panel\.jsx:4 oxlint\/react-hooks\(rules-of-hooks\) /mu)
    assert.doesNotMatch(panel.stderr, / oxlint\/react\(/u)
    git('-C', candidate, 'rm', '--quiet', '--force', '--', 'panel.jsx')
  })
  await context.test('both hook rules also block in upstream TSX', () => {
    const source = [
      'export const kept = 1',
      "import {useEffect, useState} from 'react'",
      'export function Panel({open}) {',
      '  if (open) {',
      '    useState(0)',
      '  }',
      '  useEffect(() => open(), [])',
      '}\n'
    ].join('\n')
    const panel = stage('legacy.tsx', source)
    assert.match(panel.stderr, /^legacy\.tsx:5 oxlint\/react-hooks\(rules-of-hooks\) /mu)
    assert.match(panel.stderr, /^legacy\.tsx:7 oxlint\/react-hooks\(exhaustive-deps\) /mu)
    git('-C', candidate, 'checkout', '--quiet', 'HEAD', '--', 'legacy.tsx')
  })
  await context.test('depth and default order block in fork files and only report upstream', () => {
    const source = [
      'export const kept = 1',
      'export function pick(first = 1, second) {',
      `  ${'if (second) {\n'.repeat(5)}return first`,
      `${'}\n'.repeat(5)}  return 0`,
      '}\n'
    ].join('\n')
    const own = stage('deep.js', source)
    const kept = stage('legacy.js', source)
    for (const rule of ['default-param-last', 'max-depth']) {
      assert.match(own.stderr, new RegExp(`^deep\\.js:\\d+ oxlint\\/eslint\\(${rule}\\) `, 'mu'))
      assert.match(kept.stderr, new RegExp(`^style: legacy\\.js:\\d+ oxlint\\/eslint\\(${rule}\\) `, 'mu'))
    }
    git('-C', candidate, 'rm', '--quiet', '--force', '--', 'deep.js')
    git('-C', candidate, 'checkout', '--quiet', 'HEAD', '--', 'legacy.js')
  })
  await context.test('shadowed names and nested ternaries only report', () => {
    const source = 'const a = 1\nexport const pick = a => (a ? (a > 1 ? 2 : 3) : 4)\nexport {a}\n'
    for (const file of ['shadow.js', 'shadow.ts']) {
      const result = stage(file, source)
      // Both Oxlint and the strict ESLint set report these, and neither may block.
      for (const rule of ['oxlint/eslint\\(no-shadow\\)', 'no-nested-ternary']) {
        assert.match(result.stderr, new RegExp(`^style: ${file.replace('.', '\\.')}:2 .*${rule}`, 'mu'))
      }
      assert.doesNotMatch(result.stderr, /^shadow\.[jt]s:\d+ \S*no-(?:shadow|nested-ternary)/mu)
      git('-C', candidate, 'rm', '--quiet', '--force', '--', file)
    }
  })
  await context.test('a blocking finding fails and both kinds are printed', () => {
    const mixed = stage('blocked.js', 'debugger\n')
    assert.equal(mixed.status, 1, mixed.stderr)
    assert.match(mixed.stderr, /^style: styled\.js:2 oxlint\/eslint\(one-var\)/mu)
    assert.match(mixed.stderr, /^blocked\.js:1 oxlint\/eslint\(no-debugger\)/mu)
    assert.match(mixed.stderr, /^blocked\.js:1 no-debugger /mu)
    assert.match(mixed.stdout, /^2 changed files, [1-9]\d* new diagnostics, [1-9]\d* style$/mu)
  })
  await context.test('suppressions and explicit any fail', () => {
    // Joined so this file does not carry the directives itself.
    const hidden = ['// oxlint', 'disable-next-line no-debugger\ndebugger\n// @ts', 'ignore\n'].join('-')
    const result = stage('hidden.js', `${hidden}/** @type {any} */\nexport const x = 1\n`)
    assert.equal(result.status, 1, result.stderr)
    for (const rule of ['lint-suppression', '@typescript-eslint/ban-ts-comment', 'jsdoc-any']) {
      assert.match(result.stderr, new RegExp(`^hidden\\.js:\\d+ ${rule} `, 'mu'))
    }
    // The directive starts on the second line of its comment.
    const spread = ['/*\n eslint', 'disable no-debugger\n */\ndebugger\n'].join('-')
    assert.match(stage('spread.js', spread).stderr, /^spread\.js:2 lint-suppression /mu)
    for (const tool of ['prettier', 'oxfmt']) {
      const directive = [`// ${tool}`, 'ignore\nexport const zed  = 1\n'].join('-')
      const skipped = stage(`${tool}.js`, directive)
      assert.match(skipped.stderr, new RegExp(`^${tool}\\.js:1 lint-suppression `, 'mu'))
    }
  })
  await context.test('ignored copies cannot hide staged errors', () => {
    mkdirSync(path.join(candidate, 'src', 'output'), {recursive: true})
    const modulePath = 'src/output/example file.ts'
    writeFileSync(path.join(candidate, modulePath), 'export const count: number = null\n')
    git('-C', candidate, 'add', '--force', '--', modulePath)
    // Even an identical ignored file on disk cannot make a new source file inherited.
    mkdirSync(path.join(base, 'src', 'output'), {recursive: true})
    writeFileSync(path.join(base, modulePath), 'export const count: number = null\n')
    const invalid = run(base)
    assert.equal(invalid.status, 1)
    assert.match(invalid.stderr, /^src\/output\/example file\.ts:1 TS2322/mu)
  })
  await context.test('dirty baselines fail', () => {
    writeFileSync(path.join(base, 'dirty.js'), 'export const stale = true\n')
    assert.match(run(base).stderr, /untracked changes/u)
    git('-C', base, 'add', 'dirty.js')
    assert.match(run(base).stderr, /tracked changes/u)
  })
})

await test('the style list names only known rules and no bug-catching sentinel', () => {
  const oxlint = path.resolve(import.meta.dirname, 'node_modules/oxlint/bin/oxlint')
  const output = childProcess.execFileSync(process.execPath, [oxlint, '--rules', '-f', 'json'], {
    encoding: 'utf8'
  })
  const rules = z.array(z.object({scope: z.string(), value: z.string()})).parse(JSON.parse(output))
  const known = new Set(rules.map(({scope, value}) => `${scope}(${value})`))
  assert.deepEqual(
    style.filter(code => !known.has(code)),
    []
  )
  // A longer list needs the owner's approval.
  assert.equal(style.length, 218)
  // The part of that list that stays report-only in fork files too.
  assert.equal(ownStyle.length, 64)
  assert.deepEqual(
    ownStyle.filter(code => !style.includes(code)),
    []
  )
  for (const code of [
    'import(no-cycle)',
    'eslint(no-var)',
    'eslint(prefer-const)',
    'eslint(no-empty)',
    'eslint(eqeqeq)',
    'typescript(return-await)',
    'eslint(curly)',
    'typescript(consistent-type-imports)',
    'typescript(no-floating-promises)',
    'typescript(no-unsafe-call)',
    'eslint(no-undef)',
    'typescript(ban-ts-comment)',
    'typescript(prefer-readonly-parameter-types)',
    'import(no-nodejs-modules)'
  ]) {
    assert.ok(known.has(code) && !style.includes(code), code)
  }
})

// The checker only reads worktrees and a diff from the base, so linear commits model a sync.
await test('a sync forgives only upstream lines, with or without Photo Studio', context => {
  const scratch = fixtureDirectory(context, 'language-sync-')
  const repo = path.join(scratch, 'repo')
  const identity = ['user.email=test@example.invalid', 'user.name=Fixture', 'commit.gpgSign=false']
  const git = (...args: readonly string[]): void => {
    const options = identity.flatMap(option => ['-c', option])
    childProcess.execFileSync('git', [...options, ...args], {cwd: repo, stdio: 'pipe'})
  }
  mkdirSync(repo)
  git('init')
  for (const [tree, files] of Object.entries(modules.sync.trees)) {
    for (const [file, source] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(repo, file)), {recursive: true})
      writeFileSync(path.join(repo, file), source)
    }
    git('add', '--all')
    git('commit', '-m', tree)
    git('worktree', 'add', '--detach', `../${tree}`)
  }
  // The checker reads the saved commit from the candidate to tell which files the fork owns.
  const saved = path.join(scratch, 'candidate', 'scripts/qa/language')
  mkdirSync(saved, {recursive: true})
  writeFileSync(path.join(saved, 'upstream-base.txt'), 'HEAD\n')
  const checker = path.resolve(import.meta.dirname, 'check.mts')
  const run = (...trees: readonly string[]): childProcess.SpawnSyncReturns<string> =>
    childProcess.spawnSync(process.execPath, [checker, ...trees], {
      cwd: path.join(scratch, 'candidate'),
      encoding: 'utf8'
    })
  const [alone, both] = [run('../fork'), run('../fork', '../upstream')]
  const reported = /^\S+ (?:TS\d+|@typescript-eslint\/(?:ban-ts-comment|no-explicit-any))/gmu
  assert.deepEqual(alone.stderr.match(reported), modules.sync.alone)
  assert.deepEqual(both.stderr.match(reported), modules.sync.shared)
  // Upstream's own style findings leave the list and the total.
  assert.match(alone.stderr, /^style: use\.ts:3 /mu)
  assert.doesNotMatch(both.stderr, /^style: use\.ts:3 /mu)
  const styleLines = both.stderr.match(/^style: /gmu) ?? []
  assert.ok(both.stdout.endsWith(` ${String(styleLines.length)} style\n`), both.stdout)
  assert.match(run('../fork', '../upstream', '../upstream').stderr, /Usage:/u)
  writeFileSync(path.join(scratch, 'upstream', 'dirty.js'), '')
  assert.match(run('../fork', '../upstream').stderr, /untracked changes/u)
})

function writeNodeFixture(root: string, suite: string): readonly string[] {
  for (const [file, source] of Object.entries(nodeFixture.sources)) {
    mkdirSync(path.dirname(path.join(root, file)), {recursive: true})
    writeFileSync(path.join(root, file), source)
  }
  const sample = nodeFixture.sources['photo-studio/photo.test.mjs']
  writeFileSync(path.join(root, motionSuite), sample.replace('new AbortController()', ''))
  return ['src/app/photo-studio.js', suite]
}

type Findings = ReturnType<typeof lint>
function lintSample(ctx: test.TestContext, files: readonly string[], text: string): [string, Findings] {
  const root = fixtureDirectory(ctx, 'policy-')
  writeNodeFixture(root, motionSuite)
  for (const file of files) {
    mkdirSync(path.dirname(path.join(root, file)), {recursive: true})
    writeFileSync(path.join(root, file), text)
  }
  const findings = lint(root, files)
  assert.equal(existsSync(path.join(root, '.humanoit-review.json')), false)
  return [root, findings]
}
function lintScope(ctx: test.TestContext, files: readonly string[], text: string): Map<string, Set<string>> {
  const [root, findings] = lintSample(ctx, files, text)
  const results = new Map<string, Set<string>>()
  for (const file of files) {
    const issues = findings.get(path.join(root, file)) ?? []
    const codes = new Set(issues.map(({code}: {readonly code: string}) => code))
    assert.ok(codes.has('typescript(no-floating-promises)'), file)
    results.set(file, codes)
  }
  return results
}

await test('review staging preserves existing configs even after a partial setup failure', context => {
  const root = fixtureDirectory(context, 'preserve-')
  const policy = path.join(root, '.humanoit-review.json')
  const project = path.join(root, 'tsconfig.json')
  const audit = 'scripts/package-audit.mjs'
  mkdirSync(path.join(root, 'scripts'))
  writeFileSync(path.join(root, audit), '')
  writeFileSync(project, 'caller project')
  assert.throws(() => lint(root, [audit]), {code: 'EEXIST'})
  assert.equal(readFileSync(project, 'utf8'), 'caller project')
  assert.equal(existsSync(policy), false)
  writeFileSync(policy, 'caller policy')
  assert.throws(() => lint(root, [audit]), {code: 'EEXIST'})
  assert.equal(readFileSync(policy, 'utf8'), 'caller policy')
})

function undefinedNames(issues: readonly {readonly code: string; readonly message: string}[]): string[] {
  return issues.filter(issue => issue.code === 'eslint(no-undef)').map(issue => issue.message)
}

function verifyPhoto(root: string, suite: string): void {
  const findings = lint(root, writeNodeFixture(root, suite))
  const browser = findings.get(path.join(root, 'src/app/photo-studio.js'))
  const node = findings.get(path.join(root, suite))
  assert.ok(browser && node)
  assert.deepEqual(undefinedNames(browser), ["'unknownName' is not defined."])
  assert.deepEqual(undefinedNames(node), ["'document' is not defined."])
  assert.ok(browser.some(({code}: {readonly code: string}) => code === 'typescript(no-floating-promises)'))
  const unsafeCalls = node.filter(({code}: {readonly code: string}) => code === 'typescript(no-unsafe-call)')
  assert.equal(unsafeCalls.length, 1)
  const deliberateUnsafeCall = 6
  assert.ok(unsafeCalls[0])
  assert.ok(unsafeCalls[0].labels[0])
  assert.equal(unsafeCalls[0].labels[0].span.line, deliberateUnsafeCall)
  const codes = new Set(node.map(({code}: {readonly code: string}) => code))
  assert.ok(!codes.has('node(no-top-level-await)'))
}

await test('Photo Studio resolves Node tests without leaking globals or masking unsafe calls', context => {
  verifyPhoto(fixtureDirectory(context, 'photo-policy-'), 'photo-studio/photo.test.mjs')
  verifyPhoto(fixtureDirectory(context, 'motion-policy-'), motionSuite)
})

await test('the Photo Studio callback bridge policy stops at the browser host', context => {
  const host = 'src/app/photo-studio.js'
  const local = ['import(exports-last)', 'eslint(no-undef)']
  for (const [file, codes] of lintScope(context, [host, 'src/app/other.js'], modules.callback)) {
    for (const code of local) {
      assert.equal(codes.has(code), file !== host, code)
    }
  }
})

await test('Node imports, host syntax and types are limited to exact paths', context => {
  for (const fixture of [nodeFixture, modules.previewHost, modules.mapBaker, modules.mcpPreloads]) {
    const expected = new Map(Object.entries(fixture.expected))
    const files = [...expected.keys()].flatMap(file => [file, `nested/${file}`])
    const [root, findings] = lintSample(context, files, fixture.source)
    for (const file of files) {
      const actual = new Set<number>()
      const issues = findings.get(path.join(root, file)) ?? []
      if (fixture === modules.mcpPreloads) {
        // A sibling outside the type project can also flag the same line as an unsafe call.
        assert.equal(
          issues.some(({code}: {readonly code: string}) => code === 'node(no-sync)'),
          file !== 'tests/platform/mcp-lifecycle-hook.mjs',
          file
        )
      }
      for (const issue of issues) {
        if (fixture.rules.includes(issue.code) && issue.labels[0]) {
          actual.add(issue.labels[0].span.line)
        }
      }
      assert.deepEqual(actual, new Set(expected.get(file) ?? fixture.nested), file)
    }
  }
})

// Findings in the candidate when the base holds only `before`.
async function compare(
  context: test.TestContext,
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>
): Promise<string[]> {
  const base = fixtureDirectory(context, 'compare-base-')
  const root = fixtureDirectory(context, 'compare-root-')
  for (const [directory, files] of Object.entries({[base]: before, [root]: after})) {
    for (const [file, contents] of Object.entries(files)) {
      writeFileSync(path.join(directory, file), contents)
    }
  }
  childProcess.execFileSync('git', ['init', '--quiet'], {cwd: base})
  childProcess.execFileSync('git', ['add', '--force', '--', ...Object.keys(before)], {cwd: base})
  const issues = await check(base, root, Object.keys(after))
  return issues.map(issue => `${issue.file}:${String(issue.line)} ${issue.rule}`)
}

await test('literal members printed in another order stay old, but a new member does not', async context => {
  const table = (keys: string): string =>
    [
      '/**\n * @template {string} K\n * @param {K[]} keys\n * @returns {{[P in K]: P}}\n */',
      'const make = keys => Object.fromEntries(keys.map(key => [key, key]))',
      `const table = make(${keys})`,
      '/** @param {string} name */\nexport const read = name => table[name]\n'
    ].join('\n')
  const before = {'table.js': table("['x', 'y']")}
  // Checking this file first makes TypeScript create "y" before "x".
  const earlier = "export const first = /** @type {'y'} */ ('y')\n"
  const reordered = await compare(context, before, {'first.js': earlier, ...before})
  assert.ok(!reordered.includes('table.js:9 TS7053'))
  const changed = await compare(context, before, {'table.js': table("['x', 'z']")})
  assert.ok(changed.includes('table.js:9 TS7053'))
})

await test('a shortened type printed differently stays old, but a new finding does not', async context => {
  const rule = 'oxlint/typescript(restrict-plus-operands)'
  const members = Array.from({length: 12}, (_, index) => `{member${String(index)}: string}`)
  const declare = (types: readonly string[]): string => `export declare const shape: ${types.join(' | ')}\n`
  const use = "import {shape} from './shape.ts'\nexport const joined = shape + 'x'\n"
  const findings = async (from: string, to: string, source = use): Promise<string[]> => {
    const before = {'shape.ts': from, 'use.ts': use}
    const issues = await compare(context, before, {'shape.ts': to, 'use.ts': source})
    return issues.filter(issue => issue.endsWith(rule))
  }
  // Reversing the declaration changes which members Oxlint prints, as a different run can.
  const [first, second] = [declare(members), declare(members.toReversed())]
  assert.deepEqual(await findings(first, second), [])
  assert.deepEqual(await findings(first, second, `${use}export const again = shape + 'x'\n`), [
    `use.ts:3 ${rule}`
  ])
  assert.deepEqual(await findings(declare(['string']), first), [`use.ts:2 ${rule}`])
})

await test('only the shortened type is ignored in an unquoted Oxlint message', async context => {
  const members = Array.from({length: 12}, (_, index) => `{member${String(index)}: string}`)
  const use = "import {take, value} from './shape.ts'\ntake(value)\n"
  const shape = (types: readonly string[], value: string): Record<string, string> => ({
    'shape.ts': `export declare function take(value: ${types.join(' | ')}): void\nexport declare const value: ${value}\n`,
    'use.ts': use
  })
  const findings = async (after: Readonly<Record<string, string>>): Promise<string[]> => {
    const issues = await compare(context, shape(members, 'any'), after)
    return issues.filter(issue => issue.endsWith('oxlint/typescript(no-unsafe-argument)'))
  }
  assert.deepEqual(await findings(shape(members.toReversed(), 'any')), [])
  // An unresolved type changes "type any" to "type error typed", outside the shortened text.
  assert.deepEqual(await findings(shape(members, 'Missing')), [
    'use.ts:2 oxlint/typescript(no-unsafe-argument)'
  ])
})

await test('a shortened finding stays old when moved, but not at another line or column', async context => {
  const members = Array.from({length: 12}, (_, index) => `{someRatherLongMemberName${String(index)}: string}`)
  const long = members.join(' | ')
  const lines = (first: string, second: string): string =>
    [
      `/** @param {${first}} v */`,
      'export function f(v) {',
      "  return v + 'x'",
      '}',
      `/** @param {${second}} v */`,
      'export function g(v) {',
      "  return v + 'x'",
      '}\n'
    ].join('\n')
  const columns = (first: string, second: string): string =>
    [
      '/**',
      ` * @param {${first}} a`,
      ` * @param {${second}} b`,
      ' */',
      "export const h = (a, b) => [a + 'x', b + 'y']\n"
    ].join('\n')
  const findings = async (before: string, after: string): Promise<string[]> => {
    const issues = await compare(context, {'use.js': before}, {'use.js': after})
    return issues.filter(issue => issue.endsWith('oxlint/typescript(restrict-plus-operands)'))
  }
  const before = lines(long, 'string')
  assert.deepEqual(await findings(before, `// moved\n\n${before}`), [])
  assert.deepEqual(await findings(before, lines('string', long)), [
    'use.js:7 oxlint/typescript(restrict-plus-operands)'
  ])
  assert.deepEqual(await findings(columns(long, 'string'), columns('string', long)), [
    'use.js:5 oxlint/typescript(restrict-plus-operands)'
  ])
})

const {header, branch, tail} = inspection
const source = (count: number): string => header + branch.repeat(count) + tail
const inspectorTests = []
for (const {name, path: directory, before, after, expected, prefix} of inspection.cases) {
  const run = test(`inspector legacy metrics: ${name}`, async context => {
    const base = fixtureDirectory(context, 'before-')
    const root = fixtureDirectory(context, 'after-')
    const file = `${directory}/inspect-glb.mjs`
    for (const target of [base, root]) {
      writeNodeFixture(target, motionSuite)
      mkdirSync(path.join(target, directory), {recursive: true})
    }
    writeFileSync(path.join(base, file), source(before))
    writeFileSync(path.join(root, file), prefix + source(after))
    childProcess.execFileSync('git', ['init', '--quiet'], {cwd: base})
    childProcess.execFileSync('git', ['add', '--force', '--', file], {cwd: base})
    const issues = await check(base, root, [file])
    const actual = issues.map(issue => issue.rule).filter(rule => inspection.rules.includes(rule))
    assert.deepEqual(new Set(actual), new Set(expected))
  })
  inspectorTests.push(run)
}
await Promise.all(inspectorTests)
