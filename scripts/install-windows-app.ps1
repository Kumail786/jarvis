<#
.SYNOPSIS
  Builds Jarvis and installs it as a real, double-clickable Windows app.

.DESCRIPTION
  The counterpart to scripts/install-mac-app.sh, and it makes the same trade. Nothing here
  is code-signed (see the README's Security Model) - it is a local build-and-copy, not
  Store distribution. The installed app still runs its daemon from inside this checkout,
  because apps/desktop/src-tauri/src/lib.rs resolves the CLI entry point relative to where
  it was built. So do not move or delete this folder afterwards.

  Tauri's MSI/NSIS bundlers produce a proper installer, but an installer that hard-codes a
  path back into a source checkout is a worse lie than a shortcut: it looks redistributable
  and is not. This copies the built executable to %LOCALAPPDATA%\Programs\Jarvis and puts a
  Start-menu shortcut next to it, which is honest about what it is and still gets Jarvis
  into the Start menu and search.
#>
[CmdletBinding()]
param(
  [switch]$Force
)

$ErrorActionPreference = 'Stop'

$RootDir = Split-Path -Parent $PSScriptRoot
Set-Location $RootDir

function Require-Command {
  param([string]$Name, [string]$Hint)
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    Write-Error "$Name was not found on PATH. $Hint"
  }
}

Require-Command 'node' 'Install Node.js 22 or newer: winget install OpenJS.NodeJS'
Require-Command 'pnpm' 'Install pnpm: npm install -g pnpm'
Require-Command 'cargo' 'Install Rust (needed only to build the desktop app): winget install Rustlang.Rustup'

Write-Output '==> Building the Jarvis workspace'
pnpm build
if ($LASTEXITCODE -ne 0) { Write-Error 'pnpm build failed.' }

Write-Output '==> Building the Jarvis desktop app (this can take a while on a clean Rust cache)'
pnpm --filter @jarvis/desktop tauri:build
if ($LASTEXITCODE -ne 0) { Write-Error 'tauri:build failed. Check the output above.' }

$ExeSource = Join-Path $RootDir 'apps\desktop\src-tauri\target\release\Jarvis.exe'
if (-not (Test-Path $ExeSource)) {
  Write-Error "Expected to find $ExeSource after the build, but it does not exist. Check the tauri:build output above."
}

$InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\Jarvis'
$ExeDest = Join-Path $InstallDir 'Jarvis.exe'

if ((Test-Path $ExeDest) -and (-not $Force)) {
  $reply = Read-Host 'Jarvis is already installed - replace it? [y/N]'
  if ($reply -notmatch '^[yY]') {
    Write-Output 'Leaving the existing install in place. Nothing changed.'
    exit 0
  }
}

# A running copy holds a lock on its own executable, so the copy below would fail with a
# sharing violation that reads like a permissions problem.
Get-Process -Name 'Jarvis' -ErrorAction SilentlyContinue | ForEach-Object {
  Write-Output "==> Closing the running Jarvis (pid $($_.Id))"
  $_.CloseMainWindow() | Out-Null
  Start-Sleep -Milliseconds 800
  if (-not $_.HasExited) { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
}

Write-Output "==> Installing to $InstallDir"
New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
Copy-Item -Path $ExeSource -Destination $ExeDest -Force

# WebView2 is the Windows equivalent of WKWebView, and unlike WKWebView it is not guaranteed
# to be present - Windows 11 ships it, older Windows 10 images may not. Tauri shows a blank
# window when it is missing, which is a baffling failure to debug from the outside.
$webViewKeys = @(
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
  'HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
  'HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
)
$hasWebView = $false
foreach ($key in $webViewKeys) { if (Test-Path $key) { $hasWebView = $true } }
if (-not $hasWebView) {
  Write-Warning 'WebView2 does not appear to be installed. Jarvis will open a blank window without it.'
  Write-Warning 'Install it with: winget install Microsoft.EdgeWebView2Runtime'
}

$StartMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$ShortcutPath = Join-Path $StartMenu 'Jarvis.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($ShortcutPath)
$shortcut.TargetPath = $ExeDest
$shortcut.WorkingDirectory = $InstallDir
$shortcut.Description = 'Jarvis - AI operator'
$shortcut.Save()

Write-Output ''
Write-Output "Jarvis is installed at $ExeDest"
Write-Output 'Open it from the Start menu, or search "Jarvis". It lives in the notification area.'
Write-Output ''
Write-Output "Do not move or delete $RootDir - the installed app runs its daemon from this checkout."
Write-Output 'Re-run this script after pulling updates to refresh the installed copy.'
