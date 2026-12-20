@echo off
cd /d "%~dp0"
.venv\Scripts\python.exe -m tools.reset_admin --postgres
pause
