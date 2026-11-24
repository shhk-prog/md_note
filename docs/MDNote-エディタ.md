# MDNote（エディタ単体の説明）

Obsidian 風の見た目で `.md` を書ける Markdown エディタ（自分用 Mac アプリ）。
v0.2 から**フォルダを「保管庫」として開き、Notion のようにノート・タスク・日記をまとめて扱える**ようになりました。
保存されるのはただの `.md` と Obsidian 形式の `.base` なので、スマホ（Android）の Obsidian と Syncthing で同じ保管庫を共有できます。

```
  Mac: MDNote ──┐                        ┌── Android: Obsidian
                ├─ ResearchVault/*.md ───┤
  (Obsidian も可)┘   Syncthing で家の LAN 内同期 └─
```

## できること

**エディタ（v0.1 から）**
- カーソルのない行は `#` や `**` などの記号が隠れて整形表示（ライブプレビュー）
- `/` で Notion 風のメニュー（見出し・リスト・チェックリスト・表・コード・コールアウト…）
- 行の左の ⋮⋮ でブロックの移動・変換・複製

**保管庫（v0.2 で追加）**
- **サイドバー**：ブックマーク（`.obsidian/bookmarks.json`）・フォルダツリー・全文検索・リンク元一覧。ドラッグでファイルを移動、エディタにドラッグするとリンクを挿入
- **自動保存**：保管庫のノートは打つそばから保存（⌘S も使えます）
- **ページの頭**：タイトル欄を書き換えるとファイル名が変わり、他のノートの `[[旧名]]` も自動で書き換え
- **プロパティ欄**：frontmatter を Notion のように編集。日付はカレンダー、選択肢は同じ種類のノートで使われている値から候補表示
- **ノート間リンク**：`[[ノート名]]` `[[ノート|別名]]` `[[ノート#見出し]]`。`[[` と打つと候補が出る。クリックで開く、無いノートはクリックで作成
- **埋め込み**：`![[画像.png]]`、`![[ノート]]`、`![[タスク.base#ボード]]`（データベースをノートの中に表示）
- **データベース（`.base`）**：表・ボード（カンバン）・カード・リストで表示。ボードのカードをドラッグすると `status` などが書き換わり、表のセルはダブルクリックで編集
- **画像の貼り付け・ドロップ**：添付フォルダ（`.obsidian/app.json` の設定）に保存して `![[...]]` を挿入
- **テンプレート**：`/テンプレート` または ⌥⌘T。`{{date}}` `{{date:YYYY-MM-DD}}` `{{title}}` `{{time}}` に対応（Obsidian と同じ）
- **今日の日記**：⌥⌘D（`.obsidian/daily-notes.json` のフォルダ・書式・テンプレートを使用）
- **他の端末での変更を反映**：Syncthing などでファイルが書き換わると開いているノートにすぐ反映。こちらにも未保存の変更があるときは、どちらを残すか選べる
- **削除は保管庫の `.trash` へ**（Obsidian と同じ。Finder から戻せます）

**設定と説明書（v0.4 で追加）**
- **設定画面（⌘,）**：左に項目の一覧と検索欄、右に設定。一般・外観（テーマ・アクセントカラー・文字・幅）・エディタ（自動保存など）・保管庫・テンプレートと日記・セキュリティとプライバシー・セキュリティ診断・ショートカット・このアプリについて
- **保管庫の設定は Obsidian と共通**：新規ノートや添付ファイルの保存先、テンプレート、日記の設定は `.obsidian/*.json` に書かれ、スマホの Obsidian にも反映
- **セキュリティ診断**：FileVault・ファイアウォール・Syncthing の設定（管理画面のパスワード、LAN だけの同期、自動承認、バージョン管理）・保管庫の場所・プラグイン・Notion の書き出し ZIP の残りを確認（読み取りのみ）
- **説明書フォルダ「このアプリについて」**：保管庫を開くと自動で作られます（概要・設定一覧・設定方法・セキュリティ対策・使い方とショートカット・困ったとき）。自分で書き換えたノートはアプリを更新しても上書きしません

**v0.6 で追加**
- **Obsidian 用の自作プラグイン「ResearchVault Tools」**：MDNote と同じ「/」メニューと右側の目次を Obsidian（スマホ含む）でも。`obsidian-plugin/researchvault-tools/`、導入は `bash scripts/install-obsidian-plugin.sh <保管庫>`

**v0.5 で追加**
- **Notion 風の「/」メニュー**：おすすめ・基本ブロック・コールアウト・コード／数式／メディア・ページ／データベース・文字／日付に分類。トグル、数式、新しいページ、データベースの埋め込み、ファイルの添付など
- **右側の目次**：普段は細い線、マウスを乗せると見出しの一覧、クリックで移動。読んでいる場所を強調
- **AI・実験ログの自動記録**：VS Code・Antigravity・Claude Code のエージェントから記録できる MCP サーバー（`mcp/server.mjs`）、実験を自動記録する `mdlog run`、Claude Code の会話の自動記録、ChatGPT・Claude.ai の会話の取り込み。設定は `node tools/setup-ai.mjs`。詳しくは [tools/README-AI連携.md](tools/README-AI連携.md)
- **更新パック**：`bash scripts/apply-update.sh MDNote-update-vX.Y.Z.zip` で、今のアプリに上書きで更新（自動でバックアップ）

## インストール（clone して 1 コマンド）

```bash
git clone https://github.com/R2aZxL/md_reader.git
cd md_reader
./install.sh
```

`install.sh` が依存パッケージの取得 → ビルド → `/Applications/MDNote.app` へのインストール → 起動までを行います。
Node.js 20 以上が必要です（無ければ Homebrew があれば自動で入れます）。Apple Developer Program（有料）は不要です。

更新したいときは `git pull && ./install.sh` を再実行するだけです。

## はじめかた

1. MDNote を起動 →「保管庫を開く…」（⇧⌘O）→ `ResearchVault` などのフォルダを選ぶ
2. `Home` が開きます。サイドバーのブックマークからタスク・研究ノートなどのデータベースへ
3. 次回からは最後に開いた保管庫と、開いていたタブが復元されます

保管庫の外の `.md` も従来どおり ⌘O やダブルクリックで単体で開けます（この場合は手動保存）。

## 開発用に起動

```bash
npm install
npm start                        # 前回の保管庫で起動
npm start -- ~/ResearchVault     # 保管庫を指定して起動
npm start -- ~/notes/memo.md     # ファイルを指定して起動
npm test                         # データ処理部分のテスト（Electron 不要）
```

`npm run install-app` は `release/` に `MDNote.app` をビルドし、ローカル用に署名してから `/Applications` にコピーします（`install.sh` の中身と同じ）。

### .md をダブルクリックで MDNote で開くようにする

Finder で任意の `.md` を選んで **⌘I（情報を見る）→「このアプリケーションで開く」→ MDNote →「すべてを変更…」**。
保管庫の中のファイルなら、保管庫のノートとして開きます。

## ショートカット

| 操作 | キー |
| --- | --- |
| 設定を開く | ⌘, |
| 新規ノート（保管庫に作成） | ⌘N |
| ノートを検索して開く | ⌘P（⇧Enter でその名前のノートを作成） |
| 今日の日記 | ⌥⌘D |
| Home を開く | ⇧⌘H |
| 保管庫を全文検索 | ⇧⌘F |
| テンプレートを挿入 | ⌥⌘T |
| サイドバー / プロパティ欄 | ⌘\ / ⌥⌘P |
| 保管庫を開く / ファイルを開く | ⇧⌘O / ⌘O |
| 新規タブ / 新規ウィンドウ | ⌘T / ⇧⌘N |
| タブを閉じる / ウィンドウを閉じる | ⌘W / ⇧⌘W |
| 閉じたタブを開き直す | ⇧⌘T |
| 次のタブ / 前のタブ | ⌃Tab・⇧⌘] / ⌃⇧Tab・⇧⌘[ |
| n 番目のタブ（⌘9 は最後） | ⌘1〜⌘9 |
| 保存 / 別名で保存 | ⌘S / ⇧⌘S |
| 閲覧モード切り替え | ⌘E |
| 太字 / 斜体 | ⌘B / ⌘I |
| ブロックを複製 | ⌘D |
| ブロックを上下に移動 | ⌥↑ / ⌥↓ |
| 検索・置換（ノート内） | ⌘F |
| リンクを開く（編集中の行） | ⌘クリック |
| スラッシュメニュー | `/`（↑↓ で選択、Enter で決定、Esc で閉じる） |

`/` の後に `h1`・`list`・`todo`・`table`・`code` などの英語、`みだし`・`リスト`・`表` などの日本語、`#`・`##`・`-` などの記法で絞り込めます。
保管庫を開いているときは `/タスク`（テンプレート）や `/ボード`（データベースの埋め込み）も出ます。

## データベース（.base）について

Obsidian の「Bases」と同じ `.base` ファイルを読みます。スマホの Obsidian でも同じ表示が使えます。

```yaml
filters:
  and:
    - 'type == "task"'
    - not:
        - file.inFolder("_templates")
views:
  - type: kanban          # table / kanban / cards / list
    name: ボード
    groupBy:
      property: note.status
    groupOrder: [todo, doing, waiting, done, null]
  - type: table
    name: 今日やる
    filters:
      and:
        - 'status != "done"'
        - 'due <= today()'
    sort:
      - property: due
        direction: ASC
```

対応している式：`== != < <= > >= && || !`、`today()` `now()` `date()` `if()`、日付の足し引き（`today() - "7 days"`）、
`file.inFolder()` `file.hasTag()` `file.hasLink(this.file)` `file.hasProperty()`、`file.name` `file.mtime` などのファイル情報、
`.contains()` `.isEmpty()` `.round()` などのよく使うメソッド、`formulas:` の数式。
これ以外の式は「条件なし」として扱い、表の上に ⚠ で知らせます（Obsidian 側では正しく動きます）。

`＋ 新規` で作ったノートには、条件の `type == "task"` などとボードの列の値が自動で入り、`type` が同じテンプレートがあればそれを使います。

## 構成

| ファイル | 役割 |
| --- | --- |
| `main.js` | ウィンドウ、メニュー、ファイルの読み書き、保管庫の監視（Electron メインプロセス） |
| `preload.js` | 画面側に公開する最小限の API |
| `lib/yaml.mjs` | frontmatter の読み書き（他の行を崩さずにキーだけ書き換える） |
| `lib/links.mjs` | `[[リンク]]` の抽出・解決・名前変更時の書き換え |
| `lib/bases.mjs` | `.base` の読み込み、式の評価、表・ボード用のデータづくり |
| `lib/vault.mjs` | 保管庫の索引（プロパティ・リンク・リンク元）と全文検索 |
| `lib/template.mjs` | テンプレートと日付の書式 |
| `lib/settings.mjs` | 設定項目の定義と値の検査 |
| `src/settings.js` `src/prefs.js` | 設定画面と、設定の見た目への反映 |
| `docs/このアプリについて/` | 保管庫に置く説明書の元 |
| `src/outline.js` `lib/outline.mjs` | 右側の目次 |
| `lib/notes.mjs` | 実験ログ・AI ログのノートの形式、秘密情報の伏せ字 |
| `mcp/server.mjs` | AI エージェント用の MCP サーバー（依存パッケージなし・stdio のみ） |
| `tools/mdlog.py` | 実験・会話の自動記録（Python 標準ライブラリのみ） |
| `tools/setup-ai.mjs` | VS Code・Antigravity・Claude Code への設定をまとめて行う |
| `scripts/apply-update.sh` | 更新パックの適用 |
| `lib/security.mjs` | 開いてよいファイル・取り込んでよい場所・残してよい HTML の判定 |
| `src/sanitize.js` | 閲覧モードで表示する HTML の無害化 |
| `src/renderer.js` | タブ、自動保存、リンク、埋め込み、閲覧モード |
| `src/editor.js` | エディタ設定（CodeMirror 6）、ライブプレビュー、スラッシュコマンド、リンク表示 |
| `src/blocks.js` | ブロックハンドル、ブロックメニュー、ドラッグ＆ドロップ |
| `src/sidebar.js` | ファイルツリー・検索・リンク元 |
| `src/dbview.js` | データベース表示（表・ボード・カード・リスト） |
| `src/props.js` | タイトルとプロパティ欄 |
| `src/palette.js` | ⌘P のクイックオープンなどの選択ウィンドウ |
| `style.css` | 見た目 |
| `test/` | `npm test` 用のテストとサンプル保管庫 |

スラッシュメニューの項目は `src/editor.js` の `SLASH_ITEMS` に追加すれば増やせます。

## セキュリティ

ノートに書かれた HTML の無害化、外部画像・通信の遮断、実行ファイルを開かない、保管庫の外や秘密情報の場所に触れない、などの対策を入れています。
考えられる脅威と、Mac・Android・Syncthing 側で行う設定のチェックリストは [SECURITY.md](SECURITY.md) を参照してください。

## 注意

- 同じノートを Mac とスマホで同時に編集すると、Syncthing が `〜.sync-conflict-〜.md` を作ることがあります。MDNote は開いているノートが外で書き換わったときに知らせますが、同時編集は避けてください。
- `.obsidian` フォルダの設定は読むだけで、書き換えません。
