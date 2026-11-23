param(
  [string]$InstallDir = 'C:\Program Files\Wicked Clips',
  [string]$PackedDir  = (Join-Path $PSScriptRoot '..\dist-packed'),
  [switch]$AllowIntegrityBreak
)

# Installed builds verify app.asar integrity at launch. Overwriting it here without a
# matching integrity resource makes Wicked Clips fail to start. Use the full NSIS installer
# for installed builds; this script is only for offline dev experiments (see SAFEPOINT.md).
if ($InstallDir -eq 'C:\Program Files\Wicked Clips' -and -not $AllowIntegrityBreak) {
  throw 'Refusing to hot-swap the installed build: ASAR integrity is enabled. Reinstall with the NSIS installer, or pass -AllowIntegrityBreak for an offline dev experiment.'
}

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
