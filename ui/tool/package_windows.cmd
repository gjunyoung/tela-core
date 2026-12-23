@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0package_windows.ps1" %*
