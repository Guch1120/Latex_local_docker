@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"

if exist "%~dp0start.bat.new" (
    echo  新しい起動スクリプトを適用しています...
    move /y "%~dp0start.bat.new" "%~dp0start.bat" >nul
    call "%~dp0start.bat"
    exit /b
)

echo ============================================
echo    Web LaTeX Editor  -  起動
echo ============================================
echo.

REM ---------- [1/4] Docker Desktop の確認 ----------
echo [1/4] Docker の状態を確認しています...
docker info >nul 2>&1
if not errorlevel 1 goto dockerready

echo  Docker が起動していません。Docker Desktop を起動します...
if exist "%ProgramFiles%\Docker\Docker\Docker Desktop.exe" (
    start "" "%ProgramFiles%\Docker\Docker\Docker Desktop.exe"
) else (
    echo  [エラー] Docker Desktop が見つかりませんでした。
    echo  Docker Desktop をインストールしてから、もう一度実行してください。
    echo  https://www.docker.com/products/docker-desktop/
    echo.
    pause
    exit /b 1
)

echo  Docker の起動を待っています（最大3分）...
set /a count=0
:waitdocker
timeout /t 3 >nul
docker info >nul 2>&1
if not errorlevel 1 goto dockerready
set /a count+=1
if !count! geq 60 (
    echo.
    echo  [エラー] Docker を起動できませんでした。
    echo  Docker Desktop を手動で起動してから、もう一度実行してください。
    echo.
    pause
    exit /b 1
)
goto waitdocker

:dockerready
echo  Docker は正常に動作しています。
echo.

REM ---------- [2/4] 最新バージョンの確認 ----------
echo [2/4] 最新バージョンを確認しています...
set "UPSTREAM_URL=https://github.com/Guch1120/Latex_local_docker.git"
where git >nul 2>&1
if errorlevel 1 (
    echo  [情報] git がインストールされていません。更新の確認をスキップします。
    echo.
    echo   最新版を自動取得するには Git のインストールを推奨します:
    echo     winget install --id Git.Git -e
    echo   または https://git-scm.com/download/win からインストールしてください。
    goto afterupdate
)
git rev-parse --is-inside-work-tree >nul 2>&1
if errorlevel 1 (
    git init -q
)
git remote get-url upstream >nul 2>&1
if errorlevel 1 (
    git remote add upstream "!UPSTREAM_URL!"
) else (
    git remote set-url upstream "!UPSTREAM_URL!"
)
git fetch --quiet upstream
if errorlevel 1 (
    echo  [警告] リモートへの接続に失敗しました。現在のバージョンのまま起動します。
    goto afterupdate
)
git remote set-head upstream -a >nul 2>&1
set "TARGET="
for /f "delims=" %%d in ('git symbolic-ref --quiet --short refs/remotes/upstream/HEAD 2^>nul') do set "TARGET=%%d"
if not defined TARGET set "TARGET=upstream/master"
git checkout "!TARGET!" -- . ":(exclude)start.bat" >nul 2>&1
if errorlevel 1 (
    echo  [警告] 更新ファイルの取得に失敗しました。現在のバージョンのまま起動します。
    goto afterupdate
)
git diff --quiet "!TARGET!" -- start.bat
if errorlevel 1 (
    git show "!TARGET!:start.bat" > "%~dp0start.bat.new"
    echo  新しい起動スクリプトを取得しました。次回起動時に自動適用します。
)
echo  最新のツール本体に同期しました（対象: !TARGET!）。
:afterupdate
echo.

REM ---------- [3/4] コンテナのビルドと起動 ----------
echo [3/4] コンテナをビルド・起動しています（初回は数分かかります）...
docker compose up -d --build
if errorlevel 1 (
    echo.
    echo  [エラー] コンテナの起動に失敗しました。
    echo  上のメッセージを確認してください。
    echo.
    pause
    exit /b 1
)
echo.

REM ---------- [4/4] ブラウザを開く ----------
echo [4/4] ブラウザを開いています...
timeout /t 2 >nul
start "" "http://localhost:8001"

echo.
echo ============================================
echo    起動が完了しました！
echo    ブラウザで http://localhost:8001 を開いています。
echo    （開かない場合は手動でこのURLにアクセスしてください）
echo.
echo    終了するときは stop.bat をダブルクリックしてください。
echo ============================================
echo.
pause
endlocal
