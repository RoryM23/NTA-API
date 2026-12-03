@echo off
cd /d "%~dp0"
node --max-old-space-size=6000 app.js