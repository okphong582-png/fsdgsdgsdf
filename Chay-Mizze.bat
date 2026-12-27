@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules (
  echo Lan dau chay: dang cai thu vien, doi chut...
  call npm install --omit=dev
)
if not exist .env (
  echo Chua co file .env. Hay tao .env va dan TELEGRAM_BOT_TOKEN vao.
  pause
  exit /b 1
)
echo Dang khoi dong Mizze bot... (de cua so nay mo thi bot con chay)
node bot.mjs
echo.
echo Bot da dung. Nhan phim bat ky de dong.
pause >nul
