@echo off
setlocal
chcp 65001 >nul
py -3.12 -I -B -X utf8 "%~dp0backend\scripts\owner_stats.py" %*
if errorlevel 1 pause
endlocal
