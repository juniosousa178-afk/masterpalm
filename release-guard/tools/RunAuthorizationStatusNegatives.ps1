<#
.SYNOPSIS
  Cases A–I: authorization status false-positive / RELEASE_READY separation.
  Never deploys. Isolated simulation only.
#>
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'

$tools = $PSScriptRoot
$root = Split-Path $tools -Parent
$ciGate = Join-Path $tools 'RunCiGate.ps1'
$eval = Join-Path $tools 'EvaluateReleaseAuthorization.ps1'
$wf = Join-Path (Split-Path $root -Parent) '.github\workflows\release-guard.yml'
$evidence = Join-Path $root 'evidence\auth-status-negatives'
$authJson = Join-Path $root 'evidence\release-auth\release_authorization.json'
New-Item -ItemType Directory -Force -Path $evidence | Out-Null

$rows = New-Object System.Collections.Generic.List[object]
function Add-Case([string]$id, [bool]$ok, [string]$detail) {
  Write-Host ("CASE {0} ok={1} {2}" -f $id, $ok, $detail)
  $rows.Add([pscustomobject]@{ id = $id; ok = $ok; detail = $detail }) | Out-Null
}

function Invoke-Eval {
  param(
    [Parameter(Mandatory)]$ArgsHash
  )
  if (Test-Path $authJson) { Remove-Item $authJson -Force -EA SilentlyContinue }
  & $eval @ArgsHash | Out-Host
  $code = [int]$LASTEXITCODE
  $rep = $null
  if (Test-Path $authJson) {
    $rep = Get-Content $authJson -Raw | ConvertFrom-Json
  }
  return [pscustomobject]@{
    ExitCode = $code
    Ready = [bool]($rep -and $rep.productionReleaseReady -eq $true)
    Approved = [bool]($rep -and $rep.productionReleaseApproved -eq $true)
    Status = $(if ($rep) { [string]$rep.releaseStatus } else { '' })
    Blocks = $(if ($rep) { @($rep.blocks) } else { @() })
    DeployExecuted = [bool]($rep -and $rep.deployExecuted -eq $true)
  }
}

$liveSha = ''
try {
  $tmp = Join-Path $env:TEMP ("mp-live-auth-" + [guid]::NewGuid().ToString('n') + '.js')
  Invoke-WebRequest -Uri 'https://app.mastepalm.com.br/main.dart.js' -OutFile $tmp -UseBasicParsing
  $liveSha = (Get-FileHash $tmp -Algorithm SHA256).Hash.ToLower()
  Remove-Item $tmp -Force -EA SilentlyContinue
} catch { $liveSha = '' }

$manifestLive = ''
$mPath = Join-Path $root 'baseline\manifest.json'
if (Test-Path $mPath) {
  $manifestLive = [string](Get-Content $mPath -Raw | ConvertFrom-Json).protectedBaseline.mainDartJsSha256
}
if (-not $liveSha -and $manifestLive) { $liveSha = $manifestLive }

# A: Structural PASS with fixtures => RELEASE_READY=false
& $ciGate | Out-Null
$stA = ($LASTEXITCODE -eq 0)
$rA = Invoke-Eval @{ StructuralResult = 'PASS'; FlutterCheckoutResult = 'BLOCKED'; ProductionArtifactResult = 'BLOCKED'; LiveMainSha256 = $liveSha }
Add-Case 'A_structural_pass_release_ready_false' ($stA -and ($rA.ExitCode -eq 2) -and (-not $rA.Ready)) "structural=$stA exit=$($rA.ExitCode) ready=$($rA.Ready)"

# B: Flutter BLOCKED => RELEASE_READY=false
$rB = Invoke-Eval @{ StructuralResult = 'PASS'; FlutterCheckoutResult = 'BLOCKED'; ProductionArtifactResult = 'PASS'; LiveMainSha256 = $liveSha; ExplicitOperatorAuthorization = $true }
Add-Case 'B_flutter_blocked_release_ready_false' (($rB.ExitCode -eq 2) -and (-not $rB.Ready)) "exit=$($rB.ExitCode) ready=$($rB.Ready)"

# C: Production Artifact BLOCKED
$rC = Invoke-Eval @{ StructuralResult = 'PASS'; FlutterCheckoutResult = 'PASS'; ProductionArtifactResult = 'BLOCKED'; LiveMainSha256 = $liveSha; ExplicitOperatorAuthorization = $true }
Add-Case 'C_prod_blocked_release_ready_false' (($rC.ExitCode -eq 2) -and (-not $rC.Ready)) "exit=$($rC.ExitCode) ready=$($rC.Ready)"

# D: Explicit auth absent
$rD = Invoke-Eval @{ StructuralResult = 'PASS'; FlutterCheckoutResult = 'PASS'; ProductionArtifactResult = 'PASS'; LiveMainSha256 = $liveSha }
Add-Case 'D_auth_absent_release_ready_false' (($rD.ExitCode -eq 2) -and (-not $rD.Ready) -and ($rD.Blocks -contains 'EXPLICIT_OPERATOR_AUTHORIZATION_REQUIRED')) "exit=$($rD.ExitCode)"

# E: Baseline divergent
$rE = Invoke-Eval @{ StructuralResult = 'PASS'; FlutterCheckoutResult = 'PASS'; ProductionArtifactResult = 'PASS'; LiveMainSha256 = ('0'*64); ExplicitOperatorAuthorization = $true }
$eHasDrift = @($rE.Blocks | Where-Object { $_ -like 'LIVE_BASELINE_DRIFT*' }).Count -gt 0
Add-Case 'E_baseline_divergent_release_ready_false' (($rE.ExitCode -eq 2) -and (-not $rE.Ready) -and $eHasDrift) "exit=$($rE.ExitCode) drift=$eHasDrift"

# F: Wrong Firebase site
$rF = Invoke-Eval @{ StructuralResult = 'PASS'; FlutterCheckoutResult = 'PASS'; ProductionArtifactResult = 'PASS'; LiveMainSha256 = $liveSha; HostingSite = 'mastepalm'; ExplicitOperatorAuthorization = $true }
$fWrong = @($rF.Blocks | Where-Object { $_ -like 'WRONG_HOSTING_SITE*' }).Count -gt 0
Add-Case 'F_wrong_site_release_ready_false' (($rF.ExitCode -eq 2) -and (-not $rF.Ready) -and $fWrong) "exit=$($rF.ExitCode) wrong=$fWrong"

# G: Incomplete evidence authorization attempt => JOB FAIL semantics (exit 2)
$rG = Invoke-Eval @{ StructuralResult = 'PASS'; FlutterCheckoutResult = 'UNKNOWN'; ProductionArtifactResult = 'UNKNOWN'; LiveMainSha256 = ''; ExplicitOperatorAuthorization = $true }
Add-Case 'G_incomplete_attempt_fails' (($rG.ExitCode -eq 2) -and (-not $rG.Ready)) "exit=$($rG.ExitCode)"

# H: PR workflow posture
$wfText = Get-Content $wf -Raw
$hasReport = $wfText -match '(?m)^\s*name:\s*RELEASE_STATUS_REPORT\s*$'
$hasReady = $wfText -match '(?m)^\s*name:\s*PRODUCTION_RELEASE_READY\s*$'
$noLegacyAuthJob = -not ($wfText -match '(?m)^\s*name:\s*HOSTING_DEPLOY_AUTHORIZATION\s*$')
$reportIf = $wfText -match "release-status-report:[\s\S]*?github\.event_name == 'pull_request'[\s\S]*?github\.event_name == 'push'"
$readyIf = $wfText -match "production-release-ready:[\s\S]*?github\.event_name == 'workflow_dispatch'"
$prForcesNotApproved = ($wfText -match 'PR_CANNOT_APPROVE_RELEASE=true') -and ($wfText -match 'RELEASE_STATUS=NOT_APPROVED')
$dispatchFails = $wfText -match 'BLOCKED_RELEASE_ATTEMPT_FAILS=true'
Add-Case 'H_pr_no_false_authorization_check' ($hasReport -and $hasReady -and $noLegacyAuthJob -and $reportIf -and $readyIf -and $prForcesNotApproved -and $dispatchFails) "report=$hasReport readyJob=$hasReady noLegacy=$noLegacyAuthJob reportIf=$reportIf readyIf=$readyIf"

# I: Positive simulation — READY only with all PASS + live match + explicit auth; no deploy; approved stays false
$rI = Invoke-Eval @{
  StructuralResult = 'PASS'
  FlutterCheckoutResult = 'PASS'
  ProductionArtifactResult = 'PASS'
  ArtifactDir = 'C:\trusted\not-fixtures\web-release'
  LiveMainSha256 = $liveSha
  ExplicitOperatorAuthorization = $true
}
Add-Case 'I_positive_ready_not_deploy' (($rI.ExitCode -eq 0) -and $rI.Ready -and (-not $rI.Approved) -and (-not $rI.DeployExecuted) -and ($rI.Status -eq 'READY')) "exit=$($rI.ExitCode) ready=$($rI.Ready) approved=$($rI.Approved)"

# Fixtures path rejected
$rX = Invoke-Eval @{
  StructuralResult = 'PASS'
  FlutterCheckoutResult = 'PASS'
  ProductionArtifactResult = 'PASS'
  ArtifactDir = (Join-Path $root 'fixtures\ci\good-web')
  LiveMainSha256 = $liveSha
  ExplicitOperatorAuthorization = $true
}
$xFix = ($rX.Blocks -contains 'FIXTURES_CANNOT_APPROVE_RELEASE')
Add-Case 'X_fixtures_cannot_approve' (($rX.ExitCode -eq 2) -and (-not $rX.Ready) -and $xFix) "exit=$($rX.ExitCode) fixtures=$xFix"

$failed = @($rows | Where-Object { -not $_.ok } | ForEach-Object { $_.id })
$summary = @{
  cases = @($rows | ForEach-Object { @{ id = $_.id; ok = [bool]$_.ok; detail = $_.detail } })
  failed = @($failed)
  allPassed = ($failed.Count -eq 0)
  finishedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
}
($summary | ConvertTo-Json -Depth 6) | Set-Content (Join-Path $evidence 'auth_status_negatives_summary.json') -Encoding utf8
Write-Host ("AUTH_STATUS_NEGATIVES_ALL_PASSED=" + ($failed.Count -eq 0))
Write-Host ("TESTS_PASSED=" + ($rows.Count - $failed.Count))
Write-Host ("TESTS_FAILED=" + $failed.Count)
if ($failed.Count -gt 0) { exit 1 }
exit 0
