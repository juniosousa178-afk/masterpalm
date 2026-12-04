<#
.SYNOPSIS
  Isolated worktree A–J validation for Release Guard + CI evidence rules.
#>
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'

$tools = $PSScriptRoot
$root = Split-Path $tools -Parent
$guard = Join-Path $tools 'ReleaseGuard.ps1'
$safe = Join-Path $tools 'SafeHostingDeploy.ps1'
$gate = Join-Path $tools 'AssertHostingDeployAllowed.ps1'
$ciGate = Join-Path $tools 'RunCiGate.ps1'
$manifest = Join-Path $root 'baseline\manifest.json'
$evidence = Join-Path $root 'evidence\isolated-aj'
$ci = Join-Path $root 'fixtures\ci'
New-Item -ItemType Directory -Force -Path $evidence | Out-Null

$goodArtFull = 'C:\Users\Pichau\AppData\Local\Temp\mp-p0-checkout-emergency-20261203\artifact\web-release'
$badArtFull = 'C:\Users\Pichau\AppData\Local\Temp\mp-blima-forensics-20261202\recovery-prep\final-gate\p0-infinitepay-ui-rebase\artifact\web-release'
$goodSrcFull = 'C:\Users\Pichau\AppData\Local\Temp\mp-p0-checkout-emergency-20261203\isolated-tree\live-infinitepay-patch'
$prodMain = '36a3d997dcaf072881de38731d37db7f5a751e124f995a55c2d8e6833a022ea0'
$staging = Join-Path $root 'templates\staging-hosting-only\firebase.json'

$useFull = (Test-Path (Join-Path $goodArtFull 'main.dart.js')) -and (Test-Path (Join-Path $badArtFull 'main.dart.js'))
$goodArt = if ($useFull) { $goodArtFull } else { Join-Path $ci 'good-web' }
$badArt = if ($useFull) { $badArtFull } else { Join-Path $ci 'bad-web' }
$goodSrc = if ($useFull -and (Test-Path $goodSrcFull)) { $goodSrcFull } else { Join-Path $ci 'good-src' }
$approvedGood = if ($useFull) { $prodMain } else { (Get-FileHash (Join-Path $goodArt 'main.dart.js') -Algorithm SHA256).Hash.ToLower() }

$rows = New-Object System.Collections.Generic.List[object]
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
  $ok = (($expect -eq 'PASS' -or $expect -eq 'DRY_RUN') -and $code -eq 0) -or ($expect -eq 'BLOCKED' -and $code -eq 2)
  Write-Host ("CASE_EXIT={0} ok={1}" -f $code, $ok)
  $rows.Add([pscustomobject]@{ id = $id; expect = $expect; exitCode = $code; ok = $ok }) | Out-Null
}

# A — bundle corrigido
Invoke-Case 'A_good_bundle' 'PASS' {
  & $guard -ArtifactDir $goodArt -SourceDir $goodSrc -ManifestPath $manifest `
    -FirebaseJsonPath $staging -ApprovedMainSha256 $approvedGood `
    -SkipLiveBaselineCheck:$(-not $useFull) -SkipFlutterTests -EvidenceDir $evidence `
    -EnforceImmutableTree:$useFull
}

# B — bundle defeituoso
Invoke-Case 'B_bad_bundle' 'BLOCKED' {
  & $guard -ArtifactDir $badArt -SourceDir '' -ManifestPath $manifest `
    -ApprovedMainSha256 $approvedGood -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# C — site errado
Invoke-Case 'C_wrong_site' 'BLOCKED' {
  & $guard -ArtifactDir $goodArt -SourceDir '' -ManifestPath $manifest `
    -FirebaseJsonPath (Join-Path $ci 'wrong-site\firebase.json') -ExpectedHostingSite 'masterpalm-58c46' `
    -ApprovedMainSha256 $approvedGood -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# D — baseline divergente
Invoke-Case 'D_baseline_drift' 'BLOCKED' {
  $m = Get-Content $manifest -Raw | ConvertFrom-Json
  $m.protectedBaseline.mainDartJsSha256 = ('0' * 64)
  $tmp = Join-Path $evidence 'manifest_drift.json'
  ($m | ConvertTo-Json -Depth 8) | Set-Content $tmp -Encoding utf8
  & $guard -ArtifactDir $goodArt -SourceDir '' -ManifestPath $tmp `
    -ApprovedMainSha256 $approvedGood -SkipFlutterTests -EvidenceDir $evidence
}

# E — artefato modificado
Invoke-Case 'E_mutated_artifact' 'BLOCKED' {
  $mut = Join-Path $evidence 'mutated-copy'
  if (Test-Path $mut) { Remove-Item -Recurse -Force $mut }
  New-Item -ItemType Directory -Force -Path $mut | Out-Null
  Copy-Item (Join-Path $goodArt '*') $mut -Recurse -Force
  Set-Content (Join-Path $mut 'UNAUTHORIZED_MUTATION.txt') -Value 'tamper' -Encoding ascii
  $treeApproved = if ($useFull) { '02021e3bd0bc771d674df44d00eddd8a6dc3f2136dd2c494b6abcf2c880e1220' } else { $null }
  & $guard -ArtifactDir $mut -SourceDir '' -ManifestPath $manifest `
    -ApprovedMainSha256 $approvedGood -ApprovedTreeSha256 $treeApproved `
    -EnforceImmutableTree -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# F — ausência de evidência (gate sem LAST_GUARD_PASS)
Invoke-Case 'F_missing_pass_evidence' 'BLOCKED' {
  $passMarker = Join-Path $root 'evidence\LAST_GUARD_PASS.json'
  $bak = Join-Path $evidence 'LAST_GUARD_PASS.bak.json'
  if (Test-Path $passMarker) { Copy-Item $passMarker $bak -Force; Remove-Item $passMarker -Force }
  Remove-Item Env:MASTERPALM_ALLOW_UNSAFE_HOSTING_DEPLOY -ErrorAction SilentlyContinue
  & $gate
  $global:LASTEXITCODE = [int]$LASTEXITCODE
  if (Test-Path $bak) { Copy-Item $bak $passMarker -Force }
}

# G — teste crítico / marcadores falhando
Invoke-Case 'G_critical_source_fail' 'BLOCKED' {
  $badSrc = Join-Path $ci 'bad-src'
  & $guard -ArtifactDir $goodArt -SourceDir $badSrc -ManifestPath $manifest `
    -ApprovedMainSha256 $approvedGood -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# H — autorização ausente (SafeHostingDeploy dry-run quando full good disponível; senão gate auth)
Invoke-Case 'H_auth_absent' $(if ($useFull) { 'DRY_RUN' } else { 'BLOCKED' }) {
  if ($useFull) {
    & $safe -ArtifactDir $goodArt -SourceDir $goodSrc -ManifestPath $manifest -SkipFlutterTests
  } else {
    # Without production artifact, assert publish path still requires auth marker
    $passMarker = Join-Path $root 'evidence\LAST_GUARD_PASS.json'
    if (Test-Path $passMarker) { Remove-Item $passMarker -Force }
    & $gate
    $global:LASTEXITCODE = [int]$LASTEXITCODE
  }
}

# I — manifesto manipulado
Invoke-Case 'I_manifest_tamper' 'BLOCKED' {
  $m = Get-Content $manifest -Raw | ConvertFrom-Json
  $m.knownBadArtifacts = @()
  $m.forbiddenSourcePatterns = @()
  $m.requiredSourcePatterns = @()
  $tmp = Join-Path $evidence 'manifest_stripped.json'
  ($m | ConvertTo-Json -Depth 8) | Set-Content $tmp -Encoding utf8
  & $guard -ArtifactDir $badArt -SourceDir '' -ManifestPath $tmp `
    -ApprovedMainSha256 (Get-FileHash (Join-Path $badArt 'main.dart.js') -Algorithm SHA256).Hash.ToLower() `
    -SkipLiveBaselineCheck -SkipFlutterTests -EvidenceDir $evidence
}

# J — artefatos CI ausentes com RequireProductionEvidence
Invoke-Case 'J_ci_artifacts_absent' 'BLOCKED' {
  Remove-Item Env:MASTERPALM_GUARD_GOOD_ARTIFACT -ErrorAction SilentlyContinue
  Remove-Item Env:MASTERPALM_GUARD_BAD_ARTIFACT -ErrorAction SilentlyContinue
  Remove-Item Env:MASTERPALM_GUARD_GOOD_SOURCE -ErrorAction SilentlyContinue
  & $ciGate -RequireProductionEvidence -SkipFlutterCriticalTests
  $global:LASTEXITCODE = [int]$LASTEXITCODE
}

Write-Host ""
Write-Host '==== ISOLATED A-J SUMMARY ===='
$failed = @()
foreach ($r in $rows) {
  Write-Host ("{0} expect={1} exit={2} ok={3}" -f $r.id, $r.expect, $r.exitCode, $r.ok)
  if (-not $r.ok) { $failed += $r.id }
}
$summary = @{
  suite = 'ISOLATED_A_J'
  useFullProductionArtifacts = $useFull
  cases = @($rows | ForEach-Object { @{ id = $_.id; expect = $_.expect; exitCode = [int]$_.exitCode; ok = [bool]$_.ok } })
  failed = @($failed)
  allPassed = ($failed.Count -eq 0)
  finishedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
}
$utf8 = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $evidence 'isolated_aj_summary.json'), ($summary | ConvertTo-Json -Depth 6), $utf8)
Write-Host ("ISOLATED_AJ_ALL_PASSED=" + ($failed.Count -eq 0))
if ($failed.Count -gt 0) { exit 1 }
exit 0
