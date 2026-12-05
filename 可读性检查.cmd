@echo off
setlocal
if not "%~1"=="" goto arguments
python -X utf8 -c "import subprocess, sys; subprocess.Popen([sys.executable, sys.argv[1]], creationflags=subprocess.CREATE_NO_WINDOW, close_fds=True)" "%~dp0server.py"
if errorlevel 1 goto console_ui
exit /b 0

:console_ui
python -X utf8 "%~dp0server.py"
exit /b %ERRORLEVEL%

:arguments
chcp 65001 >nul
python -X utf8 "%~dp0gdscript_readability.py" %*
exit /b %ERRORLEVEL%
