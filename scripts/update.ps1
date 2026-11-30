# Pull a clean Sightline checkout and restart the app.
# If the working tree is dirty, do not pull and do not restart.
$ErrorActionPreference = "Stop"
$Root = if ($env:SIGHTLINE_ROOT) { $env:SIGHTLINE_ROOT } else { Split-Path -Parent $PSScriptRoot }
Set-Location $Root
$git = if ($env:GIT) { $env:GIT } else { "git" }
$node = if ($env:NODE) { $env:NODE } else { "node" }

$dirty = & $git status --porcelain
if ($dirty) {
  Write-Output "Working tree is dirty; not pulling."
  exit 0
}

& $git pull --ff-only
New-Item -ItemType Directory -Force -Path (Join-Path $Root "run") | Out-Null
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and ($_.CommandLine -like "*src\server.js*" -or $_.CommandLine -like "*src/server.js*") } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Process -FilePath $node -ArgumentList "src/server.js" -WorkingDirectory $Root -WindowStyle Hidden
Write-Output "Updated and restarted."
