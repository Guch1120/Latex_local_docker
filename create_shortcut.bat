@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ============================================
echo    Web LaTeX Editor - デスクトップショートカット作成
echo ============================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ws = New-Object -ComObject WScript.Shell; " ^
  "$desktop = [Environment]::GetFolderPath('Desktop'); " ^
  "$dir = (Get-Location).Path; " ^
  "$startLink = $ws.CreateShortcut((Join-Path $desktop 'Web LaTeX Editor.lnk')); " ^
  "$startLink.TargetPath = (Join-Path $dir 'start.bat'); " ^
  "$startLink.WorkingDirectory = $dir; " ^
  "$startLink.Description = 'Web LaTeX Editor を起動'; " ^
  "$startLink.IconLocation = 'shell32.dll,70'; " ^
  "$startLink.Save(); " ^
  "$stopLink = $ws.CreateShortcut((Join-Path $desktop 'Web LaTeX Editor (停止).lnk')); " ^
  "$stopLink.TargetPath = (Join-Path $dir 'stop.bat'); " ^
  "$stopLink.WorkingDirectory = $dir; " ^
  "$stopLink.Description = 'Web LaTeX Editor を停止'; " ^
  "$stopLink.IconLocation = 'shell32.dll,27'; " ^
  "$stopLink.Save();"

if errorlevel 1 (
    echo [エラー] ショートカットの作成に失敗しました。
    pause
    exit /b 1
)

echo デスクトップに以下のショートカットを作成しました:
echo   - Web LaTeX Editor
echo   - Web LaTeX Editor (停止)
echo.
echo 次回からはデスクトップのアイコンをダブルクリックして起動できます。
echo.
pause
endlocal
