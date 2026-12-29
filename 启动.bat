@echo off
chcp 65001 >nul
set "NODE_DIR=C:\Users\lenovo\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin"
set "PATH=%NODE_DIR%;%PATH%"
cd /d "%~dp0"
echo 正在启动装配干涉检查器...
echo 浏览器打开后访问 http://127.0.0.1:5173/
start "" "http://127.0.0.1:5173/"
"%NODE_DIR%\node.exe" "node_modules\vite\bin\vite.js" --host 127.0.0.1 --port 5173
pause
