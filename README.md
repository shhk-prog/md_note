# MDNote / ResearchVault

研究ノート・タスク・日記を **Notion の代わりに手元の Markdown で管理する**ための一式です。
サーバーもクラウドも使わず、Mac とスマホ（Android）の間は家の LAN 内だけで同期します。
AI（Claude Code・ChatGPT）とのやりとりの自動記録や、研究テーマごとの「現在地」「週報」「研究マップ」の自動作成もできます。

```
  Mac（メイン）                                         Android
  Obsidian ─┐                                      ┌─ Obsidian
  MDNote ───┼── ResearchVault（ただの .md）◀─ Syncthing（家の LAN 内）─▶ ResearchVault
            │        ▲
            │        └─ mdlog：Claude Code / ChatGPT の会話・実験ログを取り込む
            └─ ResearchVault Tools（Obsidian プラグイン）：/ メニュー・右側の目次・研究テーマ・週報
```

| 部品 | 中身 | 必須？ |
| --- | --- | --- |
| **保管庫**（`vault-template/`） | フォルダ構成・テンプレート・データベース（`.base`）・Home | 必須 |
| **Obsidian** ＋ **ResearchVault Tools**（`obsidian-plugin/`） | 普段使うアプリ。Notion 風の `/` メニュー、右側の見出し目次、研究テーマ・週報のコマンド | 必須 |
| **Syncthing** | Mac ⇄ Android の同期（LAN 内だけ） | スマホで使うなら |
| **mdlog**（`tools/`） | AI との会話・実験ログの記録、現在地・週報・研究マップの作成 | AI 連携を使うなら |
| **MDNote**（このリポジトリのアプリ本体） | Obsidian 風の Mac 用エディタ。Obsidian の代わりにも使える | 任意 |

---

## 目次

1. [必要なもの](#1-必要なもの)
2. [クイックスタート（最短の手順）](#2-クイックスタート最短の手順)
3. [保管庫と Obsidian の準備](#3-保管庫と-obsidian-の準備)
4. [スマホと同期する（Syncthing）](#4-スマホと同期するsyncthing)
5. [Notion から移行する](#5-notion-から移行する)
6. [mdlog を使えるようにする](#6-mdlog-を使えるようにする)
7. [AI との会話を自動で記録する](#7-ai-との会話を自動で記録する)
8. [研究テーマ・現在地・週報・研究マップ](#8-研究テーマ現在地週報研究マップ)
9. [MDNote アプリ（任意）](#9-mdnote-アプリ任意)
10. [毎日の使い方](#10-毎日の使い方)
11. [更新のしかた](#11-更新のしかた)
12. [フォルダ構成](#12-フォルダ構成)
13. [セキュリティ](#13-セキュリティ)
14. [困ったとき](#14-困ったとき)
15. [開発・テスト](#15-開発テスト)

---

## 1. 必要なもの

| もの | 用途 | 入手 |
| --- | --- | --- |
| macOS（Apple シリコン / Intel） | メインの PC | ― |
| [Obsidian](https://obsidian.md)（最新版。データベースは標準機能の Bases を使う） | ノートアプリ | 無料 |
| Git | このリポジトリの取得・更新 | `xcode-select --install` |
| Node.js 20 以上 | プラグインの導入・説明書の設置・MDNote のビルド | `brew install node` または https://nodejs.org |
| Python 3.9 以上 | mdlog（会話記録・週報） | `xcode-select --install` で入る `python3` で可 |
| [Syncthing](https://syncthing.net)（Mac）／Syncthing-Fork（Android） | スマホとの同期 | 無料 |
| Claude Code（Mac） | 現在地・週報・研究マップの文章化 | `brew install --cask claude-code`（[8](#8-研究テーマ現在地週報研究マップ) を参照） |

Apple Developer Program（有料）は不要です。

---

## 2. クイックスタート（最短の手順）

```bash
# 1. 取得
cd ~/lab/application            # 好きな場所でよい
git clone https://github.com/R2aZxL/md_reader.git
cd md_reader

# 2. 保管庫を作る（iCloud の「書類」「デスクトップ」の中には置かない）
cp -R vault-template ~/ResearchVault

# 3. 説明書と Obsidian プラグインを保管庫に入れる
node scripts/install-help-docs.mjs ~/ResearchVault
bash scripts/install-obsidian-plugin.sh ~/ResearchVault

# 4. mdlog コマンド（会話記録・週報）を使えるようにする
node tools/setup-ai.mjs --vault ~/ResearchVault
```

5. Obsidian を起動 →「フォルダを保管庫として開く」→ `~/ResearchVault`
6. 「この保管庫の作者を信頼しますか」→ 信頼する
7. 設定 → コミュニティプラグイン →「制限モード」をオフ → **ResearchVault Tools** がオンになっているか確認
8. 設定 → コアプラグイン →「**スラッシュコマンド**」をオフ（`/` メニューが 2 つ重なるため）
9. `Home` を開き、サンプルのタスクがボードに表示されれば完了

以降、使いたい機能に合わせて 4〜9 章を進めてください。

---

## 3. 保管庫と Obsidian の準備

### 3-1. 保管庫を置く
```bash
cp -R vault-template ~/ResearchVault
```
- 置き場所はどこでもよいですが、**iCloud Drive の「書類」「デスクトップ」の中は避けます**（iCloud と Syncthing が二重に同期して衝突します）
- 以降のコマンドの `~/ResearchVault` は、置いた場所に読み替えてください

### 3-2. Obsidian で開く
1. Obsidian →「フォルダを保管庫として開く」→ `ResearchVault`
2. 「この保管庫の作者を信頼しますか」→ 信頼する（同梱の設定を読み込むため）
3. 左のブックマークから `Home` を開く。今日のタスクとタスクボードが出れば OK

### 3-3. 説明書とプラグインを入れる
```bash
node scripts/install-help-docs.mjs ~/ResearchVault        # 「このアプリについて」フォルダ（使い方・設定・セキュリティ）
bash scripts/install-obsidian-plugin.sh ~/ResearchVault   # ResearchVault Tools を入れて有効化
```
- その後 Obsidian を ⌘Q で終了して開き直す
- 設定 → コミュニティプラグイン：「制限モード」オフ、ResearchVault Tools オン
- 設定 → コアプラグイン：「スラッシュコマンド」オフ

**ResearchVault Tools でできること**
- 本文で `/` → 見出し・リスト・チェックリスト・表・コード・数式・Mermaid・コールアウト・折りたたみ・日付・新しいページ・データベース・添付・研究記録など（Notion と同じ要領）
- 右端の細い線にマウスを乗せる（スマホはタップ）と見出しの一覧、クリックでその見出しへ
- 文字を選ぶと書式バー（文字色・背景色・太字・斜体・下線・取り消し線・コード・数式・リンク・書式の解除・見出しやリストへの変換）
- 左の一覧でフォルダ名をクリックすると、そのフォルダのページ（中の同じ名前のノート）が開く（Notion のように）。右クリック →「この下にページを追加」
- ⌘P →「Notion から取り込んだこのページを整える」：段組み（列を横に並べる）・太字の崩れ・Notion のページへのリンク・リンクドデータベースを直す
- `<details>`（HTML の折りたたみ）は、貼り付けると Obsidian の折りたたみになり、中のコードブロックも表示される
- AI の返答の ```` ```latex ```` や `\[ … \]` は、貼り付けると数式（`$$ … $$`）として表示される
- ほかのアプリからコピーした「[x] …」「[ ] …」の行は、貼り付けるとチェックリストになる
- `obsidian://open?…` の URL を貼ると、自動で `[[ノート]]` のリンクに変わる（貼ってある URL は ⌘P →「… obsidian:// リンクを [[リンク]] に変える」）
- ⌘P のコマンド：研究テーマを作る／研究記録を追加／このノート・フォルダを研究テーマに入れる／現在地を更新／週報を作る／研究マップを更新／サーバーから AI ログを取得
- プラグインは `.obsidian` ごと同期されるので、スマホの Obsidian でも使えます（AI を使うコマンドは Mac のみ）

### 3-4. あると便利な Obsidian プラグイン（任意）
| 目的 | プラグイン |
| --- | --- |
| Notion からの移行 | Importer（公式） |
| 日記のカレンダー | Calendar |
| PDF に注釈してリンク | PDF++ |
| Zotero の文献・注釈 | Zotero Integration |
| 手書き風の図 | Excalidraw |

---

## 4. スマホと同期する（Syncthing）

Syncthing は端末同士が直接ファイルをやり取りするソフトで、サーバーを使いません。以下の設定で**家のネットワーク内だけ**で同期します。

### 4-1. Mac
1. https://syncthing.net/downloads/ から macOS 用アプリを入れて起動（「ログイン時に起動」をオン）
2. メニューバーのアイコン →「Open」（管理画面 `http://127.0.0.1:8384`）
3. 右上「操作」→「設定」→「接続」：
   - グローバル探索 **オフ**／中継を有効にする **オフ**／NAT 越え **オフ**／ローカル探索 **オン**
4. 「＋フォルダーを追加」
   - ラベル `ResearchVault`、ID `researchvault`、パス `~/ResearchVault`
   - 「ファイルのバージョン管理」→ **段階的バージョン管理**（誤って消した・上書きしたノートの保険）
5. 保管庫に同梱の `.stignore`（画面配置・`.DS_Store` などを同期しない）が自動で使われます
6. ファイアウォールの確認が出たら「許可」

### 4-2. Android
1. Google Play から **Obsidian** と **Syncthing-Fork** を入れる（公式の Android 版 Syncthing は開発終了）
2. Syncthing-Fork の権限：「すべてのファイルへのアクセス」・電池の最適化の対象外・通知
3. 設定 →「動作条件」：Wi-Fi 接続時のみ、特定の Wi-Fi（自宅）のみ
4. 設定 → Syncthing のオプション：グローバル探索・中継・NAT 越えを **オフ**

### 4-3. つなぐ
1. Mac の管理画面「操作」→「ID を表示」で QR コード
2. Syncthing-Fork「デバイス」→「＋」→ QR を読み取り、名前「Mac」で保存
3. Mac に「新しいデバイス」の通知 →「追加」→ そのデバイスの「共有」タブで `ResearchVault` にチェック
4. スマホにフォルダー共有の提案 → 承認し、保存先を `/storage/emulated/0/Documents/ResearchVault`
5. スマホ側のフォルダー設定 →「無視するパターン」に貼り付け（`.stignore` は同期されないため）
   ```
   .obsidian/workspace.json
   .obsidian/workspace-mobile.json
   .obsidian/cache
   (?d).DS_Store
   (?d)._*
   (?d).thumbnails
   .trash
   .git
   ```
   AI 会話の全記録をスマホに入れたくない場合は `10_Research/AI-Logs/全記録` も追加
6. スマホの Obsidian →「フォルダを保管庫として開く」→ `Documents/ResearchVault`

**確認**：スマホでノートを作る → 1 分ほどで Mac に出れば完了。

---

## 5. Notion から移行する

### 5-1. まず丸ごとバックアップ（必須）
Notion：設定 → ワークスペース →「すべてのワークスペースコンテンツをエクスポート」
- 形式 **HTML**、ページの内容「すべて」、「サブページ用のフォルダを作成」オン
- データベースは「Default view」でよい
- 届いた ZIP は移行後も保管

### 5-2. Importer で取り込む（データベースも Bases として移る方法）
**Notion 側**
1. https://www.notion.so/profile/integrations で新しいインテグレーション（内部）を作成
2. 「内部インテグレーションシークレット」をコピー（パスワードと同じ扱い）
3. 「アクセス」タブで、移行したい最上位のページ・データベースを追加

**Obsidian 側（Mac）**
1. コミュニティプラグイン「**Importer**」を入れて有効化
2. ⌘P →「Importer: Open importer」→ 形式 **Notion (API)** → シークレットを貼って「Load」
3. 出力先フォルダを **`90_NotionImport`** にして Import
4. 終わったら Notion のインテグレーションは削除してよい

- データベースはメインのビューだけが移ります。リンクドデータベースは元の DB を選んでください
- うまくいかないページは、5-1 の ZIP を Importer の「Notion (.zip)」で取り込めば本文と添付は移せます
- 移行中はスマホの Syncthing-Fork を一時停止しておくと衝突しません

### 5-3. 取り込み後の点検と整理
```bash
cd ~/ResearchVault
python3 _tools/check_vault.py ~/ResearchVault --report 00_Inbox/診断結果.md   # 切れたリンク・Notion の ID が残った名前などを一覧（変更はしない）
python3 _tools/map_properties.py _tools/mapping_tasks.json        # プロパティ名・値をこの保管庫の形式にそろえる（確認だけ）
python3 _tools/map_properties.py _tools/mapping_tasks.json --apply
```
`mapping_tasks.json` は `_tools/mapping_tasks.example.json` をコピーして、自分の Notion のプロパティ名・選択肢に合わせて書き換えます（書き換え前のファイルは `_tools/backup_日時/` に保存）。
Notion から移したフォルダを研究テーマにまとめて入れる方法は [8-3](#8-3-記録を研究テーマに入れる)。

---

## 6. mdlog を使えるようにする

mdlog は AI との会話・実験ログの記録と、現在地・週報・研究マップの作成を行うコマンドです（Python 標準ライブラリだけで動きます）。

```bash
node tools/setup-ai.mjs --vault ~/ResearchVault
```
項目ごとに「設定しますか？」と聞かれます（他のアプリの設定ファイルは書き換え前にバックアップします）。
- **mdlog コマンド**：`~/.local/bin/mdlog` を作り、必要なら `~/.zshrc` に PATH を追記 → 新しいターミナルで `mdlog --help`
- **MCP サーバー**（VS Code・Antigravity・Claude Code）：AI エージェントが実験ログ・会話ログ・タスク・メモを保管庫に書けるようにする。既定は書き込みだけ（読み取りの許可は別途確認）
- **Claude Code のフック**：この Mac で動く Claude Code の会話を、応答のたびに自動記録

記録先の確認：`mdlog where`

---

## 7. AI との会話を自動で記録する

1 つの会話から、ノートを 2 つ作ります。会話が続くと同じノートが更新されます（何度取り込んでも増えません）。

| | 全記録（`10_Research/AI-Logs/全記録`） | まとめ（`10_Research/AI-Logs/まとめ`） |
| --- | --- | --- |
| 中身 | 自分の発言と AI の返答を省略せず。ツール実行は折りたたみ | 概要・AI による要約・「自分の指示 → 結果」の一覧・変更したファイル |
| 一覧 | ― | `_bases/AIログ（まとめ）.base` |

トークン・パスワードらしき文字列は伏せ字にして保存します。

### 7-1. サーバー（ssh 先）で動く Claude Code
VS Code の Remote-SSH などでサーバー上の Claude Code を使う場合、会話の記録はサーバーの `~/.claude/projects` にあります。Mac から ssh で取りに行きます（サーバーに常駐させるものはありません）。接続先は VS Code に表示される「ユーザー名@サーバー名」です。

**A. 押したときだけ取りに行く（VPN・パスワードで入るサーバー向け）**
```bash
mdlog schedule --manual --host user@gpu-server --project myproj
```
- 保管庫の隣に `AIログを取得.command` ができます
- VPN につないでから、Obsidian で ⌘P →「**サーバーから AI ログを取得（VPN 接続中）**」（またはファイルをダブルクリック）。ターミナルでパスワードを 1 回入力すると、前回からの差分が入ります
- `--project` はリポジトリのフォルダ名の一部（複数可）。省略するとすべてのプロジェクト

**B. 15 分ごとに自動で取りに行く（鍵でパスワードなしに入れる場合）**
```bash
ssh-keygen -t ed25519                     # 鍵が無ければ
ssh-copy-id user@gpu-server
ssh -o BatchMode=yes user@gpu-server true && echo OK
mdlog schedule --host user@gpu-server --project myproj
```
つながらない間は何もせず、つながったときに取り込みます。止めるとき：`mdlog schedule --remove`

- サーバー側の記録は Claude Code が約 30 日で消すので、それより前に取り込んでください。取ってきた元の記録は `~/.mdlog/remote/` に控えとして残ります
- 控えからノートを作り直す（サーバーに接続しない）：`mdlog pull --rebuild`
- 初回に入れる `/ailog-summary` をサーバーの Claude Code で実行すると、AI が書いた要約が「まとめ」に入ります

### 7-2. この Mac で動く Claude Code
6 章でフックを設定していれば自動です。過去の分：`mdlog import claude-code --since 2026-11-01`

### 7-3. ChatGPT・Claude.ai
アプリの会話は外から読めないため、公式のデータエクスポート（ChatGPT：設定 → データコントロール → エクスポート）の zip を取り込みます。
```bash
mdlog import chatgpt ~/Downloads/xxxx.zip --same-project-as "ある会話の題名"   # その会話と同じ ChatGPT プロジェクトの会話だけ
mdlog import chatgpt ~/Downloads/xxxx.zip --since 2026-11-01 --match 実験
mdlog import claude  ~/Downloads/claude-export.zip --match 実験
```
取り込み後、zip は削除してください（個人的な会話も含まれるため）。

### 7-4. 実験ログ
```bash
mdlog run --title "lr sweep" -- python train.py --lr 3e-4   # コマンド・ログ・所要時間・git の状態を自動で記録
```
詳しくは保管庫の「このアプリについて / 06_AI・実験ログ連携」。

---

## 8. 研究テーマ・現在地・週報・研究マップ

いくつもの実験・研究を並行しても混ざらないよう、記録を**研究テーマ**ごとに振り分け、AI に次の 3 つを作らせます。

| | 研究マップ | 現在地 | 週報 |
| --- | --- | --- | --- |
| 分かること | 研究全体のどこにいて、何が終われば完了か | 何をどこまでやったか | この期間に何をしたか |
| 中身 | 問い・既存研究の範囲・やられていないこと・目的・到達点・完了条件・残りの道のり＋全体図 | 目的・状況・実験と作業の一覧（状態つき）・決まったこと・未解決・次にやること・ID 対応表 | 前回からの進捗・実施内容・結果と考察・決定事項・次回の予定・相談事項 |
| 保存先 | `40_Projects/<テーマ>/研究マップ.md` | テーマのノートの「現在地（自動）」欄 | `40_Projects/<テーマ>/週報/`（`.md` と LaTeX の `.tex`） |

### 8-1. Claude Code を Mac に入れる（文章化に使う）
```bash
brew install --cask claude-code      # Homebrew が無い場合: curl -fsSL https://claude.ai/install.sh | bash
claude                               # 初回だけ起動してブラウザでログイン → /exit
```
記録の内容は Anthropic に送られ、Claude の使用量を消費します。使いたくないときは、各コマンドに `--prompt-only` を付けると材料と指示文をクリップボードにコピーするので、Claude.ai や ChatGPT に貼り、返答を保存して `--answer ファイル` で書き込めます。

### 8-2. 研究テーマを作る
Obsidian で ⌘P →「**研究テーマを作る**」→ 名前。`40_Projects/<名前>.md` のプロパティで、自動で入る記録を決めます。

| プロパティ | 書くもの |
| --- | --- |
| `repos` | Claude Code を使うリポジトリ名（例 `myproj`）。その会話のまとめが自動でこのテーマに入る |
| `folders` | Notion から移したページのフォルダ（例 `90_NotionImport/研究A`）。中のノートがまとめて入る |
| `report_title`・`report_author` | LaTeX の週報の題名と名前 |

### 8-3. 記録を研究テーマに入れる
- 手で貼る記録：⌘P →「**研究記録を追加**」（または `/` メニュー）→ テーマ・題名 → 開いたノートに貼る。昔の記録は `date` をその日付に
- 既存のノート：⌘P →「このノートを研究テーマに入れる」
- フォルダごと：中のノートを開いて ⌘P →「このフォルダのノートをまとめて研究テーマに入れる」
- 文献：テンプレート「文献メモ」で作り、`project` にテーマ（研究マップの「既存研究の範囲」の材料）
- 日記：本文に `[[テーマ名]]` と書いた行だけが入る
- どのテーマにも入っていない記録は「未分類」として知らせます（`_bases/研究記録.base` の「未分類」ビューでも確認できます）

### 8-4. 作る
テーマのノートを開いて ⌘P →「研究テーマの現在地を更新（AI）」「週報を作る（AI）」「研究マップを更新（AI）」。ターミナルからも同じです。
```bash
mdlog digest --list                              # 研究テーマの一覧
mdlog digest status --project 研究A              # 現在地（2 回目からは書き足された記録だけ読む。--full で作り直し）
mdlog digest weekly --project 研究A              # 週報（前回の週報の翌日から今日まで。--since/--until で指定）
mdlog digest map    --project 研究A              # 研究マップ
```
- 記録が多いときは、まとまりごとに要点を抜き出してから全体をまとめます（抜き出しは `~/.mdlog/digest-cache` に保存して再利用）
- AI の文には根拠の記録へのリンク〔[[記録]]〕が付きます。週報は下書きなので、提出前に数値・ID を元の記録で確認してください
- LaTeX は `ltjsarticle`（LuaLaTeX）前提です。図は自分で `\includegraphics` を足してください

---

## 9. MDNote アプリ（任意）

Obsidian 風の見た目で `.md` を書ける Mac 用エディタです。保管庫をそのまま開けます（ライブプレビュー・`/` メニュー・データベース・リンク・右側の目次など）。

```bash
./install.sh           # 依存取得 → ビルド → /Applications/MDNote.app に入れて起動
```
- 起動したら「保管庫を開く…」（⇧⌘O）→ `ResearchVault`
- 開発用に起動：`npm install && npm start`
- 詳しい機能・ショートカット：[docs/MDNote-エディタ.md](docs/MDNote-エディタ.md)、保管庫の「このアプリについて」

---

## 10. 毎日の使い方

| やりたいこと | 操作 |
| --- | --- |
| 今日の日記 | ⌘P →「今日のデイリーノートを開く」 |
| タスクを追加・動かす | `20_Tasks` に新規ノート →「タスク」テンプレート。Home のボードでカードをドラッグ |
| 思いつきをメモ | 新規ノート（`00_Inbox` に入る） |
| 実験・ChatGPT の返答・打ち合わせを残す | ⌘P →「研究記録を追加」 |
| サーバーの Claude Code の会話を取り込む | VPN 接続中に ⌘P →「サーバーから AI ログを取得」 |
| 何をどこまでやったか知りたい | テーマのノートで ⌘P →「現在地を更新」 |
| ミーティングの前 | ⌘P →「週報を作る」 |
| 研究全体を見直す | ⌘P →「研究マップを更新」 |

---

## 11. 更新のしかた

```bash
cd ~/lab/application/md_reader
bash scripts/update.sh ~/ResearchVault --no-app    # MDNote アプリも作り直すなら --no-app を外す
```
`git pull` → 保管庫に無いデータベース・テンプレートだけ追加 → 説明書の更新（自分で書き換えたものは上書きしない）→ プラグインの更新 →（MDNote のビルド）。ノートは消えません。終わったら Obsidian を ⌘Q で終了して開き直してください。

### GitHub に上げる（自分で直した版を公開する）

保管庫のノートなどの中身は入れずに、アプリとプラグインだけを上げます。

```bash
cd ~/lab/application/MDnote/md_note    # 公開用のコピー
bash scripts/push-to-github.sh https://github.com/<you>/<repo>.git
```

初回は、隣に `md_note-repo` という作業用フォルダを clone します。そこへ公開用のコピーを写してから push します。写す前に、次のものがないかを確かめ、1 つでもあれば止まります。

- 自分のユーザー名が入ったパス
- Notion の ID が入ったノート
- 秘密鍵
- `ResearchVault`・`90_NotionImport` のフォルダ
- 5 MB を超えるファイル

push する前に変更の一覧を見せて、確認を取ります。

---

## 12. フォルダ構成

**保管庫（`vault-template/` → `~/ResearchVault`）**
```
00_Inbox/            思いつき・未整理
10_Research/
  Notes/ Experiments/ Papers/   研究ノート・実験ログ・文献メモ
  Records/                      研究記録（手で貼ったもの）
  AI-Logs/全記録, まとめ/        AI との会話
20_Tasks/            タスク（status: todo / doing / done）
30_Daily/            日記
40_Projects/         研究テーマ（<テーマ>.md と <テーマ>/週報, 研究マップ.md）
90_NotionImport/     Notion から移したもの
_bases/              データベース（タスク・研究ノート・実験ログ・文献・日記・AIログ・研究記録・週報 …）
_templates/          テンプレート
_tools/              点検・一括変換のスクリプト
_attachments/        画像・PDF
このアプリについて/  説明書（scripts/install-help-docs.mjs で設置）
Home.md 運用ルール.md セットアップ手順.md
```

**このリポジトリ**
```
main.js preload.js index.html style.css src/ lib/   MDNote アプリ（Electron）
obsidian-plugin/researchvault-tools/                Obsidian プラグイン
tools/mdlog.py research_digest.py                   会話・実験ログの記録、現在地・週報・研究マップ
tools/setup-ai.mjs                                  mdlog・MCP・フックの設定
mcp/server.mjs                                      AI エージェント用の MCP サーバー
scripts/                                            導入・更新のスクリプト
docs/このアプリについて/                            保管庫に入れる説明書
vault-template/                                     保管庫のひな形
test/                                               テスト
```

---

## 13. セキュリティ

- 外部のサーバーを使いません。同期は LAN 内の Syncthing のみ（グローバル探索・中継・NAT 越えはオフ）
- MDNote：外部への通信を遮断（CSP・sandbox）、保管庫の外や隠しフォルダへの読み書きを禁止、貼り付けた HTML は無害化、リンクを開く前に確認
- mdlog：記録にトークン・パスワードらしき文字列があれば伏せ字。サーバーからは読むだけ（`/ailog-summary` の追加を除く）。頼んだファイル以外は受け取っても書き込まない
- 外部に送るのは、自分で実行した「現在地・週報・研究マップ」（Claude Code 経由で Anthropic へ）と、MCP で読み取りを許可した場合のエージェントだけ
- 詳しくは [SECURITY.md](SECURITY.md) と保管庫の「このアプリについて / 03_セキュリティ対策」

---

## 14. 困ったとき

| 症状 | 対処 |
| --- | --- |
| `/` メニューや右側の目次、⌘P のコマンドが出ない | `bash scripts/install-obsidian-plugin.sh ~/ResearchVault` → Obsidian を ⌘Q で終了して開き直す。制限モードがオフか、ResearchVault Tools がオンかを確認 |
| `/` メニューが 2 つ出る | 設定 → コアプラグイン →「スラッシュコマンド」をオフ |
| `mdlog: command not found` | 新しいターミナルを開く。だめなら `node tools/setup-ai.mjs` をもう一度、または `python3 tools/mdlog.py …` で直接 |
| サーバーの会話が取れない（Permission denied） | 接続先のユーザー名がサーバーのもの（`user@gpu-server`）か、VPN につながっているかを確認 |
| 「Claude Code（claude コマンド）が見つかりません」 | 8-1 の手順でインストールしてログイン |
| 「この期間の記録がありません」 | テーマの `repos`・`folders`、記録の `project`・`date` を確認。`--since` で期間を広げる |
| スマホの変更が Mac に来ない | 両方が同じ Wi-Fi か、Mac がスリープしていないか、両方の Syncthing が動いているか |
| `〜.sync-conflict-〜.md` ができた | 同じノートを両方で同時に編集した印。見比べて統合し、conflict ファイルを消す |
| ノートを誤って消した | Mac の `ResearchVault/.stversions`（Finder で ⌘⇧. で表示）か、Obsidian の「ファイル復元」 |

---

## 15. 開発・テスト

```bash
npm install
npm test        # アプリ・MCP・mdlog・会話記録・研究テーマと週報・Obsidian プラグイン（模擬環境）のテスト
npm start       # MDNote を開発モードで起動
```
テストは Linux・macOS で動きます（ssh と Claude Code は偽物に置き換えて試験します）。

## ライセンス
未設定です（公開する場合は LICENSE を追加してください）。
