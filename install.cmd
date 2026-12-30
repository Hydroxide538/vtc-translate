@echo off
REM Double-click installer for VTC Translate.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
if errorlevel 1 pause
pause
