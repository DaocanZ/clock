@echo off
setlocal
rem Safe launcher for the single-file PyInstaller build.
rem Some Windows security/sandbox setups block extraction under TEMP,
rem which makes MyClock.exe show "Could not create temporary directory!".
rem This launcher puts the extraction directory next to the exe instead.
set "APPDIR=%~dp0"
if exist "%~dp0MyClock.exe" goto found
if exist "%~dp0dist\MyClock.exe" (
    set "APPDIR=%~dp0dist\"
    goto found
)
echo [ERROR] MyClock.exe not found next to this script or in .\dist.
pause
exit /b 1

:found
set "MYTEMP=%APPDIR%runtime-temp"
if not exist "%MYTEMP%" mkdir "%MYTEMP%" >nul 2>&1
if not exist "%MYTEMP%" (
    echo [ERROR] Cannot create "%MYTEMP%".
    echo Move MyClock to a writable folder, or use MyClockPortable\MyClockPortable.exe.
    pause
    exit /b 1
)
set "TEMP=%MYTEMP%"
set "TMP=%MYTEMP%"
start "" "%APPDIR%MyClock.exe"
endlocal
