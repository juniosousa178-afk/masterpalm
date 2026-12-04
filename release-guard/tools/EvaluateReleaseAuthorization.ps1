<#
.SYNOPSIS
  Aggregates independent Release Guard gates. Never deploys.

  Outputs:
    PRODUCTION_RELEASE_READY=true|false  — only true when ALL gates PASS + explicit auth
    RELEASE_STATUS=READY|BLOCKED
    PRODUCTION_RELEASE_APPROVED=false    — never auto-set true here (PublishHostingOfficial only)

  Fixtures / skipped tests cannot yield PRODUCTION_RELEASE_READY=true.
#>
[CmdletBinding()]
param(
  [ValidateSet('PASS','BLOCKED','SKIPPED','UNKNOWN')][string]$StructuralResult = 'UNKNOWN',
  [ValidateSet('PASS','BLOCKED','SKIPPED','UNKNOWN')][string]$FlutterCheckoutResult = 'UNKNOWN',
  [ValidateSet('PASS','BLOCKED','SKIPPED','UNKNOWN')][string]$ProductionArtifactResult = 'UNKNOWN',
  [string]$ArtifactDir = '',
  [string]$ApprovedMainSha256 = '',
  [string]$LiveMainSha256 = '',
  [string]$ExpectedProject = 'masterpalm-58c46',
  [string]$ExpectedHostingSite = 'masterpalm-58c46',
  [string]$ProjectId = 'masterpalm-58c46',
  [string]$HostingSite = 'masterpalm-58c46',
  [switch]$ExplicitOperatorAuthorization,
  [string]$EvidenceDir = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$tools = $PSScriptRoot
$root = Split-Path $tools -Parent
if (-not $EvidenceDir) { $EvidenceDir = Join-Path $root 'evidence\release-auth' }
New-Item -ItemType Directory -Force -Path $EvidenceDir | Out-Null

$blocks = New-Object System.Collections.Generic.List[string]
$notes = New-Object System.Collections.Generic.List[string]

function Test-IsFixturePath([string]$path) {
  if (-not $path) { return $false }
  $n = $path.Replace('\','/').ToLowerInvariant()
  return ($n -match '/fixtures/ci/') -or ($n -match '/fixtures/ci$')
}

Write-Host "STRUCTURAL_GUARD_VALIDATION=$StructuralResult"
Write-Host "FLUTTER_CHECKOUT_REGRESSION=$FlutterCheckoutResult"
Write-Host "PRODUCTION_ARTIFACT_VALIDATION=$ProductionArtifactResult"

if ($StructuralResult -ne 'PASS') { $blocks.Add("STRUCTURAL_NOT_PASS=$StructuralResult") }
else { $notes.Add('STRUCTURAL_OK_NOT_RELEASE_APPROVAL') }

if ($FlutterCheckoutResult -eq 'SKIPPED') {
  $blocks.Add('FLUTTER_SKIPPED_CANNOT_APPROVE_RELEASE')
} elseif ($FlutterCheckoutResult -ne 'PASS') {
  $blocks.Add("FLUTTER_NOT_PASS=$FlutterCheckoutResult")
}

if ($ProductionArtifactResult -eq 'SKIPPED') {
  $blocks.Add('PRODUCTION_EVIDENCE_SKIPPED_CANNOT_APPROVE_RELEASE')
} elseif ($ProductionArtifactResult -ne 'PASS') {
  $blocks.Add("PRODUCTION_ARTIFACT_NOT_PASS=$ProductionArtifactResult")
}

if (Test-IsFixturePath $ArtifactDir) {
  $blocks.Add('FIXTURES_CANNOT_APPROVE_RELEASE')
}

if (-not $ExplicitOperatorAuthorization.IsPresent) {
  $blocks.Add('EXPLICIT_OPERATOR_AUTHORIZATION_REQUIRED')
}

if ($ProjectId -ne $ExpectedProject) { $blocks.Add("WRONG_PROJECT=$ProjectId") }
if ($HostingSite -ne $ExpectedHostingSite) { $blocks.Add("WRONG_HOSTING_SITE=$HostingSite") }

$manifestPath = Join-Path $root 'baseline\manifest.json'
$expectedLive = ''
if (Test-Path $manifestPath) {
  $expectedLive = [string](Get-Content $manifestPath -Raw | ConvertFrom-Json).protectedBaseline.mainDartJsSha256
}
$liveBaselineMatch = $false
if (-not $LiveMainSha256) {
  $blocks.Add('LIVE_BASELINE_REQUIRED')
} elseif ($expectedLive -and ($LiveMainSha256.ToLower() -ne $expectedLive.ToLower())) {
  $blocks.Add("LIVE_BASELINE_DRIFT live=$LiveMainSha256 expected=$expectedLive")
} elseif ($LiveMainSha256) {
  $liveBaselineMatch = $true
  $notes.Add("LIVE_BASELINE_MATCH=$LiveMainSha256")
}

if ($ApprovedMainSha256 -and $LiveMainSha256 -and ($ApprovedMainSha256.ToLower() -ne $LiveMainSha256.ToLower())) {
  $notes.Add('CANDIDATE_SHA_DIFFERS_FROM_LIVE — deploy still requires human auth + production gate PASS')
}

$ready = ($blocks.Count -eq 0)
$releaseStatus = if ($ready) { 'READY' } else { 'BLOCKED' }
$productionReleaseReady = [bool]$ready
# Never auto-approve a production publish from this evaluator alone.
$productionApproved = $false

Write-Host "RELEASE_STATUS=$releaseStatus"
Write-Host "PRODUCTION_RELEASE_READY=$productionReleaseReady"
Write-Host "LIVE_BASELINE_MATCH=$liveBaselineMatch"
Write-Host "PRODUCTION_RELEASE_APPROVED=$productionApproved"
Write-Host "DEPLOY_EXECUTED=false"
# Legacy alias (must not be treated as GitHub check name on PR)
Write-Host "HOSTING_DEPLOY_AUTHORIZATION=$(if ($ready) { 'READY_FOR_AUTHORIZATION' } else { 'BLOCKED' })"

$report = [ordered]@{
  structuralGuardValidation = $StructuralResult
  flutterCheckoutRegression = $FlutterCheckoutResult
  productionArtifactValidation = $ProductionArtifactResult
  releaseStatus = $releaseStatus
  productionReleaseReady = $productionReleaseReady
  liveBaselineMatch = $liveBaselineMatch
  hostingDeployAuthorization = $(if ($ready) { 'READY_FOR_AUTHORIZATION' } else { 'BLOCKED' })
  productionReleaseApproved = $productionApproved
  deployExecuted = $false
  fixturesCannotApproveRelease = $true
  skippedTestsCannotApproveRelease = $true
  realArtifactRequired = $true
  liveBaselineRequired = $true
  explicitAuthorizationRequired = $true
  expectedProject = $ExpectedProject
  expectedHostingSite = $ExpectedHostingSite
  projectId = $ProjectId
  hostingSite = $HostingSite
  blocks = @($blocks)
  notes = @($notes)
  checkedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
}
$utf8 = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $EvidenceDir 'release_authorization.json'), ($report | ConvertTo-Json -Depth 6), $utf8)

if ($blocks.Count -gt 0) {
  Write-Host 'BLOCKS:'
  $blocks | ForEach-Object { Write-Host " - $_" }
  Write-Host 'PRODUCTION_RELEASE_READY=false'
  exit 2
}
Write-Host 'RELEASE_STATUS=READY'
Write-Host 'PRODUCTION_RELEASE_READY=true'
Write-Host 'NOTE: READY is not a deploy; PublishHostingOfficial still required. PRODUCTION_RELEASE_APPROVED remains false.'
exit 0
