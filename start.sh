#!/usr/bin/env bash
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR" || exit 1

FORCE_BUILD=0
for arg in "$@"; do
    case "$arg" in
        --build|-b)
            FORCE_BUILD=1
            ;;
        --help|-h)
            echo "Usage: ./start.sh [--build]"
            echo "  --build, -b  Docker イメージを再ビルドしてから起動します"
            exit 0
            ;;
    esac
done

echo "============================================"
echo "   Web LaTeX Editor  -  起動 (Ubuntu/Linux)"
echo "============================================"
echo

# ---------- [1/3] Docker の確認 ----------
echo "[1/3] Docker の状態を確認しています..."
if ! command -v docker >/dev/null 2>&1; then
    echo " [エラー] docker コマンドが見つかりませんでした。"
    echo " Docker をインストールしてから、もう一度実行してください。"
    exit 1
fi

if ! docker info >/dev/null 2>&1; then
    echo " [エラー] Docker デーモンに接続できませんでした。"
    echo " Docker が起動していないか、権限が不足しています。"
    echo " 以下を確認してから、もう一度実行してください:"
    echo "   sudo systemctl start docker"
    echo "   sudo usermod -aG docker \$USER  (初回のみ・再ログインが必要)"
    exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
    echo " [エラー] docker compose が利用できません。"
    echo " docker-compose-plugin をインストールしてください。"
    exit 1
fi
echo " Docker は正常に動作しています。"
echo

# ---------- [2/3] コンテナの起動（変更検知で自動ビルド） ----------
compute_docker_build_hash() {
    local files=("Dockerfile" ".dockerignore")
    local raw=""
    local f
    for f in "${files[@]}"; do
        if [ -f "$SCRIPT_DIR/$f" ]; then
            raw+="$(sha256sum "$SCRIPT_DIR/$f" | awk '{print $1}')  $f"$'\n'
        else
            raw+="MISSING  $f"$'\n'
        fi
    done
    printf '%s' "$raw" | sha256sum | awk '{print $1}'
}

CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/latex_local_docker"
DIR_HASH="$(printf '%s' "$SCRIPT_DIR" | sha256sum | awk '{print $1}' | cut -c1-16)"
BUILD_HASH_FILE="${CACHE_DIR}/build-hash-${DIR_HASH}"
CURRENT_BUILD_HASH="$(compute_docker_build_hash)"
SAVED_BUILD_HASH=""
if [ -f "$BUILD_HASH_FILE" ]; then
    SAVED_BUILD_HASH="$(cat "$BUILD_HASH_FILE" 2>/dev/null || true)"
fi

NEED_BUILD="$FORCE_BUILD"
BUILD_REASON=""
if [ "$FORCE_BUILD" -eq 1 ]; then
    BUILD_REASON="強制再ビルド指定 (--build)"
else
    EXISTING_IMAGE="$(docker compose images -q latex 2>/dev/null || true)"
    if [ -z "$EXISTING_IMAGE" ]; then
        NEED_BUILD=1
        BUILD_REASON="初回起動（イメージ未作成）"
    elif [ -z "$SAVED_BUILD_HASH" ] || [ "$CURRENT_BUILD_HASH" != "$SAVED_BUILD_HASH" ]; then
        NEED_BUILD=1
        BUILD_REASON="Dockerfile / .dockerignore の更新を検出"
    fi
fi

if [ "$NEED_BUILD" -eq 1 ]; then
    echo "[2/3] コンテナをビルド・起動しています（理由: ${BUILD_REASON}）..."
    UP_CMD=(docker compose up -d --build)
else
    echo "[2/3] Docker 関連に変更がないため、既存イメージで起動しています..."
    UP_CMD=(docker compose up -d)
fi

if ! "${UP_CMD[@]}"; then
    echo
    echo " [エラー] コンテナの起動に失敗しました。"
    echo " 上のメッセージを確認してください。"
    exit 1
fi

if [ "$NEED_BUILD" -eq 1 ]; then
    mkdir -p "$CACHE_DIR" 2>/dev/null || true
    printf '%s\n' "$CURRENT_BUILD_HASH" > "$BUILD_HASH_FILE" 2>/dev/null || true
fi
echo

# ---------- [3/3] サーバー準備待ち・ブラウザを開く ----------
echo "[3/3] サーバーの準備を待っています..."
if command -v curl >/dev/null 2>&1; then
    for _ in $(seq 1 15); do
        if curl -sf --max-time 2 http://127.0.0.1:8001/ >/dev/null 2>&1; then
            break
        fi
        sleep 1
    done
else
    sleep 2
fi

if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null 2>&1; then
    xdg-open "http://localhost:8001" >/dev/null 2>&1 &
fi

TS_IP=""
if command -v tailscale >/dev/null 2>&1; then
    TS_IP="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
fi

echo
echo "============================================"
echo "   起動が完了しました！"
echo "   PC用URL: http://localhost:8001"
if [ -n "$TS_IP" ]; then
    echo "   スマホ用URL (Tailscale): http://${TS_IP}:8001"
fi
echo "   （開かない場合はブラウザで上記URLにアクセスしてください）"
echo
echo "   終了するときは ./stop.sh を実行してください。"
echo "   Dockerfile 更新時も ./start.sh だけで自動的に再ビルドされます。"
echo "============================================"
