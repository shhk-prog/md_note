#!/bin/bash
# MDNote をビルドして /Applications にインストールする
#   git clone <このリポジトリ> && cd <フォルダ> && ./install.sh
set -euo pipefail
cd "$(dirname "$0")"

if [[ "$(uname)" != "Darwin" ]]; then
  echo "このスクリプトは macOS 専用です。" >&2
  exit 1
fi

# Node.js（20 以上）を確認。無ければ Homebrew で入れる
need_node=true
if command -v node >/dev/null 2>&1; then
  major="$(node -p 'process.versions.node.split(".")[0]')"
  [[ "$major" -ge 20 ]] && need_node=false
fi
if $need_node; then
  if command -v brew >/dev/null 2>&1; then
    echo "==> Node.js をインストールします（Homebrew）"
    brew install node
  else
    echo "Node.js 20 以上が必要です。https://nodejs.org からインストールするか、Homebrew を入れてから再実行してください。" >&2
    exit 1
  fi
fi

echo "==> 依存パッケージをインストール（package-lock.json に記録された版をそのまま使う）"
if ! npm ci --no-fund --no-audit; then
  echo "    npm ci に失敗したので npm install で入れ直します"
  npm install --no-fund --no-audit
fi
echo "==> 既知の脆弱性の確認（本番で使うパッケージのみ）"
npm audit --omit=dev --audit-level=high || echo "    ⚠ 上の警告を確認し、必要なら依存パッケージを更新してください（npm update）"

# 起動中なら終了させてから入れ替える（未保存の変更があれば確認ダイアログが出ます）
if pgrep -x MDNote >/dev/null 2>&1; then
  echo "==> 起動中の MDNote を終了します"
  osascript -e 'quit app "MDNote"' || true
  for _ in {1..20}; do pgrep -x MDNote >/dev/null 2>&1 || break; sleep 0.5; done
fi

echo "==> ビルドして /Applications にインストール"
npm run install-app

echo "==> 起動します"
open -a MDNote
