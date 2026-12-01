@echo off
setlocal
if defined Z1_NODE (
  set "NODE=%Z1_NODE%"
) else (
  set "NODE=node"
)
set "Z1_TERMINAL_GUARD=%TEMP%\z1-terminal-%RANDOM%-%RANDOM%-%RANDOM%-%RANDOM%.active"
set "Z1_TERMINAL_RECOVERY=%~dp0windows-terminal-recover.ps1"
"%NODE%" "%~dp0z1.mjs" %*
set "Z1_EXIT_STATUS=%ERRORLEVEL%"
if exist "%Z1_TERMINAL_GUARD%" (
  "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command ". ([ScriptBlock]::Create([IO.File]::ReadAllText($env:Z1_TERMINAL_RECOVERY)))"
  del /q "%Z1_TERMINAL_GUARD%" >nul 2>nul
)
exit /b %Z1_EXIT_STATUS%
