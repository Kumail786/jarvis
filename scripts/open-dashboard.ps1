<#
.SYNOPSIS
  Opens the Jarvis dashboard in your browser, without needing Rust.

.DESCRIPTION
  The dashboard is normally the Tauri desktop app, which needs a Rust toolchain to build.
  The UI itself is an ordinary React bundle, so this serves it with Vite and opens it with
  the daemon token in the URL. Same chat box, same conversation feed, same approvals panel -
  it is the identical bundle the desktop app loads.

  The token travels in the URL because the page has no other way to learn it, and no other
  way is safe: a dev server endpoint that returned the token on request would return it to
  any site the browser has open. See the comment on tokenFromPageUrl in apps/desktop/src/App.tsx.

  Two things this does not give you, both because a browser tab is not the app: no tray icon,
  and voice needs microphone permission granted to the browser rather than to Jarvis.

  Press Ctrl+C to stop the dev server. The Jarvis daemon keeps running afterwards - that is
  deliberate, it is shared with the CLI and the desktop app.
#>
[CmdletBinding()]
param(
  [int]$Port = 1420
)

$ErrorActionPreference = 'Stop'
$RootDir = Split-Path -Parent $PSScriptRoot
Set-Location $RootDir

$tokenPath = Join-Path $env:USERPROFILE '.jarvis\daemon-token'

# The daemon writes the token on first start, so it has to be running before the URL can be
# built. Starting it here rather than telling the user to do it in another terminal.
$daemonUp = $false
try {
  $probe = New-Object System.Net.Sockets.TcpClient
  $probe.Connect('127.0.0.1', 4317)
  $daemonUp = $true
  $probe.Close()
} catch {
  $daemonUp = $false
}

if (-not $daemonUp) {
  Write-Output '==> Starting the Jarvis daemon'
  Start-Process -FilePath 'node' -ArgumentList 'apps/cli/dist/index.js', 'start' -WorkingDirectory $RootDir -WindowStyle Hidden
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-Path $tokenPath) {
      try {
        $probe = New-Object System.Net.Sockets.TcpClient
        $probe.Connect('127.0.0.1', 4317)
        $probe.Close()
        break
      } catch { }
    }
  }
} else {
  Write-Output '==> Jarvis daemon is already running'
}

if (-not (Test-Path $tokenPath)) {
  Write-Error "The daemon never wrote $tokenPath. Run 'node apps/cli/dist/index.js start' and check its output."
}
$token = (Get-Content $tokenPath -Raw).Trim()

$url = "http://localhost:$Port/?token=$([uri]::EscapeDataString($token))"
Write-Output "==> Dashboard: $url"

# Opened on a delay so Vite has bound the port by the time the browser asks for it.
Start-Job -ScriptBlock {
  param($u)
  Start-Sleep -Seconds 4
  Start-Process $u
} -ArgumentList $url | Out-Null

Write-Output '==> Starting the dev server (Ctrl+C to stop)'
pnpm --filter @jarvis/desktop dev --port $Port --strictPort
