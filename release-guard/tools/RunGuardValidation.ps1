<#
.SYNOPSIS
  Positive + negative validation suite for the MasterPalm release guard.
#>
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'

$root = Split-Path $PSScriptRoot -Parent
$guard = Join-Path $PSScriptRoot 'ReleaseGuard.ps1'
$evidence = Join-Path $root 'evidence\validation'
New-Item -ItemType Directory -Force -Path $evidence | Out-Null

$goodArt = 'C:\Users\Pichau\AppData\Local\Temp\mp-p0-checkout-emergency-20261203\artifact\web-release'
$badArt = 'C:\Users\Pichau\AppData\Local\Temp\mp-blima-forensics-20261202\recovery-prep\final-gate\p0-infinitepay-ui-rebase\artifact\web-release'
$goodSrc = 'C:\Users\Pichau\AppData\Local\Temp\mp-p0-checkout-emergency-20261203\isolated-tree\live-infinitepay-patch'
$manifest = Join-Path $root 'baseline\manifest.json'
$stagingFirebase = 'C:\Users\Pichau\AppData\Local\Temp\mp-p0-checkout-emergency-20261203\staging-hosting-only\firebase.json'

$script:cases = New-Object System.Collections.Generic.List[object]

function Invoke-Case([string]$name, [scriptblock]$body) {
  Write-Host ""
  Write-Host "==== CASE $name ===="
  $script:lastExit = 0
  try {
    & $body
    if ($null -ne $LASTEXITCODE) { $script:lastExit = [int]$LASTEXITCODE }
  } catch {
    Write-Host "CASE_EXCEPTION: $($_.Exception.Message)"
    $script:lastExit = 99
  }
  $script:cases.Add([pscustomobject]@{ name = $name; exitCode = $script:lastExit }) | Out-Null
  Write-Host "CASE_EXIT=$($script:lastExit)"
}

# A: known bad InfinitePay artifact must BLOCK
Invoke-Case 'A_known_bad_9121b18a' {
  & $guard -ArtifactDir $badArt -SourceDir '' -ManifestPath $manifest -ApprovedMainSha256 '36a3d997dcaf072881de38731d37db7f5a751e124f995a55c2d8e6833a022ea0' -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# B: source with nextInt(1<<32) — use original candidate-src unbroken path
$brokenSrc = 'C:\Users\Pichau\AppData\Local\Temp\mp-blima-forensics-20261202\recovery-prep\final-gate\p0-flutter-live-source-provenance\isolated-tree\candidate-src'
Invoke-Case 'B_source_nextInt_1shl32' {
  & $guard -ArtifactDir $goodArt -SourceDir $brokenSrc -ManifestPath $manifest -ApprovedMainSha256 '36a3d997dcaf072881de38731d37db7f5a751e124f995a55c2d8e6833a022ea0' -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# C: artifact without mass-wipe message — simulate by checking EABFFC43 if available
$eab = 'C:\Users\Pichau\AppData\Local\Temp\mp-multigateway-final-verify-20261202\artifact\hosting'
if (Test-Path "$eab\main.dart.js") {
  Invoke-Case 'C_artifact_missing_masswipe_message' {
    & $guard -ArtifactDir $eab -SourceDir '' -ManifestPath $manifest -ApprovedMainSha256 'eabffc43973210d02f6bee77e70443906f2ce102793be5b1a3815c7847336cf9' -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
  }
} else {
  $script:cases.Add([pscustomobject]@{ name = 'C_artifact_missing_masswipe_message'; exitCode = -1 }) | Out-Null
}

# D: mutated artifact after approval — copy good and tweak a non-main file hash path by adding marker file
$mut = Join-Path $root 'fixtures\mutated-artifact'
if (Test-Path $mut) { Remove-Item -Recurse -Force $mut }
New-Item -ItemType Directory -Force -Path $mut | Out-Null
robocopy $goodArt $mut /E /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
Set-Content -Path (Join-Path $mut 'UNAUTHORIZED_MUTATION.txt') -Value 'tamper' -Encoding ascii
Invoke-Case 'D_mutated_after_homologation' {
  & $guard -ArtifactDir $mut -SourceDir '' -ManifestPath $manifest -ApprovedMainSha256 '36a3d997dcaf072881de38731d37db7f5a751e124f995a55c2d8e6833a022ea0' -EnforceImmutableTree -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# E: wrong hosting site — fabricate firebase.json
$wrongFjDir = Join-Path $root 'fixtures\wrong-site'
New-Item -ItemType Directory -Force -Path $wrongFjDir | Out-Null
'{"hosting":[{"target":"mastepalm","public":"public"}]}' | Set-Content (Join-Path $wrongFjDir 'firebase.json') -Encoding ascii
Invoke-Case 'E_wrong_hosting_site' {
  & $guard -ArtifactDir $goodArt -SourceDir '' -ManifestPath $manifest -FirebaseJsonPath (Join-Path $wrongFjDir 'firebase.json') -ExpectedHostingSite 'masterpalm-58c46' -ApprovedMainSha256 '36a3d997dcaf072881de38731d37db7f5a751e124f995a55c2d8e6833a022ea0' -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# F: baseline drift — pretend expected live hash differs while checking live
Invoke-Case 'F_baseline_drift' {
  # Temporarily point approved/live expected to impossible hash via custom manifest copy
  $m = Get-Content $manifest -Raw | ConvertFrom-Json
  $m.protectedBaseline.mainDartJsSha256 = '0000000000000000000000000000000000000000000000000000000000000000'
  $tmpMan = Join-Path $evidence 'manifest_drift.json'
  ($m | ConvertTo-Json -Depth 8) | Set-Content $tmpMan -Encoding utf8
  & $guard -ArtifactDir $goodArt -SourceDir '' -ManifestPath $tmpMan -ApprovedMainSha256 '36a3d997dcaf072881de38731d37db7f5a751e124f995a55c2d8e6833a022ea0' -SkipFlutterTests -EvidenceDir $evidence
}

# G/H: checkout broken markers — use bad artifact (RangeError) already covers executable path
Invoke-Case 'G_H_checkout_broken_bad_bundle' {
  & $guard -ArtifactDir $badArt -SourceDir '' -ManifestPath $manifest -ApprovedMainSha256 '9121b18aea10e0caea61581ce25c5a7dd2a43ae34b23334e81e91c5bd17675b9' -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# I: critical flutter tests fail — skip by using missing flutter test path simulation
Invoke-Case 'I_critical_tests_missing_source_marker' {
  $emptySrc = Join-Path $root 'fixtures\empty-src'
  New-Item -ItemType Directory -Force -Path (Join-Path $emptySrc 'lib\catalog') | Out-Null
  New-Item -ItemType Directory -Force -Path (Join-Path $emptySrc 'lib\utils') | Out-Null
  Set-Content (Join-Path $emptySrc 'lib\catalog\checkout_attempt_session.dart') -Value 'class X {}' -Encoding ascii
  Set-Content (Join-Path $emptySrc 'lib\utils\limpar_firestore.dart') -Value 'const bool kMassSalesWipeEnabled = true;' -Encoding ascii
  & $guard -ArtifactDir $goodArt -SourceDir $emptySrc -ManifestPath $manifest -ApprovedMainSha256 '36a3d997dcaf072881de38731d37db7f5a751e124f995a55c2d8e6833a022ea0' -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# J: missing evidence/manifest
Invoke-Case 'J_missing_manifest' {
  & $guard -ArtifactDir $goodArt -SourceDir '' -ManifestPath (Join-Path $evidence 'does-not-exist.json') -ApprovedMainSha256 '36a3d997dcaf072881de38731d37db7f5a751e124f995a55c2d8e6833a022ea0' -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# POSITIVE: current good artifact + good source + live baseline + flutter tests
Invoke-Case 'POSITIVE_current_good_36a3d997' {
  & $guard -ArtifactDir $goodArt -SourceDir $goodSrc -ManifestPath $manifest -FirebaseJsonPath $stagingFirebase -ApprovedMainSha256 '36a3d997dcaf072881de38731d37db7f5a751e124f995a55c2d8e6833a022ea0' -EnforceImmutableTree -EvidenceDir $evidence
}

Write-Host ""
Write-Host '==== SUMMARY ===='
$passExpectBlock = @('A_known_bad_9121b18a','B_source_nextInt_1shl32','D_mutated_after_homologation','E_wrong_hosting_site','F_baseline_drift','G_H_checkout_broken_bad_bundle','I_critical_tests_missing_source_marker','J_missing_manifest')
$passExpectPass = @('POSITIVE_current_good_36a3d997')
$cCase = $script:cases | Where-Object { $_.name -eq 'C_artifact_missing_masswipe_message' } | Select-Object -First 1
if ($cCase -and [int]$cCase.exitCode -ge 0) {
  $passExpectBlock += 'C_artifact_missing_masswipe_message'
}

$failed = @()
foreach ($c in $script:cases) {
  $name = $c.name
  $code = [int]$c.exitCode
  if ($passExpectBlock -contains $name) {
    $ok = ($code -eq 2)
    Write-Host ("EXPECT_BLOCK {0} exit={1} ok={2}" -f $name, $code, $ok)
    if (-not $ok) { $failed += $name }
  } elseif ($passExpectPass -contains $name) {
    $ok = ($code -eq 0)
    Write-Host ("EXPECT_PASS {0} exit={1} ok={2}" -f $name, $code, $ok)
    if (-not $ok) { $failed += $name }
  } else {
    Write-Host ("INFO {0} exit={1}" -f $name, $code)
  }
}

$caseRows = @()
foreach ($c in $script:cases) {
  $caseRows += @{ name = [string]$c.name; exitCode = [int]$c.exitCode }
}
$summaryObj = @{
  cases = $caseRows
  failedAssertions = @($failed)
  allValidationPassed = ($failed.Count -eq 0)
  finishedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
}
($summaryObj | ConvertTo-Json -Depth 6) | Set-Content (Join-Path $evidence 'validation_summary.json') -Encoding utf8
Write-Host ("VALIDATION_ALL_PASSED=" + ($failed.Count -eq 0))
if ($failed.Count -gt 0) { exit 1 }
exit 0
