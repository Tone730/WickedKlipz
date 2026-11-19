param(
  [string]$InstallDir = 'C:\Program Files\Wicked Clips'
)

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
