@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0worker"
title Deploy Cloudflare R2 Worker - Tinh GPA Dai hoc

where node >nul 2>nul
if errorlevel 1 (
  echo [LOI] Khong tim thay Node.js. Vui long cai dat Node.js truoc khi chay.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Dang cai dat cac goi phu thuoc cho Worker...
  call npm install
  if errorlevel 1 (
    echo [LOI] Cai dat dependencies cho Worker that bai.
    pause
    exit /b 1
  )
)

echo Dang deploy Cloudflare Worker len tai khoan Cloudflare cua ban...
echo (Neu chua dang nhap, hay chay: npx wrangler login)
call npx wrangler deploy
if errorlevel 1 (
  echo [LOI] Deploy Worker that bai. Hay kiem tra da chay "npx wrangler login", tao R2 bucket "gpa-calculator-data" va dat secret SYNC_TOKEN chua.
  pause
  exit /b 1
)

echo.
echo [HOAN TAT] Deploy Worker thanh cong!
echo Hay copy URL Worker o tren va dan vao src\r2.config.ts (hoac .env.local).
pause
