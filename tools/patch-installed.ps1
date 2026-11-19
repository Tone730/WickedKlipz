param(
  [string]$InstallDir = 'C:\Program Files\Wicked Clips',
  [string]$PackedDir  = (Join-Path $PSScriptRoot '..\dist-packed')
)

$ErrorActionPreference = 'Stop'
$ws = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$resources = Join-Path $InstallDir 'resources'
$newAsar = Join-Path $PackedDir 'app.asar'
$newUnpacked = Join-Path $PackedDir 'app.asar.unpacked'

if (-not (Test-Path $newAsar)) { throw "Run 'npm run pack' first (missing $newAsar)." }
if (-not (Test-Path $resources)) { throw "Install directory not found: $InstallDir" }

# Program Files writes require elevation; fail with a clear message.
$testWrite = Join-Path $resources '.write-test'
try {
  [IO.File]::WriteAllText($testWrite, '')
  Remove-Item $testWrite -Force
} catch {
  throw "Cannot write to $resources. Run this script from an elevated PowerShell (Run as Administrator)."
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = Join-Path $ws ('_backups\installed-' + $stamp)
New-Item -ItemType Directory -Force -Path $backup | Out-Null

foreach ($name in @('app.asar', 'app.asar.unpacked')) {
  $target = Join-Path $resources $name
  if (Test-Path $target) { Copy-Item -LiteralPath $target -Destination (Join-Path $backup $name) -Recurse -Force }
}

Copy-Item -LiteralPath $newAsar -Destination (Join-Path $resources 'app.asar') -Force
if (Test-Path $newUnpacked) {
  Copy-Item -LiteralPath $newUnpacked -Destination (Join-Path $resources 'app.asar.unpacked') -Recurse -Force
}

Write-Host "Patched $resources"
Write-Host "Backup of previous build: $backup"
Write-Host 'Restart Wicked Clips (and its tray process) to load the change.'
