@echo off
setlocal
set "PATH=C:\Program Files (x86)\Microsoft Visual Studio\Installer;%PATH%"
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul
if errorlevel 1 exit /b 1
set "PATH=C:\Program Files\CMake\bin;C:\Users\bertc\AppData\Local\Microsoft\WinGet\Packages\Ninja-build.Ninja_Microsoft.Winget.Source_8wekyb3d8bbwe;%PATH%"
cd /d "C:\Users\bertc\OneDrive\Documenten\Drama-Studio"
python scripts\rife-runtime\build.py build --work-dir build\rife-runtime-work\win-x64b --replace --cmake-arg=-DVulkan_INCLUDE_DIR=C:/Users/bertc/OneDrive/Documenten/Drama-Studio/build/vulkan-sdk/Vulkan-Headers-vulkan-sdk-1.4.335.0/include --cmake-arg=-DVulkan_LIBRARY=C:/Users/bertc/OneDrive/Documenten/Drama-Studio/build/vulkan-sdk/vulkan-1.lib
exit /b %errorlevel%
