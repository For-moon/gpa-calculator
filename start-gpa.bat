@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Tinh GPA Dai hoc

where node >nul 2>nul
if errorlevel 1 (
  echo [LOI] Khong tim thay Node.js. Vui long cai dat Node.js truoc khi chay.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Dang cai dat cac goi phu thuoc lan dau...
  call npm install
  if errorlevel 1 (
    echo [LOI] Cai dat dependencies that bai.
    pause
    exit /b 1
  )
)

echo Dang khoi dong trang web tinh GPA (dong cua so nay de tat server)...
call npm run dev -- --open --port 5173
if errorlevel 1 (
  echo [LOI] Khong the khoi dong server.
  pause
  exit /b 1
)
