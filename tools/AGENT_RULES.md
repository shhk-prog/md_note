# 研究ノートへの記録ルール（AI エージェント用）

> このファイルの「ルール」の部分を、使っているツールの指示ファイルに貼ってください。
> - Antigravity：設定 → Customizations → Rules（またはプロジェクトの `AGENTS.md`）
> - VS Code（GitHub Copilot）：プロジェクトの `.github/copilot-instructions.md`
> - Claude Code：プロジェクトの `CLAUDE.md`

## ルール

このプロジェクトでは、研究ノート（MDNote の保管庫）に作業を記録します。`mdnote` MCP サーバーのツールを使ってください。

1. **実験を実行したら記録する**
   学習・評価・解析・シミュレーションを実行したら、終わった後に `log_experiment` を呼ぶ。
   - `title`：何をしたか短く（例: "lr=1e-3 で ResNet18 を学習"）
   - `project`：このプロジェクトの名前（例: "卒論"）
   - `params`：変えた条件・ハイパーパラメータ
   - `metrics`：得られた数値（精度・損失など）
   - `command`、`git_commit`：実行したコマンドとコミット
   - `result`：結果の要約、`notes`：気づいたこと、`next`：次に試すこと
   長い実験を始めるときは `status: "running"` で作り、終わったら `update_experiment` で `done` / `failed` にする。
   ターミナルで直接実行する場合は、コマンドの前に `mdlog run --project <名前> --` を付けると自動で記録される。

2. **作業の区切りで会話を記録する**
   ユーザーが「保存して」「記録して」と言ったとき、または大きな作業がひと区切りしたときに `save_ai_log` を呼ぶ。
   - `summary`：何を相談し、何が分かったか（3〜10 行）
   - `decisions`：決めたこと、`todos`：次にやること
   - `conversation`：重要なやりとり（結論・採用したコード・エラーと解決策）を Markdown で。全文の書き写しは不要
   - `tool`：自分のツール名（antigravity / vscode-copilot / claude-code など）

3. **やることが出てきたら** `add_task` でタスクにする（期限が分かれば `due`）。

4. **記録しないもの**：API キー・パスワード・個人情報・未公開の他人のデータ。ツール側でも代表的な形式は伏せ字にするが、そもそも書かないこと。
