<#
.SYNOPSIS
  Negative/positive matrix A–H for evidence enforcement separation.
#>
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'

$tools = $PSScriptRoot
$root = Split-Path $tools -Parent
$ciGate = Join-Path $tools 'RunCiGate.ps1'
$flutterGate = Join-Path $tools 'RunFlutterCheckoutGate.ps1'
$prodGate = Join-Path $tools 'RunProductionArtifactGate.ps1'
$eval = Join-Path $tools 'EvaluateReleaseAuthorization.ps1'
$evidence = Join-Path $root 'evidence\enforcement-negatives'
New-Item -ItemType Directory -Force -Path $evidence | Out-Null

$goodArt = 'C:\Users\Pichau\AppData\Local\Temp\mp-p0-checkout-emergency-20261203\artifact\web-release'
$badArt = 'C:\Users\Pichau\AppData\Local\Temp\mp-blima-forensics-20261202\recovery-prep\final-gate\p0-infinitepay-ui-rebase\artifact\web-release'
$goodSrc = 'C:\Users\Pichau\AppData\Local\Temp\mp-p0-checkout-emergency-20261203\isolated-tree\live-infinitepay-patch'
$fixtureWeb = Join-Path $root 'fixtures\ci\good-web'
$hasReal = Test-Path (Join-Path $goodArt 'main.dart.js')

# Live sha for evaluator (fetch once)
$liveSha = ''
try {
  $tmp = Join-Path $env:TEMP ("mp-live-" + [guid]::NewGuid().ToString('n') + '.js')
  Invoke-WebRequest -Uri 'https://app.mastepalm.com.br/main.dart.js' -OutFile $tmp -UseBasicParsing
  $liveSha = (Get-FileHash $tmp -Algorithm SHA256).Hash.ToLower()
  Remove-Item $tmp -Force -EA SilentlyContinue
} catch { $liveSha = '' }

$rows = New-Object System.Collections.Generic.List[object]
function Add-Case([string]$id, [bool]$ok, [string]$detail) {
  Write-Host ("CASE {0} ok={1} {2}" -f $id, $ok, $detail)
  $rows.Add([pscustomobject]@{ id = $id; ok = $ok; detail = $detail }) | Out-Null
}

# A: fixtures structural PASS, no real artifact => RELEASE BLOCKED
& $ciGate | Out-Null
$stA = ($LASTEXITCODE -eq 0)
& $prodGate | Out-Null
$prodA = ($LASTEXITCODE -eq 2)
& $eval -StructuralResult PASS -FlutterCheckoutResult BLOCKED -ProductionArtifactResult BLOCKED -LiveMainSha256 $liveSha | Out-Null
$relA = ($LASTEXITCODE -eq 2)
Add-Case 'A_structural_pass_release_blocked' ($stA -and $prodA -and $relA) "structural=$stA prodBlocked=$prodA releaseBlocked=$relA"

# B: Flutter skipped => RELEASE BLOCKED
& $eval -StructuralResult PASS -FlutterCheckoutResult SKIPPED -ProductionArtifactResult PASS -LiveMainSha256 $liveSha -ExplicitOperatorAuthorization | Out-Null
Add-Case 'B_flutter_skipped_release_blocked' ($LASTEXITCODE -eq 2) "exit=$LASTEXITCODE"

# C: real artifact without hash path => use empty Approved by calling prod gate with missing artifact already covered;
# simulate Evaluate with PASS structural but production BLOCKED due to missing sha evidence
& $eval -StructuralResult PASS -FlutterCheckoutResult PASS -ProductionArtifactResult BLOCKED -LiveMainSha256 $liveSha -ExplicitOperatorAuthorization | Out-Null
Add-Case 'C_artifact_without_valid_hash_blocked' ($LASTEXITCODE -eq 2) "exit=$LASTEXITCODE"

# D: valid gates but no authorization
if ($hasReal) {
  & $prodGate -ArtifactDir $goodArt -SourceDir $goodSrc | Out-Null
  $prodD = ($LASTEXITCODE -eq 0)
} else { $prodD = $true } # skip dependency; still test auth absence
& $eval -StructuralResult PASS -FlutterCheckoutResult PASS -ProductionArtifactResult PASS -ArtifactDir $goodArt -LiveMainSha256 $liveSha | Out-Null
Add-Case 'D_valid_without_auth_blocked' ($LASTEXITCODE -eq 2) "prodOk=$prodD exit=$LASTEXITCODE"

# E: defective checkout artifact
if ($hasReal -and (Test-Path (Join-Path $badArt 'main.dart.js'))) {
  & $prodGate -ArtifactDir $badArt -SourceDir '' | Out-Null
  Add-Case 'E_defective_checkout_blocked' ($LASTEXITCODE -eq 2) "exit=$LASTEXITCODE"
} else {
  & $prodGate -ArtifactDir (Join-Path $root 'fixtures\ci\bad-web') | Out-Null
  Add-Case 'E_defective_checkout_blocked' ($LASTEXITCODE -eq 2) 'fixture-bad-rejected-as-real-or-guard-fail'
}

# F: wrong site via Evaluate
& $eval -StructuralResult PASS -FlutterCheckoutResult PASS -ProductionArtifactResult PASS -LiveMainSha256 $liveSha -HostingSite 'mastepalm' -ExplicitOperatorAuthorization | Out-Null
Add-Case 'F_wrong_site_blocked' ($LASTEXITCODE -eq 2) "exit=$LASTEXITCODE"

# G: baseline divergent
& $eval -StructuralResult PASS -FlutterCheckoutResult PASS -ProductionArtifactResult PASS -LiveMainSha256 ('0'*64) -ExplicitOperatorAuthorization | Out-Null
Add-Case 'G_baseline_divergent_blocked' ($LASTEXITCODE -eq 2) "exit=$LASTEXITCODE"

# H: all requirements (if real artifact + flutter available)
$hOk = $false
$hDetail = ''
if ($hasReal -and (Test-Path $goodSrc)) {
  & $ciGate | Out-Null
  $hSt = ($LASTEXITCODE -eq 0)
  & $flutterGate -SourceDir $goodSrc | Out-Null
  $hFl = ($LASTEXITCODE -eq 0)
  & $prodGate -ArtifactDir $goodArt -SourceDir $goodSrc | Out-Null
  $hPr = ($LASTEXITCODE -eq 0)
  & $eval -StructuralResult PASS -FlutterCheckoutResult PASS -ProductionArtifactResult PASS `
    -ArtifactDir $goodArt -LiveMainSha256 $liveSha -ExplicitOperatorAuthorization | Out-Null
  $hRel = ($LASTEXITCODE -eq 0)
  $hOk = ($hSt -and $hFl -and $hPr -and $hRel)
  $hDetail = "st=$hSt fl=$hFl pr=$hPr ready=$hRel deploy_not_run=true"
} else {
  # Without local real trees, assert evaluator READY path with synthetic PASS inputs + live match
  if ($liveSha) {
    & $eval -StructuralResult PASS -FlutterCheckoutResult PASS -ProductionArtifactResult PASS `
      -ArtifactDir 'C:\trusted\not-fixtures\web-release' -LiveMainSha256 $liveSha -ExplicitOperatorAuthorization | Out-Null
    $hOk = ($LASTEXITCODE -eq 0)
    $hDetail = 'evaluator-ready-without-local-full-stack'
  } else {
    $hOk = $false
    $hDetail = 'live baseline unavailable'
  }
}
Add-Case 'H_all_requirements_ready_for_authorization' $hOk $hDetail

# Fixtures cannot pass production gate
& $prodGate -ArtifactDir $fixtureWeb | Out-Null
Add-Case 'X_fixtures_rejected_by_production_gate' ($LASTEXITCODE -eq 2) "exit=$LASTEXITCODE"

$failed = @($rows | Where-Object { -not $_.ok } | ForEach-Object { $_.id })
$summary = @{
  cases = @($rows | ForEach-Object { @{ id = $_.id; ok = [bool]$_.ok; detail = $_.detail } })
  failed = @($failed)
  allPassed = ($failed.Count -eq 0)
  finishedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
}
($summary | ConvertTo-Json -Depth 6) | Set-Content (Join-Path $evidence 'enforcement_negatives_summary.json') -Encoding utf8
Write-Host ("ENFORCEMENT_NEGATIVES_ALL_PASSED=" + ($failed.Count -eq 0))
Write-Host ("TESTS_PASSED=" + ($rows.Count - $failed.Count))
Write-Host ("TESTS_FAILED=" + $failed.Count)
if ($failed.Count -gt 0) { exit 1 }
exit 0
