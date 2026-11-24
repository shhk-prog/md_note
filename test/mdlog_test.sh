#!/bin/bash
# bash test/mdlog_test.sh … mdlog.py の動作確認（一時フォルダで行う）
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
MDLOG="$HERE/../tools/mdlog.py"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
cp -R "$HERE/fixture-vault" "$T/Vault"
export MDNOTE_VAULT="$T/Vault"

# 1) 実験の記録（git の未コミット変更あり・指標あり・図あり・失敗コード）
mkdir -p "$T/proj" && cd "$T/proj"
git init -q && git config user.email t@t && git config user.name t
echo 'print(1)' > train.py && git add . && git commit -qm init
cat > train.py <<'PY'
import json, sys
for step in range(1, 4):
    print("MDLOG " + json.dumps({"step": step, "loss": 1.0 / step, "acc": 0.5 + step * 0.1}))
print("mdlog: final_acc=0.83 note=ok")
print("token=ghp_" + "ABCDEFGHIJKLMNOPQRSTUVWXYZ123456")
open("fig.png", "wb").write(b"\x89PNG\r\n")
sys.exit(3)
PY
set +e
python3 "$MDLOG" run --title "テスト実験" --project 卒論 --param lr=0.001 --artifact "*.png" -- python3 train.py > "$T/out.txt" 2> "$T/err.txt"
code=$?
set -e
[ "$code" = 3 ] || { echo "exit code passthrough failed: $code"; exit 1; }
note=$(ls "$T/Vault/10_Research/Experiments/"*テスト実験*.md)
grep -q '^status: failed$' "$note"
grep -q '^exit_code: 3$' "$note"
grep -q '^project: "\[\[卒論\]\]"$' "$note"
grep -q '| loss | 0.3333' "$note"
grep -q '| final_acc | 0.83' "$note"
grep -q 'changes.diff' "$note"
grep -q 'fig.png' "$note"
grep -q 'metrics.csv' "$note"
! grep -q 'ghp_ABCDEF' "$note"
ls "$T/Vault/_attachments/experiments/"*/changes.diff >/dev/null
grep -q "MDLOG" "$T/out.txt"   # 出力はそのまま画面にも流れる
# 自分で書いた考察は、再書き込みでも残る（Python API）
cd "$T"
python3 - <<PY
import sys; sys.path.insert(0, "$HERE/../tools")
import mdlog, re, pathlib
with mdlog.Experiment("APIの実験", project="卒論", params={"bs": 32}) as ex:
    p = pathlib.Path("$T/Vault") / ex.rel
    t = p.read_text("utf-8").replace("## 考察\n", "## 考察\n自分で書いた考察\n")
    p.write_text(t, "utf-8")
    ex.log(step=1, val_acc=0.9)
t = p.read_text("utf-8")
assert "自分で書いた考察" in t, t
assert "status: done" in t
assert "| val_acc | 0.9" in t
print("python api ok")
PY

# 2) Claude Code のフック（Stop を 2 回呼んでも 1 ノート・追記された内容が反映）
TR="$T/session.jsonl"
cat > "$TR" <<'J'
{"type":"user","sessionId":"abc-123","cwd":"/Users/you/lab/thesis","timestamp":"2026-11-19T10:00:00Z","message":{"role":"user","content":"学習率を変えて比較したい"}}
{"type":"assistant","sessionId":"abc-123","timestamp":"2026-11-19T10:00:05Z","message":{"role":"assistant","model":"claude-x","content":[{"type":"text","text":"スクリプトを直します"},{"type":"tool_use","name":"Bash","input":{"command":"python train.py --lr 1e-3"}}]}}
{"type":"user","sessionId":"abc-123","timestamp":"2026-11-19T10:00:09Z","message":{"role":"user","content":[{"type":"tool_result","content":"val_acc=0.91 OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwx"}]}}
J
echo "{\"session_id\":\"abc-123\",\"transcript_path\":\"$TR\",\"cwd\":\"/Users/you/lab/thesis\",\"hook_event_name\":\"Stop\"}" | python3 "$MDLOG" hook claude-code
echo '{"type":"assistant","sessionId":"abc-123","timestamp":"2026-11-19T10:01:00Z","message":{"role":"assistant","content":[{"type":"text","text":"結果は 0.91 でした"}]}}' >> "$TR"
echo "{\"session_id\":\"abc-123\",\"transcript_path\":\"$TR\",\"cwd\":\"/Users/you/lab/thesis\",\"hook_event_name\":\"Stop\"}" | python3 "$MDLOG" hook claude-code
n=$(ls "$T/Vault/10_Research/AI-Logs/全記録/" | wc -l | tr -d ' ')
[ "$n" = 1 ] || { echo "expected 1 ai log, got $n"; exit 1; }
ai=$(ls "$T/Vault/10_Research/AI-Logs/全記録/"*.md)
grep -q '^tool: claude-code$' "$ai"
grep -q '結果は 0.91 でした' "$ai"
grep -q 'Bash → python train.py' "$ai"
! grep -q 'sk-proj-abcdef' "$ai"
grep -q 'repo/thesis' "$ai"
# 壊れた入力でもフックは失敗しない
echo 'not json' | python3 "$MDLOG" hook claude-code
# .mdlog-ignore があるプロジェクトは記録しない
mkdir -p "$T/secret" && touch "$T/secret/.mdlog-ignore"
echo "{\"session_id\":\"zzz\",\"transcript_path\":\"$TR\",\"cwd\":\"$T/secret\"}" | python3 "$MDLOG" hook claude-code
[ "$(ls "$T/Vault/10_Research/AI-Logs/全記録/" | wc -l | tr -d ' ')" = 1 ]

# 3) ChatGPT / Claude.ai のエクスポート
cat > "$T/chatgpt.json" <<'J'
[{"id":"c1","title":"論文の構成","create_time":1795000000,"current_node":"n3","mapping":{
 "n1":{"message":{"author":{"role":"system"},"content":{"parts":[""]}},"parent":null},
 "n2":{"message":{"author":{"role":"user"},"content":{"parts":["序論の構成を相談したい"]},"create_time":1795000000},"parent":"n1"},
 "n3":{"message":{"author":{"role":"assistant"},"content":{"parts":["背景→課題→提案の順がよい"]},"metadata":{"model_slug":"gpt-x"}},"parent":"n2"}}},
 {"id":"c2","title":"夕飯のレシピ","create_time":1795000000,"current_node":"m1","mapping":{"m1":{"message":{"author":{"role":"user"},"content":{"parts":["カレー"]}},"parent":null}}}]
J
python3 "$MDLOG" import chatgpt "$T/chatgpt.json" >/dev/null 2>&1 && { echo "should require filter"; exit 1; } || true
python3 "$MDLOG" import chatgpt "$T/chatgpt.json" --match 論文 | tail -1 | grep -q '1 件'
grep -l '背景→課題→提案' "$T/Vault/10_Research/AI-Logs/全記録/"*.md >/dev/null
! grep -l 'カレー' "$T/Vault/10_Research/AI-Logs/全記録/"*.md >/dev/null 2>&1
python3 "$MDLOG" import chatgpt "$T/chatgpt.json" --match 論文 >/dev/null   # 2 回目は同じノートを更新
[ "$(grep -l 'source_id: c1' "$T/Vault/10_Research/AI-Logs/全記録/"*.md | wc -l | tr -d ' ')" = 1 ]
cat > "$T/claude.json" <<'J'
[{"uuid":"u1","name":"実験計画","created_at":"2026-11-18T09:00:00Z","chat_messages":[{"sender":"human","text":"実験計画を立てたい","created_at":"2026-11-18T09:00:00Z"},{"sender":"assistant","content":[{"type":"text","text":"まず仮説を決めましょう"}]}]}]
J
python3 "$MDLOG" import claude "$T/claude.json" --since 2026-11-01 | tail -1 | grep -q '1 件'
grep -l 'まず仮説を決めましょう' "$T/Vault/10_Research/AI-Logs/全記録/"*.md >/dev/null
python3 "$MDLOG" where | grep -q "$T/Vault"

# 4) 作られたノートが MDNote / Obsidian の形式として読めるか（Node で frontmatter を解析）
node --input-type=module -e "
import fs from 'node:fs';
import { splitFrontmatter } from '$HERE/../lib/yaml.mjs';
for (const dir of ['10_Research/Experiments', '10_Research/AI-Logs/全記録', '10_Research/AI-Logs/まとめ']) {
  for (const f of fs.readdirSync('$T/Vault/' + dir).filter((n) => n.endsWith('.md'))) {
    const fm = splitFrontmatter(fs.readFileSync('$T/Vault/' + dir + '/' + f, 'utf8'));
    if (!fm.has || fm.error || !['experiment', 'ai-log-full', 'ai-summary'].includes(fm.data.type)) throw new Error('bad frontmatter: ' + f);
  }
}
"
echo "OK: mdlog"
