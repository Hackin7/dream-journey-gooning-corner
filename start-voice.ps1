param([int]$Port = 9870)
$ErrorActionPreference = 'Stop'
$voiceRoot = Join-Path $PSScriptRoot '.voice-work'
$voicePython = Join-Path $voiceRoot 'venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $voicePython)) { throw 'Local voice environment missing. See spike/pose-viewer/README.md.' }
# The existing Conda-based venv needs its base DLL directory on PATH.
$voiceConfig = Get-Content -LiteralPath (Join-Path $voiceRoot 'venv\pyvenv.cfg')
$voiceHome = ($voiceConfig | Where-Object { $_ -match '^home\s*=' } | Select-Object -First 1) -replace '^home\s*=\s*', ''
if ($voiceHome) { $env:PATH = (Join-Path $voiceHome 'Library\bin') + ';' + $env:PATH }
$env:PYTHONIOENCODING = 'utf-8'
& $voicePython -u (Join-Path $PSScriptRoot 'spike\pose-viewer\server.py') --port $Port --voice-dir $voiceRoot
exit $LASTEXITCODE
