@echo off
setlocal enableextensions
chcp 65001 >nul
cd /d "%~dp0"
title ZephyrLea Toolkit

rem ===============================================================
rem  ZephyrLea Toolkit 启动脚本
rem
rem    start.bat               默认 = safe：带 --no-sandbox --disable-gpu
rem    start.bat normal        不加任何额外 Chromium 参数
rem    start.bat dev           safe + 打开 DevTools
rem    start.bat safe --self-test    追加参数（此处透传给 electron）
rem
rem  依赖缺失时只提示补齐命令，不自动安装。
rem ===============================================================

rem 宿主 IDE（本身是 Electron）会注入该变量，导致 electron 退化成纯 Node
set "ELECTRON_RUN_AS_NODE="

echo ============================================================
echo   ZephyrLea Toolkit
echo ============================================================

set "ELECTRON_EXE=%~dp0node_modules\electron\dist\electron.exe"
set "VENV_PY=%~dp0.venv\Scripts\python.exe"

if not exist "%ELECTRON_EXE%" (
  echo [缺少依赖] 未找到 Electron
  echo   期望路径: %ELECTRON_EXE%
  echo   请在项目根目录执行:  npm install
  echo.
  pause
  exit /b 1
)

if not exist "%VENV_PY%" (
  echo [缺少依赖] 未找到 Python 虚拟环境
  echo   期望路径: %VENV_PY%
  echo   请任选一个版本创建:
  echo       py -3.14 -m venv .venv
  echo       py -3.13 -m venv .venv
  echo.
  pause
  exit /b 1
)

echo [ok] Electron : %ELECTRON_EXE%
echo [ok] Python   : %VENV_PY%

set "MODE=%~1"
if "%MODE%"=="" set "MODE=safe"

if /i "%MODE%"=="normal" (
  set "EXTRA="
) else if /i "%MODE%"=="dev" (
  set "EXTRA=--no-sandbox --disable-gpu --dev"
) else (
  if /i not "%MODE%"=="safe" echo [提示] 未识别的模式 "%MODE%"，按 safe 处理
  set "EXTRA=--no-sandbox --disable-gpu"
)

echo [run] electron %EXTRA% . %~2 %~3
echo   日志写入: %~dp0logs\
echo.

"%ELECTRON_EXE%" %EXTRA% . %~2 %~3
set "CODE=%ERRORLEVEL%"

echo.
if not "%CODE%"=="0" (
  echo [退出码 %CODE%] 启动失败
  echo   若日志出现 "GPU process isn't usable"，确认使用 safe 模式
  echo   若日志出现 "whenReady"，检查是否仍残留 ELECTRON_RUN_AS_NODE
  pause
)

endlocal & exit /b %CODE%
