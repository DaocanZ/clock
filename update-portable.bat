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

rem Reset the file integrity level: files created by a low-integrity build shell
rem inherit a "Low" mandatory label, and Windows then runs the exe at Low
rem integrity -- which blocks tray icons, AppData writes and TEMP extraction.
icacls "dist\MyClockPortable" /setintegritylevel "(OI)(CI)Medium" /T >nul 2>&1
rem The two main exes are set to High on purpose: this machine's taskbar
rem (explorer.exe) runs at High integrity, and Windows refuses tray icons for
rem processes whose integrity level is lower than the taskbar's. Medium is
rem therefore not enough here. Remove these two lines if the taskbar is normal
rem (Medium) on another machine.
if exist "dist\MyClockPortable\MyClockPortable.exe" icacls "dist\MyClockPortable\MyClockPortable.exe" /setintegritylevel High >nul 2>&1
if exist "dist\MyClock.exe" icacls "dist\MyClock.exe" /setintegritylevel High >nul 2>&1

echo [4/4] Done. Build is in dist\MyClockPortable.
rem Do NOT auto-start the app from here: processes started by the agent shell
rem inherit a restricted (Low integrity) token, and Windows refuses to add a
rem tray icon for Low integrity processes (Shell_NotifyIcon -> error 5).
echo Please start MyClockPortable.exe yourself (double-click it) so it runs
echo with normal permissions and can create its tray icon.
pause
endlocal
