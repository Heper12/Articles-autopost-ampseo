@echo off
chcp 65001 >nul
rem Local run of "Amplituda Content" v3. Requires Node.js 22.13+ (node:sqlite).
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js not found. Install Node.js 22.13+ from https://nodejs.org & pause & exit /b 1)
if not exist node_modules (
  echo Installing dependencies...
  call npm install --omit=dev
)
if not exist data mkdir data
if not exist data\content.sqlite if exist content.sqlite copy content.sqlite data\content.sqlite >nul
set IRINOCHI_DATA_DIR=%~dp0data
if "%IRINOCHI_AI_PROVIDER%"=="" set IRINOCHI_AI_PROVIDER=none
if exist start-local.bat call start-local.bat
rem Pick a free port starting from 4310, so an old copy that is still running does not intercept the browser.
if "%IRINOCHI_PORT%"=="" for /f %%p in ('powershell -NoProfile -Command "$p=4310; while(Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue){$p++}; $p"') do set IRINOCHI_PORT=%%p
if "%IRINOCHI_PORT%"=="" set IRINOCHI_PORT=4310
if not "%IRINOCHI_PORT%"=="4310" echo Port 4310 is busy (probably an old copy is running). Using port %IRINOCHI_PORT%.
echo Starting from: %~dp0
node app\server.mjs --open
pause
