@echo off
rem Build a portable folder (onedir) that does not unpack to TEMP at startup.
setlocal
if not exist ".venv\Scripts\python.exe" (
    echo [ERROR] Virtual environment not found. Run install.bat first.
    pause
    exit /b 1
)
".venv\Scripts\python.exe" -m PyInstaller --noconfirm --clean --windowed --onedir --noupx --name MyClockPortable --collect-all PySide6.QtMultimedia main.py
echo.
echo Done. The portable executable is: dist\MyClockPortable\MyClockPortable.exe
endlocal
