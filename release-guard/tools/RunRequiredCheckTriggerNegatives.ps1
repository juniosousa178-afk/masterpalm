<#
.SYNOPSIS
  Cases A–K: required-check trigger hardening (local YAML + gate semantics).
  Does not prove remote GitHub enforcement.
#>
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'

$tools = $PSScriptRoot
$root = Split-Path $tools -Parent
$repo = Split-Path $root -Parent
$wf = Join-Path $repo '.github\workflows\release-guard.yml'
$ciGate = Join-Path $tools 'RunCiGate.ps1'
$eval = Join-Path $tools 'EvaluateReleaseAuthorization.ps1'
$evidence = Join-Path $root 'evidence\required-check-trigger-negatives'
New-Item -ItemType Directory -Force -Path $evidence | Out-Null

$rows = New-Object System.Collections.Generic.List[object]
function Add-Case([string]$id, [bool]$ok, [string]$detail) {
  Write-Host ("CASE {0} ok={1} {2}" -f $id, $ok, $detail)
  $rows.Add([pscustomobject]@{ id = $id; ok = $ok; detail = $detail }) | Out-Null
}

if (-not (Test-Path $wf)) { Write-Host 'WORKFLOW_MISSING'; exit 2 }
$wfText = Get-Content $wf -Raw

# Parse helpers
$prBlock = [regex]::Match($wfText, '(?ms)pull_request:\s*(.*?)(?=\n  push:|\n  workflow_dispatch:)').Groups[1].Value
$pushBlock = [regex]::Match($wfText, '(?ms)push:\s*(.*?)(?=\n  workflow_dispatch:)').Groups[1].Value

# A–D: PR always triggers structural regardless of path (no paths under pull_request)
$prHasBranches = $prBlock -match 'release/consignment-hosting-restore-consolidated'
$prHasPaths = $prBlock -match '(?m)^\s*paths\s*:'
Add-Case 'A_flutter_only_pr_still_triggers' ($prHasBranches -and -not $prHasPaths) "branches=$prHasBranches noPaths=$(-not $prHasPaths)"
Add-Case 'B_docs_only_pr_still_triggers' ($prHasBranches -and -not $prHasPaths) 'same-as-A'
Add-Case 'C_finance_only_pr_still_triggers' ($prHasBranches -and -not $prHasPaths) 'same-as-A'
Add-Case 'D_release_guard_pr_still_triggers' ($prHasBranches -and -not $prHasPaths) 'same-as-A'

# E: structural failure exits non-zero (RunCiGate present; simulate missing gate file check in workflow)
$failOnMissing = $wfText -match 'RunCiGate\.ps1 missing'
$structJob = [regex]::Match($wfText, '(?ms)^  structural-guard-validation:.*?(?=^  [a-z].*:)').Value
# Ignore comments that mention continue-on-error; require absence of YAML key.
$noContinueOnStructural = -not ($structJob -match '(?m)^\s*continue-on-error\s*:')
Add-Case 'E_structural_failure_design' ($failOnMissing -and $noContinueOnStructural) "missingGateFail=$failOnMissing noCoE=$noContinueOnStructural"

# F: structural success path via real RunCiGate
& $ciGate | Out-Null
Add-Case 'F_structural_success_local' ($LASTEXITCODE -eq 0) "exit=$LASTEXITCODE"

# G/H: no flutter source / no real artifact => release not approved
$rG = & $eval -StructuralResult PASS -FlutterCheckoutResult BLOCKED -ProductionArtifactResult PASS -LiveMainSha256 ('a'*64) -ExplicitOperatorAuthorization 2>&1 | Out-Null; $cG = $LASTEXITCODE
$authJson = Join-Path $root 'evidence\release-auth\release_authorization.json'
$repG = if (Test-Path $authJson) { Get-Content $authJson -Raw | ConvertFrom-Json } else { $null }
Add-Case 'G_no_flutter_source_not_approved' (($cG -eq 2) -and (-not [bool]$repG.productionReleaseApproved) -and (-not [bool]$repG.productionReleaseReady)) "exit=$cG"

$rH = & $eval -StructuralResult PASS -FlutterCheckoutResult PASS -ProductionArtifactResult BLOCKED -LiveMainSha256 ('a'*64) -ExplicitOperatorAuthorization 2>&1 | Out-Null; $cH = $LASTEXITCODE
$repH = if (Test-Path $authJson) { Get-Content $authJson -Raw | ConvertFrom-Json } else { $null }
Add-Case 'H_no_real_artifact_not_approved' (($cH -eq 2) -and (-not [bool]$repH.productionReleaseApproved) -and (-not [bool]$repH.productionReleaseReady)) "exit=$cH"

# I: push vs PR distinct structural names
$hasPrName = $wfText -match '(?m)^\s*name:\s*STRUCTURAL_GUARD_VALIDATION\s*$'
$hasPushName = $wfText -match '(?m)^\s*name:\s*STRUCTURAL_GUARD_PUSH_DIAGNOSTIC\s*$'
$prJobIf = $wfText -match "structural-guard-validation:[\s\S]*?if:\s*github\.event_name == 'pull_request' \|\| github\.event_name == 'workflow_dispatch'"
$pushJobIf = $wfText -match "structural-guard-push-diagnostic:[\s\S]*?if:\s*github\.event_name == 'push'"
Add-Case 'I_push_pr_no_duplicate_required_name' ($hasPrName -and $hasPushName -and $prJobIf -and $pushJobIf) "prName=$hasPrName pushName=$hasPushName"

# J: required structural job not skipped on PR (no if:false; PR event selects the job)
$prStructuralAlways = $prJobIf -and -not ($wfText -match "structural-guard-validation:[\s\S]*?if:\s*false")
Add-Case 'J_structural_not_skippable_on_pr' $prStructuralAlways "prJobBound=$prJobIf"

# K: limitation documented — workflow self-mod cannot be fully stopped locally
$docs = Get-Content (Join-Path $root 'docs\CI_EVIDENCE_GATES.md') -Raw
$kDoc = $docs -match 'workflow self-modification' -or $docs -match 'CODEOWNERS on `\.\./\.github/workflows' -or $docs -match 'CODEOWNERS on'
# simpler
$kDoc = $docs -match 'self-modification' -or $docs -match 'CODEOWNERS'
Add-Case 'K_malicious_workflow_limitation_documented' ([bool]$kDoc) "documented=$([bool]$kDoc)"

# Extra safety assertions
$permsRead = $wfText -match '(?ms)permissions:\s*contents:\s*read'
$noWrite = -not ($wfText -match 'contents:\s*write|actions:\s*write|administration:\s*write')
$noPrTarget = -not ($wfText -match 'pull_request_target')
$noDeploy = -not ($wfText -match 'firebase deploy')
$readyDispatchOnly = $wfText -match "production-release-ready:[\s\S]*?github\.event_name == 'workflow_dispatch'"
$reportInformational = $wfText -match 'RELEASE_STATUS=NOT_APPROVED' -and $wfText -match 'PR_CANNOT_APPROVE_RELEASE=true'
Add-Case 'X_permissions_and_no_deploy' ($permsRead -and $noWrite -and $noPrTarget -and $noDeploy -and $readyDispatchOnly -and $reportInformational) "read=$permsRead"

$failed = @($rows | Where-Object { -not $_.ok } | ForEach-Object { $_.id })
# dedupe accidental double J if any
$failed = @($failed | Select-Object -Unique)
$summary = @{
  cases = @($rows | ForEach-Object { @{ id = $_.id; ok = [bool]$_.ok; detail = $_.detail } })
  failed = @($failed)
  allPassed = ($failed.Count -eq 0)
  finishedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
  note = 'Local YAML/gate checks only — remote ruleset enforcement not proven'
}
($summary | ConvertTo-Json -Depth 6) | Set-Content (Join-Path $evidence 'required_check_trigger_negatives.json') -Encoding utf8
Write-Host ("REQUIRED_CHECK_TRIGGER_NEGATIVES_ALL_PASSED=" + ($failed.Count -eq 0))
Write-Host ("TESTS_PASSED=" + (@($rows | Where-Object ok).Count))
Write-Host ("TESTS_FAILED=" + $failed.Count)
if ($failed.Count -gt 0) { $failed | ForEach-Object { Write-Host "FAILED $_" }; exit 1 }
exit 0
