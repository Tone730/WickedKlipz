param(
  [string]$InstallDir = 'C:\Program Files\Wicked Clips',
  [switch]$AllowIntegrityBreak
)

# Installed builds verify app.asar integrity at launch. Restoring a different asar here
# makes Wicked Clips fail to start. Use the full NSIS installer for real recovery; this
# script is only for offline dev experiments (see SAFEPOINT.md).
if ($InstallDir -eq 'C:\Program Files\Wicked Clips' -and -not $AllowIntegrityBreak) {
  throw 'Refusing to hot-swap the installed build: ASAR integrity is enabled. Reinstall with the NSIS installer, or pass -AllowIntegrityBreak for an offline dev experiment.'
}

$ErrorActionPreference = 'Stop'
$ws = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$resources = Join-Path $InstallDir 'resources'
$original = Join-Path $ws '_original'

if (-not (Test-Path $resources)) { throw "Install directory not found: $InstallDir" }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = Join-Path $ws ('_backups\before-restore-' + $stamp)
New-Item -ItemType Directory -Force -Path $backup | Out-Null
foreach ($name in @('app.asar', 'app.asar.unpacked')) {
  $target = Join-Path $resources $name
  if (Test-Path $target) { Copy-Item -LiteralPath $target -Destination (Join-Path $backup $name) -Recurse -Force }
}

Copy-Item -LiteralPath (Join-Path $original 'app.asar') -Destination (Join-Path $resources 'app.asar') -Force
if (Test-Path (Join-Path $original 'app.asar.unpacked')) {
  Copy-Item -LiteralPath (Join-Path $original 'app.asar.unpacked') -Destination (Join-Path $resources 'app.asar.unpacked') -Recurse -Force
}

Write-Host "Restored original 0.8.3 app.asar into $resources"
Write-Host "Previous build saved to: $backup"
