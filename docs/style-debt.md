# Style checks the repository does not meet yet

Style findings [report without blocking](fork-compatibility.md#language-checks-items-5-6-and-9), except for the rules that block on new lines in the fork's own files. This page records the debt so that each fix can be planned as its own small change. Most of these files come from upstream, so weigh upstream compatibility before fixing them.

Measured on main commit `2792a85` with Oxlint 1.99.0 and Oxfmt 0.84.0 over 2559 tracked JS and TS files, with the path exceptions in `oxlint.json` ignored:

- Oxfmt would change **2510 files**.
- The Oxlint rules in [the style list](../scripts/qa/language/style.json) that have findings are in the table below. Listed rules that are not in the table are met.

The strict ESLint rules and type checking block, so they are not style and are not listed.

## Refresh the numbers

From the repository root, use Bash, Git, npm and Node 24. Start with a clean checkout. The recipe reads the Git index, copies the tracked files into a unique directory and installs the pinned review tools there. Only that copy loses the path overrides. The [language helpers](../scripts/qa/language/oxc.mts) stage their own configs and check each batch.

The command prints the module and formatter counts followed by the table rows. To keep the report, redirect the closing `)` to a new file outside the checkout. The temporary directory is removed on exit, including errors and handled interruptions.

```bash
(
set -eu
test -z "$(git rev-parse --show-prefix)"
git diff --quiet
for file in tsconfig.json .humanoit-review.json; do
  if [[ -e "$file" || -L "$file" ]]; then
    printf 'Leave existing %s in place. Use a clean checkout.\n' "$file" >&2
    exit 1
  fi
done

root=$PWD
work=$(mktemp -d .style-debt.XXXXXXXX)
cleanup() {
  status=$?
  trap - EXIT
  trap '' HUP INT TERM
  if ! { cd "$root" && [[ $work == .style-debt.???????? && ! -L $work ]] && rm -r -- "$work"; }; then
    printf 'Check the temporary directory %s\n' "$work" >&2
    if (( status == 0 )); then status=1; fi
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

git ls-files -z -- '*.js' '*.mjs' '*.cjs' '*.jsx' '*.ts' '*.mts' '*.cts' '*.tsx' > "$work/modules"
git -c core.autocrlf=false checkout-index --all --prefix="$work/tree/"
cd "$work/tree"
npm ci --ignore-scripts --no-audit --no-fund --prefix scripts/qa/language >&2
GOMAXPROCS=4 RAYON_NUM_THREADS=4 node --input-type=module <<'NODE'
import {readFileSync, writeFileSync} from 'node:fs'
import {formatting, lint} from './scripts/qa/language/oxc.mts'
import policy from './scripts/qa/language/oxlint.json' with {type: 'json'}
import codes from './scripts/qa/language/style.json' with {type: 'json'}

// Only the disposable copy measures all rules without path overrides.
delete policy.overrides
writeFileSync('scripts/qa/language/oxlint.json', JSON.stringify(policy))
const modules = readFileSync('../modules', 'utf8').split('\0').filter(Boolean)
if (!modules.length) throw Error('No tracked modules')
const style = new Set(codes)
const rules = new Map()
let different = 0
// Bound both the command length and the size of each JSON report.
const batch = 128
for (let start = 0; start < modules.length; start += batch) {
  const results = lint(process.cwd(), modules.slice(start, start + batch))
  for (const [file, issues] of results) {
    if ((await formatting(file, readFileSync(file, 'utf8'))).length) different++
    for (const {code} of issues) {
      if (!style.has(code)) continue
      const rule = rules.get(code) ?? {count: 0, files: new Set()}
      rule.count++
      rule.files.add(file)
      rules.set(code, rule)
    }
  }
}
console.log('Tracked modules:', modules.length, 'Oxfmt would change:', different)
for (const [code, {count, files}] of [...rules].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))) {
  console.log('| `' + code + '` | ' + count + ' | ' + files.size + ' |')
}
NODE
)
```

## Unmet Oxlint style rules

| Rule | Findings | Files |
| --- | ---: | ---: |
| `eslint(no-magic-numbers)` | 189578 | 2372 |
| `eslint(id-length)` | 57225 | 2260 |
| `eslint(one-var)` | 49603 | 2417 |
| `eslint(sort-keys)` | 12332 | 2174 |
| `eslint(no-ternary)` | 11638 | 1722 |
| `eslint(func-style)` | 9876 | 2089 |
| `eslint(sort-vars)` | 8646 | 1715 |
| `eslint(no-plusplus)` | 7565 | 1399 |
| `eslint(max-statements)` | 6447 | 2044 |
| `oxc(no-optional-chaining)` | 6309 | 1182 |
| `eslint(sort-imports)` | 6171 | 1797 |
| `eslint(capitalized-comments)` | 6157 | 1579 |
| `eslint(prefer-template)` | 5721 | 1246 |
| `import(no-relative-parent-imports)` | 5710 | 1682 |
| `import(no-named-export)` | 4478 | 1581 |
| `oxc(no-rest-spread-properties)` | 4328 | 1162 |
| `unicorn(no-null)` | 4104 | 1144 |
| `import(group-exports)` | 3813 | 980 |
| `oxc(no-async-await)` | 3604 | 951 |
| `unicorn(throw-new-error)` | 3126 | 802 |
| `unicorn(numeric-separators-style)` | 2484 | 716 |
| `eslint(no-continue)` | 2379 | 780 |
| `eslint(max-params)` | 2203 | 1003 |
| `eslint(init-declarations)` | 2178 | 704 |
| `unicorn(prefer-spread)` | 1789 | 727 |
| `eslint(no-undefined)` | 1762 | 744 |
| `import(exports-last)` | 1679 | 591 |
| `eslint(prefer-destructuring)` | 1417 | 707 |
| `eslint(no-multi-assign)` | 1295 | 476 |
| `eslint(max-lines-per-function)` | 1173 | 780 |
| `unicorn(no-await-expression-member)` | 1151 | 264 |
| `unicorn(explicit-length-check)` | 1057 | 552 |
| `unicorn(prefer-global-this)` | 828 | 233 |
| `eslint(vars-on-top)` | 822 | 2 |
| `eslint(complexity)` | 778 | 565 |
| `unicorn(max-nested-calls)` | 706 | 278 |
| `unicorn(consistent-function-scoping)` | 694 | 461 |
| `unicorn(no-zero-fractions)` | 652 | 250 |
| `unicorn(consistent-assert)` | 619 | 118 |
| `import(prefer-default-export)` | 568 | 568 |
| `typescript(dot-notation)` | 523 | 2 |
| `eslint(max-depth)` | 483 | 197 |
| `eslint(prefer-named-capture-group)` | 386 | 193 |
| `unicorn(number-literal-case)` | 376 | 126 |
| `eslint(no-underscore-dangle)` | 355 | 7 |
| `unicorn(catch-error-name)` | 334 | 153 |
| `unicorn(no-array-for-each)` | 304 | 201 |
| `import(newline-after-import)` | 242 | 230 |
| `promise(avoid-new)` | 241 | 170 |
| `eslint(no-negated-condition)` | 205 | 144 |
| `unicorn(no-negated-condition)` | 205 | 144 |
| `import(max-dependencies)` | 198 | 198 |
| `promise(prefer-await-to-then)` | 188 | 99 |
| `eslint(no-inline-comments)` | 187 | 107 |
| `unicorn(import-style)` | 181 | 181 |
| `import(no-namespace)` | 179 | 154 |
| `eslint(max-lines)` | 156 | 156 |
| `eslint(default-param-last)` | 113 | 73 |
| `unicorn(switch-case-braces)` | 101 | 16 |
| `unicorn(consistent-existence-index-check)` | 91 | 73 |
| `unicorn(prefer-modern-math-apis)` | 83 | 58 |
| `typescript(prefer-for-of)` | 63 | 45 |
| `unicorn(no-unreadable-array-destructuring)` | 59 | 33 |
| `unicorn(no-array-reduce)` | 56 | 50 |
| `promise(prefer-await-to-callbacks)` | 46 | 38 |
| `unicorn(prefer-export-from)` | 46 | 28 |
| `unicorn(filename-case)` | 38 | 38 |
| `unicorn(prefer-string-replace-all)` | 38 | 30 |
| `unicorn(prefer-string-raw)` | 35 | 16 |
| `unicorn(prefer-ternary)` | 35 | 26 |
| `unicorn(relative-url-style)` | 34 | 30 |
| `eslint(func-names)` | 32 | 25 |
| `unicorn(no-hex-escape)` | 30 | 11 |
| `unicorn(no-useless-undefined)` | 29 | 27 |
| `unicorn(no-typeof-undefined)` | 28 | 2 |
| `eslint(prefer-exponentiation-operator)` | 27 | 22 |
| `jsdoc(require-returns)` | 23 | 15 |
| `unicorn(prefer-optional-catch-binding)` | 22 | 2 |
| `jsdoc(require-param)` | 19 | 15 |
| `unicorn(prefer-import-meta-properties)` | 18 | 17 |
| `unicorn(prefer-query-selector)` | 18 | 10 |
| `unicorn(require-array-join-separator)` | 18 | 13 |
| `typescript(prefer-regexp-exec)` | 16 | 14 |
| `unicorn(escape-case)` | 16 | 13 |
| `unicorn(prefer-top-level-await)` | 14 | 12 |
| `eslint(class-methods-use-this)` | 13 | 11 |
| `unicorn(no-immediate-mutation)` | 13 | 13 |
| `unicorn(no-lonely-if)` | 13 | 11 |
| `eslint(max-classes-per-file)` | 12 | 12 |
| `typescript(explicit-member-accessibility)` | 12 | 1 |
| `typescript(prefer-string-starts-ends-with)` | 10 | 7 |
| `eslint(no-labels)` | 9 | 3 |
| `import(no-default-export)` | 9 | 9 |
| `unicorn(prefer-dom-node-append)` | 9 | 8 |
| `unicorn(prefer-dom-node-dataset)` | 9 | 6 |
| `unicorn(prefer-single-call)` | 9 | 9 |
| `eslint(no-lone-blocks)` | 8 | 2 |
| `jsdoc(require-param-description)` | 8 | 2 |
| `unicorn(prefer-native-coercion-functions)` | 8 | 6 |
| `unicorn(no-this-assignment)` | 7 | 5 |
| `jsdoc(require-property-description)` | 6 | 1 |
| `unicorn(no-magic-array-flat-depth)` | 6 | 6 |
| `unicorn(prefer-at)` | 6 | 6 |
| `eslint(logical-assignment-operators)` | 5 | 5 |
| `eslint(no-duplicate-imports)` | 5 | 5 |
| `eslint(no-lonely-if)` | 4 | 2 |
| `import(no-duplicates)` | 3 | 3 |
| `jsdoc(require-returns-description)` | 3 | 2 |
| `unicorn(prefer-negative-index)` | 3 | 3 |
| `unicorn(text-encoding-identifier-case)` | 3 | 3 |
| `eslint(arrow-body-style)` | 2 | 2 |
| `eslint(object-shorthand)` | 2 | 2 |
| `eslint(operator-assignment)` | 2 | 2 |
| `eslint(prefer-arrow-callback)` | 2 | 2 |
| `eslint(prefer-object-spread)` | 2 | 2 |
| `eslint(symbol-description)` | 2 | 2 |
| `import(consistent-type-specifier-style)` | 2 | 2 |
| `import(unambiguous)` | 2 | 2 |
| `unicorn(prefer-math-min-max)` | 2 | 2 |
| `unicorn(prefer-modern-dom-apis)` | 2 | 2 |
| `unicorn(prefer-type-error)` | 2 | 2 |
| `eslint(no-useless-concat)` | 1 | 1 |
| `import(no-anonymous-default-export)` | 1 | 1 |
| `promise(no-nesting)` | 1 | 1 |
| `typescript(array-type)` | 1 | 1 |
| `unicorn(prefer-array-index-of)` | 1 | 1 |
| `unicorn(prefer-array-some)` | 1 | 1 |
| `unicorn(prefer-event-target)` | 1 | 1 |
| `unicorn(prefer-response-static-json)` | 1 | 1 |
