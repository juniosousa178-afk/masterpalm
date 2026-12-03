<#
.SYNOPSIS
  Fail-closed CI gate for MasterPalm Release Guard.

.DESCRIPTION
  Always exits non-zero unless every required assertion passes.
  Uses slim fixtures under release-guard/fixtures/ci by default.
  Optional FULL mode uses env MASTERPALM_GUARD_GOOD_ARTIFACT / BAD_ARTIFACT / GOOD_SOURCE
  for production-parity validation (self-hosted or provisioned artifacts).

  Does NOT deploy. Does NOT print secrets.
#>
[CmdletBinding()]
param(
  [switch]$FullParityIfAvailable,
  [switch]$RequireProductionEvidence,
  [switch]$SkipFlutterCriticalTests
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'

$tools = $PSScriptRoot
$root = Split-Path $tools -Parent
$guard = Join-Path $tools 'ReleaseGuard.ps1'
$safe = Join-Path $tools 'SafeHostingDeploy.ps1'
$gate = Join-Path $tools 'AssertHostingDeployAllowed.ps1'
$manifest = Join-Path $root 'baseline\manifest.json'
$evidence = Join-Path $root 'evidence\ci-gate'
$ci = Join-Path $root 'fixtures\ci'
New-Item -ItemType Directory -Force -Path $evidence | Out-Null

$failed = New-Object System.Collections.Generic.List[string]
$passed = New-Object System.Collections.Generic.List[string]

function Assert-Exit([string]$name, [int]$actual, [int]$expected) {
  if ($actual -eq $expected) {
    Write-Host "CI_OK $name exit=$actual"
    $script:passed.Add($name) | Out-Null
  } else {
    Write-Host "CI_FAIL $name exit=$actual expected=$expected"
    $script:failed.Add($name) | Out-Null
  }
}

function Get-Sha256([string]$path) {
  return (Get-FileHash -Path $path -Algorithm SHA256).Hash.ToLower()
}

Write-Host '==== CI GATE: structural negatives (slim fixtures) ===='

$badWeb = Join-Path $ci 'bad-web'
$goodWeb = Join-Path $ci 'good-web'
$goodSrc = Join-Path $ci 'good-src'
$badSrc = Join-Path $ci 'bad-src'
$wrongSite = Join-Path $ci 'wrong-site\firebase.json'
$goodSite = Join-Path $ci 'good-site\firebase.json'
$goodSha = Get-Sha256 (Join-Path $goodWeb 'main.dart.js')

# Bad artifact must BLOCK
& $guard -ArtifactDir $badWeb -SourceDir '' -ManifestPath $manifest `
  -ApprovedMainSha256 $goodSha -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
Assert-Exit 'bad_artifact_blocked' ([int]$LASTEXITCODE) 2

# Wrong hosting site must BLOCK
& $guard -ArtifactDir $goodWeb -SourceDir '' -ManifestPath $manifest `
  -FirebaseJsonPath $wrongSite -ExpectedHostingSite 'masterpalm-58c46' `
  -ApprovedMainSha256 $goodSha -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
Assert-Exit 'wrong_site_blocked' ([int]$LASTEXITCODE) 2

# Hash divergence must BLOCK
& $guard -ArtifactDir $goodWeb -SourceDir '' -ManifestPath $manifest `
  -ApprovedMainSha256 ('a' * 64) -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
Assert-Exit 'hash_divergence_blocked' ([int]$LASTEXITCODE) 2

# Manifest / baseline drift must BLOCK
$m = Get-Content $manifest -Raw | ConvertFrom-Json
$m.protectedBaseline.mainDartJsSha256 = ('0' * 64)
$tmpMan = Join-Path $evidence 'ci_manifest_drift.json'
($m | ConvertTo-Json -Depth 8) | Set-Content $tmpMan -Encoding utf8
& $guard -ArtifactDir $goodWeb -SourceDir '' -ManifestPath $tmpMan `
  -ApprovedMainSha256 $goodSha -SkipFlutterTests -EvidenceDir $evidence
Assert-Exit 'baseline_drift_blocked' ([int]$LASTEXITCODE) 2

# Mass-wipe / critical source markers missing must BLOCK
& $guard -ArtifactDir $goodWeb -SourceDir $badSrc -ManifestPath $manifest `
  -ApprovedMainSha256 $goodSha -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
Assert-Exit 'masswipe_and_critical_source_blocked' ([int]$LASTEXITCODE) 2

# Manifest stripped + bad JS still BLOCKED on executable bound
$m2 = Get-Content $manifest -Raw | ConvertFrom-Json
$m2.knownBadArtifacts = @()
$m2.forbiddenSourcePatterns = @()
$m2.requiredSourcePatterns = @()
$tmpMan2 = Join-Path $evidence 'ci_manifest_stripped.json'
($m2 | ConvertTo-Json -Depth 8) | Set-Content $tmpMan2 -Encoding utf8
& $guard -ArtifactDir $badWeb -SourceDir '' -ManifestPath $tmpMan2 `
  -ApprovedMainSha256 (Get-Sha256 (Join-Path $badWeb 'main.dart.js')) `
  -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
Assert-Exit 'manifest_tamper_still_blocks_bad_js' ([int]$LASTEXITCODE) 2

# Auth absent => SafeHostingDeploy dry-run (exit 0) and no deploy — require DRY_RUN marker via exit 0 after PASS
# Slim good fixture is not production hash; SafeHostingDeploy will BLOCK on approved mismatch unless we pass empty Approved via guard only.
# Test authorization gate via AssertHostingDeployAllowed without marker.
$passMarker = Join-Path $root 'evidence\LAST_GUARD_PASS.json'
$bak = Join-Path $evidence 'LAST_GUARD_PASS.bak.json'
if (Test-Path $passMarker) { Copy-Item $passMarker $bak -Force; Remove-Item $passMarker -Force }
Remove-Item Env:MASTERPALM_ALLOW_UNSAFE_HOSTING_DEPLOY -ErrorAction SilentlyContinue
& $gate
Assert-Exit 'auth_or_pass_marker_absent_blocked' ([int]$LASTEXITCODE) 2
if (Test-Path $bak) { Copy-Item $bak $passMarker -Force }

Write-Host '==== CI GATE: structural positive (slim) ===='
& $guard -ArtifactDir $goodWeb -SourceDir $goodSrc -ManifestPath $manifest `
  -FirebaseJsonPath $goodSite -ApprovedMainSha256 $goodSha `
  -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
Assert-Exit 'slim_good_pass' ([int]$LASTEXITCODE) 0

# Production evidence / full parity
$goodArt = $env:MASTERPALM_GUARD_GOOD_ARTIFACT
$badArt = $env:MASTERPALM_GUARD_BAD_ARTIFACT
$goodSource = $env:MASTERPALM_GUARD_GOOD_SOURCE
$hasGood = $goodArt -and (Test-Path (Join-Path $goodArt 'main.dart.js'))

if ($RequireProductionEvidence.IsPresent -and -not $hasGood) {
  Write-Host 'CI_RESULT=BLOCKED reason=MASTERPALM_GUARD_GOOD_ARTIFACT_MISSING'
  Assert-Exit 'ci_artifacts_absent_blocked' 2 2
  # Production evidence required but missing: fail-closed process exit
  Write-Host 'RELEASE_GUARD=BLOCKED'
  Write-Host 'CI_GATE=FAIL_CLOSED — production evidence missing'
  $summaryMissing = @{
    result = 'BLOCKED'
    reason = 'MASTERPALM_GUARD_GOOD_ARTIFACT_MISSING'
    passed = @($passed)
    failed = @('production_evidence_required')
    finishedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
    deployAllowed = $false
  }
  $utf8m = New-Object Text.UTF8Encoding $false
  [IO.File]::WriteAllText((Join-Path $evidence 'ci_gate_summary.json'), ($summaryMissing | ConvertTo-Json -Depth 5), $utf8m)
  exit 2
} elseif ($FullParityIfAvailable.IsPresent -or ($RequireProductionEvidence.IsPresent -and $hasGood)) {
  if (-not $hasGood) {
    Write-Host 'CI_RESULT=BLOCKED reason=MASTERPALM_GUARD_GOOD_ARTIFACT_MISSING'
    Assert-Exit 'ci_artifacts_absent_blocked' 2 2
    Write-Host 'RELEASE_GUARD=BLOCKED'
    exit 2
  } else {
    Write-Host '==== CI GATE: full parity artifacts ===='
    $prodMain = '36a3d997dcaf072881de38731d37db7f5a751e124f995a55c2d8e6833a022ea0'
    $staging = Join-Path $root 'templates\staging-hosting-only\firebase.json'
    & $guard -ArtifactDir $goodArt -SourceDir $(if ($goodSource) { $goodSource } else { '' }) `
      -ManifestPath $manifest -FirebaseJsonPath $staging -ApprovedMainSha256 $prodMain `
      -EnforceImmutableTree -SkipFlutterTests:$SkipFlutterCriticalTests -EvidenceDir $evidence
    Assert-Exit 'full_good_artifact_pass' ([int]$LASTEXITCODE) 0

    if ($badArt -and (Test-Path (Join-Path $badArt 'main.dart.js'))) {
      & $guard -ArtifactDir $badArt -SourceDir '' -ManifestPath $manifest `
        -ApprovedMainSha256 $prodMain -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
      Assert-Exit 'full_bad_artifact_blocked' ([int]$LASTEXITCODE) 2
    }

    if (-not $SkipFlutterCriticalTests -and $goodSource -and (Test-Path $goodSource)) {
      & $guard -ArtifactDir $goodArt -SourceDir $goodSource -ManifestPath $manifest `
        -FirebaseJsonPath $staging -ApprovedMainSha256 $prodMain `
        -SkipLiveBaselineCheck -EvidenceDir $evidence
      Assert-Exit 'flutter_critical_tests_pass' ([int]$LASTEXITCODE) 0
    }
  }
} else {
  Write-Host 'CI_INFO full_parity_skipped (structural gate only; production evidence not required this run)'
}

Write-Host '==== CI GATE SUMMARY ===='
Write-Host ("PASSED=" + ($passed -join ','))
Write-Host ("FAILED=" + ($failed -join ','))
$summary = @{
  result = $(if ($failed.Count -eq 0) { 'PASS' } else { 'BLOCKED' })
  passed = @($passed)
  failed = @($failed)
  finishedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
  deployAllowed = $false
}
$utf8 = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $evidence 'ci_gate_summary.json'), ($summary | ConvertTo-Json -Depth 5), $utf8)

if ($failed.Count -gt 0) {
  Write-Host 'RELEASE_GUARD=BLOCKED'
  Write-Host 'CI_GATE=FAIL_CLOSED — deploy must not proceed'
  exit 2
}
Write-Host 'RELEASE_GUARD=PASS'
Write-Host 'CI_GATE=PASS'
exit 0
