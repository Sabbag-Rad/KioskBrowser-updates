@echo off
title Panel de turneros
rem Levanta el panel de administración de turneros en http://127.0.0.1:5173/ y lo abre en el navegador.
rem Deja esta ventana abierta mientras uses el panel; ciérrala para apagarlo.
cd /d "%~dp0"
start "" http://127.0.0.1:5173/
npx --yes http-server admin -p 5173 -a 127.0.0.1 -c-1
pause
