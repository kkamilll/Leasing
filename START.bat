@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Leasing i Wypozyczalnia
where node >nul 2>nul || (echo Brak Node.js - zainstaluj z https://nodejs.org ^(wersja 22 lub nowsza^) & pause & exit /b 1)
start "" http://localhost:3000
node server.js
pause
