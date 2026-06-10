@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ============================================
echo    Web LaTeX Editor  -  停止
echo ============================================
echo.

docker info >nul 2>&1
if errorlevel 1 (
    echo  Docker が起動していないため、停止する必要はありません。
    echo.
    pause
    exit /b 0
)

echo コンテナを停止しています...
docker compose down
if errorlevel 1 (
    echo.
    echo  [エラー] 停止に失敗しました。
    echo  Docker Desktop が起動しているか確認してください。
    echo.
    pause
    exit /b 1
)

echo.
echo ============================================
echo    停止が完了しました。
echo ============================================
echo.
pause
