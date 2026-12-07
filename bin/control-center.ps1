# Opens the Control Center page; starts the Action Center first if it is not listening.
# PowerShell 5.1-safe. Desktop shortcut runs: powershell -WindowStyle Hidden -ExecutionPolicy Bypass -File <this>
$port = 4321
$brain = Join-Path $env:USERPROFILE ".claude\brain"
$up = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if (-not $up) {
    Start-Process node -ArgumentList ('"' + (Join-Path $brain "action-center\server.mjs") + '"') -WorkingDirectory $brain -WindowStyle Hidden
    for ($i = 0; $i -lt 20 -and -not (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 250 }
}
$token = (Get-Content (Join-Path $brain "ops\.ac-token") -Raw).Trim()
Start-Process ("http://127.0.0.1:" + $port + "/portfolio?token=" + $token)
