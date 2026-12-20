# Starts the Dream Journey desktop overlay: voice server (if not already running) + Electron window.
param([int]$Port = 9870)
$ErrorActionPreference = 'Stop'
$status = "http://127.0.0.1:$Port/api/status"
function Test-VoiceServer { try { Invoke-RestMethod $status -TimeoutSec 1 | Out-Null; $true } catch { $false } }

if (-not (Test-VoiceServer)) {
  Write-Host 'Starting voice server…'
  $voiceScript = Join-Path $PSScriptRoot 'start-voice.ps1'
  Start-Process powershell -WindowStyle Hidden -ArgumentList @('-NoProfile', '-File', "`"$voiceScript`"", '-Port', $Port)
  $deadline = (Get-Date).AddSeconds(60)
  while (-not (Test-VoiceServer)) {
    if ((Get-Date) -gt $deadline) { throw "Voice server did not start on port $Port within 60 s." }
    Start-Sleep -Milliseconds 500
  }
}

$app = Join-Path $PSScriptRoot 'overlay-app'
Push-Location $app
try {
  if (-not (Test-Path 'node_modules/@getpaseo/client')) { npm install --no-audit --no-fund }
  # npm may skip Electron's download script; fetch the binary if it's missing.
  if (-not (Test-Path 'node_modules/electron/dist/electron.exe')) { node node_modules/electron/install.js }
  $env:OVERLAY_URL = "http://127.0.0.1:$Port/?overlay=1"
  npm start
} finally { Pop-Location }
