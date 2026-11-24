#!/bin/bash
# bash test/ailog_test.sh … 「全記録」と「まとめ」・サーバーからの取得（ssh は偽物）・ChatGPT の zip 取り込み
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
MDLOG="$HERE/../tools/mdlog.py"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
cp -R "$HERE/fixture-vault" "$T/Vault"
export MDNOTE_VAULT="$T/Vault"
export HOME="$T/home"      # 状態ファイル・設定はテスト用の場所に
mkdir -p "$HOME"
FULL="$T/Vault/10_Research/AI-Logs/全記録"
SUM="$T/Vault/10_Research/AI-Logs/まとめ"

# --- サーバー側の Claude Code の記録を用意（偽の ssh で「リモート」の HOME として扱う） ---
R="$T/remote-home"
P="$R/.claude/projects/-home-user-src-myproj"
mkdir -p "$P" "$R/.claude/projects/-home-user-other"
python3 - "$P/s1.jsonl" <<'PY'
import json, sys
recs = [
 {"type":"user","sessionId":"s1","cwd":"/home/user/src/myproj","gitBranch":"main","timestamp":"2026-11-19T05:00:00.000Z",
  "message":{"role":"user","content":"コード計画を以下の方針で最終修正してください。\n\n```markdown\n**U8：条件付き承認**\n- E1の主効果量はGateと同じ\n```\n<system-reminder>フックが足した文</system-reminder>"}},
 {"type":"assistant","sessionId":"s1","timestamp":"2026-11-19T05:03:00.000Z","message":{"role":"assistant","model":"claude-sonnet-5-5","content":[
   {"type":"text","text":"修正します。"},
   {"type":"tool_use","name":"Edit","input":{"file_path":"/home/user/src/myproj/docs/plan.md","old_string":"a","new_string":"b"}},
   {"type":"tool_use","name":"Bash","input":{"command":"pytest -m 'not slow' HF_TOKEN=hf_abcdefghijklmnopqrstuvwxyz0123456789"}}]}},
 {"type":"user","sessionId":"s1","timestamp":"2026-11-19T05:04:00.000Z","message":{"role":"user","content":[{"type":"tool_result","content":"924 passed"}]}},
 {"type":"assistant","sessionId":"s1","isSidechain":True,"timestamp":"2026-11-19T05:04:30.000Z","message":{"role":"assistant","content":[{"type":"text","text":"サブエージェントの独り言"}]}},
 {"type":"assistant","sessionId":"s1","timestamp":"2026-11-19T05:05:00.000Z","message":{"role":"assistant","content":[{"type":"text","text":"最終修正を反映しました。実装には進まず、承認待ちで止まっています。\n\n## 計画の差分\n\n- U8: ..."}]}},
 {"type":"user","sessionId":"s1","timestamp":"2026-11-19T05:10:00.000Z","message":{"role":"user","content":"<command-message>ailog-summary</command-message>\n<command-name>/ailog-summary</command-name>"}},
 {"type":"user","sessionId":"s1","timestamp":"2026-11-19T05:10:01.000Z","message":{"role":"user","content":"1. Approve Plan（条件付き承認）"}},
]
with open(sys.argv[1], "w") as f:
    for r in recs: f.write(json.dumps(r, ensure_ascii=False) + "\n")
PY
echo '{"type":"user","sessionId":"o1","cwd":"/home/user/other","timestamp":"2026-11-19T05:00:00Z","message":{"role":"user","content":"別プロジェクト"}}' > "$R/.claude/projects/-home-user-other/o1.jsonl"

mkdir -p "$T/bin"
cat > "$T/bin/ssh" <<SH
#!/bin/bash
# 偽の ssh: オプションを読み飛ばし、最後の引数のコマンドを「リモートの HOME」で実行する
while [ "\$1" = "-o" ]; do shift 2; done
host="\$1"; shift
[ "\$host" = "down-host" ] && { echo "ssh: connect to host down-host: Operation timed out" >&2; exit 255; }
HOME="$R" bash -c "\$*"
SH
chmod +x "$T/bin/ssh"
export PATH="$T/bin:$PATH"

# 1) pull: myproj だけ取り込み、2 ノートができる
python3 "$MDLOG" pull --host gpu-server --project myproj --days 99999
[ "$(ls "$FULL" | wc -l | tr -d ' ')" = 1 ] && [ "$(ls "$SUM" | wc -l | tr -d ' ')" = 1 ] || { ls -R "$T/Vault/10_Research/AI-Logs"; echo "expected 1+1 notes"; exit 1; }
full=$(ls "$FULL"/*.md); sum=$(ls "$SUM"/*.md)
case "$full" in *全記録.md) ;; *) echo "bad full name $full"; exit 1;; esac
grep -q '^type: ai-log-full$' "$full"
grep -q '^type: ai-summary$' "$sum"
grep -q '^host: gpu-server$' "$sum"
grep -q '^repo: myproj$' "$sum"
grep -q '^turns: 2$' "$sum"
grep -q 'コマンド `/ailog-summary`' "$full"
! grep -q 'ツール 0 件' "$full"
grep -q '^- `docs/plan.md`$' "$sum"
grep -q '^session_id: s1$' "$sum"
grep -q 'E1の主効果量はGateと同じ' "$full"            # 自分の長い指示は全文が残る
grep -q '> \[!question\] 👤 自分 · 11/19 14:00' "$full"   # UTC→日本時間
grep -q 'Edit → /home/user/src/myproj/docs/plan.md' "$full"
! grep -q 'サブエージェントの独り言' "$full"
! grep -q 'フックが足した文' "$full"
! grep -q 'hf_abcdefghij' "$full"
! grep -q 'ailog-summary</command-name>' "$full"
grep -q '^## 往復 2$' "$full"
grep -q '指示:\*\* コード計画を以下の方針で最終修正してください。' "$sum"
grep -q '結果:\*\* 最終修正を反映しました。実装には進まず、承認待ちで止まっています。' "$sum"
grep -q '#往復 1|全文\]\]' "$sum"
grep -q '変更:\*\* `plan.md`' "$sum"
grep -q 'サブエージェントの記録 | 1' "$sum"
grep -q 'まだありません' "$sum"
! ls "$FULL"/*other* 2>/dev/null

# 2) 自分で書いたメモは残り、続きのやりとりと AI の要約が同じノートに入る
python3 - "$sum" <<'PY'
import sys, pathlib
p = pathlib.Path(sys.argv[1]); t = p.read_text("utf-8")
t = t.replace("（ここは自由に書けます。自動更新でも消えません）", "自分のメモ：G6 待ち")
t = t.replace("project: \n", "project: \"[[myproj]]\"\n") if "project: \n" in t else t.replace("project:\n", "project: \"[[myproj]]\"\n")
p.write_text(t, "utf-8")
PY
sleep 1
cat >> "$P/s1.jsonl" <<'J'
{"type":"assistant","sessionId":"s1","timestamp":"2026-11-19T05:12:00.000Z","message":{"role":"assistant","content":[{"type":"text","text":"<!-- ailog:summary -->\n**目的:** E1〜E3 のコード計画の確定\n\n**決まったこと・承認したこと**\n- U8 を条件付き承認"}]}}
J
python3 "$MDLOG" pull --quiet --host gpu-server --project myproj
[ "$(ls "$SUM" | wc -l | tr -d ' ')" = 1 ] || { echo "duplicated summary"; exit 1; }
grep -q '自分のメモ：G6 待ち' "$sum"
grep -q 'project: "\[\[myproj\]\]"' "$sum"
grep -q 'E1〜E3 のコード計画の確定' "$sum"
! grep -q '結果:\*\* 決まったこと' "$sum"
! grep -q 'まだありません' "$sum"
# 3) 変わっていなければ何もしない
out=$(python3 "$MDLOG" pull --host gpu-server --project myproj)
echo "$out" | grep -q '0 件の会話を更新しました'
# 4) つながらないサーバーは失敗を記録して次回に回す（ノートは壊れない）
set +e; python3 "$MDLOG" pull --host down-host 2> "$T/err.txt"; code=$?; set -e
[ "$code" = 1 ] && grep -q '取得できませんでした' "$T/err.txt"
# 4b) パスワード方式（押したときだけ）：取得ボタンができ、--ask-password で取りに行ける
python3 "$MDLOG" schedule --manual --host user@gpu-server --project myproj | grep -q '取得ボタンを作りました'
btn="$(dirname "$MDNOTE_VAULT")/AIログを取得.command"
[ -x "$btn" ] && grep -q 'pull --ask-password' "$btn"
grep -q '"manual": true' "$HOME/.config/mdnote/ailog.json"
python3 "$MDLOG" pull --ask-password --days 99999 | grep -q 'user@gpu-server: 1 件の会話を更新しました'
[ -f "$R/.claude/commands/ailog-summary.md" ]
# 5) 偽のサーバーが頼んでいないファイルを tar に混ぜても書かない
[ ! -e "$HOME/.mdlog/remote/gpu-server/-home-user-other" ]

# 5b) VS Code が付け足す文・通知・中断は自分の発言にしない。控えから作り直すと題名も直る
cat > "$P/s2.jsonl" <<'J'
{"type":"user","sessionId":"s2","cwd":"/home/user/src/myproj","timestamp":"2026-11-19T06:00:00Z","message":{"role":"user","content":"<ide_opened_file>The user opened the file /x/g7_spec.md in the IDE. This may or may not be related.</ide_opened_file>"}}
{"type":"user","sessionId":"s2","timestamp":"2026-11-19T06:00:01Z","message":{"role":"user","content":[{"type":"text","text":"<ide_selection>The user selected lines 1-3</ide_selection>"},{"type":"text","text":"G7 の仕様を確認して"}]}}
{"type":"assistant","sessionId":"s2","timestamp":"2026-11-19T06:01:00Z","message":{"role":"assistant","content":[{"type":"text","text":"確認しました。"}]}}
{"type":"user","sessionId":"s2","timestamp":"2026-11-19T06:02:00Z","message":{"role":"user","content":"[Request interrupted by user for tool use]"}}
{"type":"user","sessionId":"s2","timestamp":"2026-11-19T06:03:00Z","message":{"role":"user","content":"<task-notification><task-id>b1</task-id><summary>pytest が終わりました（924 passed）</summary></task-notification>"}}
J
python3 "$MDLOG" pull --quiet --host gpu-server --project myproj
s2=$(grep -l '^session_id: s2$' "$SUM"/*.md)
case "$s2" in *"G7 の仕様を確認して まとめ.md") ;; *) echo "bad title: $s2"; exit 1;; esac
f2=$(grep -l '^session_id: s2$' "$FULL"/*.md)
! grep -q 'ide_opened_file\|ide_selection\|The user opened' "$f2"
grep -q '自分で AI の作業を中断' "$f2"
grep -q 'バックグラウンドの作業から通知: pytest が終わりました（924 passed）' "$f2"
grep -q '^turns: 1$' "$s2"
# 古い版で付いた変な名前 → --rebuild（サーバーにつながない）で付け直す
mv "$s2" "$SUM/2026-11-19 myproj ide_opened_file The user opened まとめ.md"
mv "$f2" "$FULL/2026-11-19 myproj ide_opened_file The user opened 全記録.md"
PATH="/usr/bin:/bin" python3 "$MDLOG" pull --rebuild --host gpu-server --project myproj | grep -q '作り直しました'
ls "$SUM" | grep -q '^2026-11-19 myproj G7 の仕様を確認して まとめ.md$'
! ls "$SUM" | grep -q 'ide_opened_file'
grep -q '\[\[2026-11-19 myproj G7 の仕様を確認して 全記録\]\]' "$SUM/2026-11-19 myproj G7 の仕様を確認して まとめ.md"

# 6) ChatGPT のエクスポート zip を、同じプロジェクトの会話だけ取り込む
python3 - "$T/export" <<'PY'
import json, sys, zipfile, os
os.makedirs(sys.argv[1], exist_ok=True)
def conv(cid, title, gizmo, msgs):
    mapping, parent = {}, None
    for i, (role, text) in enumerate(msgs):
        nid = f"{cid}-{i}"
        mapping[nid] = {"id": nid, "parent": parent, "message": {"author": {"role": role}, "create_time": 1795065400 + i * 60,
                        "content": {"content_type": "text", "parts": [text]}, "metadata": {"model_slug": "gpt-5"}}}
        parent = nid
    return {"id": cid, "title": title, "create_time": 1795065400, "update_time": 1795065600, "gizmo_id": gizmo, "mapping": mapping, "current_node": parent}
data = [conv("c1", "実験計画レビュー", "g-p-emo", [("user", "dry-run の結果です"), ("assistant", "G7 GPU dry-run は技術的に正常終了しました。")]),
        conv("c2", "新実験計画策定", "g-p-emo", [("user", "計画を立てたい"), ("assistant", "E1 → E2 → E3 の順に")]),
        conv("c3", "well-being の雑談", "g-p-life", [("user", "最近眠い"), ("assistant", "休みましょう")])]
with zipfile.ZipFile(sys.argv[1] + "/chatgpt-export.zip", "w") as z:
    z.writestr("conversations.json", json.dumps(data, ensure_ascii=False))
    z.writestr("chat.html", "<html></html>")
PY
python3 "$MDLOG" import chatgpt "$T/export/chatgpt-export.zip" --same-project-as 実験計画レビュー
ls "$SUM" | grep -q '実験計画レビュー'
ls "$SUM" | grep -q '新実験計画策定'
! ls "$SUM" | grep -q 'well-being'
g6=$(ls "$SUM"/*実験計画レビュー*)
grep -q '^tool: chatgpt$' "$g6"
grep -q 'G7 GPU dry-run は技術的に正常終了しました。' "$g6"
# 同じ zip をもう一度取り込んでも増えない
python3 "$MDLOG" import chatgpt "$T/export/chatgpt-export.zip" --same-project-as 実験計画レビュー >/dev/null
[ "$(ls "$SUM" | wc -l | tr -d ' ')" = 4 ] || { ls "$SUM"; echo "chatgpt duplicated"; exit 1; }

# 7) この PC のフック（Stop）でも同じ 2 ノート形式になる
TR="$T/local.jsonl"
echo '{"type":"user","sessionId":"loc-1","cwd":"/Users/you/lab/thesis","timestamp":"2026-11-19T06:00:00Z","message":{"role":"user","content":"ローカルの会話"}}' > "$TR"
echo "{\"session_id\":\"loc-1\",\"transcript_path\":\"$TR\",\"cwd\":\"$T\"}" | python3 "$MDLOG" hook claude-code
ls "$SUM" | grep -q 'thesis ローカルの会話'
echo 'not json' | python3 "$MDLOG" hook claude-code
echo "ailog tests ok"
