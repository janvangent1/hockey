@echo off
rem Opens the load monitor (loadmon.mjs) in the browser. Close this window to stop it.
title Belastingsmeter Gantoise Hockey
cd /d "%~dp0"
node loadmon.mjs
pause
