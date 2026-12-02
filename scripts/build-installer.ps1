param(
  [string]$OutputDir = "release-next",
  [switch]$SkipBuild = $false
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $RepoRoot

$BasePath = $env:PATH
$NodeVersionsRoot = Join-Path $env:USERPROFILE ".workbuddy\binaries\node\versions"
$NodePack = if (Test-Path (Join-Path $NodeVersionsRoot "22.12.0\node.exe")) {
  Join-Path $NodeVersionsRoot "22.12.0"
} else {
  $null
}

$NodeBuild = $null
if (Test-Path $NodeVersionsRoot) {
  $Candidates22 = Get-ChildItem -Path $NodeVersionsRoot -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like "22.*" -and $_.Name -ne "22.12.0" -and (Test-Path (Join-Path $_.FullName "node.exe")) } |
    Sort-Object Name -Descending
  if ($Candidates22) {
    $NodeBuild = $Candidates22[0].FullName
  } elseif (Test-Path (Join-Path $NodeVersionsRoot "current\node.exe")) {
    $NodeBuild = Join-Path $NodeVersionsRoot "current"
  } elseif ($NodePack) {
    $NodeBuild = $NodePack
  }
}

$Pkg = Get-Content "package.json" -Raw | ConvertFrom-Json

# Ensure `pnpm` is available on PATH (electron-builder's PnpmNodeModulesCollector invokes `pnpm` internally)
$ExistingPnpm = Get-Command pnpm -ErrorAction SilentlyContinue
if (-not $ExistingPnpm) {
  $CorepackPnpmRoot = Join-Path $env:LOCALAPPDATA "node\corepack\v1\pnpm"
  $DesiredVer = if ($Pkg.packageManager -match "^pnpm@(.+)$") { $Matches[1] } else { "" }
  $PnpmCjs = $null

  if ($DesiredVer) {
    $ExactCjs = Join-Path $CorepackPnpmRoot "$DesiredVer\bin\pnpm.cjs"
    if (Test-Path $ExactCjs) {
      $PnpmCjs = $ExactCjs
    }
  }
  if (-not $PnpmCjs -and (Test-Path $CorepackPnpmRoot)) {
    $NewestDir = Get-ChildItem -Path $CorepackPnpmRoot -Directory -ErrorAction SilentlyContinue |
      Where-Object { Test-Path (Join-Path $_.FullName "bin\pnpm.cjs") } |
      Sort-Object Name -Descending |
      Select-Object -First 1
    if ($NewestDir) {
      $PnpmCjs = Join-Path $NewestDir.FullName "bin\pnpm.cjs"
    }
  }

  if (-not $PnpmCjs) {
    Write-Error "pnpm was not found on PATH and no cached corepack pnpm.cjs exists under $CorepackPnpmRoot. Please run 'corepack enable' or install pnpm."
    exit 1
  }

  $ShimDir = Join-Path $env:TEMP "career-workbench-pnpm-shim"
  if (-not (Test-Path $ShimDir)) {
    New-Item -ItemType Directory -Path $ShimDir -Force | Out-Null
  }
  $ShimCmd = Join-Path $ShimDir "pnpm.cmd"
  "@echo off`r`nnode `"$PnpmCjs`" %*`r`n" | Set-Content -Path $ShimCmd -Encoding Ascii -NoNewline
  $BasePath = "$ShimDir;$BasePath"
}

function Use-NodeDir([string]$Dir) {
  if ($Dir -and (Test-Path $Dir)) {
    $env:PATH = "$Dir;$BasePath"
  } else {
    $env:PATH = $BasePath
  }
}

Use-NodeDir $NodeBuild
$BuildNodeVer = (node -v)
$PnpmVer = (pnpm --version)
Write-Host "Build Node: $BuildNodeVer | pnpm: $PnpmVer" -ForegroundColor DarkGray

if (-not $SkipBuild) {
  Write-Host "[1/4] Building Next.js standalone & Electron bundles..." -ForegroundColor Cyan
  .\node_modules\.bin\tsx.cmd scripts/build-export-css.ts
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  .\node_modules\.bin\next.cmd build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  node scripts/build-electron.mjs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
  Write-Host "[1/4] Skipping Next.js & Electron build (-SkipBuild)" -ForegroundColor DarkGray
}

Use-NodeDir $NodePack
$PackNodeVer = (node -v)
Write-Host "[2/4] Packaging Windows one-click NSIS installer (Node $PackNodeVer)..." -ForegroundColor Cyan
if (Test-Path $OutputDir) {
  Remove-Item -Recurse -Force $OutputDir
}
.\node_modules\.bin\electron-builder.cmd --config config/electron-builder.config.cjs --win "--config.directories.output=$OutputDir"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Use-NodeDir $NodeBuild
$SetupExe = Join-Path $RepoRoot "$OutputDir\CareerWorkbench-$($Pkg.version)-win-x64-setup.exe"
if (-not (Test-Path $SetupExe)) {
  Write-Error "Installer not found at $SetupExe"
  exit 1
}

Write-Host "[3/4] Verifying installer payload & app.asar..." -ForegroundColor Cyan
node scripts/career/acceptance/verify-installer-payload.mjs --exe $SetupExe
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "[4/4] Done! Installer ready:" -ForegroundColor Green
Write-Host "  $SetupExe" -ForegroundColor White
explorer.exe "/select,$SetupExe"
