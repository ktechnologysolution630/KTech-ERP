@echo off
setlocal EnableExtensions
rem ===================================================================
rem  K Tec Remote Support - one-file setup
rem  Built by scripts/build-kdesk-setup.mjs from tools/kdesk/*.py
rem  Do not edit the embedded Python below by hand.
rem ===================================================================
chcp 65001 >nul
title K Tec Remote Support
set "APPDIR=%LOCALAPPDATA%\KTecRemote"
if not exist "%APPDIR%" mkdir "%APPDIR%"

rem ---- unpack the embedded programs next to this setup's install folder
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$t=[IO.File]::ReadAllText('%~f0',[Text.Encoding]::UTF8);" ^
  "foreach($m in [regex]::Matches($t,'(?s)::'+'==FILE (\S+)\r?\n(.*?)::'+'==END')){" ^
  "[IO.File]::WriteAllText((Join-Path '%APPDIR%' $m.Groups[1].Value),$m.Groups[2].Value,(New-Object Text.UTF8Encoding $false))}"
if errorlevel 1 (
  echo Could not unpack files.
  pause
  exit /b 1
)

rem ---- find Python 3.10+, install it for this user if missing
set "PYCMD="
set "PY312=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
py -3 -c "import sys;sys.exit(sys.version_info<(3,10))" >nul 2>&1 && set "PYCMD=py -3"
if not defined PYCMD python -c "import sys;sys.exit(sys.version_info<(3,10))" >nul 2>&1 && set "PYCMD=python"
if not defined PYCMD if exist "%PY312%" set PYCMD="%PY312%"
if not defined PYCMD (
  echo Python not found. Installing Python 3.12 for this user...
  winget install -e --id Python.Python.3.12 --scope user --silent --accept-package-agreements --accept-source-agreements
  if exist "%PY312%" set PYCMD="%PY312%"
)
if not defined PYCMD (
  echo Please install Python 3.10+ from https://www.python.org/downloads/ then run this setup again.
  pause
  exit /b 1
)

echo Installing required packages...
%PYCMD% -m pip install --user --quiet --disable-pip-version-check websockets mss pillow pynput

rem ---- choose what this computer is
set "MODE=%~1"
if not defined MODE (
  echo.
  echo  K Tec Remote Support
  echo  ------------------------------------------
  echo   1  This computer needs help  ^(show ID + password^)
  echo   2  Run the relay server on this computer
  echo.
  set /p "MODE=Choose 1 or 2 [1]: "
)
if "%MODE%"=="" set "MODE=1"
if /i "%MODE%"=="relay" set "MODE=2"

if "%MODE%"=="2" (
  call :shortcut "K Tec Remote Relay" relay
  %PYCMD% "%APPDIR%\kdesk_relay.py" --port 8765
) else (
  call :shortcut "K Tec Remote Support" host
  %PYCMD% "%APPDIR%\kdesk_host.py"
)
pause
exit /b 0

:shortcut
rem Desktop shortcut that re-runs this mode without the menu
if /i not "%~f0"=="%APPDIR%\KTec-Remote-Setup.cmd" copy /y "%~f0" "%APPDIR%\KTec-Remote-Setup.cmd" >nul 2>&1
powershell -NoProfile -Command ^
  "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([IO.Path]::Combine([Environment]::GetFolderPath('Desktop'),'%~1.lnk'));" ^
  "$s.TargetPath='%APPDIR%\KTec-Remote-Setup.cmd';$s.Arguments='%2';$s.WorkingDirectory='%APPDIR%';$s.Save()" >nul 2>&1
exit /b 0
