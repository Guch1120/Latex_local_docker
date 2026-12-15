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

REM ---------- [4/4] アプリ画面を開く ----------
echo [4/4] サーバーの準備を待ってアプリ画面を開いています...
set /a wait_web=0
:waitweb
curl -sf http://localhost:8001/ >nul 2>&1
if not errorlevel 1 goto openapp
set /a wait_web+=1
if !wait_web! geq 15 goto openapp
timeout /t 1 >nul
goto waitweb

:openapp
set "APP_OPENED=0"
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" (
    start "" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" --app=http://localhost:8001
    set "APP_OPENED=1"
) else if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" (
    start "" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" --app=http://localhost:8001
    set "APP_OPENED=1"
) else if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" (
    start "" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" --app=http://localhost:8001
    set "APP_OPENED=1"
) else if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" (
    start "" "%LocalAppData%\Google\Chrome\Application\chrome.exe" --app=http://localhost:8001
    set "APP_OPENED=1"
)
if "!APP_OPENED!"=="0" (
    start "" "http://localhost:8001"
)

set "TS_IP="
where tailscale >nul 2>&1
if not errorlevel 1 (
    for /f "delims=" %%i in ('tailscale ip -4 2^>nul') do (
        if not defined TS_IP set "TS_IP=%%i"
    )
)
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ts = Get-Command tailscale -ErrorAction SilentlyContinue;" ^
  "$obj = [ordered]@{ state='not_installed'; installed=$false; logged_in=$false; serve_enabled=$false; backend_state=''; tailscale_ip=''; https_url=''; os='Windows'; checked_at=(Get-Date -Format o) };" ^
  "if ($ts) {" ^
  "  $obj.installed = $true;" ^
  "  try { $st = (tailscale status --json 2>$null | ConvertFrom-Json); if ($st.BackendState) { $obj.backend_state = [string]$st.BackendState } } catch {}" ^
  "  try { $ip = (tailscale ip -4 2>$null | Select-Object -First 1); if ($ip) { $obj.tailscale_ip = $ip.Trim() } } catch {}" ^
  "  if ($obj.backend_state -eq 'Running' -or $obj.tailscale_ip) {" ^
  "    $obj.logged_in = $true;" ^
  "    $sv = (tailscale serve status 2>$null | Out-String);" ^
  "    if ($sv -match '8001') {" ^
  "      $obj.serve_enabled = $true; $obj.state = 'ready';" ^
  "      if ($sv -match 'https://[A-Za-z0-9._-]+\.ts\.net[^\s]*') { $obj.https_url = $Matches[0] }" ^
  "    } else { $obj.state = 'logged_in_no_serve' }" ^
  "  } else { $obj.state = 'logged_out' }" ^
  "};" ^
  "$obj | ConvertTo-Json | Set-Content -Encoding UTF8 -Path '.tailscale_status.json'" >nul 2>&1

echo.
echo ============================================
echo    起動が完了しました！
echo    PC用URL: http://localhost:8001
if defined TS_IP (
    echo    スマホ用URL (Tailscale): http://!TS_IP!:8001
)
echo    （開かない場合はブラウザで上記URLにアクセスしてください）
echo.
echo    終了するときは stop.bat をダブルクリックしてください。
echo ============================================
echo.
pause
endlocal
