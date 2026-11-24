#!/bin/bash
# git で最新版にして、保管庫・Obsidian プラグイン・説明書・MDNote アプリを更新する（ノートは消さない）
#   bash scripts/update.sh <保管庫のフォルダ> [--no-app]
#   --no-app … MDNote アプリのビルド（数分）を飛ばす。Obsidian だけ使うならこれで十分
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"
VAULT="${1:-}"
NO_APP=false
[[ "${2:-}" == "--no-app" || "${1:-}" == "--no-app" ]] && NO_APP=true
[[ "${VAULT}" == "--no-app" ]] && VAULT=""
if [[ -z "${VAULT}" || ! -d "${VAULT}/.obsidian" ]]; then
  echo "使い方: bash scripts/update.sh <保管庫のフォルダ> [--no-app]" >&2
  echo "  例:   bash scripts/update.sh ~/ResearchVault --no-app" >&2
  exit 1
fi
VAULT="$(cd "${VAULT}" && pwd)"
cd "${APP}"

if [[ -d .git ]]; then
  echo "==> 最新版を取得します（git pull）"
  git pull --ff-only
fi

echo "==> 保管庫に、まだ無いデータベースとテンプレートだけを追加します（既存のファイルは触りません）"
for d in _bases _templates _tools; do
  [[ -d "vault-template/${d}" ]] || continue
  mkdir -p "${VAULT}/${d}"
  for f in "vault-template/${d}"/*; do
    [[ -f "${f}" ]] || continue
    name="$(basename "${f}")"
    if [[ ! -e "${VAULT}/${d}/${name}" ]]; then
      cp "${f}" "${VAULT}/${d}/${name}"
      echo "    追加：${d}/${name}"
    fi
  done
done

echo "==> 説明書（このアプリについて）を更新します（自分で書き換えたノートは上書きしません）"
node scripts/install-help-docs.mjs "${VAULT}"

echo "==> Obsidian プラグイン ResearchVault Tools を更新します"
bash scripts/install-obsidian-plugin.sh "${VAULT}"

if ! ${NO_APP} && [[ "$(uname)" == "Darwin" ]]; then
  echo "==> MDNote アプリをビルドして入れ替えます（数分かかります。飛ばすときは --no-app）"
  bash install.sh
fi

echo
echo "✓ 更新しました（$(node -p "require('./package.json').version")）。Obsidian を ⌘Q で終了して開き直してください"
