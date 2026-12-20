param([switch]$Postgres, [switch]$Lan, [string]$Address, [int]$Port = 8077, [switch]$Build)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (-not (Test-Path '.venv/Scripts/python.exe')) {
    python -m venv .venv
    if ($LASTEXITCODE) { throw 'Python virtual environment creation failed.' }
    $Build = $true
}
$python = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
if ([int]((node --version).TrimStart('v').Split('.')[0]) -lt 24) { throw 'Install Node.js 24 or later for the simulation worker.' }
if ($Build) {
    & $python -m pip install -r requirements.txt -r backend/requirements.txt
    if ($LASTEXITCODE) { throw 'Python setup failed.' }
}
if (-not (Test-Path 'frontend/node_modules') -or $Build) {
    npm.cmd ci --prefix frontend
    if ($LASTEXITCODE) { throw 'Frontend setup failed.' }
}
if ($Build -or -not (Test-Path 'frontend/dist/index.html')) {
    npm.cmd run build --prefix frontend
    if ($LASTEXITCODE) { throw 'Frontend build failed.' }
}
$hostIP='127.0.0.1'
if ($Lan) {
    if (-not $Address) {
        $Address = (Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1).IPv4Address.IPAddress
    }
    if (-not $Address) { throw 'Specify -Address with the laptop Wi-Fi IPv4 address.' }
    $hostIP = [ipaddress]::Parse($Address).ToString()
}
$env:ECOPARK_PUBLIC_URL="http://${hostIP}:$Port"
Write-Host "Home     $env:ECOPARK_PUBLIC_URL/"
Write-Host "Staff    $env:ECOPARK_PUBLIC_URL/staff"
Write-Host "Driver   $env:ECOPARK_PUBLIC_URL/driver"
Write-Host "Admin    $env:ECOPARK_PUBLIC_URL/admin"
Write-Host "Entrance $env:ECOPARK_PUBLIC_URL/display"
if ($Postgres) {
    $env:ECOPARK_STORAGE='postgres'
    Write-Host 'PostgreSQL mode. Initial admin password in data/postgres-admin.txt.'
} else {
    $env:ECOPARK_STORAGE='sqlite'
    Write-Host 'Offline mode. Initial admin password in data/local-admin.txt.'
}
Write-Host 'Press Ctrl+C to stop.'
& $python -m uvicorn backend.local:app --host $hostIP --port $Port --no-access-log --no-proxy-headers
