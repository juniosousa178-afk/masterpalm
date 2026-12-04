<#
.SYNOPSIS
  STRUCTURAL_GUARD_VALIDATION only (fixtures allowed).

.DESCRIPTION
  Fail-closed structural/negative tests using release-guard/fixtures/ci.
  PASS here NEVER means PRODUCTION_RELEASE_APPROVED or HOSTING_DEPLOY_AUTHORIZATION.
  Real artifact / Flutter / deploy auth are separate tools:
    RunProductionArtifactGate.ps1, RunFlutterCheckoutGate.ps1, EvaluateReleaseAuthorization.ps1

  Does NOT deploy. Does NOT print secrets.
#>
[CmdletBinding()]
param(
  # Deprecated switches retained for callers; ignored for release approval semantics.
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

if ($RequireProductionEvidence.IsPresent -or $FullParityIfAvailable.IsPresent) {
  Write-Host 'CI_INFO production/full-parity moved to RunProductionArtifactGate.ps1 + EvaluateReleaseAuthorization.ps1'
  Write-Host 'PRODUCTION_RELEASE_APPROVED=false'
}

Write-Host '==== CI GATE SUMMARY ===='
Write-Host ("PASSED=" + ($passed -join ','))
Write-Host ("FAILED=" + ($failed -join ','))
$structuralPass = ($failed.Count -eq 0)
$summary = @{
  result = $(if ($structuralPass) { 'PASS' } else { 'BLOCKED' })
  gate = 'STRUCTURAL_GUARD_VALIDATION'
  passed = @($passed)
  failed = @($failed)
  finishedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
  deployAllowed = $false
  productionReleaseApproved = $false
  fixturesCannotApproveRelease = $true
  note = 'Structural PASS uses fixtures only and MUST NOT be read as release approval.'
}
$utf8 = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $evidence 'ci_gate_summary.json'), ($summary | ConvertTo-Json -Depth 5), $utf8)

if (-not $structuralPass) {
  Write-Host 'STRUCTURAL_GUARD_VALIDATION=BLOCKED'
  Write-Host 'PRODUCTION_RELEASE_APPROVED=false'
  Write-Host 'CI_GATE=FAIL_CLOSED'
  exit 2
}
Write-Host 'STRUCTURAL_GUARD_VALIDATION=PASS'
Write-Host 'PRODUCTION_RELEASE_APPROVED=false'
Write-Host 'RELEASE_APPROVAL=BLOCKED reason=STRUCTURAL_ONLY_FIXTURES_NOT_PRODUCTION_EVIDENCE'
Write-Host 'CI_GATE=STRUCTURAL_PASS'
exit 0
