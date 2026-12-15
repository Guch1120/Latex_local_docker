#!/usr/bin/env bash
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR" || exit 1

CLEAN_MODE=0
for arg in "$@"; do
    case "$arg" in
        --clean|--down)
            CLEAN_MODE=1
            ;;
        --help|-h)
            echo "Usage: ./stop.sh [--clean]"
            echo "  (デフォルト) コンテナを削除せず停止します (docker compose stop)"
            echo "  --clean      コンテナとネットワークも削除します (docker compose down)"
            exit 0
            ;;
    esac
done

echo "============================================"
echo "   Web LaTeX Editor  -  停止 (Ubuntu/Linux)"
echo "============================================"
echo

if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    echo " Docker が起動していないため、停止する必要はありません。"
    exit 0
fi

if [ "$CLEAN_MODE" -eq 1 ]; then
    echo "コンテナを停止・削除しています..."
    STOP_CMD=(docker compose down)
else
    echo "コンテナを停止しています（コンテナは保持されます）..."
    STOP_CMD=(docker compose stop)
fi

if ! "${STOP_CMD[@]}"; then
    echo
    echo " [エラー] 停止に失敗しました。"
    echo " Docker が起動しているか確認してください。"
    exit 1
fi

echo
echo "============================================"
echo "   停止が完了しました。"
echo "============================================"
