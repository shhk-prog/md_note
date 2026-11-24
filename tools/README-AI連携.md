# AI・実験ログ連携（VS Code・Antigravity・Claude Code）

GPT や Claude との対話、実験のログを手で Notion に貼る代わりに、**自動で保管庫に記録**するしくみです。サーバーは立てません（すべて Mac の中で動きます）。

| 方法 | 何が記録されるか | 手間 |
| --- | --- | --- |
| **① エージェントに記録させる（MCP）** | Antigravity・VS Code（Copilot）・Claude Code のエージェントが、実験・会話の要点・タスクをノートにする | 「記録して」と言うか、ルールで自動 |
| **② 実験を自動記録（mdlog run）** | コマンドの前に付けるだけで、条件・git・指標・出力・図を実験ログに | `mdlog run --` を付ける |
| **③ Claude Code の会話を自動記録** | サーバー（ssh 先）や Mac で動いた Claude Code の会話を「全記録」と「まとめ」に | 設定したら何もしなくてよい |
| **④ ChatGPT・Claude.ai の会話を取り込む** | 各サービスの「データのエクスポート」の zip から、同じプロジェクトの会話だけをノートに | ときどき |

記録先：実験 → `10_Research/Experiments`、会話 → `10_Research/AI-Logs/全記録` と `10_Research/AI-Logs/まとめ`。データベース `_bases/AIログ（まとめ）.base` と `_bases/実験ログ（自動記録）.base` で一覧できます。

---

## 0. 設定（最初に 1 回）
ターミナルで次を実行し、質問に y / N で答えます。

```bash
node /Users/you/lab/application/MDnote/md_reader/tools/setup-ai.mjs
```

| 質問 | おすすめ |
| --- | --- |
| 記録先の保管庫を保存 | y |
| `mdlog` コマンドを作成 | y |
| 読み取りも許可しますか | **N**（下の「セキュリティ」参照） |
| Antigravity / VS Code / Claude Code に設定 | 使っているものだけ y |

設定ファイルを書き換える前に `〜.bak-日時` のバックアップを作ります。読めない設定ファイルには触らず、手で追加する内容を表示します。

設定後：
- **Antigravity**：設定 → Customizations → Installed MCP Servers で **Refresh**
- **VS Code**：コマンドパレット（⇧⌘P）→ **MCP: List Servers** → mdnote → 開始
- 試しにエージェントへ「mdnote の log_experiment でテストの記録を 1 件作って」と頼み、`10_Research/Experiments` にノートができれば成功

### エージェントに自動で記録させるルール
`md_reader/tools/AGENT_RULES.md` の「ルール」の部分を、各ツールの指示に貼ります。

| ツール | 貼る場所 |
| --- | --- |
| Antigravity | 設定 → Customizations → Rules、またはプロジェクトの `AGENTS.md` |
| VS Code（Copilot） | プロジェクトの `.github/copilot-instructions.md` |
| Claude Code | プロジェクトの `CLAUDE.md` |

これで「実験を実行したら log_experiment」「区切りで save_ai_log」をエージェントが自分で行います。

---

## ① エージェントが使えるツール（MCP サーバー mdnote）

| ツール | 内容 |
| --- | --- |
| `log_experiment` | 実験ログを作る（目的・条件・指標・コマンド・結果・考察・次の実験） |
| `update_experiment` | 実験ログの状態（running→done）・指標・追記を更新 |
| `save_ai_log` | 会話の要約・決めたこと・次にやること・重要なやりとりを保存 |
| `add_task` | タスクを追加（タスクボードに出る） |
| `add_note` | Inbox にメモを作る |
| `append_to_daily` | 今日の日記に追記 |
| `search_notes` / `read_note` / `list_recent_experiments` | **読み取りを許可したときだけ** |

頼み方の例：
- 「今の実験結果を log_experiment で記録して。project は卒論」
- 「この会話の要点を save_ai_log で保存して」
- 「さっきの TODO を add_task でタスクにして。期限は来週の金曜」

---

## ② 実験の自動記録（mdlog run）
いつものコマンドの前に `mdlog run --` を付けるだけです。

```bash
mdlog run --project 卒論 --title "lr=1e-3" --param lr=1e-3 --artifact "outputs/*.png" -- python train.py --lr 1e-3
```

- 実行前に「実行中（running）」の実験ログを作り、終わると結果を書き込みます。失敗したら failed
- 記録される内容：コマンド、場所、git のコミット・ブランチ、未コミットの変更（差分を `changes.diff` として添付）、Python と OS、所要時間、終了コード、出力の末尾 200 行、指標、図
- 実験ログの「考察」「次の実験」に自分で書いた内容は、上書きされません

**指標の記録**：スクリプトの中で次のように出力すると、結果の表と `metrics.csv` に入ります。

```python
import json
print("MDLOG " + json.dumps({"epoch": epoch, "loss": loss, "val_acc": acc}))
# または
print(f"mdlog: val_acc={acc} loss={loss}")
```

**Python から直接**：

```python
import sys; sys.path.insert(0, "/Users/you/lab/application/MDnote/md_reader/tools")
import mdlog
with mdlog.Experiment("lr=1e-3", project="卒論", params={"lr": 1e-3}) as ex:
    for epoch in range(10):
        ...
        ex.log(epoch=epoch, loss=loss, val_acc=acc)
    ex.artifact("outputs/*.png")
    ex.note("学習は安定していた")
```

---

## ③ Claude Code の会話の自動記録

### 全記録とまとめ
1 つの会話（セッション）から、ノートを 2 つ作ります。会話が続くと、同じノートが上書き更新されます（何度貼り付けても増えません）。

| | 全記録（`AI-Logs/全記録`） | まとめ（`AI-Logs/まとめ`） |
| --- | --- | --- |
| 中身 | 自分の発言と AI の返答を**省略せず**すべて。ツールの実行は折りたたみ | 概要表・AI による要約・「自分の指示・判断 → 結果」の一覧・変更したファイル |
| 使いみち | あとで正確な文言・数値・ハッシュを確かめる | 何を決めて何をしたかを、すぐ思い出す |
| 自分で書く場所 | ― | 「メモ」欄（自動更新でも消えません）、`project` プロパティ |

- まとめの各項目の「全文」をクリックすると、全記録のその往復に飛びます
- 発言は吹き出し（コールアウト）に入れているので、AI の返答の中の見出しで右側の目次があふれません
- サブエージェントのやりとりは全記録に入れず、件数だけ書きます

### AI に要約を書かせる（/ailog-summary）
Claude Code の入力欄で `/ailog-summary` と打つと、AI がその会話の要約（目的・決まったこと・実施したこと・結果・未解決）を返し、次の取り込みで「まとめ」の「AI による要約」に入ります。区切りのよいところで 1 回実行すれば十分です（使用量を少し使います）。

ChatGPT でも同じことができます。会話の最後に「この会話を研究ノート用に要約して。1 行目に `<!-- ailog:summary -->` と書いて」と頼むと、取り込み時にまとめへ入ります。

### サーバー（ssh 先）の Claude Code を取りに行く
VS Code の Remote-SSH でサーバー上の Claude Code を使っている場合、会話の記録はサーバーにあります。Mac から ssh で**取りに行く**だけなので、サーバー側に常駐するものは要りません。接続先は、VS Code に表示されている「ユーザー名@サーバー名」（例: `user@gpu-server`）です。

**A. 押したときだけ取りに行く（VPN・パスワードで入る場合。おすすめ）**
1. 最初に 1 回だけ、ターミナルで：
   ```bash
   mdlog schedule --manual --host user@gpu-server --project myproj
   ```
   保管庫の隣に「**AIログを取得.command**」ができます。
2. 取り込みたいときは、**VPN につないでから** Obsidian で ⌘P →「**サーバーから AI ログを取得（VPN 接続中）**」（または AIログを取得.command をダブルクリック）。ターミナルが開くので、サーバーのパスワードを 1 回入力します。前回からの差分だけを取り込みます
3. 1 日の終わりや、ミーティングの前に押す習慣にすると取りこぼしません（サーバー側の記録は約 30 日で消えるので、それより前に）

**B. 15 分ごとに自動で取りに行く（パスワードなしで ssh できる場合）**
1. 鍵を作ってサーバーに登録します（最初の 1 回だけパスワードを聞かれます）。
   ```bash
   ls ~/.ssh/id_ed25519.pub || ssh-keygen -t ed25519
   ssh-copy-id user@gpu-server
   ssh -o BatchMode=yes user@gpu-server true && echo OK
   ```
2. `mdlog schedule --host user@gpu-server --project myproj`。VPN につながっていない間は何もせず、つながっている間に取り込みます
3. 止めるとき：`mdlog schedule --remove`

- 研究室の外などで接続できないときは何もせず、次の回にまとめて取り込みます。記録は `~/.mdlog/pull.log`
- 取ってきた元の記録は `~/.mdlog/remote/` に置きます（保管庫の外なのでスマホには同期されません）。サーバー側の記録は Claude Code が約 30 日で消すので、こちらが控えになります
- 複数のリポジトリは `--project myproj --project thesis`。この Mac の Claude Code も含めるなら `--local`
- 全記録に入れるツールの情報は `--tools none`（入れない）／`brief`（1 行ずつ・既定）／`full`（結果も）

### この Mac で動く Claude Code
設定（0）でフックを入れると、応答のたびに同じ形式で記録されます。過去の分は `mdlog import claude-code --since 2026-11-01`。

---

## ④ ChatGPT・Claude.ai の会話を取り込む
ChatGPT のアプリの会話は外から読めないので、公式の「データのエクスポート」を使います（月に数回で十分です）。

1. ChatGPT：設定 → データコントロール → データをエクスポート。メールのリンクから zip をダウンロード
2. zip を展開せずにそのまま指定します。**全部は取り込まない**よう、絞り込みを付けます

```bash
# 「実験計画レビュー」と同じ ChatGPT プロジェクト（emo）の会話だけ
mdlog import chatgpt ~/Downloads/xxxx.zip --same-project-as "実験計画レビュー"
# 日付や語で絞る
mdlog import chatgpt ~/Downloads/xxxx.zip --since 2026-11-01 --match 査読
# Claude.ai
mdlog import claude ~/Downloads/claude-export.zip --match 実験
```

同じ会話をもう一度取り込んでも、ノートは増えずに更新されます。取り込みが終わったら、エクスポートの zip は削除してください（個人的な会話も含まれるため）。

ChatGPT と Claude Code の間で指示を貼り渡ししている場合、ChatGPT で作った指示は Claude Code 側の全記録にも残ります。ChatGPT の取り込みは、ChatGPT での検討の過程も残したいときだけで構いません。

---

## セキュリティ
- **ネットワークのポートを開きません**。MCP サーバーはエディタが子プロセスとして起動し、標準入出力だけでやりとりします
- **既定は書き込みだけ**。読み取り（検索・閲覧）を許可すると、エージェントがノートを読み、その内容が AI の会社に送られます。未発表の研究内容を扱うなら、許可しないままにしてください
- **削除・上書きはしません**。新しいノートを作るか、追記するだけです。保管庫の外・隠しフォルダには書けません
- **API キー・トークン・パスワード・秘密鍵の形をした文字列は伏せ字**にしてから保存します（OpenAI・Anthropic・Google・GitHub・AWS・Hugging Face・Notion など）。ただし完全ではないので、そもそも会話に貼らないでください
- **記録したくないプロジェクト**には、そのフォルダに `.mdlog-ignore` という空ファイルを置くと、mdlog と Claude Code の自動記録が止まります。一時的に止めるときは環境変数 `MDLOG_DISABLE=1`
- 記録されたノートは Syncthing でスマホにも同期されます。全記録をスマホに入れたくないときは、スマホの Syncthing でこのフォルダの「無視パターン」に `10_Research/AI-Logs/全記録` を追加します
- サーバーからの取得は Mac から ssh で読むだけです。サーバー側で書き換えるのは `~/.claude/commands/ailog-summary.md` の追加だけで、頼んだ記録ファイル以外は受け取っても書き込みません

## うまくいかないとき
| 症状 | 対処 |
| --- | --- |
| エージェントに mdnote のツールが出ない | 0 の「設定後」の再読み込みをする。`node …/mcp/server.mjs --check` で保管庫が表示されるか確認 |
| `mdlog: command not found` | 新しいターミナルを開く。だめなら `python3 …/md_reader/tools/mdlog.py` で直接実行 |
| サーバーの会話が入らない | `mdlog pull` を手で実行してエラーを見る。`ssh -o BatchMode=yes gpu-server true` が通るか、`~/.mdlog/pull.log` を確認 |
| まとめの「AI による要約」が空 | Claude Code で `/ailog-summary` を実行したあと、次の取り込み（最大 15 分）を待つか `mdlog pull` |
| 記録先が違う保管庫になる | `mdlog where` で確認。`node …/tools/setup-ai.mjs --vault 正しいパス` で設定し直す |
