@echo off
setlocal
set "PATH=C:\Program Files (x86)\Microsoft Visual Studio\Installer;%PATH%"
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul
cd /d "C:\Users\bertc\OneDrive\Documenten\Drama-Studio"
python scripts\rife-runtime\build.py verify build\rife-runtime\win-x64\rife
exit /b %errorlevel%
