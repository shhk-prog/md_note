"""研究テーマごとの「現在地（作業の要約）」と「週報」を作る（mdlog digest から呼ばれる）

しくみ
  1. 研究テーマ = 保管庫の type: project のノート（ふつうは 40_Projects/）。
     プロパティ repos（リポジトリ名）・folders（フォルダ）で、どの記録がこのテーマかを決める。
  2. 記録を集める：project プロパティがこのテーマのノート、folders の中のノート、
     repos の AI ログ（まとめ）、日記などでこのテーマにリンクしている行。
  3. AI（既定は Mac の Claude Code の `claude -p`）に、決まった型で文章化させる。
     記録が多すぎるときは、まとまりごとに要点を抜き出してから（結果はキャッシュ）、最後にまとめる。
  4. 現在地 → テーマのノートの「現在地（自動）」欄を書き換え。週報 → 40_Projects/<テーマ>/週報/ に .md と .tex。

材料にしたノートは週報の末尾に一覧で残し、AI の文には出典〔[[ノート名]]〕を付けさせる。
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import mdlog as M

STATUS_START = "<!-- mdlog:status:start（ここは「現在地を更新」で書き換わります） -->"
STATUS_END = "<!-- mdlog:status:end -->"
SKIP_DIRS = ("_templates", "_tools", "_attachments", "_bases")
REPORT_FOLDER = "週報"
RESEARCH_TYPES = ("experiment", "research-log", "note", "research", "meeting", "ai-summary", "paper", "literature")
PER_NOTE_CHARS = 20000
CALL_CHARS = int(os.environ.get("MDLOG_DIGEST_CALL_CHARS", "110000"))
CHUNK_CHARS = int(os.environ.get("MDLOG_DIGEST_CHUNK_CHARS", "70000"))
CACHE_DIR = M.STATE_DIR / "digest-cache"


# ---------------------------------------------------------------------------
# frontmatter（必要な分だけの簡単な YAML 読み取り）
# ---------------------------------------------------------------------------
def _scalar(v: str):
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
        try:
            return json.loads(v) if v[0] == '"' else v[1:-1]
        except Exception:
            return v[1:-1]
    if v.startswith("[") and v.endswith("]"):
        inner = v[1:-1].strip()
        if inner.startswith("[") and inner.endswith("]"):  # [[ノート]] 1 つ
            return v
        return [_scalar(x) for x in re.split(r",(?![^\[]*\]\])", inner) if x.strip()] if inner else []
    return v


def split_fm(text: str) -> tuple[dict, str]:
    if not text.startswith("---\n"):
        return {}, text
    end = text.find("\n---", 4)
    if end < 0:
        return {}, text
    data, key = {}, None
    for line in text[4:end].split("\n"):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        m = re.match(r"^([^\s:][^:]*):\s*(.*)$", line)
        if m and not line.startswith(" "):
            key = m.group(1).strip()
            data[key] = _scalar(m.group(2)) if m.group(2).strip() else None
        elif key and re.match(r"^\s+-\s*", line):
            if not isinstance(data.get(key), list):
                data[key] = []
            data[key].append(_scalar(re.sub(r"^\s+-\s*", "", line)))
    body = text[end + 4:]
    return data, body[1:] if body.startswith("\n") else body


def as_list(v) -> list:
    if v is None or v == "":
        return []
    return v if isinstance(v, list) else [v]


def link_names(v) -> list:
    """"[[研究A]]" / "[[研究A|表示名]]" / "研究A" → 名前の一覧"""
    out = []
    for x in as_list(v):
        s = str(x)
        found = re.findall(r"\[\[([^\]|#]+)", s)
        out += found if found else [s.strip()]
    return [x.strip() for x in out if x and x.strip()]


DATE_KEYS = ("date", "created", "created_time", "Created", "作成日時", "作成日", "start", "日付")
END_KEYS = ("date_end", "updated", "last_edited_time", "最終更新日時")


def to_date(v) -> dt.date | None:
    m = re.search(r"(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})", str(v or ""))
    if not m:
        return None
    try:
        return dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None


# ---------------------------------------------------------------------------
# 保管庫を読む
# ---------------------------------------------------------------------------
class Note:
    def __init__(self, vault: Path, p: Path):
        self.path = p
        self.rel = str(p.relative_to(vault))
        self.name = p.stem
        text = p.read_text("utf-8", errors="replace")
        self.fm, self.body = split_fm(text)
        self.type = str(self.fm.get("type") or "")
        d = next((to_date(self.fm[k]) for k in DATE_KEYS if self.fm.get(k) and to_date(self.fm[k])), None)
        self.dated = d is not None
        self.date = d or dt.date.fromtimestamp(p.stat().st_mtime)
        e = next((to_date(self.fm[k]) for k in END_KEYS if self.fm.get(k) and to_date(self.fm[k])), None)
        self.date_end = max(e, self.date) if e else self.date
        self.projects = link_names(self.fm.get("project")) + link_names(self.fm.get("projects"))


def scan(vault: Path) -> list:
    notes = []
    for p in vault.rglob("*.md"):
        rel = p.relative_to(vault)
        if any(part.startswith(".") for part in rel.parts) or rel.parts[0] in SKIP_DIRS:
            continue
        try:
            notes.append(Note(vault, p))
        except Exception:
            continue
    return notes


class Project:
    def __init__(self, n: Note):
        self.note = n
        self.name = n.name
        self.names = {n.name, *[str(a) for a in as_list(n.fm.get("aliases"))]}
        self.repos = [str(r).lower() for r in as_list(n.fm.get("repos"))]
        self.folders = [str(f).strip("/").replace("\\", "/") for f in as_list(n.fm.get("folders"))]
        self.report_title = n.fm.get("report_title") or f"{n.name} 週報"
        self.report_author = n.fm.get("report_author") or ""

    def owns(self, n: Note) -> bool:
        if n.path == self.note.path:
            return False
        if self.names & set(n.projects):
            return True
        if any(n.rel == f or n.rel.startswith(f + "/") for f in self.folders):
            return True
        repo = str(n.fm.get("repo") or "").lower()
        return bool(repo and repo in self.repos and n.type in ("ai-summary", "ai-log-full"))

    def mentions(self, n: Note) -> list:
        """このテーマへのリンクを含む行（日記など、テーマに属さないノートから拾う）"""
        pat = re.compile(r"\[\[(" + "|".join(re.escape(x) for x in self.names) + r")(\||#|\]\])")
        return [l.strip() for l in n.body.splitlines() if pat.search(l)]


def load_projects(vault: Path, notes=None) -> list:
    notes = notes if notes is not None else scan(vault)
    return [Project(n) for n in notes if n.type == "project"]


def project_for_repo(vault: Path, repo: str) -> str | None:
    """AI ログを書くときに、リポジトリ名からテーマを決める（repos プロパティ）"""
    if not repo:
        return None
    base = M.safe_path(vault, "40_Projects")
    cands = []
    for p in (base.glob("*.md") if base.is_dir() else []):
        try:
            n = Note(vault, p)
        except Exception:
            continue
        if n.type == "project" and repo.lower() in [str(r).lower() for r in as_list(n.fm.get("repos"))]:
            cands.append(n.name)
    return cands[0] if len(cands) == 1 else None


def find_project(projects: list, name: str):
    exact = [p for p in projects if name in p.names]
    if exact:
        return exact[0]
    part = [p for p in projects if name.lower() in p.name.lower()]
    if len(part) == 1:
        return part[0]
    raise SystemExit(f"研究テーマ「{name}」が見つかりません。ある研究テーマ: {', '.join(p.name for p in projects) or '（なし）'}")


# ---------------------------------------------------------------------------
# 材料を集める
# ---------------------------------------------------------------------------
def clean_body(n: Note) -> str:
    b = n.body
    if n.type == "ai-summary":  # まとめは自動欄だけ＋メモ
        b = b.replace(M.AUTO_START, "").replace(M.AUTO_END, "")
    b = re.sub(r"(?m)^!\[\[[^\]]+\.base[^\]]*\]\]\s*$", "", b)
    b = re.sub(r"<!--[\s\S]*?-->", "", b)
    b = re.sub(r"\n{3,}", "\n\n", b).strip()
    if len(b) > PER_NOTE_CHARS:
        b = b[:PER_NOTE_CHARS] + f"\n…（以下 {len(b) - PER_NOTE_CHARS} 文字省略。全文はノート「{n.name}」）"
    return M.redact(b)


def collect(vault: Path, proj: Project, since: dt.date | None, until: dt.date, notes: list, changed_after: float | None = None):
    """(材料のノート, 他ノートからの言及, 未分類の研究記録) を返す

    changed_after を渡すと、日付ではなく「その時刻より後に書き足された・直されたノート」を選ぶ
    （昔の記録をあとから貼り付けた場合も拾えるように）
    """
    owned, mentions, unassigned = [], [], []
    claimed = set()
    projects = load_projects(vault, notes)
    for n in notes:
        if n.type in ("project", "weekly-report", "guide", "ai-log-full", "research-map"):
            continue
        if changed_after is not None:
            in_range = n.path.stat().st_mtime > changed_after and n.date <= until
        else:
            in_range = (since is None or n.date_end >= since) and n.date <= until
        if not in_range:
            continue
        if proj.owns(n):
            owned.append(n)
            continue
        if any(p.owns(n) for p in projects):
            continue
        lines = proj.mentions(n)
        if lines:
            mentions.append((n, lines))
        elif n.type in RESEARCH_TYPES and not n.projects:
            unassigned.append(n)
    owned.sort(key=lambda n: (n.date, n.name))
    mentions.sort(key=lambda x: (x[0].date, x[0].name))
    return owned, mentions, unassigned


def material_blocks(owned, mentions) -> list:
    blocks = []
    for n in owned:
        span = n.date.isoformat() + (f"〜{n.date_end.isoformat()}" if n.date_end != n.date else "")
        kind = n.type or "メモ"
        blocks.append(f"### 記録「{n.name}」（{span}・{kind}{'' if n.dated else '・日付は更新日から推定'}）\n\n{clean_body(n)}\n")
    for n, lines in mentions:
        body = M.redact("\n".join(lines))
        blocks.append(f"### 記録「{n.name}」の該当行（{n.date.isoformat()}・{n.type or 'メモ'}）\n\n{body}\n")
    return blocks


# ---------------------------------------------------------------------------
# AI に頼む
# ---------------------------------------------------------------------------
RULES = """\
# 守ること
- 材料は研究テーマ「{name}」の記録だけです。別のテーマ・別の実験の話が混ざっていたら、このテーマに関係するものだけを使ってください。
- 記録に書かれていないことは書かないでください。推測を書くときは「（推測）」と付けてください。記録が無い項目は「記録なし」と書いてください。
- 数値・件数・ID・ハッシュ・ファイル名・日付は、記録の表記どおりに写してください。丸めたり言い換えたりしないでください。
- 実験や作業の名前（E1、G6、S01 など）は記録で使われている名前をそのまま使い、本文で初めて出るときに何のことか一言添えてください。
- 各項目・各段落の末尾に、根拠にした記録を〔[[記録の名前]]〕の形で付けてください（複数可。記録の名前は「### 記録「…」」の「」の中）。
- 日本語の「である」調で、報告書として読める文にしてください。前置きやあいさつ、この指示への言及は書かないでください。
"""

STATUS_FORMAT = """\
# 出力の形（Markdown。見出しはこのとおり、この順で）
## 目的
（このテーマで何を明らかにしようとしているか。1〜3 文）
## いまの状況
（いちばん新しい状況を 2〜4 文。いつ時点か日付も）
## 実験・作業の一覧
| 名前・ID | 何をするものか | 状態 | 最後の動き（日付） |
| --- | --- | --- | --- |
（状態は「計画中」「実行中」「完了」「中止」「保留」「判断待ち」のどれか）
## 決まったこと
- 日付：内容〔出典〕
## 未解決・判断待ち
## 次にやること
## 用語・ID の対応
| 用語・ID | 意味 |
| --- | --- |
"""

WEEKLY_FORMAT = """\
# 出力の形（Markdown。見出しはこのとおり、この順で。2 と 3 の下には作業・実験ごとに ### の小見出しを立てる）
## 1. 前回からの進捗
（前回時点の状況を 1 文、この期間にやったことを 2〜4 文で）
## 2. 実施内容
### 2.1 （作業・実験の名前）
（目的・やったこと・手順。箇条書き可）
## 3. 結果と考察
### 3.1 （作業・実験の名前）
（数値は記録どおり。表にできるものは Markdown の表で）
## 4. 変更・決定したこと
## 5. 次回までの予定
## 6. 相談事項（Discussion Points）
（記録の中で、判断待ち・相談したい・未解決とされているものを、相手に問う形で。無ければ「記録なし」）
"""


def _find_claude(cfg: dict) -> list:
    if cfg.get("ai_command"):
        return list(cfg["ai_command"])
    exe = shutil.which("claude")
    for c in (exe, Path.home() / ".local/bin/claude", Path.home() / ".claude/local/claude", "/opt/homebrew/bin/claude", "/usr/local/bin/claude"):
        if c and Path(c).exists():
            cmd = [str(c), "-p", "--output-format", "text"]
            if cfg.get("ai_model"):
                cmd += ["--model", cfg["ai_model"]]
            return cmd
    raise SystemExit("Claude Code（claude コマンド）が見つかりません。インストール手順は「このアプリについて / 08_研究テーマと週報」を見てください。"
                     "\n（AI を使わずに材料と指示文だけ作るときは --prompt-only）")


def ask_ai(prompt: str, cfg: dict) -> str:
    cmd = _find_claude(cfg)
    with tempfile.TemporaryDirectory() as tmp:  # 空のフォルダで動かし、保管庫やリポジトリを触らせない
        try:
            r = subprocess.run(cmd, input=prompt, capture_output=True, text=True, timeout=int(cfg.get("ai_timeout", 900)), cwd=tmp)
        except subprocess.TimeoutExpired:
            raise SystemExit("AI の返答が時間内に終わりませんでした（ai_timeout を延ばすか、期間を短くしてください）")
    out = (r.stdout or "").strip()
    if r.returncode != 0 or not out:
        err = (r.stderr or "").strip().splitlines()
        raise SystemExit(f"AI の実行に失敗しました: {err[-1] if err else r.returncode}\n（初回は Mac のターミナルで一度 `claude` を起動してログインしてください）")
    return out


def _cached_ai(prompt: str, cfg: dict) -> str:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(M.STATE_DIR, 0o700)
    key = hashlib.sha256((json.dumps(cfg.get("ai_model")) + prompt).encode()).hexdigest()[:32]
    p = CACHE_DIR / f"{key}.md"
    if p.exists():
        return p.read_text("utf-8")
    out = ask_ai(prompt, cfg)
    p.write_text(out, "utf-8")
    return out


EXTRACT_PROMPT = """\
あなたは研究記録の整理係です。研究テーマ「{name}」の記録の一部（{first}〜{last}）を渡します。
あとで全体の要約を作るために、この部分から事実だけを漏れなく抜き出してください。

{rules}
# 出力の形
記録ごとに「### 記録「名前」（日付）」の見出しを立て、その下に箇条書きで：やったこと／結果（数値・ID はそのまま）／決まったこと／未解決・次にやること。
関係のない記録は「（このテーマと無関係）」とだけ書く。

# 記録
{material}
"""


def reduce_material(blocks: list, name: str, cfg: dict, log) -> tuple[str, int]:
    """材料が多すぎるときは、まとまりごとに要点を抜き出す（同じまとまりは 2 回目からキャッシュ）"""
    total = sum(len(b) for b in blocks)
    if total <= CALL_CHARS:
        return "\n".join(blocks), 0
    chunks, cur = [], []
    for b in blocks:
        if cur and sum(len(x) for x in cur) + len(b) > CHUNK_CHARS:
            chunks.append(cur)
            cur = []
        cur.append(b)
    if cur:
        chunks.append(cur)
    out = []
    for i, ch in enumerate(chunks, 1):
        first = re.search(r"（(\d{4}-\d{2}-\d{2})", ch[0])
        last = re.search(r"（(\d{4}-\d{2}-\d{2})", ch[-1])
        log(f"  記録が多いので分けて読みます（{i}/{len(chunks)}）")
        prompt = EXTRACT_PROMPT.format(name=name, rules=RULES.format(name=name), first=first.group(1) if first else "", last=last.group(1) if last else "", material="\n".join(ch))
        out.append(_cached_ai(prompt, cfg))
    return "\n\n".join(out), len(chunks)


# ---------------------------------------------------------------------------
# 現在地（全期間の作業の要約）
# ---------------------------------------------------------------------------
def current_status(text: str) -> str:
    a, b = text.find(STATUS_START), text.find(STATUS_END)
    return text[a + len(STATUS_START):b].strip() if a >= 0 and b > a else ""


def write_status(proj: Project, md: str, until: dt.date):
    p = proj.note.path
    text = p.read_text("utf-8")
    block = f"{STATUS_START}\n> [!info] {until.isoformat()} までの記録から自動で作成。直したいところは記録の方を直して、もう一度「現在地を更新」してください\n\n{md.strip()}\n{STATUS_END}"
    a, b = text.find(STATUS_START), text.find(STATUS_END)
    if a >= 0 and b > a:
        text = text[:a] + block + text[b + len(STATUS_END):]
    else:
        text = text.rstrip() + "\n\n## 現在地（自動）\n" + block + "\n"
    now = dt.datetime.now().isoformat(sep=" ", timespec="milliseconds")
    for key, val in (("status_updated", until.isoformat()), ("status_updated_at", f'"{now}"')):
        head = text.split("\n---", 1)[0] if text.startswith("---\n") else ""
        if re.search(rf"(?m)^{key}:", head):
            text = re.sub(rf"(?m)^{key}:.*$", f"{key}: {val}", text, count=1)
        elif text.startswith("---\n"):
            text = f"---\n{key}: {val}\n" + text[4:]
        else:
            text = f"---\n{key}: {val}\n---\n" + text
    p.write_text(text, "utf-8")


# ---------------------------------------------------------------------------
# 週報（Markdown → LaTeX）
# ---------------------------------------------------------------------------
TEX_SPECIAL = {"\\": r"\textbackslash{}", "&": r"\&", "%": r"\%", "#": r"\#", "_": r"\_", "{": r"\{", "}": r"\}", "~": r"\textasciitilde{}", "^": r"\textasciicircum{}"}


def tex_escape(s: str) -> str:
    return "".join(TEX_SPECIAL.get(c, c) for c in s).replace("$", r"\$")


def tex_inline(s: str) -> str:
    s = re.sub(r"〔[^〕]*〕", "", s)                          # 出典（Obsidian 用）は外す
    s = re.sub(r"\[\[([^\]|]+)\|([^\]]+)\]\]", r"\2", s)
    s = re.sub(r"\[\[([^\]|#]+)(?:#[^\]]*)?\]\]", r"\1", s)
    out, pos = [], 0
    for m in re.finditer(r"\$[^$\n]+\$|`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*", s):
        out.append(tex_escape(s[pos:m.start()]))
        t = m.group(0)
        if t.startswith("$"):
            out.append(t)
        elif t.startswith("`"):
            out.append(r"\texttt{" + tex_escape(t[1:-1]) + "}")
        elif t.startswith("**"):
            out.append(r"\textbf{" + tex_escape(t[2:-2]) + "}")
        else:
            out.append(r"\emph{" + tex_escape(t[1:-1]) + "}")
        pos = m.end()
    out.append(tex_escape(s[pos:]))
    return "".join(out).strip()


def md_to_tex(md: str) -> str:
    lines = md.split("\n")
    out, stack, i = [], [], 0

    def close_lists(level=0):
        while len(stack) > level:
            out.append(r"\end{" + stack.pop()[0] + "}")

    while i < len(lines):
        line = lines[i]
        m_h = re.match(r"^(#{2,4})\s+(.*)$", line)
        m_li = re.match(r"^(\s*)([-*]|\d+[.)])\s+(.*)$", line)
        if line.strip().startswith("|") and i + 1 < len(lines) and re.match(r"^\s*\|?\s*:?-{3,}", lines[i + 1]):
            close_lists()
            rows = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                if not re.match(r"^\s*\|?\s*:?-{3,}", lines[i]):
                    rows.append([c.strip() for c in lines[i].strip().strip("|").split("|")])
                i += 1
            ncol = max(len(r) for r in rows)
            out += [r"\begin{table}[h]", r"\centering", r"\begin{tabular}{" + "l" * ncol + "}", r"\toprule"]
            for k, r in enumerate(rows):
                out.append(" & ".join(tex_inline(c) for c in r + [""] * (ncol - len(r))) + r" \\")
                if k == 0:
                    out.append(r"\midrule")
            out += [r"\bottomrule", r"\end{tabular}", r"\end{table}", ""]
            continue
        if m_h:
            close_lists()
            level = len(m_h.group(1))
            title = re.sub(r"^\d+(\.\d+)*\.?\s*", "", m_h.group(2))
            out.append(("\\section{" if level == 2 else "\\subsection{" if level == 3 else "\\subsubsection{") + tex_inline(title) + "}")
        elif m_li:
            depth = len(m_li.group(1).replace("\t", "    ")) // 2 + 1
            env = "enumerate" if m_li.group(2)[0].isdigit() else "itemize"
            while len(stack) > depth or (len(stack) == depth and stack[-1][0] != env):
                out.append(r"\end{" + stack.pop()[0] + "}")
            while len(stack) < depth:
                stack.append((env, depth))
                out.append(r"\begin{" + env + "}")
            out.append(r"\item " + tex_inline(m_li.group(3)))
        elif line.strip().startswith(">"):
            close_lists()
            body = re.sub(r"^>\s?(\[![^\]]*\][-+]?\s*)?", "", line.strip())
            if body:
                out.append(tex_inline(body) + r"\par")
        elif not line.strip():
            close_lists()
            out.append("")
        elif re.match(r"^\s*(---|\*\*\*)\s*$", line):
            close_lists()
        else:
            if stack and line.startswith("  "):
                out[-1] += " " + tex_inline(line)
            else:
                close_lists()
                out.append(tex_inline(line))
        i += 1
    close_lists()
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip() + "\n"


TEX_TEMPLATE = r"""%% {project} 週報（{since}〜{until}）— mdlog digest weekly で自動作成した下書きです
\documentclass[a4paper,11pt]{{ltjsarticle}}
\usepackage[margin=25mm]{{geometry}}
\usepackage{{booktabs}}
\usepackage{{graphicx}}
\title{{{title}}}
\author{{{author}}}
\date{{{date}}}
\begin{{document}}
\maketitle

{body}
\end{{document}}
"""


def week_range(vault: Path, proj: Project, since, until):
    until = to_date(until) if until else dt.date.today()
    if since:
        return to_date(since), until, None
    folder = M.safe_path(vault, f"40_Projects/{M.slug(proj.name, 60)}/{REPORT_FOLDER}")
    prev = None
    for p in sorted(folder.glob("*.md")) if folder.is_dir() else []:
        fm, body = split_fm(p.read_text("utf-8", errors="replace"))
        u = to_date(fm.get("until"))
        if fm.get("type") == "weekly-report" and u and u < until and (prev is None or u > prev[0]):
            prev = (u, p, body)
    if prev:
        return prev[0] + dt.timedelta(days=1), until, prev
    return until - dt.timedelta(days=6), until, None


def strip_auto_tail(body: str) -> str:
    return body.split("\n## 材料にした記録", 1)[0].strip()


# ---------------------------------------------------------------------------
# 研究マップ（既存研究・ギャップ・目的・到達点・完了条件）
# ---------------------------------------------------------------------------
MAP_FORMAT = """\
# 出力の形（Markdown。見出しはこのとおり、この順で）
## この研究の問い
（1〜2 文で、何を明らかにする研究か）
## 既存研究の範囲
（既存研究で分かっていること・使われている方法を、研究や手法のまとまりごとに箇条書き。文献の記録があればそれを根拠に）
## 既存研究でやられていないこと
（この研究が埋める空白。なぜ既存研究ではできていないのかも一言）
## この研究の目的と主張
（目的、検証する仮説・主張、貢献を箇条書き）
## いまの到達点
| 段階・実験 | 状態 | 分かったこと・成果 | 最後の動き |
| --- | --- | --- | --- |
（状態は ✅ 完了・🔄 進行中・⬜ 未着手・⏸ 保留 のどれか）
## どこまでできたら完了か
（完了の条件を、確かめられる形で箇条書き。記録に書かれていない条件は、先頭に「（提案）」と付けて案として書く）
## 残りの道のり
（完了までに残っていることを順番に。いちばん大きな危険・不確かさも）
## 決めていないこと
（判断が要るが、記録の中でまだ決まっていないこと）

最後に、図を描くためのデータを次の JSON だけを入れた ```json の囲みで付けてください（各文字列は 40 字以内の短い言葉で）：
```json
{"question": "問い", "prior": ["既存研究のまとまり", "…"], "gaps": ["やられていないこと", "…"],
 "goal": "目的", "milestones": [{"name": "段階・実験", "status": "done|doing|todo|hold"}], "done_when": "完了の条件（短く）"}
```
"""

STATUS_ICON = {"done": "✅", "doing": "🔄", "todo": "⬜", "hold": "⏸"}


def _mm(s, n=40) -> str:
    s = re.sub(r"\s+", " ", str(s or "")).strip().replace('"', "'").replace("[", "(").replace("]", ")")
    s = re.sub(r"[<>{}|#;`]", " ", s)
    return (s[: n - 1] + "…") if len(s) > n else s


def map_mermaid(data: dict) -> str:
    """AI が返した JSON から Mermaid の図を作る（文法の誤りが出ないよう、図はこちらで組み立てる）"""
    out = ["```mermaid", "flowchart TB"]
    prior = [x for x in data.get("prior") or [] if x][:8]
    gaps = [x for x in data.get("gaps") or [] if x][:6]
    ms = [m for m in data.get("milestones") or [] if isinstance(m, dict) and m.get("name")][:12]
    if data.get("question"):
        out.append(f'  Q(["問い：{_mm(data["question"], 50)}"])')
    if prior:
        out.append('  subgraph PR["既存研究の範囲"]')
        out += [f'    p{i}["{_mm(x)}"]' for i, x in enumerate(prior)]
        out.append("  end")
    if gaps:
        out.append('  subgraph GP["やられていないこと"]')
        out += [f'    g{i}["{_mm(x)}"]' for i, x in enumerate(gaps)]
        out.append("  end")
    if data.get("goal"):
        out.append(f'  GO(["目的：{_mm(data["goal"], 50)}"])')
    if ms:
        out.append('  subgraph RD["道のり"]')
        out.append("    direction LR")
        for i, m in enumerate(ms):
            st = str(m.get("status") or "todo").lower()
            st = st if st in STATUS_ICON else "todo"
            out.append(f'    m{i}["{STATUS_ICON[st]} {_mm(m["name"], 30)}"]:::{st}')
        out.append("    " + " --> ".join(f"m{i}" for i in range(len(ms))))
        out.append("  end")
    if data.get("done_when"):
        out.append(f'  DN{{{{"完了：{_mm(data["done_when"], 50)}"}}}}')
    chain = [x for x, ok in (("Q", data.get("question")), ("PR", prior), ("GP", gaps), ("GO", data.get("goal")), ("RD", ms), ("DN", data.get("done_when"))) if ok]
    for a, b in zip(chain, chain[1:]):
        out.append(f"  {a} --> {b}")
    out += ["  classDef done fill:#2e7d32,color:#fff,stroke:#1b5e20", "  classDef doing fill:#f9a825,color:#000,stroke:#f57f17",
            "  classDef todo fill:#616161,color:#fff,stroke:#424242", "  classDef hold fill:#6d4c41,color:#fff,stroke:#3e2723", "```"]
    return "\n".join(out)


def split_map_answer(md: str) -> tuple[str, dict]:
    m = list(re.finditer(r"```json\s*\n([\s\S]*?)\n```", md))
    if not m:
        return md.strip(), {}
    last = m[-1]
    try:
        data = json.loads(last.group(1))
    except Exception:
        data = {}
    return (md[: last.start()] + md[last.end():]).strip(), data if isinstance(data, dict) else {}


def map_path(vault: Path, proj: Project) -> Path:
    return M.safe_path(vault, f"40_Projects/{M.slug(proj.name, 60)}/研究マップ.md")


def write_map(vault: Path, proj: Project, md: str, until: dt.date, nsrc: int) -> str:
    body, data = split_map_answer(md)
    p = map_path(vault, proj)
    p.parent.mkdir(parents=True, exist_ok=True)
    now = dt.datetime.now().isoformat(sep=" ", timespec="milliseconds")
    fm = M.frontmatter({"type": "research-map", "project": f"[[{proj.name}]]", "map_updated": until.isoformat(), "map_updated_at": now,
                        "sources": nsrc, "tags": ["研究マップ"]})
    diagram = map_mermaid(data) if data else "（図のデータが返ってこなかったので、図は省きました）"
    auto = (f"{M.AUTO_START}\n> [!info] {until.isoformat()} までの記録から自動で作成（研究テーマ [[{proj.name}]]）。"
            f"「（提案）」は記録に無い AI の案です。直したいところは記録の方を直して、もう一度「研究マップを更新」してください\n\n"
            f"## 全体図\n\n{diagram}\n\n{body}\n{M.AUTO_END}")
    fresh = fm + f"# {proj.name} の研究マップ\n\n## メモ\n（自由に書けます。更新しても消えません）\n\n" + auto + "\n"
    if p.exists():
        cur = p.read_text("utf-8")
        new = M.merge_frontmatter(M.replace_auto(cur, fresh), fresh, ("map_updated", "map_updated_at", "sources"))
        p.write_text(new, "utf-8")
    else:
        p.write_text(fresh, "utf-8")
    return str(p.relative_to(vault))


def run_map(args, cfg, vault, proj, notes, log) -> int:
    today = dt.date.today()
    until = to_date(args.until) if args.until else today
    mp = map_path(vault, proj)
    prev_body, changed_after = "", None
    if mp.exists() and not args.full:
        fm, body = split_fm(mp.read_text("utf-8"))
        a, b = body.find(M.AUTO_START), body.find(M.AUTO_END)
        prev_body = body[a + len(M.AUTO_START):b].strip() if a >= 0 and b > a else ""
        prev_body = re.sub(r"```mermaid[\s\S]*?```", "", prev_body)
        try:
            changed_after = dt.datetime.fromisoformat(str(fm.get("map_updated_at"))).timestamp()
        except ValueError:
            changed_after = None
    owned, mentions, unassigned = collect(vault, proj, None, until, notes, changed_after if prev_body else None)
    # 文献はいつ読んだものでも材料にする（初回・作り直しのとき）
    log(f"研究テーマ「{proj.name}」の研究マップ: 記録 {len(owned)} 件・言及 {len(mentions)} 件" + ("（前回の更新以降に書き足された分）" if prev_body and changed_after else "（全期間）"))
    if prev_body and changed_after and not owned and not mentions:
        log("新しい記録がないので、研究マップは変えません")
        return 0
    if not owned and not mentions:
        log("このテーマの記録がありません。記録を研究テーマに入れてから実行してください")
        return 1
    papers = sum(1 for n in owned if n.type in ("paper", "literature"))
    blocks = material_blocks(owned, mentions)
    material, _ = (("\n".join(blocks), 0) if args.prompt_only or args.answer else reduce_material(blocks, proj.name, cfg, log))
    context = ""
    if prev_body:
        context += f"# これまでの研究マップ（新しい記録で更新し、古くなった所は直す）\n\n{prev_body[:20000]}\n\n"
    status = current_status(proj.note.path.read_text("utf-8"))
    if status:
        context += f"# 参考：このテーマの現在地\n\n{status[:12000]}\n\n"
    context += f"# 参考：研究テーマのノート（本人が書いた目的など）\n\n{proj.note.body.split(STATUS_START)[0][:6000]}\n\n"
    hint = "" if papers else "（このテーマには文献の記録がありません。「既存研究の範囲」は、記録の中で触れられている先行研究だけから書き、足りない所は「記録なし（文献メモを足すと埋まります）」と書いてください）\n"
    prompt = (f"あなたは研究の全体像を整理する係です。研究テーマ「{proj.name}」の記録から、この研究の地図（既存研究・やられていないこと・目的・到達点・完了条件）を作ってください。"
              f"自分がいま研究全体のどこにいて、何が終われば完了なのかが一目で分かることが目的です。\n\n" + RULES.format(name=proj.name) + hint + "\n" + MAP_FORMAT + "\n" + context + "# 記録\n\n" + material)
    if args.prompt_only:
        return _prompt_only(prompt)
    md = Path(args.answer).read_text("utf-8") if args.answer else ask_ai(prompt, cfg)
    rel = write_map(vault, proj, md, until, len(owned) + len(mentions))
    log(f"研究マップを更新しました: {rel}")
    print(f"RESULT\t{rel}")
    return 0


def run(args, cfg: dict) -> int:
    vault = M.find_vault(args.vault or cfg.get("vault"))
    if not vault:
        print("保管庫が見つかりません（--vault で指定）")
        return 1
    log = (lambda s: None) if args.quiet else print
    notes = scan(vault)
    projects = load_projects(vault, notes)
    if args.list or not args.project:
        print("研究テーマ:")
        for p in projects:
            extra = ", ".join(x for x in [f"repos={p.repos}" if p.repos else "", f"folders={p.folders}" if p.folders else ""] if x)
            print(f"  {p.name}" + (f"（{extra}）" if extra else ""))
        if not projects:
            print("  （まだありません。40_Projects に研究テーマのノートを作ってください）")
        return 0
    proj = find_project(projects, args.project)
    today = dt.date.today()

    if args.kind == "status":
        prev_status = current_status(proj.note.path.read_text("utf-8"))
        changed_after = None
        if prev_status and not args.full and not args.since:
            try:
                changed_after = dt.datetime.fromisoformat(str(proj.note.fm.get("status_updated_at"))).timestamp()
            except ValueError:
                changed_after = None
        since = to_date(args.since) if args.since else None
        until = to_date(args.until) if args.until else today
        owned, mentions, unassigned = collect(vault, proj, since, until, notes, changed_after)
        incremental = changed_after is not None or since is not None
        log(f"研究テーマ「{proj.name}」: 記録 {len(owned)} 件・言及 {len(mentions)} 件"
            + ("（前回の更新以降に書き足された分）" if changed_after is not None else f"（{since} 以降）" if since else "（全期間）"))
        if not owned and not mentions and not args.full:
            log("新しい記録がないので、現在地は変えません")
            return 0
        blocks = material_blocks(owned, mentions)
        material, nchunks = (("\n".join(blocks), 0) if args.prompt_only or args.answer else reduce_material(blocks, proj.name, cfg, log))
        prev = f"# これまでの現在地（{proj.note.fm.get('status_updated')} 時点。新しい記録で更新し、古くなった所は直す）\n\n{prev_status}\n\n" if incremental and prev_status else ""
        prompt = (f"あなたは研究記録の整理係です。研究テーマ「{proj.name}」について、何をどこまでやったかが一目でわかる「現在地」を作ってください。"
                  f"並行して複数の実験を進めているので、実験・作業ごとに分けて、混ざらないように整理してください。\n\n"
                  + RULES.format(name=proj.name) + "\n" + STATUS_FORMAT + "\n" + prev + "# 記録\n\n" + material)
        if args.prompt_only:
            return _prompt_only(prompt)
        md = Path(args.answer).read_text("utf-8") if args.answer else ask_ai(prompt, cfg)
        write_status(proj, md, until)
        log(f"現在地を更新しました: {proj.note.rel}")
        if unassigned:
            log(f"※ どの研究テーマにも入っていない研究記録が {len(unassigned)} 件あります（例: {', '.join(n.name for n in unassigned[:3])}）")
        return 0

    if args.kind == "map":
        return run_map(args, cfg, vault, proj, notes, log)

    # 週報
    since, until, prev = week_range(vault, proj, args.since, args.until)
    owned, mentions, unassigned = collect(vault, proj, since, until, notes)
    log(f"研究テーマ「{proj.name}」の週報: {since}〜{until}・記録 {len(owned)} 件・言及 {len(mentions)} 件")
    if not owned and not mentions:
        log("この期間の記録がありません。--since で期間を広げるか、記録に研究テーマを割り当ててください")
        return 1
    blocks = material_blocks(owned, mentions)
    material, nchunks = (("\n".join(blocks), 0) if args.prompt_only or args.answer else reduce_material(blocks, proj.name, cfg, log))
    context = ""
    if prev:
        context += f"# 前回の週報（{prev[0]} まで）。「前回からの進捗」はここからの差分として書く\n\n{strip_auto_tail(prev[2])[:15000]}\n\n"
    status = current_status(proj.note.path.read_text("utf-8"))
    if status:
        context += f"# 参考：このテーマの現在地（全体像。期間外の内容は「前回時点の状況」の説明にだけ使う）\n\n{status[:12000]}\n\n"
    prompt = (f"あなたは研究室の定例ミーティング用に週報を書く係です。研究テーマ「{proj.name}」の {since}〜{until} の記録から、"
              f"指導教員や共同研究者に報告する週報を書いてください。\n\n" + RULES.format(name=proj.name) + "\n" + WEEKLY_FORMAT + "\n" + context + f"# この期間の記録（{since}〜{until}）\n\n" + material)
    if args.prompt_only:
        return _prompt_only(prompt)
    md = Path(args.answer).read_text("utf-8") if args.answer else ask_ai(prompt, cfg)
    md = md.strip()
    md = re.sub(r"^```(?:markdown)?\n([\s\S]*?)\n```$", r"\1", md)
    iso = until.isocalendar()
    base = M.slug(f"{iso[0]}-W{iso[1]:02d} {proj.name} 週報", 80)
    folder = f"40_Projects/{M.slug(proj.name, 60)}/{REPORT_FOLDER}"
    md_rel = M.unique_rel(vault, folder, base) if not args.overwrite else f"{folder}/{base}.md"
    md_p = M.safe_path(vault, md_rel)
    md_p.parent.mkdir(parents=True, exist_ok=True)
    tex_p = md_p.with_suffix(".tex")
    sources = [f"- [[{n.name}]]（{n.date.isoformat()}）" for n in owned] + [f"- [[{n.name}]] の該当行（{n.date.isoformat()}）" for n, _ in mentions]
    fm = M.frontmatter({"type": "weekly-report", "project": f"[[{proj.name}]]", "since": since.isoformat(), "until": until.isoformat(),
                        "generated": dt.datetime.now().strftime("%Y-%m-%d %H:%M"), "sources": len(sources), "tags": ["weekly-report"]})
    tail = ["", "## 材料にした記録", "", *sources, ""]
    if unassigned:
        tail += [f"> [!warning] どの研究テーマにも入っていない研究記録が {len(unassigned)} 件あります（この週報には入っていません）",
                 *[f"> - [[{n.name}]]" for n in unassigned[:20]], ""]
    tail += [f"LaTeX の下書き: `{tex_p.relative_to(vault)}`", ""]
    md_p.write_text(fm + f"# {proj.name} 週報（{since.isoformat()}〜{until.isoformat()}）\n\n" + md + "\n" + "\n".join(tail), "utf-8")
    tex = TEX_TEMPLATE.format(project=proj.name, since=since, until=until, title=tex_escape(str(proj.report_title)),
                              author=tex_escape(str(proj.report_author)), date=f"{until.year}年{until.month}月{until.day}日", body=md_to_tex(md))
    tex_p.write_text(tex, "utf-8")
    log(f"週報を作りました: {md_rel}")
    log(f"LaTeX の下書き:   {tex_p.relative_to(vault)}")
    if unassigned:
        log(f"※ どの研究テーマにも入っていない研究記録が {len(unassigned)} 件あります")
    print(f"RESULT\t{md_rel}")
    return 0


def _prompt_only(prompt: str) -> int:
    M.STATE_DIR.mkdir(parents=True, exist_ok=True)
    p = M.STATE_DIR / "last-prompt.md"
    p.write_text(prompt, "utf-8")
    copied = False
    if shutil.which("pbcopy"):
        copied = subprocess.run(["pbcopy"], input=prompt, text=True).returncode == 0
    print(f"指示文と材料を保存しました: {p}（{len(prompt)} 文字）" + ("。クリップボードにもコピーしました" if copied else ""))
    print("AI の返答をファイルに保存して `--answer そのファイル` を付けて実行すると、ノートに書き込みます")
    return 0
