#!/bin/bash
# GitHub に上げる（中身＝保管庫のノートや個人の情報は入れない）
#   bash scripts/push-to-github.sh https://github.com/<you>/<repo>.git
# このフォルダ（公開用のコピー）の中身を、リポジトリの作業用フォルダに写してから push します。
set -euo pipefail
URL="${1:-}"
if [ -z "${URL}" ]; then echo "使い方: bash scripts/push-to-github.sh https://github.com/<you>/<repo>.git" >&2; exit 1; fi
SRC="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${SRC}-repo"

# 1) 入れてはいけないものが無いか確かめる
echo "▶ 個人の情報が入っていないか確かめています…"
bad=0
check() { # $1=説明 残り=grep の引数
  local what="$1"; shift
  local hit
  hit=$(cd "${SRC}" && grep -rIl --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=dist --exclude-dir=release --exclude=push-to-github.sh "$@" . 2>/dev/null || true)
  if [ -n "${hit}" ]; then echo "  ✗ ${what}:"; echo "${hit}" | sed 's/^/      /'; bad=1; fi
}
check "自分のユーザー名のパス" -e "/Users/${USER}/"
check "Notion から取り込んだノートの ID" -e "^notion-id: [0-9a-f]"
check "秘密鍵" -e "BEGIN [A-Z ]*PRIVATE KEY"
for d in ResearchVault 90_NotionImport; do
  if [ -e "${SRC}/${d}" ]; then echo "  ✗ ${d} フォルダがあります（保管庫の中身）"; bad=1; fi
done
big=$(cd "${SRC}" && find . -type f -size +5M -not -path "./node_modules/*" -not -path "./dist/*" -not -path "./release/*" -not -path "./.git/*")
if [ -n "${big}" ]; then echo "  ✗ 大きなファイル:"; echo "${big}" | sed 's/^/      /'; bad=1; fi
if [ "${bad}" = 1 ]; then echo "上のファイルを直してから、もう一度実行してください。" >&2; exit 1; fi
echo "  ✓ 問題なし"

# 2) リポジトリの作業用フォルダ（初回は clone）
if [ ! -d "${WORK}/.git" ]; then
  echo "▶ ${URL} を ${WORK} に clone します"
  git clone "${URL}" "${WORK}"
fi
cd "${WORK}"
git pull --ff-only 2>/dev/null || true

# 3) 写す（.gitignore にあるもの・保管庫は写さない）
rsync -a --delete \
  --exclude .git --exclude node_modules --exclude dist --exclude release \
  --exclude /ResearchVault --exclude /90_NotionImport --exclude '*.zip' --exclude .DS_Store \
  "${SRC}/" "${WORK}/"

git add -A
if git diff --cached --quiet; then echo "変更はありません"; exit 0; fi
echo "▶ 上げる変更:"
git status --short | head -50
n=$(git status --short | wc -l | tr -d ' ')
[ "${n}" -gt 50 ] && echo "  …ほか（全部で ${n} 件）"
read -r -p "これで push しますか？ [y/N] " ans
case "${ans}" in y|Y|yes) ;; *) echo "やめました（${WORK} に変更は残っています）"; exit 0;; esac
git commit -m "${COMMIT_MESSAGE:-ResearchVault Tools 更新（$(node -p "require('./obsidian-plugin/researchvault-tools/manifest.json').version" 2>/dev/null || date +%F)）}"
git push
echo "✓ push しました"
