#!/bin/bash
# 更新パック（MDNote-update-vX.Y.Z.zip）を、今あるアプリに上書きで適用する
#   bash scripts/apply-update.sh ~/Downloads/MDNote-update-v0.8.zip [保管庫のパス]
set -euo pipefail
ZIP="${1:-}"
if [[ -z "$ZIP" || ! -f "$ZIP" ]]; then
  echo "使い方: bash scripts/apply-update.sh <更新パックの zip> [保管庫のパス]" >&2
  exit 1
fi
APP="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
unzip -q "$ZIP" -d "$TMP"
PACK="$(find "$TMP" -maxdepth 2 -name update.sh -print -quit)"
if [[ -z "$PACK" ]]; then
  echo "更新パックではありません（update.sh が見つかりません）" >&2
  exit 1
fi
bash "$PACK" "$APP" "${2:-}"
