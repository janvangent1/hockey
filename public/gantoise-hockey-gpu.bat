@echo off
rem Gantoise Hockey on the strong graphics card (Windows).
rem
rem A web page cannot choose the graphics card, and Chrome and Edge on Windows ignore a page's
rem request for the strong one. A browser started with --force_high_performance_gpu does use it.
rem This starts the game in its own window with that switch. It uses its own browser profile
rem folder, because the switch is ignored when the browser is already running with your profile.
rem Your scores and settings in this window are kept in that folder.
setlocal
set "URL=https://hockey.goosnet.org/"
set "PROFILE=%LOCALAPPDATA%\GantoiseHockey"
for %%B in (
  "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
  "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
  "%ProgramFiles%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
  "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"
) do (
  if exist %%B (
    start "" %%B --app=%URL% --user-data-dir="%PROFILE%" --force_high_performance_gpu --start-maximized
    exit /b 0
  )
)
echo Edge of Chrome niet gevonden: het spel opent in je gewone browser.
start "" %URL%
