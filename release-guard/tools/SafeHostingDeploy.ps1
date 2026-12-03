<#
.SYNOPSIS
  Fail-closed Hosting deploy wrapper. Never publishes unless RELEASE_GUARD=PASS
  and explicit operator authorization is provided.

.DESCRIPTION
  Default mode is dry-run. Set -IAuthorizeProductionHostingDeploy AND
  -ExplicitAuthorizationToken matching the expected task authorization string
  to actually run firebase deploy --only hosting:<site>.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ArtifactDir,
  [string]$SourceDir = '',
  [string]$StagingDir = '',
  [string]$ProjectId = 'masterpalm-58c46',
  [string]$HostingSite = 'masterpalm-58c46',
  [string]$ManifestPath = '',
  [string]$ExplicitAuthorizationToken = '',
  [switch]$IAuthorizeProductionHostingDeploy,
  [switch]$SkipFlutterTests
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$tools = $PSScriptRoot
$root = Split-Path $tools -Parent
if (-not $ManifestPath) { $ManifestPath = Join-Path $root 'baseline\manifest.json' }
$evidence = Join-Path $root 'evidence'
New-Item -ItemType Directory -Force -Path $evidence | Out-Null

Write-Host '[safe-deploy] running release guard...'
& (Join-Path $tools 'ReleaseGuard.ps1') `
  -ArtifactDir $ArtifactDir `
  -SourceDir $SourceDir `
  -ManifestPath $ManifestPath `
  -ExpectedHostingSite $HostingSite `
  -ExpectedProject $ProjectId `
  -EvidenceDir $evidence `
  -SkipFlutterTests:$SkipFlutterTests
$guardExit = $LASTEXITCODE
if ($guardExit -ne 0) {
  Write-Host 'SAFE_DEPLOY=BLOCKED reason=RELEASE_GUARD_NOT_PASS'
  exit 2
}
Write-Host 'RELEASE_GUARD=PASS'
& (Join-Path $tools 'RecordGuardPass.ps1') -ArtifactDir $ArtifactDir -HostingSite $HostingSite -ProjectId $ProjectId

$expectedAuth = 'MASTERPALM_P0_GLOBAL_CHECKOUT_AUTHORIZED_EMERGENCY_HOSTING_DEPLOY'
$authOk = ($IAuthorizeProductionHostingDeploy.IsPresent) -and ($ExplicitAuthorizationToken -eq $expectedAuth)
if (-not $authOk) {
  Write-Host 'SAFE_DEPLOY=DRY_RUN (no production publish)'
  Write-Host 'To publish, re-run with:'
  Write-Host "  -IAuthorizeProductionHostingDeploy -ExplicitAuthorizationToken '$expectedAuth'"
  Write-Host 'EXPLICIT_AUTHORIZATION_REQUIRED=true'
  exit 0
}

if ($HostingSite -ne 'masterpalm-58c46' -or $ProjectId -ne 'masterpalm-58c46') {
  Write-Host "SAFE_DEPLOY=BLOCKED wrong project/site project=$ProjectId site=$HostingSite"
  exit 2
}

if (-not $StagingDir) {
  $StagingDir = Join-Path (Split-Path $ArtifactDir -Parent) 'staging-hosting-only-guard'
}
New-Item -ItemType Directory -Force -Path $StagingDir | Out-Null

# Prefer persisted template; fall back to emergency staging only if present
$template = Join-Path $root 'templates\staging-hosting-only'
$legacyTemplate = 'C:\Users\Pichau\AppData\Local\Temp\mp-p0-checkout-emergency-20261203\staging-hosting-only'
if (-not (Test-Path "$template\firebase.json") -and (Test-Path "$legacyTemplate\firebase.json")) {
  $template = $legacyTemplate
}
if (Test-Path "$template\firebase.json") {
  Copy-Item "$template\firebase.json" "$StagingDir\firebase.json" -Force
  Copy-Item "$template\.firebaserc" "$StagingDir\.firebaserc" -Force
} else {
  throw 'staging firebase.json template missing (release-guard/templates/staging-hosting-only)'
}

$public = Join-Path $StagingDir 'public'
if (Test-Path $public) { cmd /c "rmdir `"$public`"" | Out-Null }
cmd /c "mklink /J `"$public`" `"$ArtifactDir`"" | Out-Null
if (-not (Test-Path "$public\main.dart.js")) { throw 'public junction invalid' }

Remove-Item Env:FIRESTORE_EMULATOR_HOST -ErrorAction SilentlyContinue
Set-Location $StagingDir
firebase use $ProjectId | Out-Host
Write-Host "[safe-deploy] firebase deploy --only hosting:$HostingSite --project $ProjectId"
firebase deploy --only "hosting:$HostingSite" --project $ProjectId
if ($LASTEXITCODE -ne 0) {
  Write-Host 'SAFE_DEPLOY=FAILED'
  exit 1
}
Write-Host 'SAFE_DEPLOY=EXECUTED'
exit 0
