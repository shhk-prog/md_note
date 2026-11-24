#!/bin/bash
# 自作の Obsidian プラグイン「ResearchVault Tools」（/ メニュー・右側の目次）を保管庫に入れて有効にする
#   bash scripts/install-obsidian-plugin.sh [保管庫のフォルダ]
# ・プラグインのファイル（main.js / manifest.json / styles.css）だけを上書きし、設定（data.json）は残す
# ・.obsidian/community-plugins.json に登録（変更前にバックアップ）
# ・保管庫の .obsidian ごと Syncthing でスマホにも届く
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$APP/obsidian-plugin/researchvault-tools"
ID="researchvault-tools"

VAULT="${1:-}"
if [[ -z "$VAULT" ]]; then
  VAULT="$(node "$APP/mcp/server.mjs" --check 2>/dev/null | sed -n 's/^保管庫: //p' || true)"
fi
if [[ -z "$VAULT" || ! -d "$VAULT" ]]; then
  echo "保管庫が見つかりません。次のように指定してください：" >&2
  echo "  bash scripts/install-obsidian-plugin.sh /Users/<名前>/lab/application/MDnote/ResearchVault" >&2
  exit 1
fi
if [[ ! -d "$VAULT/.obsidian" ]]; then
  echo "$VAULT は Obsidian の保管庫ではないようです（.obsidian フォルダがありません）" >&2
  exit 1
fi

DEST="$VAULT/.obsidian/plugins/$ID"
mkdir -p "$DEST"
cp "$SRC/main.js" "$SRC/manifest.json" "$SRC/styles.css" "$DEST/"
echo "==> プラグインを入れました：$DEST"

# 有効にする（community-plugins.json に ID を追加）
node - "$VAULT/.obsidian/community-plugins.json" "$ID" <<'JS'
const fs = require('fs');
const [file, id] = process.argv.slice(2);
let list = [];
if (fs.existsSync(file)) {
  try {
    list = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(list)) throw new Error('形式が違います');
  } catch (e) {
    console.log(`    ⚠ ${file} を読めないので変更しません。Obsidian の設定から有効にしてください`);
    process.exit(0);
  }
  if (list.includes(id)) {
    console.log('==> すでに有効です');
    process.exit(0);
  }
  fs.copyFileSync(file, `${file}.bak-${Date.now()}`);
}
list.push(id);
fs.writeFileSync(file, JSON.stringify(list, null, 2) + '\n');
console.log('==> 有効にしました（community-plugins.json に登録）');
JS

echo
echo "次の手順（Obsidian）："
echo "  1. Obsidian を再起動する（または ⌘P →「アプリを再読み込み」）"
echo "  2. 設定 → コミュニティプラグイン で「制限モード」がオフ、ResearchVault Tools がオンになっているか確認"
echo "  3. 設定 → コアプラグイン →「スラッシュコマンド」はオフにする（メニューが 2 つ重なるため）"
