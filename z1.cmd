@echo off
setlocal
if /i "%~1"=="--setup-font" goto setup-font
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

:setup-font
set "Z1_FONT_SETUP_LAUNCHER=%~f0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "$ErrorActionPreference = 'Stop'; $script = Join-Path (Split-Path -LiteralPath $env:Z1_FONT_SETUP_LAUNCHER) 'windows-font-setup.ps1'; . ([ScriptBlock]::Create([IO.File]::ReadAllText($script)))"
exit /b %ERRORLEVEL%
