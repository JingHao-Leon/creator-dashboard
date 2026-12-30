@echo off
chcp 65001 >nul
cd /d "%~dp0"
set DASHBOARD_OPEN=1
if "%DASHBOARD_PORT%"=="" set DASHBOARD_PORT=18765
where python >nul 2>nul
if %errorlevel%==0 (
  python server.py
  pause
  exit /b
)
where py >nul 2>nul
if %errorlevel%==0 (
  py -3 server.py
  pause
  exit /b
)
echo 未找到 Python，请先安装 Python 3.9+：https://www.python.org/downloads/
pause
