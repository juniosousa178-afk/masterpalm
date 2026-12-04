<#
.SYNOPSIS
  Records a Release Guard PASS marker for AssertHostingDeployAllowed.
  Must only be called after ReleaseGuard.ps1 exits 0.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ArtifactDir,
  [string]$MainSha256 = '',
  [string]$TreeSha256 = '',
  [string]$HostingSite = 'masterpalm-58c46',
  [string]$ProjectId = 'masterpalm-58c46'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$root = Split-Path $PSScriptRoot -Parent
$evidence = Join-Path $root 'evidence'
New-Item -ItemType Directory -Force -Path $evidence | Out-Null

$mainPath = Join-Path $ArtifactDir 'main.dart.js'
if (-not $MainSha256) {
  if (-not (Test-Path $mainPath)) { throw 'main.dart.js missing' }
  $MainSha256 = (Get-FileHash $mainPath -Algorithm SHA256).Hash.ToLower()
}

$obj = [ordered]@{
  result = 'PASS'
  passedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
  projectId = $ProjectId
  hostingSite = $HostingSite
  artifactDir = (Resolve-Path $ArtifactDir).Path
  mainDartJsSha256 = $MainSha256.ToLower()
  treeSha256 = $TreeSha256.ToLower()
  note = 'Marker for soft script gate only. Does not authorize production publish by itself.'
}
$utf8 = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $evidence 'LAST_GUARD_PASS.json'), ($obj | ConvertTo-Json -Depth 4), $utf8)
Write-Host '[record-pass] wrote evidence/LAST_GUARD_PASS.json'
