@echo off
rem Rebuild the portable build and copy it over dist\MyClockPortable.
rem Keep this file ASCII-only: a UTF-8 .bat with Chinese shows mojibake, because
rem cmd parses the file with the OEM code page before "chcp" would take effect.
setlocal
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    echo [ERROR] .venv not found. Run install.bat first.
    pause
    exit /b 1
)

rem Build into a fresh temp folder every run: no bulk deletes, nothing to lock.
set "OUT=.tmp\dist-%RANDOM%%RANDOM%"
set "WRK=.tmp\work-%RANDOM%%RANDOM%"

echo [1/4] Closing running MyClockPortable.exe ...
taskkill /IM MyClockPortable.exe /F >nul 2>&1
timeout /t 2 /nobreak >nul

echo [2/4] Building, this takes 1-2 minutes ...
".venv\Scripts\python.exe" -m PyInstaller --noconfirm --windowed --onedir --noupx ^
    --name MyClockPortable --collect-all PySide6.QtMultimedia ^
    --distpath "%OUT%" --workpath "%WRK%" main.py
if errorlevel 1 (
    echo [ERROR] Build failed.
    pause
    exit /b 1
)

echo [3/4] Copying to dist\MyClockPortable ...
robocopy "%OUT%\MyClockPortable" "dist\MyClockPortable" /MIR /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 (
    echo [ERROR] Copy failed: target still locked. Close the app and retry.
    pause
    exit /b 1
)

rem Best-effort cleanup of the temp build folders.
rmdir /s /q "%OUT%" 2>nul
rmdir /s /q "%WRK%" 2>nul

echo [4/4] Starting ...
start "" "dist\MyClockPortable\MyClockPortable.exe"
echo Done.
endlocal
