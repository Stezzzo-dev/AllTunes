param(
    [ValidateSet('start', 'stop', 'status')]
    [string]$Action = 'status'
)

$ErrorActionPreference = 'Stop'
$port = 5057
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$python = Join-Path $repo 'backend\.venv\Scripts\python.exe'
$entry = Join-Path $repo 'backend\app.py'
$dist = Join-Path $repo 'frontend\dist\index.html'
$healthUrl = "http://127.0.0.1:$port/api/health"

function Get-BackendHealth {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri $healthUrl -TimeoutSec 3
        if ($response.StatusCode -eq 200) { return $true }
    } catch { }
    return $false
}

function Get-DataDir {
    $base = $env:LOCALAPPDATA
    if (-not $base) { $base = $env:ProgramData }
    $dir = Join-Path $base 'AllTunes'
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    return $dir
}

$dataDir = Get-DataDir
$pidFile = Join-Path $dataDir 'backend.pid'
$outLog = Join-Path $dataDir 'backend.out.log'
$errLog = Join-Path $dataDir 'backend.err.log'

function Write-Failure([string]$Message) {
    Add-Content -Path $errLog -Value ("[" + (Get-Date).ToString('s') + "] " + $Message) -ErrorAction SilentlyContinue
    Write-Output $Message
}

trap {
    Write-Failure ("AllTunes server script failed: " + $_.Exception.Message)
    exit 1
}

if ($Action -eq 'start') {
    if (Get-BackendHealth) {
        Write-Output "AllTunes is already running at $healthUrl"
        exit 0
    }
    if (-not (Test-Path $python)) { Write-Failure "Python environment not found: $python"; exit 1 }
    if (-not (Test-Path $entry)) { Write-Failure "Backend entry point not found: $entry"; exit 1 }
    if (-not (Test-Path $dist)) {
        Write-Failure "Frontend build not found: $dist. Run: cd frontend; npm ci; npm run build"
        exit 1
    }
    $listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($listener) {
        Write-Failure "Port $port is already in use by PID $($listener.OwningProcess)."
        exit 1
    }
    $env:HOST = '127.0.0.1'
    $env:PORT = [string]$port
    $env:FLASK_DEBUG = '0'
    $process = Start-Process -FilePath $python -ArgumentList @('backend\app.py') -WorkingDirectory $repo -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru
    Set-Content -Path $pidFile -Value $process.Id -Encoding ascii
    $deadline = (Get-Date).AddSeconds(25)
    while ((Get-Date) -lt $deadline) {
        if (Get-BackendHealth) {
            $listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
            $actualPid = if ($listener) { $listener.OwningProcess } else { $process.Id }
            Set-Content -Path $pidFile -Value $actualPid -Encoding ascii
            Write-Output "AllTunes started on http://127.0.0.1:$port (PID $actualPid)"
            exit 0
        }
        if ($process.HasExited) { break }
        Start-Sleep -Milliseconds 500
    }
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    Write-Failure "AllTunes did not become healthy after starting. Recent error log:"
    if (Test-Path $errLog) { Get-Content $errLog -Tail 15 }
    exit 1
}

if ($Action -eq 'stop') {
    $stopped = $false
    if (Test-Path $pidFile) {
        $pidText = Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($pidText -match '^\d+$') {
            $processId = [int]$pidText
            $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$processId" -ErrorAction SilentlyContinue
            if ($proc -and $proc.Name -like 'python*' -and $proc.CommandLine -match 'backend[\\/]app\.py') {
                try { Stop-Process -Id $processId -Force -ErrorAction Stop; $stopped = $true } catch { $stopped = $false }
            } elseif ($proc) {
                Write-Output "PID $processId is not the AllTunes backend; leaving it alone."
            }
        }
        Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    }
    if (-not $stopped) {
        $listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($listener) {
            $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)" -ErrorAction SilentlyContinue
            if ($proc -and $proc.Name -like 'python*' -and $proc.CommandLine -match 'backend[\\/]app\.py') {
                try { Stop-Process -Id $listener.OwningProcess -Force -ErrorAction Stop; $stopped = $true } catch { $stopped = $false }
            }
        }
    }
    Start-Sleep -Milliseconds 500
    if (Get-BackendHealth) {
        Write-Output "AllTunes is still answering at $healthUrl. It may run as another user or as SYSTEM; stop it from an elevated PowerShell."
        exit 1
    }
    if ($stopped) {
        Write-Output "AllTunes backend stopped."
        exit 0
    }
    Write-Output "AllTunes backend was not running."
    exit 0
}

$healthy = Get-BackendHealth
if ($healthy) {
    Write-Output "AllTunes backend: running at $healthUrl"
} else {
    Write-Output "AllTunes backend: not answering at $healthUrl"
}
if (Test-Path $pidFile) {
    Write-Output "PID file: $(Get-Content $pidFile -TotalCount 1) ($pidFile)"
}
$listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listener) {
    Write-Output "Port $port listener PID: $($listener.OwningProcess)"
}
if ($healthy) { exit 0 } else { exit 1 }
