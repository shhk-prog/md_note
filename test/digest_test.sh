#!/bin/bash
# bash test/digest_test.sh … 研究テーマへの振り分け・現在地・週報（AI は偽物の claude）
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
MDLOG="$HERE/../tools/mdlog.py"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
cp -R "$HERE/fixture-vault" "$T/Vault"
V="$T/Vault"
export MDNOTE_VAULT="$V" HOME="$T/home"
mkdir -p "$HOME" "$T/bin" "$V/40_Projects" "$V/10_Research/Records" "$V/90_NotionImport/研究A" "$V/30_Daily"

# 偽の claude：受け取った指示文を保存し、型どおりの返答をする
cat > "$T/bin/claude" <<'SH'
#!/bin/bash
n=$(ls "$CALLS" 2>/dev/null | wc -l | tr -d ' ')
cat > "$CALLS/call-$n.txt"
if grep -q "事実だけを漏れなく抜き出して" "$CALLS/call-$n.txt"; then
  echo "### 記録「抜き出し$n」（2026-11-10）"; echo "- 抜き出した要点 $n"; exit 0
fi
if grep -q "研究の地図" "$CALLS/call-$n.txt"; then
cat <<'MD'
## この研究の問い
手法 X は条件 Y で精度を上げるか〔[[G7 dry-run]]〕
## 既存研究の範囲
- 行動レベルの評価が中心〔[[Smith 2025]]〕
## 既存研究でやられていないこと
- 内部表現への介入による因果の検証
## この研究の目的と主張
- 必要性・十分性を Gate で判定する
## いまの到達点
| 段階・実験 | 状態 | 分かったこと・成果 | 最後の動き |
| --- | --- | --- | --- |
| G7 | 🔄 進行中 | dry-run 合格 | 2026-11-19 |
## どこまでできたら完了か
- （提案）E1〜E3 の本番が終わり、Gate の判定が出る
## 残りの道のり
1. G7 本番
## 決めていないこと
- 7B の承認条件

```json
{"question": "手法 X は条件 Y で効くか", "prior": ["行動評価 [Smith]", "プロービング \"線形\""], "gaps": ["介入による因果検証"],
 "goal": "Gate で必要性・十分性を判定", "milestones": [{"name": "G6", "status": "done"}, {"name": "G7", "status": "doing"}, {"name": "E1", "status": "todo"}],
 "done_when": "E1〜E3 本番完了"}
```
MD
exit 0
fi
if grep -q "現在地" "$CALLS/call-$n.txt" && ! grep -q "週報を書く係" "$CALLS/call-$n.txt"; then
cat <<'MD'
## 目的
手法 X の効果を測る〔[[G7 dry-run]]〕
## いまの状況
G7 dry-run は合格（51/45）〔[[G7 dry-run]]〕
## 実験・作業の一覧
| 名前・ID | 何をするものか | 状態 | 最後の動き（日付） |
| --- | --- | --- | --- |
| G7 | 必要性の検証 | 判断待ち | 2026-11-19 |
## 決まったこと
- 2026-11-17：選択肢 B を採用〔[[open_methodological_issues]]〕
## 未解決・判断待ち
- G7 本番の承認
## 次にやること
- E1 の刺激集合
## 用語・ID の対応
| 用語・ID | 意味 |
| --- | --- |
| G7 | 必要性の検証 |
MD
else
cat <<'MD'
## 1. 前回からの進捗
前回は G6 の計画承認まで。今週は G7 dry-run を実施した〔[[G7 dry-run]]〕。
## 2. 実施内容
### 2.1 G7 dry-run
- `exp7_dry_001` を GPU ノード で実行（Job 100001）〔[[G7 dry-run]]〕
- 所要時間 500.14 秒 × 45/48 ≈ 468.9 秒、$\lambda=0$ の恒等性も確認
## 3. 結果と考察
### 3.1 G7 dry-run
| 項目 | 結果 |
| --- | --- |
| spec SHA-256 | abcd1234…ef5678 |
| 実行状態 | completed & error=None |
## 4. 変更・決定したこと
- **選択肢 B** を採用（estimand を変えない）
## 5. 次回までの予定
1. G7 本番の承認範囲を決める
2. E1 の新規刺激集合を用意する
## 6. 相談事項（Discussion Points）
- 実行ノードを固定しない場合、結果をプールしてよいか 50% の閾値でよいか
MD
fi
SH
chmod +x "$T/bin/claude"
export PATH="$T/bin:$PATH" CALLS="$T/calls"
mkdir -p "$CALLS"

# 研究テーマ 2 つ
cat > "$V/40_Projects/研究A.md" <<'MD'
---
type: project
status: active
repos: [myproj]
folders:
  - 90_NotionImport/研究A
report_title: emo 定例
report_author: 山田
---
## ゴール
MD
cat > "$V/40_Projects/共同研究B.md" <<'MD'
---
type: project
aliases: [会議分析]
report_title: Weekly Meeting
---
MD
# 手で貼った記録（テーマ別）
cat > "$V/10_Research/Records/G7 dry-run.md" <<'MD'
---
type: research-log
project: "[[研究A]]"
date: 2026-11-19
---
G7 GPU dry-run（exp7_dry_001）は技術的に正常終了。Job 100001 / GPU ノード。
MD
cat > "$V/10_Research/Records/S01 予備実験.md" <<'MD'
---
type: research-log
project: "[[共同研究B]]"
date: 2026-11-18
---
S01 予備実験。条件 A で 36 件（38.3%）。共同研究B専用の文。
MD
# Notion から移したフォルダの中（project 無しでも folders で研究Aに入る）
printf -- '---\ncreated: 2026-11-16\n---\n本実験の手順メモ。Notion由来の文。\n' > "$V/90_NotionImport/研究A/本実験.md"
# 日記：共同研究B へのリンクがある行だけ拾われる
printf -- '---\ntype: daily\ndate: 2026-11-18\n---\n- 朝は買い物\n- [[共同研究B]] の UI を 24 語に削減した\n' > "$V/30_Daily/2026-11-18.md"
# どこにも入らない研究記録
printf -- '---\ntype: research-log\ndate: 2026-11-17\n---\n迷子の記録\n' > "$V/10_Research/Records/迷子.md"

# AI ログ（repo=myproj）→ 自動で研究Aに入る
TR="$T/s.jsonl"
echo '{"type":"user","sessionId":"s9","cwd":"/home/user/src/myproj","timestamp":"2026-11-19T05:00:00Z","message":{"role":"user","content":"G7 の文言修正を承認します"}}' > "$TR"
echo '{"type":"assistant","sessionId":"s9","timestamp":"2026-11-19T05:01:00Z","message":{"role":"assistant","content":[{"type":"text","text":"承認内容を記録しました。"}]}}' >> "$TR"
echo "{\"session_id\":\"s9\",\"transcript_path\":\"$TR\",\"cwd\":\"$T\"}" | python3 "$MDLOG" hook claude-code
sum=$(ls "$V/10_Research/AI-Logs/まとめ/"*.md)
grep -q '^project: "\[\[研究A\]\]"$' "$sum"

python3 "$MDLOG" digest --list | grep -q '研究A（repos=\[.myproj.\], folders=\[.90_NotionImport/研究A.\]）'

# 1) 現在地（全期間）
python3 "$MDLOG" digest status --project 研究A --until 2026-11-19
p0="$CALLS/call-0.txt"
grep -q 'exp7_dry_001' "$p0"
grep -q 'Notion由来の文' "$p0"
grep -q 'G7 の文言修正を承認します' "$p0"      # AI ログのまとめが材料に入る
! grep -q '共同研究B専用の文' "$p0"                  # 別テーマは混ざらない
! grep -q 'UI を 24 語' "$p0"
! grep -q '朝は買い物' "$p0"
grep -q '研究テーマ「研究A」の記録だけ' "$p0"
grep -q 'mdlog:status:start' "$V/40_Projects/研究A.md"
grep -q '| G7 | 必要性の検証 | 判断待ち' "$V/40_Projects/研究A.md"
grep -q '^status_updated: 2026-11-19$' "$V/40_Projects/研究A.md"
grep -q '^## ゴール$' "$V/40_Projects/研究A.md"   # 自分で書いた部分は残る
# 新しい記録がなければ AI を呼ばない
python3 "$MDLOG" digest status --project 研究A --until 2026-11-19 | grep -q '現在地は変えません'
[ "$(ls "$CALLS" | wc -l | tr -d ' ')" = 1 ]
# 新しい記録だけ＋これまでの現在地で更新（範囲を 11-20 に）
printf -- '---\ntype: research-log\nproject: "[[研究A]]"\ndate: 2026-11-20\n---\nE1 の刺激集合を決めた\n' > "$V/10_Research/Records/E1 刺激.md"
python3 "$MDLOG" digest status --project 研究A --until 2026-11-20 >/dev/null
p1="$CALLS/call-1.txt"
grep -q 'E1 の刺激集合を決めた' "$p1"
grep -q 'これまでの現在地' "$p1"
grep -q '| G7 | 必要性の検証' "$p1"
[ "$(grep -c 'mdlog:status:start' "$V/40_Projects/研究A.md")" = 1 ]

# 2) 共同研究B の週報（日記の該当行が入り、研究Aは入らない）
python3 "$MDLOG" digest weekly --project 会議分析 --until 2026-11-19 > "$T/w.txt"
p2="$CALLS/call-2.txt"
grep -q '共同研究B専用の文' "$p2" && grep -q 'UI を 24 語に削減' "$p2"
! grep -q 'exp7_dry' "$p2" && ! grep -q '朝は買い物' "$p2"
grep -q '2026-11-13〜2026-11-19' "$T/w.txt"
wk="$V/40_Projects/共同研究B/週報/2026-W47 共同研究B 週報.md"
tex="$V/40_Projects/共同研究B/週報/2026-W47 共同研究B 週報.tex"
[ -f "$wk" ] && [ -f "$tex" ]
grep -q '^type: weekly-report$' "$wk"
grep -q '^since: 2026-11-13$' "$wk"
grep -q '\[\[S01 予備実験\]\]（2026-11-18）' "$wk"
grep -q '迷子' "$wk"                                  # 未分類の記録を知らせる
grep -q 'title{Weekly Meeting}' "$tex"
grep -q '\\section{前回からの進捗}' "$tex"
grep -q '\\subsection{G7 dry-run}' "$tex"
grep -q '\\texttt{exp7\\_dry\\_001}' "$tex"
grep -q '\$\\lambda=0\$' "$tex"
grep -q 'completed \\& error=None' "$tex"
grep -q '50\\% の閾値' "$tex"
grep -q '\\begin{enumerate}' "$tex"
grep -q '\\toprule' "$tex"
! grep -q '〔' "$tex"
! grep -q '\[\[' "$tex"
# 次の週報は、前回の週報の翌日から。前回の週報が文脈に入る
printf -- '---\ntype: research-log\nproject: "[[共同研究B]]"\ndate: 2026-11-24\n---\nS02 を実施\n' > "$V/10_Research/Records/S02.md"
python3 "$MDLOG" digest weekly --project 共同研究B --until 2026-11-26 > "$T/w2.txt"
grep -q '2026-11-20〜2026-11-26' "$T/w2.txt"
p3="$CALLS/call-3.txt"
grep -q '前回の週報' "$p3" && grep -q 'S02 を実施' "$p3" && ! grep -q '共同研究B専用の文' "$p3"

# 3) 記録が多いときは分けて読み、2 回目はキャッシュ
for i in $(seq 1 6); do
  printf -- "---\ntype: research-log\nproject: \"[[研究A]]\"\ndate: 2026-10-0$i\n---\n%s\n" "$(python3 -c "print('長い記録 $i ' * 400)")" > "$V/10_Research/Records/長い$i.md"
done
before=$(ls "$CALLS" | wc -l | tr -d ' ')
MDLOG_DIGEST_CALL_CHARS=8000 MDLOG_DIGEST_CHUNK_CHARS=6000 python3 "$MDLOG" digest status --project 研究A --full --until 2026-11-20 > "$T/s.txt"
grep -q '分けて読みます' "$T/s.txt"
mid=$(ls "$CALLS" | wc -l | tr -d ' ')
[ $((mid - before)) -ge 3 ] || { echo "expected chunked calls"; exit 1; }
grep -q '抜き出した要点' "$CALLS/call-$((mid - 1)).txt"
MDLOG_DIGEST_CALL_CHARS=8000 MDLOG_DIGEST_CHUNK_CHARS=6000 python3 "$MDLOG" digest status --project 研究A --full --until 2026-11-20 >/dev/null
after=$(ls "$CALLS" | wc -l | tr -d ' ')
[ $((after - mid)) = 1 ] || { echo "cache not used: $mid -> $after"; exit 1; }

# 4) 貼り付け方式（AI を呼ばない）
before=$(ls "$CALLS" | wc -l | tr -d ' ')
python3 "$MDLOG" digest weekly --project 研究A --since 2026-11-16 --until 2026-11-19 --prompt-only | grep -q 'last-prompt.md'
grep -q 'exp7_dry_001' "$HOME/.mdlog/last-prompt.md"
printf '## 1. 前回からの進捗\n貼り付けた返答\n' > "$T/ans.md"
python3 "$MDLOG" digest weekly --project 研究A --since 2026-11-16 --until 2026-11-19 --answer "$T/ans.md" >/dev/null
grep -q '貼り付けた返答' "$V/40_Projects/研究A/週報/2026-W47 研究A 週報.md"
[ "$(ls "$CALLS" | wc -l | tr -d ' ')" = "$before" ]
# 存在しないテーマ
! python3 "$MDLOG" digest weekly --project 存在しない 2>/dev/null

# 4b) 研究マップ（文献も材料に入り、図はこちらで組み立てる）
printf -- '---\ntype: paper\nproject: "[[研究A]]"\ndate: 2025-03-01\n---\n行動評価のみの先行研究。\n' > "$V/10_Research/Papers/Smith 2025.md"
before=$(ls "$CALLS" | wc -l | tr -d ' ')
python3 "$MDLOG" digest map --project 研究A --until 2026-11-20 > "$T/m.txt"
pm="$CALLS/call-$before.txt"
grep -q '行動評価のみの先行研究' "$pm"
! grep -q '共同研究B専用の文' "$pm"
grep -q '既存研究でやられていないこと' "$pm"
mp="$V/40_Projects/研究A/研究マップ.md"
grep -q '^type: research-map$' "$mp"
grep -q '^```mermaid$' "$mp"
grep -q 'subgraph PR\["既存研究の範囲"\]' "$mp"
grep -q 'p1\["プロービング .線形."\]' "$mp"            # " は ' に置き換え
grep -q 'p0\["行動評価 (Smith)"\]' "$mp"
grep -q 'm0\["✅ G6"\]:::done' "$mp"
grep -q 'm1\["🔄 G7"\]:::doing' "$mp"
grep -q 'm0 --> m1 --> m2' "$mp"
grep -q 'GO --> RD' "$mp"
grep -q '（提案）E1〜E3' "$mp"
! grep -q '```json' "$mp"
grep -q 'RESULT' "$T/m.txt"
# メモは残り、新しい記録が無ければ変えない
sed -i 's/（自由に書けます。更新しても消えません）/指導教員と相談済み/' "$mp"
python3 "$MDLOG" digest map --project 研究A --until 2026-11-20 | grep -q '研究マップは変えません'
printf -- '---\ntype: research-log\nproject: "[[研究A]]"\ndate: 2026-11-20\n---\nG7 本番を承認\n' > "$V/10_Research/Records/G7本番.md"
python3 "$MDLOG" digest map --project 研究A --until 2026-11-20 >/dev/null
last=$(( $(ls "$CALLS" | wc -l | tr -d ' ') - 1 ))
grep -q 'これまでの研究マップ' "$CALLS/call-$last.txt" && grep -q 'G7 本番を承認' "$CALLS/call-$last.txt"
grep -q '指導教員と相談済み' "$mp"
[ "$(grep -c '^```mermaid$' "$mp")" = 1 ]

# 5) LaTeX として組めるか（lualatex があれば。和文フォントの代わりに article で構文だけ確認）
if command -v lualatex >/dev/null 2>&1; then
  sed 's/{ltjsarticle}/{article}/' "$tex" > "$T/check.tex"
  (cd "$T" && lualatex -interaction=nonstopmode -halt-on-error check.tex >/dev/null 2>&1) || { tail -30 "$T/check.log"; echo "latex failed"; exit 1; }
fi

echo "OK: 研究テーマと週報"
