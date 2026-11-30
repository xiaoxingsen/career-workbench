param(
  [string]$OutputDir = "release-next"
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $RepoRoot

$NodeBuild = "C:\Users\14011\.workbuddy\binaries\node\versions\22.22.2-6"
$NodePack = "C:\Users\14011\.workbuddy\binaries\node\versions\22.12.0"

if (Test-Path $NodeBuild) {
  $env:PATH = "$NodeBuild;$env:PATH"
}

Write-Host "[1/4] Building Next.js standalone & Electron bundles..." -ForegroundColor Cyan
pnpm build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm build:electron
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (Test-Path $NodePack) {
  $env:PATH = "$NodePack;$env:PATH"
}

Write-Host "[2/4] Packaging Windows one-click NSIS installer..." -ForegroundColor Cyan
if (Test-Path $OutputDir) {
  Remove-Item -Recurse -Force $OutputDir
}
.\node_modules\.bin\electron-builder.cmd --config config/electron-builder.config.cjs --win "--config.directories.output=$OutputDir"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (Test-Path $NodeBuild) {
  $env:PATH = "$NodeBuild;$env:PATH"
}

$Pkg = Get-Content "package.json" -Raw | ConvertFrom-Json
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
