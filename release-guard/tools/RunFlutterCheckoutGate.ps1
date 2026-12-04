<#
.SYNOPSIS
  Flutter checkout regression gate. SKIP is never PASS.
  Exit 0 = PASS, 2 = BLOCKED.
#>
[CmdletBinding()]
param(
  [string]$SourceDir = '',
  [switch]$AllowMissingFlutterAsBlocked
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'

$tools = $PSScriptRoot
$root = Split-Path $tools -Parent
$evidence = Join-Path $root 'evidence\flutter-gate'
New-Item -ItemType Directory -Force -Path $evidence | Out-Null

function Write-Result([string]$status, [string]$reason) {
  Write-Host "FLUTTER_CHECKOUT_REGRESSION=$status"
  Write-Host "REASON=$reason"
  $obj = @{ result = $status; reason = $reason; finishedAtUtc = (Get-Date).ToUniversalTime().ToString('o') }
  ($obj | ConvertTo-Json) | Set-Content (Join-Path $evidence 'flutter_checkout_gate.json') -Encoding utf8
}

if (-not $SourceDir) { $SourceDir = $env:MASTERPALM_GUARD_GOOD_SOURCE }
if (-not $SourceDir) { $SourceDir = (Resolve-Path (Join-Path $root '..')).Path }

$attempt = Join-Path $SourceDir 'lib\catalog\checkout_attempt_session.dart'
$wipe = Join-Path $SourceDir 'lib\utils\limpar_firestore.dart'
if (-not (Test-Path $attempt) -or -not (Test-Path $wipe)) {
  Write-Result 'BLOCKED' 'checkout/mass-wipe source files missing in SourceDir'
  exit 2
}

$srcAttempt = Get-Content $attempt -Raw
$srcWipe = Get-Content $wipe -Raw
if ($srcAttempt -match 'nextInt\(\s*1\s*<<\s*32\s*\)') {
  Write-Result 'BLOCKED' 'source contains nextInt(1<<32)'
  exit 2
}
if ($srcAttempt -notmatch '0x7fffffff' -or $srcAttempt -notmatch '_kAttemptRandExclusive') {
  Write-Result 'BLOCKED' 'attemptId safe bound markers missing'
  exit 2
}
if ($srcWipe -notmatch 'kMassSalesWipeEnabled\s*=\s*false') {
  Write-Result 'BLOCKED' 'mass-wipe not hard-disabled'
  exit 2
}

$flutter = Get-Command flutter -ErrorAction SilentlyContinue
if (-not $flutter) {
  Write-Result 'BLOCKED' 'flutter toolchain missing — SKIPPED_TESTS_CANNOT_APPROVE_RELEASE'
  exit 2
}

$tests = @(
  'test/catalog/checkout_attempt_session_test.dart',
  'test/catalog/emergency_checkout_harness_test.dart',
  'test/catalog/emergency_safety_gates_test.dart'
)
$missingTests = @()
foreach ($t in $tests) {
  if (-not (Test-Path (Join-Path $SourceDir $t))) { $missingTests += $t }
}
if ($missingTests.Count -gt 0) {
  Write-Result 'BLOCKED' ("critical flutter tests missing: " + ($missingTests -join ','))
  exit 2
}

Push-Location $SourceDir
try {
  & flutter test @tests --reporter compact
  $code = [int]$LASTEXITCODE
} finally {
  Pop-Location
}

if ($code -ne 0) {
  Write-Result 'BLOCKED' "flutter critical tests failed exit=$code"
  exit 2
}

Write-Result 'PASS' 'flutter critical checkout/mass-wipe tests passed'
Write-Host 'NOTE: PASS here is functional gate only — not PRODUCTION_RELEASE_APPROVED'
exit 0
