<#
.SYNOPSIS
  Soft gate for legacy Hosting deploy scripts. Fail-closed unless a recent
  Release Guard PASS evidence exists, or an explicit unsafe bypass is set.

.DESCRIPTION
  Does NOT make firebase CLI impossible — operators with Firebase IAM can still
  run `firebase deploy` directly. This gate only covers repo scripts that call it.
  Exit 0 = allowed; exit 2 = BLOCKED.
#>
[CmdletBinding()]
param(
  [int]$MaxEvidenceAgeMinutes = 120
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Gate([string]$msg) { Write-Host "[hosting-gate] $msg" }

if ($env:MASTERPALM_ALLOW_UNSAFE_HOSTING_DEPLOY -eq '1') {
  Write-Gate 'UNSAFE_BYPASS=MASTERPALM_ALLOW_UNSAFE_HOSTING_DEPLOY=1'
  Write-Gate 'DIRECT_DEPLOY_BYPASS_USED=true'
  Write-Gate 'This path is NOT Release Guard enforced. Audit required.'
  exit 0
}

$root = Split-Path $PSScriptRoot -Parent
$evidenceRoot = Join-Path $root 'evidence'
$passMarker = Join-Path $evidenceRoot 'LAST_GUARD_PASS.json'

if (-not (Test-Path $passMarker)) {
  Write-Gate 'BLOCKED: missing evidence/LAST_GUARD_PASS.json'
  Write-Gate 'Use: release-guard\tools\SafeHostingDeploy.ps1 (or ReleaseGuard.ps1 then record PASS).'
  Write-Gate 'Unsafe override (audited): $env:MASTERPALM_ALLOW_UNSAFE_HOSTING_DEPLOY=1'
  exit 2
}

$meta = Get-Content $passMarker -Raw | ConvertFrom-Json
$when = [datetime]::Parse([string]$meta.passedAtUtc, $null, [Globalization.DateTimeStyles]::RoundtripKind)
$ageMin = [int]((Get-Date).ToUniversalTime() - $when.ToUniversalTime()).TotalMinutes
if ($ageMin -gt $MaxEvidenceAgeMinutes) {
  Write-Gate "BLOCKED: LAST_GUARD_PASS too old ageMin=$ageMin max=$MaxEvidenceAgeMinutes"
  exit 2
}
if ([string]$meta.result -ne 'PASS') {
  Write-Gate "BLOCKED: LAST_GUARD_PASS result=$($meta.result)"
  exit 2
}
if ([string]$meta.hostingSite -ne 'masterpalm-58c46') {
  Write-Gate "BLOCKED: wrong site in evidence site=$($meta.hostingSite)"
  exit 2
}

Write-Gate "ALLOWED via recent PASS ageMin=$ageMin mainSha=$($meta.mainDartJsSha256)"
exit 0
