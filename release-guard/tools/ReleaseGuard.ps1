<#
.SYNOPSIS
  MasterPalm Hosting release guard (fail-closed). Returns only PASS or BLOCKED.

.DESCRIPTION
  Blocks known checkout regressions (attemptId RangeError), missing mass-wipe
  protection, wrong hosting site, baseline drift, and mutated artifacts.
  Does NOT deploy. Exit code 0 = PASS, 2 = BLOCKED, 1 = usage/error.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ArtifactDir,
  [string]$SourceDir = '',
  [string]$ManifestPath = '',
  [string]$ExpectedHostingSite = 'masterpalm-58c46',
  [string]$ExpectedProject = 'masterpalm-58c46',
  [string]$LiveMainUrl = 'https://app.mastepalm.com.br/main.dart.js',
  [string]$FirebaseJsonPath = '',
  [string]$ApprovedMainSha256 = '',
  [string]$ApprovedTreeSha256 = '',
  [switch]$EnforceImmutableTree,
  [switch]$SkipLiveBaselineCheck,
  [switch]$SkipFlutterTests,
  [string]$EvidenceDir = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Guard([string]$msg) { Write-Host "[release-guard] $msg" }

function Get-Sha256([string]$path) {
  return (Get-FileHash -Path $path -Algorithm SHA256).Hash.ToLower()
}

function Get-TreeSha256([string]$dir) {
  $files = Get-ChildItem -Path $dir -Recurse -File | Sort-Object FullName
  $sb = New-Object System.Text.StringBuilder
  foreach ($f in $files) {
    $rel = $f.FullName.Substring((Resolve-Path $dir).Path.Length + 1).Replace('\', '/')
    [void]$sb.Append("$rel=$(Get-Sha256 $f.FullName)`n")
  }
  $bytes = [Text.Encoding]::UTF8.GetBytes($sb.ToString())
  return [BitConverter]::ToString((New-Object Security.Cryptography.SHA256Managed).ComputeHash($bytes)).Replace('-', '').ToLower()
}

function Test-AttemptIdJsSafe([string]$mainJsPath, [ref]$detail) {
  if (-not (Test-Path $mainJsPath)) {
    $detail.Value = 'main.dart.js missing'
    return $false
  }
  $content = [IO.File]::ReadAllText($mainJsPath)
  $idx = $content.IndexOf('return"att_"')
  if ($idx -lt 0) { $idx = $content.IndexOf("return'att_'") }
  if ($idx -lt 0) {
    $detail.Value = 'attemptId builder marker return"att_" not found'
    return $false
  }
  $from = [Math]::Max(0, $idx - 500)
  $window = $content.Substring($from, [Math]::Min(900, $content.Length - $from))
  # Prefer the last mC(N) before return"att_" (the attemptId suffix RNG).
  $matches = [regex]::Matches($window, 'mC\((\d+)\)')
  if ($matches.Count -eq 0) {
    $detail.Value = 'could not locate nextInt/mC bound near attemptId builder'
    return $false
  }
  $m = $matches[$matches.Count - 1]
  $bound = [int64]$m.Groups[1].Value
  if ($bound -le 0) {
    $detail.Value = "attemptId executable bound=$bound (RangeError regression)"
    return $false
  }
  if ($bound -gt 4294967296) {
    $detail.Value = "attemptId executable bound=$bound exceeds Random.nextInt max"
    return $false
  }
  $detail.Value = "attemptId executable bound=$bound window_ok"
  return $true
}

function Test-SourceAttemptIdSafe([string]$sourceDir, [ref]$detail) {
  $file = Join-Path $sourceDir 'lib\catalog\checkout_attempt_session.dart'
  if (-not (Test-Path $file)) {
    $detail.Value = 'checkout_attempt_session.dart missing'
    return $false
  }
  $src = [IO.File]::ReadAllText($file)
  if ($src -match 'nextInt\(\s*1\s*<<\s*32\s*\)') {
    $detail.Value = 'source contains nextInt(1 << 32)'
    return $false
  }
  if ($src -notmatch '0x7fffffff') {
    $detail.Value = 'source missing 0x7fffffff attemptId bound'
    return $false
  }
  if ($src -notmatch '_kAttemptRandExclusive') {
    $detail.Value = 'source missing _kAttemptRandExclusive'
    return $false
  }
  $detail.Value = 'source attemptId bound ok'
  return $true
}

function Test-MassWipeProtected([string]$sourceDir, [ref]$detail) {
  $file = Join-Path $sourceDir 'lib\utils\limpar_firestore.dart'
  if (-not (Test-Path $file)) {
    $detail.Value = 'limpar_firestore.dart missing'
    return $false
  }
  $src = [IO.File]::ReadAllText($file)
  if ($src -notmatch 'kMassSalesWipeEnabled\s*=\s*false') {
    $detail.Value = 'kMassSalesWipeEnabled is not false'
    return $false
  }
  if ($src -notmatch 'limparApenasVendas') {
    $detail.Value = 'limparApenasVendas missing'
    return $false
  }
  if ($src -notmatch '_assertMassWipeAllowed') {
    $detail.Value = 'mass wipe assert helper missing'
    return $false
  }
  $detail.Value = 'mass-wipe containment present'
  return $true
}

function Test-HostingSiteConfig([string]$firebaseJsonPath, [string]$expectedSite, [ref]$detail) {
  if (-not $firebaseJsonPath -or -not (Test-Path $firebaseJsonPath)) {
    $detail.Value = 'firebase.json not provided; site check deferred to wrapper args'
    return $true
  }
  $json = Get-Content $firebaseJsonPath -Raw | ConvertFrom-Json
  $targets = @()
  if ($json.hosting -is [System.Array]) {
    foreach ($h in $json.hosting) { if ($h.target) { $targets += [string]$h.target } }
  } elseif ($json.hosting.target) {
    $targets += [string]$json.hosting.target
  }
  if ($targets.Count -eq 0) {
    $detail.Value = 'no hosting target in firebase.json'
    return $false
  }
  if ($targets -notcontains $expectedSite) {
    $detail.Value = ("hosting targets [{0}] missing required {1}" -f ($targets -join ','), $expectedSite)
    return $false
  }
  if ($targets -contains 'mastepalm' -and $expectedSite -eq 'masterpalm-58c46') {
    # Allowed to exist as alternate target, but deploy wrapper must still select masterpalm-58c46 only.
    $detail.Value = 'masterpalm-58c46 present; mastepalm also listed (wrapper must pin target)'
  } else {
    $detail.Value = "hosting target $expectedSite present"
  }
  return $true
}

$blocks = New-Object System.Collections.Generic.List[string]
$notes = New-Object System.Collections.Generic.List[string]

if (-not $ManifestPath) {
  $ManifestPath = Join-Path $PSScriptRoot '..\baseline\manifest.json'
}
$manifest = $null
if (Test-Path $ManifestPath) {
  $manifest = Get-Content $ManifestPath -Raw | ConvertFrom-Json
  Write-Guard "manifest loaded: $ManifestPath"
} else {
  $blocks.Add("manifest missing: $ManifestPath")
}

$ArtifactDir = (Resolve-Path $ArtifactDir).Path
$mainJs = Join-Path $ArtifactDir 'main.dart.js'
if (-not (Test-Path $mainJs)) { $blocks.Add('artifact main.dart.js missing') }

$artMainSha = $null
$artTreeSha = $null
if (Test-Path $mainJs) {
  $artMainSha = Get-Sha256 $mainJs
  $artTreeSha = Get-TreeSha256 $ArtifactDir
  Write-Guard "artifact main sha=$artMainSha"
  Write-Guard "artifact tree sha=$artTreeSha"
}

# Known-bad hard reject
if ($manifest -and $artMainSha) {
  foreach ($bad in @($manifest.knownBadArtifacts)) {
    if ($artMainSha -eq ([string]$bad.mainDartJsSha256).ToLower()) {
      $blocks.Add("known-bad artifact hash rejected ($artMainSha): $($bad.reason)")
    }
  }
}

# Approved hash (immutable candidate)
if (-not $ApprovedMainSha256 -and $manifest) {
  $ApprovedMainSha256 = [string]$manifest.protectedBaseline.mainDartJsSha256
}
if ($ApprovedMainSha256 -and $artMainSha -and ($artMainSha -ne $ApprovedMainSha256.ToLower())) {
  # Not always a hard block for exploratory validation of other candidates,
  # but fail-closed for release: require explicit approved hash match when provided.
  $blocks.Add("artifact main sha mismatch approved=$($ApprovedMainSha256.ToLower()) actual=$artMainSha")
}

if (-not $ApprovedTreeSha256 -and $manifest -and $manifest.protectedBaseline.hostingArtifactSha256) {
  $ApprovedTreeSha256 = [string]$manifest.protectedBaseline.hostingArtifactSha256
}
if ($EnforceImmutableTree -and $ApprovedTreeSha256 -and $artTreeSha -and ($artTreeSha -ne $ApprovedTreeSha256.ToLower())) {
  $blocks.Add("artifact tree sha mutated approved=$($ApprovedTreeSha256.ToLower()) actual=$artTreeSha")
}

# JS attemptId executable path
$jsDetail = ''
if (Test-Path $mainJs) {
  if (-not (Test-AttemptIdJsSafe $mainJs ([ref]$jsDetail))) {
    $blocks.Add("WEB_ATTEMPT_ID_UNSAFE: $jsDetail")
  } else {
    $notes.Add("WEB_ATTEMPT_ID_OK: $jsDetail")
  }
  # Secondary marker checks
  if ($jsDetail -match 'bound=0\b') {
    $blocks.Add('WEB_ATTEMPT_ID_BOUND_ZERO')
  }
}

# Source checks
if ($SourceDir) {
  $SourceDir = (Resolve-Path $SourceDir).Path
  $srcDetail = ''
  if (-not (Test-SourceAttemptIdSafe $SourceDir ([ref]$srcDetail))) {
    $blocks.Add("SOURCE_ATTEMPT_ID_UNSAFE: $srcDetail")
  } else { $notes.Add("SOURCE_ATTEMPT_ID_OK: $srcDetail") }

  $mwDetail = ''
  if (-not (Test-MassWipeProtected $SourceDir ([ref]$mwDetail))) {
    $blocks.Add("MASS_WIPE_UNPROTECTED: $mwDetail")
  } else { $notes.Add("MASS_WIPE_OK: $mwDetail") }

  # InfinitePay payments must remain disabled in connection UI if file exists
  $ip = Join-Path $SourceDir 'lib\services\infinitepay_connection_ui.dart'
  if (Test-Path $ip) {
    $ipSrc = [IO.File]::ReadAllText($ip)
    if ($ipSrc -match 'static bool canReceivePayments' -and $ipSrc -notmatch 'return false;') {
      # Heuristic: method body should hard-return false in current protected baseline
      $method = [regex]::Match($ipSrc, 'static bool canReceivePayments[\s\S]{0,400}?\{([\s\S]{0,200})\}')
      if ($method.Success -and ($method.Groups[1].Value -notmatch 'return false')) {
        $blocks.Add('INFINITEPAY_PAYMENTS_NOT_HARD_DISABLED')
      } else {
        $notes.Add('INFINITEPAY_PAYMENTS_DISABLED_OK')
      }
    } else {
      $notes.Add('INFINITEPAY_PAYMENTS_DISABLED_OK')
    }
  }

  if (-not $SkipFlutterTests) {
    $flutter = Get-Command flutter -ErrorAction SilentlyContinue
    if ($flutter) {
      Push-Location $SourceDir
      try {
        $testArgs = @(
          'test',
          'test/catalog/checkout_attempt_session_test.dart',
          'test/catalog/emergency_checkout_harness_test.dart',
          'test/catalog/emergency_safety_gates_test.dart',
          '--reporter', 'compact'
        )
        & flutter @testArgs
        if ($LASTEXITCODE -ne 0) {
          $blocks.Add("FLUTTER_CRITICAL_TESTS_FAILED exit=$LASTEXITCODE")
        } else {
          $notes.Add('FLUTTER_CRITICAL_TESTS_PASSED')
        }
      } finally {
        Pop-Location
      }
    } else {
      $blocks.Add('flutter toolchain missing for critical tests')
    }
  } else {
    $notes.Add('FLUTTER_TESTS_SKIPPED')
  }
} else {
  $notes.Add('SOURCE_DIR_NOT_PROVIDED')
}

# Hosting site config
$siteDetail = ''
if (-not (Test-HostingSiteConfig $FirebaseJsonPath $ExpectedHostingSite ([ref]$siteDetail))) {
  $blocks.Add("WRONG_OR_MISSING_HOSTING_SITE: $siteDetail")
} else {
  $notes.Add("HOSTING_SITE_OK: $siteDetail")
}

# Live baseline drift
if (-not $SkipLiveBaselineCheck) {
  try {
    $tmp = Join-Path $env:TEMP ("mp-guard-live-" + [guid]::NewGuid().ToString('n') + '.js')
    Invoke-WebRequest -Uri $LiveMainUrl -OutFile $tmp -UseBasicParsing
    $liveSha = Get-Sha256 $tmp
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    $expectedLive = if ($manifest) { [string]$manifest.protectedBaseline.mainDartJsSha256 } else { $ApprovedMainSha256 }
    if ($expectedLive -and ($liveSha -ne $expectedLive.ToLower())) {
      $blocks.Add("BASELINE_DRIFT live=$liveSha expected=$($expectedLive.ToLower())")
    } else {
      $notes.Add("LIVE_BASELINE_OK=$liveSha")
    }
  } catch {
    $blocks.Add("LIVE_BASELINE_CHECK_FAILED: $($_.Exception.Message)")
  }
} else {
  $notes.Add('LIVE_BASELINE_SKIPPED')
}

# Bundle commercial markers (best-effort, fail-closed if main exists but markers absent)
if (Test-Path $mainJs) {
  $js = [IO.File]::ReadAllText($mainJs)
  if ($js -notmatch 'createPrePedidoIdempotent') { $blocks.Add('MP_PREPEDIDO_MARKER_MISSING') } else { $notes.Add('MP_PREPEDIDO_MARKER_OK') }
  if ($js -notmatch 'Erro ao processar\. Tente novamente') { $blocks.Add('WHATSAPP_ERROR_PATH_MARKER_MISSING') } else { $notes.Add('WHATSAPP_MARKER_OK') }
  if ($js -match 'api\.infinitepay\.io') { $blocks.Add('INFINITEPAY_BROWSER_API_PRESENT') } else { $notes.Add('NO_INFINITEPAY_BROWSER_API') }
  if ($js -notmatch 'temporariamente indispon') { $blocks.Add('MASS_WIPE_USER_MESSAGE_MISSING_IN_BUNDLE') } else { $notes.Add('MASS_WIPE_BUNDLE_MESSAGE_OK') }
}

$result = if ($blocks.Count -eq 0) { 'PASS' } else { 'BLOCKED' }
$report = [ordered]@{
  result = $result
  projectExpected = $ExpectedProject
  hostingSiteExpected = $ExpectedHostingSite
  artifactDir = $ArtifactDir
  artifactMainSha256 = $artMainSha
  artifactTreeSha256 = $artTreeSha
  approvedMainSha256 = $ApprovedMainSha256
  blocks = @($blocks)
  notes = @($notes)
  checkedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
}

if ($EvidenceDir) {
  New-Item -ItemType Directory -Force -Path $EvidenceDir | Out-Null
  $out = Join-Path $EvidenceDir ("release_guard_" + $result.ToLower() + "_" + (Get-Date -Format 'yyyyMMdd_HHmmss') + '.json')
  ($report | ConvertTo-Json -Depth 6) | Set-Content -Encoding utf8 $out
  Write-Guard "evidence: $out"
}

Write-Host "RELEASE_GUARD=$result"
if ($blocks.Count -gt 0) {
  Write-Host 'BLOCKS:'
  $blocks | ForEach-Object { Write-Host " - $_" }
}
$notes | ForEach-Object { Write-Guard $_ }

if ($result -eq 'PASS') { exit 0 }
exit 2
