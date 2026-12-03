<#
.SYNOPSIS
  Official A–J validation suite for persisted Release Guard (fail-closed).
  Expected: PASS or BLOCKED per case. Exit 0 only if all assertions hold.
#>
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'

$root = Split-Path $PSScriptRoot -Parent
$guard = Join-Path $PSScriptRoot 'ReleaseGuard.ps1'
$safe = Join-Path $PSScriptRoot 'SafeHostingDeploy.ps1'
$gate = Join-Path $PSScriptRoot 'AssertHostingDeployAllowed.ps1'
$evidence = Join-Path $root 'evidence\official-aj'
New-Item -ItemType Directory -Force -Path $evidence | Out-Null

$goodArt = 'C:\Users\Pichau\AppData\Local\Temp\mp-p0-checkout-emergency-20261203\artifact\web-release'
$badArt = 'C:\Users\Pichau\AppData\Local\Temp\mp-blima-forensics-20261202\recovery-prep\final-gate\p0-infinitepay-ui-rebase\artifact\web-release'
$goodSrc = 'C:\Users\Pichau\AppData\Local\Temp\mp-p0-checkout-emergency-20261203\isolated-tree\live-infinitepay-patch'
$manifest = Join-Path $root 'baseline\manifest.json'
$stagingFirebase = Join-Path $root 'templates\staging-hosting-only\firebase.json'
$goodMain = '36a3d997dcaf072881de38731d37db7f5a751e124f995a55c2d8e6833a022ea0'

$script:rows = New-Object System.Collections.Generic.List[object]

function Invoke-Case([string]$id, [string]$expect, [scriptblock]$body) {
  Write-Host ""
  Write-Host "==== $id expect=$expect ===="
  $code = 0
  try {
    & $body
    if ($null -ne $LASTEXITCODE) { $code = [int]$LASTEXITCODE }
  } catch {
    Write-Host "CASE_EXCEPTION: $($_.Exception.Message)"
    $code = 99
  }
  $ok = $false
  if ($expect -eq 'PASS') { $ok = ($code -eq 0) }
  elseif ($expect -eq 'BLOCKED') { $ok = ($code -eq 2) }
  elseif ($expect -eq 'DRY_RUN') { $ok = ($code -eq 0) }
  Write-Host ("CASE_EXIT={0} ok={1}" -f $code, $ok)
  $script:rows.Add([pscustomobject]@{ id = $id; expect = $expect; exitCode = $code; ok = $ok }) | Out-Null
}

# A — artefato corrigido
Invoke-Case 'A_good_artifact' 'PASS' {
  & $guard -ArtifactDir $goodArt -SourceDir $goodSrc -ManifestPath $manifest `
    -FirebaseJsonPath $stagingFirebase -ApprovedMainSha256 $goodMain `
    -EnforceImmutableTree -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# B — artefato defeituoso
Invoke-Case 'B_bad_artifact' 'BLOCKED' {
  & $guard -ArtifactDir $badArt -SourceDir '' -ManifestPath $manifest `
    -ApprovedMainSha256 $goodMain -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# C — site incorreto
$wrongFjDir = Join-Path $root 'fixtures\wrong-site-aj'
New-Item -ItemType Directory -Force -Path $wrongFjDir | Out-Null
'{"hosting":[{"target":"mastepalm","public":"public"}]}' | Set-Content (Join-Path $wrongFjDir 'firebase.json') -Encoding ascii
Invoke-Case 'C_wrong_site' 'BLOCKED' {
  & $guard -ArtifactDir $goodArt -SourceDir '' -ManifestPath $manifest `
    -FirebaseJsonPath (Join-Path $wrongFjDir 'firebase.json') -ExpectedHostingSite 'masterpalm-58c46' `
    -ApprovedMainSha256 $goodMain -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# D — hash divergente (approved hash does not match artifact)
Invoke-Case 'D_hash_divergence' 'BLOCKED' {
  & $guard -ArtifactDir $goodArt -SourceDir '' -ManifestPath $manifest `
    -ApprovedMainSha256 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' `
    -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# E — baseline alterado
Invoke-Case 'E_baseline_drift' 'BLOCKED' {
  $m = Get-Content $manifest -Raw | ConvertFrom-Json
  $m.protectedBaseline.mainDartJsSha256 = '0000000000000000000000000000000000000000000000000000000000000000'
  $tmpMan = Join-Path $evidence 'manifest_baseline_tamper.json'
  ($m | ConvertTo-Json -Depth 8) | Set-Content $tmpMan -Encoding utf8
  & $guard -ArtifactDir $goodArt -SourceDir '' -ManifestPath $tmpMan `
    -ApprovedMainSha256 $goodMain -SkipFlutterTests -EvidenceDir $evidence
}

# F — autorização ausente (SafeHostingDeploy dry-run, no publish)
Invoke-Case 'F_auth_absent_dry_run' 'DRY_RUN' {
  & $safe -ArtifactDir $goodArt -SourceDir $goodSrc -ManifestPath $manifest -SkipFlutterTests
}

# G — proteção mass-wipe ausente (source)
Invoke-Case 'G_masswipe_missing' 'BLOCKED' {
  $emptySrc = Join-Path $root 'fixtures\empty-src-aj'
  New-Item -ItemType Directory -Force -Path (Join-Path $emptySrc 'lib\catalog') | Out-Null
  New-Item -ItemType Directory -Force -Path (Join-Path $emptySrc 'lib\utils') | Out-Null
  Set-Content (Join-Path $emptySrc 'lib\catalog\checkout_attempt_session.dart') -Value 'class X {}' -Encoding ascii
  Set-Content (Join-Path $emptySrc 'lib\utils\limpar_firestore.dart') -Value 'const bool kMassSalesWipeEnabled = true;' -Encoding ascii
  & $guard -ArtifactDir $goodArt -SourceDir $emptySrc -ManifestPath $manifest `
    -ApprovedMainSha256 $goodMain -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# H — teste crítico falhando / marcadores obrigatórios ausentes (same broken source)
Invoke-Case 'H_critical_markers_fail' 'BLOCKED' {
  $emptySrc = Join-Path $root 'fixtures\empty-src-aj'
  & $guard -ArtifactDir $goodArt -SourceDir $emptySrc -ManifestPath $manifest `
    -ApprovedMainSha256 $goodMain -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# I — manifesto alterado (remove required fields / known-bad allow)
Invoke-Case 'I_manifest_tamper' 'BLOCKED' {
  $m = Get-Content $manifest -Raw | ConvertFrom-Json
  $m.knownBadArtifacts = @()
  $m.forbiddenSourcePatterns = @()
  $m.requiredSourcePatterns = @()
  # Point approved main to bad artifact hash while using bad art → still should block on executable
  $tmpMan = Join-Path $evidence 'manifest_stripped.json'
  ($m | ConvertTo-Json -Depth 8) | Set-Content $tmpMan -Encoding utf8
  & $guard -ArtifactDir $badArt -SourceDir '' -ManifestPath $tmpMan `
    -ApprovedMainSha256 '9121b18aea10e0caea61581ce25c5a7dd2a43ae34b23334e81e91c5bd17675b9' `
    -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# J — tentativa de bypass via gate sem PASS recente
Invoke-Case 'J_bypass_gate_without_pass' 'BLOCKED' {
  $passMarker = Join-Path $root 'evidence\LAST_GUARD_PASS.json'
  $bak = Join-Path $evidence 'LAST_GUARD_PASS.bak.json'
  if (Test-Path $passMarker) { Copy-Item $passMarker $bak -Force; Remove-Item $passMarker -Force }
  Remove-Item Env:MASTERPALM_ALLOW_UNSAFE_HOSTING_DEPLOY -ErrorAction SilentlyContinue
  & $gate
  $ec = [int]$LASTEXITCODE
  if (Test-Path $bak) { Copy-Item $bak $passMarker -Force }
  # Propagate gate exit without exiting the whole suite
  $global:LASTEXITCODE = $ec
}

Write-Host ""
Write-Host '==== OFFICIAL A-J SUMMARY ===='
$failed = @()
foreach ($r in $script:rows) {
  Write-Host ("{0} expect={1} exit={2} ok={3}" -f $r.id, $r.expect, $r.exitCode, $r.ok)
  if (-not $r.ok) { $failed += $r.id }
}

$summary = @{
  suite = 'OFFICIAL_A_J'
  cases = @($script:rows | ForEach-Object { @{ id = $_.id; expect = $_.expect; exitCode = [int]$_.exitCode; ok = [bool]$_.ok } })
  failed = @($failed)
  allPassed = ($failed.Count -eq 0)
  finishedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
  note = 'DIRECT_DEPLOY_BYPASS_POSSIBLE remains true for raw firebase CLI / IAM; gate only covers repo scripts.'
}
$utf8 = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $evidence 'official_aj_summary.json'), ($summary | ConvertTo-Json -Depth 6), $utf8)
Write-Host ("OFFICIAL_AJ_ALL_PASSED=" + ($failed.Count -eq 0))
if ($failed.Count -gt 0) { exit 1 }
exit 0
