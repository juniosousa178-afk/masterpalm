<#
.SYNOPSIS
  Official MasterPalm Hosting publish entrypoint (dry-run by default).

.DESCRIPTION
  Flow: ReleaseGuard → immutable evidence → RecordGuardPass → SafeHostingDeploy.
  Never publishes without -IAuthorizeProductionHostingDeploy and token.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ArtifactDir,
  [string]$SourceDir = '',
  [string]$ProjectId = 'masterpalm-58c46',
  [string]$HostingSite = 'masterpalm-58c46',
  [string]$ExplicitAuthorizationToken = '',
  [switch]$IAuthorizeProductionHostingDeploy,
  [switch]$SkipFlutterTests
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$tools = $PSScriptRoot
$root = Split-Path $tools -Parent
$manifest = Join-Path $root 'baseline\manifest.json'
$evidence = Join-Path $root 'evidence'
$firebaseJson = Join-Path $root 'templates\staging-hosting-only\firebase.json'
New-Item -ItemType Directory -Force -Path $evidence | Out-Null

Write-Host '[publish-official] ReleaseGuard...'
& (Join-Path $tools 'ReleaseGuard.ps1') `
  -ArtifactDir $ArtifactDir `
  -SourceDir $SourceDir `
  -ManifestPath $manifest `
  -FirebaseJsonPath $firebaseJson `
  -ExpectedHostingSite $HostingSite `
  -ExpectedProject $ProjectId `
  -EnforceImmutableTree `
  -EvidenceDir $evidence `
  -SkipFlutterTests:$SkipFlutterTests
if ($LASTEXITCODE -ne 0) {
  Write-Host 'PUBLISH_OFFICIAL=BLOCKED reason=RELEASE_GUARD'
  exit 2
}

& (Join-Path $tools 'RecordGuardPass.ps1') -ArtifactDir $ArtifactDir -HostingSite $HostingSite -ProjectId $ProjectId

& (Join-Path $tools 'SafeHostingDeploy.ps1') `
  -ArtifactDir $ArtifactDir `
  -SourceDir $SourceDir `
  -ProjectId $ProjectId `
  -HostingSite $HostingSite `
  -ManifestPath $manifest `
  -ExplicitAuthorizationToken $ExplicitAuthorizationToken `
  -IAuthorizeProductionHostingDeploy:$IAuthorizeProductionHostingDeploy `
  -SkipFlutterTests:$SkipFlutterTests
exit $LASTEXITCODE
