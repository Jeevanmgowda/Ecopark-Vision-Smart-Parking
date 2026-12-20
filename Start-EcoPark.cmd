@echo off
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0Start-EcoPark.ps1" %*
if errorlevel 1 pause
