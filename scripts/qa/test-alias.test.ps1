#Requires -Version 7.2
# Exercise the real npm alias without loading optional character packages.
param([string]$ScriptShell)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$env:NO_COLOR = '1'
$manifest = Get-Content -Raw -LiteralPath "$PSScriptRoot/../../package.json" | ConvertFrom-Json
if ($manifest.scripts.test -isnot [string]) { throw 'Missing npm test script' }
$fixture = New-Item -ItemType Directory -Path ([IO.Path]::Combine([IO.Path]::GetTempPath(), "humanoit-test-alias-$([guid]::NewGuid())"))
$npmArgs = @('--offline', '--ignore-scripts')
if ($ScriptShell) { $npmArgs += @('--script-shell', $ScriptShell) }
$passing = "import test from 'node:test'; test('sentinel', () => {})"
$failing = "import test from 'node:test'; test('sentinel', () => { throw Error('synthetic') })"
try {
    Push-Location -LiteralPath $fixture.FullName
    try {
        @{name='test-alias-fixture'; version='1.0.0'; private=$true; scripts=@{test=$manifest.scripts.test}} |
            ConvertTo-Json | Set-Content -LiteralPath package.json
        New-Item -ItemType Directory -Path tests/sample | Out-Null
        Set-Content -LiteralPath tests/root.test.mjs -Value $passing
        Set-Content -LiteralPath tests/sample/nested.test.mjs -Value $passing
        Set-Content -LiteralPath outside.test.mjs -Value $failing
        $report = & npm @npmArgs test
        if ($LASTEXITCODE -ne 0 -or -not ($report -match '\btests 2\s*$') -or -not ($report -match '\bpass 2\s*$')) {
            throw "Expected two passing tests: $($report -join ' ')"
        }
        Set-Content -LiteralPath tests/sample/nested.test.mjs -Value $failing
        $report = & npm @npmArgs test
        if ($LASTEXITCODE -eq 0 -or -not ($report -match '\btests 2\s*$') -or -not ($report -match '\bfail 1\s*$')) {
            throw "Expected one failed test and a failure exit: $($report -join ' ')"
        }
        'Root and nested tests selected exactly once; unrelated files excluded; failure propagated.'
    } finally { Pop-Location }
} finally {
    # Only clean the exact, unique directory created for this test.
    if ((Resolve-Path -LiteralPath $fixture.FullName).Path -ceq $fixture.FullName) {
        Remove-Item -LiteralPath $fixture.FullName -Recurse -Force
    }
}
