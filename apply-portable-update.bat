@echo off
chcp 65001 >nul
rem 把 dist\MyClockPortable-new 覆盖到 dist\MyClockPortable（需先退出旧版，脚本会自动关掉）
setlocal
set "ROOT=%~dp0"
set "NEW=%ROOT%dist\MyClockPortable-new"
set "OLD=%ROOT%dist\MyClockPortable"

if not exist "%NEW%\MyClockPortable.exe" (
    echo [ERROR] 找不到 %NEW%\MyClockPortable.exe
    echo         先运行 build-portable.bat 或从上次构建目录复制过来。
    pause
    exit /b 1
)

echo 正在关闭旧版 MyClockPortable.exe ...
taskkill /IM MyClockPortable.exe /F >nul 2>&1
timeout /t 2 /nobreak >nul

echo 正在覆盖 %OLD% ...
robocopy "%NEW%" "%OLD%" /MIR /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 (
    echo [ERROR] 覆盖失败，可能仍有进程占用。请手动退出托盘里的“我的时钟”后重试。
    pause
    exit /b 1
)

echo 完成。正在启动新版 ...
start "" "%OLD%\MyClockPortable.exe"
endlocal
