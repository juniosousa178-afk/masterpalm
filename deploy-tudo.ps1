# Deploy completo: Firestore rules + Cloud Functions + Hosting
# Uso: .\deploy-tudo.ps1
# Para incluir rebuild do site: .\deploy-tudo.ps1 -BuildWeb

param(
    [switch]$BuildWeb
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if ($BuildWeb) {
    Write-Host "Building Flutter web..." -ForegroundColor Cyan
    fvm flutter build web --release
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Write-Host "Deploying Firebase (rules + functions + hosting) — Hosting gated..." -ForegroundColor Cyan
$gate = Join-Path $PSScriptRoot 'release-guard\tools\AssertHostingDeployAllowed.ps1'
if (-not (Test-Path $gate)) { Write-Error 'release-guard missing — Hosting deploy blocked'; exit 2 }
& $gate
if ($LASTEXITCODE -ne 0) {
    Write-Error 'Hosting BLOCKED by Release Guard. Use release-guard\tools\PublishHostingOfficial.ps1'
    exit 2
}
firebase deploy
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Deploy concluido." -ForegroundColor Green
