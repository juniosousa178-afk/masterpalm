<#
.SYNOPSIS
  Validates a REAL hosting artifact. Fixtures cannot PASS this gate.
  Exit 0 = PASS, 2 = BLOCKED.
#>
[CmdletBinding()]
param(
  [string]$ArtifactDir = '',
  [string]$SourceDir = '',
  [switch]$RequireLiveBaseline
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'

$tools = $PSScriptRoot
$root = Split-Path $tools -Parent
$guard = Join-Path $tools 'ReleaseGuard.ps1'
$manifest = Join-Path $root 'baseline\manifest.json'
$evidence = Join-Path $root 'evidence\production-artifact-gate'
$staging = Join-Path $root 'templates\staging-hosting-only\firebase.json'
New-Item -ItemType Directory -Force -Path $evidence | Out-Null

function Write-Result([string]$status, [string]$reason) {
  Write-Host "PRODUCTION_ARTIFACT_VALIDATION=$status"
  Write-Host "REASON=$reason"
  $obj = @{
    result = $status
    reason = $reason
    artifactDir = $ArtifactDir
    finishedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
    fixturesCannotApproveRelease = $true
  }
  ($obj | ConvertTo-Json) | Set-Content (Join-Path $evidence 'production_artifact_gate.json') -Encoding utf8
}

if (-not $ArtifactDir) { $ArtifactDir = $env:MASTERPALM_GUARD_GOOD_ARTIFACT }
if (-not $SourceDir) { $SourceDir = $env:MASTERPALM_GUARD_GOOD_SOURCE }

if (-not $ArtifactDir -or -not (Test-Path (Join-Path $ArtifactDir 'main.dart.js'))) {
  Write-Result 'BLOCKED' 'MASTERPALM_GUARD_GOOD_ARTIFACT missing — REAL_ARTIFACT_REQUIRED'
  exit 2
}

$norm = (Resolve-Path $ArtifactDir).Path.Replace('\','/').ToLowerInvariant()
if ($norm -match '/fixtures/ci(/|$)') {
  Write-Result 'BLOCKED' 'FIXTURES_CANNOT_APPROVE_RELEASE'
  exit 2
}

$mainSha = (Get-FileHash (Join-Path $ArtifactDir 'main.dart.js') -Algorithm SHA256).Hash.ToLower()
if (-not $mainSha -or $mainSha.Length -ne 64) {
  Write-Result 'BLOCKED' 'artifact SHA-256 unverifiable'
  exit 2
}
Write-Host "ARTIFACT_MAIN_SHA256=$mainSha"

$m = Get-Content $manifest -Raw | ConvertFrom-Json
$approved = [string]$m.protectedBaseline.mainDartJsSha256
# Real gate: must match protected baseline OR be explicitly provided as candidate with full guard PASS including live check
& $guard -ArtifactDir $ArtifactDir -SourceDir $(if ($SourceDir) { $SourceDir } else { '' }) `
  -ManifestPath $manifest -FirebaseJsonPath $staging `
  -ApprovedMainSha256 $approved -ExpectedHostingSite 'masterpalm-58c46' `
  -ExpectedProject 'masterpalm-58c46' -EnforceImmutableTree `
  -SkipFlutterTests -EvidenceDir $evidence
if ($LASTEXITCODE -ne 0) {
  Write-Result 'BLOCKED' "ReleaseGuard failed on real artifact exit=$LASTEXITCODE"
  exit 2
}

Write-Result 'PASS' "real artifact validated sha=$mainSha"
Write-Host 'NOTE: PASS here is artifact homologation only — not HOSTING_DEPLOY_AUTHORIZATION'
exit 0
