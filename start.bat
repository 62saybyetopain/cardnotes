@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "CARDBOARD_ROOT=%~dp0"

rem CONTRACT: backend/run.py serves 127.0.0.1:8000 in one process. Source: backend/run.py::build_server; guard: tests/test_system_shutdown.py::test_run_build_server_mounts_uvicorn_server_and_shutdown_works
call :check_port
set "PORT_STATUS=%ERRORLEVEL%"
if "%PORT_STATUS%"=="10" (
    echo [INFO] Cardboard is already running, opening http://127.0.0.1:8000
    start "" "http://127.0.0.1:8000"
    goto :eof
)
if not "%PORT_STATUS%"=="0" goto :error

if not exist "backend\.venv\Scripts\python.exe" (
    echo [1/3] Creating Python venv and installing dependencies...
    python -m venv backend\.venv
    if errorlevel 1 goto :error
    backend\.venv\Scripts\pip.exe install -q -r backend\requirements.txt
    if errorlevel 1 goto :error
)

if not exist "frontend\node_modules" (
    echo [2/3] Installing frontend dependencies...
    pushd frontend
    call npm install
    if errorlevel 1 ( popd & goto :error )
    popd
)

echo [2/3] Building frontend...
pushd frontend
call npm run build
if errorlevel 1 ( popd & goto :error )
popd

echo [3/3] Starting Cardboard in background (http://127.0.0.1:8000)...
rem Re-check: another start.bat may have started during the build. Absolute paths identify this project.
call :check_port
set "PORT_STATUS=%ERRORLEVEL%"
if "%PORT_STATUS%"=="10" (
    echo [INFO] Cardboard is already running, opening http://127.0.0.1:8000
    start "" "http://127.0.0.1:8000"
    goto :eof
)
if not "%PORT_STATUS%"=="0" goto :error

cd /d "%~dp0backend"
if exist "server.log" del /q "server.log"
start "" /b "%~dp0backend\.venv\Scripts\pythonw.exe" "%~dp0backend\run.py"

powershell -NoProfile -Command "$ok =$false; for ($i = 0; $i -lt 30; $i++) { Start-Sleep -Milliseconds 500; try {$c = New-Object System.Net.Sockets.TcpClient('127.0.0.1', 8000); $c.Close();$ok = $true; break } catch {} }; if (-not$ok) { exit 1 }"
if errorlevel 1 (
    if exist "server.log" type "server.log"
    goto :error
)

start "" "http://127.0.0.1:8000"
goto :eof

:check_port
rem Port 8000 owner: 0=free, 10=this project, 20=other. Keep this file ASCII: cmd can misread multibyte batch files under chcp 65001.
powershell -NoProfile -Command "$ErrorActionPreference = 'Stop'; $root = [System.IO.Path]::GetFullPath($env:CARDBOARD_ROOT).TrimEnd('\'); $venvDir = (Join-Path $root 'backend\.venv\Scripts').ToLowerInvariant() + '\'; $runPy = (Join-Path $root 'backend\run.py').ToLowerInvariant(); $portPids = @(Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique); if ($portPids.Count -eq 0) { exit 0 }; $allMine = $true; foreach ($p in $portPids) { $proc = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $p) -ErrorAction SilentlyContinue; if (-not $proc) { Write-Host ('[ERROR] Port 8000 is held by an unidentified process (PID={0})' -f $p); $allMine = $false; continue }; $exe = if ($proc.ExecutablePath) { [System.IO.Path]::GetFullPath($proc.ExecutablePath).ToLowerInvariant() } else { '' }; $cmd = if ($proc.CommandLine) { $proc.CommandLine.ToLowerInvariant() } else { '' }; $pExe = ''; if ($proc.ParentProcessId) { $parent = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $proc.ParentProcessId) -ErrorAction SilentlyContinue; if ($parent -and $parent.ExecutablePath) { $pExe = [System.IO.Path]::GetFullPath($parent.ExecutablePath).ToLowerInvariant() } }; $isMine = $exe.StartsWith($venvDir) -or $pExe.StartsWith($venvDir) -or $cmd.Contains($runPy); if (-not $isMine) { Write-Host ('[ERROR] Port 8000 is held by another program: PID={0} | {1} | {2}' -f $proc.ProcessId, $proc.Name, $proc.CommandLine); $allMine = $false } }; if ($allMine) { exit 10 } else { exit 20 }"
exit /b %ERRORLEVEL%

:error
echo.
echo [ERROR] Startup failed. Error 10048 means another server already holds the port.
pause
exit /b 1