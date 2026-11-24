#!/usr/bin/env python3
"""mdlog — 実験と AI との対話を、MDNote の保管庫に自動で記録する（Python 標準ライブラリだけで動く）

■ 実験を記録する（コマンドの前に付けるだけ）
    mdlog run --project 卒論 --title "lr=1e-3" -- python train.py --lr 1e-3
  ・実行前に「実行中」の実験ログを作り、終わったら結果・所要時間・終了コード・出力の末尾を書き込む
  ・git のコミット・ブランチ・未コミットの変更（差分は添付として保存）も記録
  ・スクリプトの出力に  MDLOG {"loss": 0.3, "step": 10}  や  mdlog: acc=0.91  と出すと、指標として表に入る
  ・--artifact "outputs/*.png" で図などを添付（画像はノートに表示される）

■ Python から記録する
    import mdlog
    with mdlog.Experiment("lr=1e-3", project="卒論", params={"lr": 1e-3}) as ex:
        ...
        ex.log(step=10, loss=0.3)
        ex.artifact("fig.png")
        ex.note("学習は安定していた")

■ AI との対話を記録する（会話ごとに「全記録」と「まとめ」の 2 ノートを作り、続きは同じノートを上書き更新）
    mdlog schedule --host gpu-server --project myproj   サーバーの Claude Code を 15 分ごとに取りに行く（Mac・初回だけ）
    mdlog schedule --manual --host user@gpu-server --project myproj   自動ではなく、押したときだけ取りに行く（VPN・パスワード）
    mdlog pull                        いますぐ取りに行く（パスワードで入るときは --ask-password）
    mdlog hook claude-code            この PC の Claude Code の「Stop」フックから呼ぶ
    mdlog import claude-code --since 2026-11-01   この PC の過去の Claude Code の会話
    mdlog import chatgpt ~/Downloads/xxx.zip --same-project-as "実験計画レビュー"   ChatGPT のエクスポートから、同じプロジェクトの会話だけ
    mdlog import claude conversations.json --match 卒論           Claude.ai のデータエクスポートから
  Claude Code で /ailog-summary を実行すると、AI の要約が「まとめ」に入る（schedule が入れる）

■ 研究テーマごとの要約・週報（AI は Mac の Claude Code）
    mdlog digest status --project 研究A          現在地（何をどこまでやったか）を更新
    mdlog digest weekly --project 研究A          前回の週報からの週報（.md と .tex）を作る
    mdlog digest map --project 研究A             研究マップ（既存研究・やられていないこと・目的・到達点・完了条件・図）
    mdlog digest --list                              研究テーマの一覧

■ その他
    mdlog where                       記録先の保管庫を表示
  記録先は --vault > 環境変数 MDNOTE_VAULT > ~/.config/mdnote/config.json > MDNote の最後に開いた保管庫 の順に探す。
  記録したくないプロジェクトには、そのフォルダに .mdlog-ignore という空ファイルを置く。
"""
from __future__ import annotations

import argparse
import datetime as dt
import glob
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import time
from collections import deque
from pathlib import Path

EXPERIMENT_FOLDER = "10_Research/Experiments"
AILOG_FOLDER = "10_Research/AI-Logs"
ATTACH_FOLDER = "_attachments/experiments"
AUTO_START = "<!-- mdlog:auto:start（ここから下は自動で書き換わります） -->"
AUTO_END = "<!-- mdlog:auto:end -->"
MAX_TAIL_LINES = 200
MAX_DIFF_BYTES = 1_000_000
MAX_ARTIFACT_BYTES = 50 * 1024 * 1024

# ---------------------------------------------------------------------------
# 秘密情報を伏せる（lib/notes.mjs と同じ規則）
# ---------------------------------------------------------------------------
SECRET_PATTERNS = [
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----"), "[秘密鍵を伏せました]"),
    (re.compile(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_\-]{16,}"), "[APIキーを伏せました]"),
    (re.compile(r"\bAIza[0-9A-Za-z_\-]{30,}"), "[APIキーを伏せました]"),
    (re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}"), "[トークンを伏せました]"),
    (re.compile(r"\bxox[abpors]-[A-Za-z0-9-]{10,}"), "[トークンを伏せました]"),
    (re.compile(r"\bntn_[A-Za-z0-9]{20,}|\bsecret_[A-Za-z0-9]{30,}"), "[トークンを伏せました]"),
    (re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"), "[AWSキーを伏せました]"),
    (re.compile(r"\bhf_[A-Za-z0-9]{30,}"), "[トークンを伏せました]"),
    (re.compile(r"\b(Bearer)\s+[A-Za-z0-9._\-]{20,}"), r"\1 [伏せました]"),
    (re.compile(r"((?:api[_-]?key|token|secret|password|passwd|pwd)[\"']?\s*[:=]\s*[\"']?)[^\s\"',;]{6,}", re.I), r"\1[伏せました]"),
]


def redact(text) -> str:
    s = "" if text is None else str(text)
    for pat, rep in SECRET_PATTERNS:
        s = pat.sub(rep, s)
    return s


# ---------------------------------------------------------------------------
# 保管庫
# ---------------------------------------------------------------------------
def _bad_root(p: Path) -> bool:
    home = Path.home().resolve()
    rp = p.resolve()
    if rp == home or str(rp) == "/":
        return True
    rel = None
    try:
        rel = rp.relative_to(home)
    except ValueError:
        pass
    if rel is not None and (str(rel) in ("Desktop", "Documents", "Downloads", "Library") or any(part.startswith(".") for part in rel.parts)):
        return True
    return False


def find_vault(explicit: str | None = None) -> Path | None:
    cands = []
    if explicit:
        cands.append(explicit)
    if os.environ.get("MDNOTE_VAULT"):
        cands.append(os.environ["MDNOTE_VAULT"])
    home = Path.home()
    try:
        c = json.loads((home / ".config" / "mdnote" / "config.json").read_text("utf-8"))
        if c.get("vault"):
            cands.append(c["vault"])
    except Exception:
        pass
    for app in ("MDNote", "mdnote"):
        try:
            s = json.loads((home / "Library" / "Application Support" / app / "mdnote-settings.json").read_text("utf-8"))
            if s.get("lastVault"):
                cands.append(s["lastVault"])
        except Exception:
            pass
    for c in cands:
        p = Path(os.path.expanduser(c))
        if p.is_dir() and not _bad_root(p):
            return p.resolve()
    return None


def safe_path(vault: Path, rel: str) -> Path:
    """保管庫の中で、隠しフォルダでない場所か確かめる"""
    if any(part.startswith(".") or part == ".." for part in Path(rel).parts):
        raise ValueError(f"使えないパスです: {rel}")
    p = (vault / rel).resolve()
    p.relative_to(vault.resolve())  # 外に出たら ValueError
    return p


def slug(s: str, n: int = 60) -> str:
    s = re.sub(r'[\\/:*?"<>|#^\[\]\n\r\t]', " ", str(s or ""))
    s = re.sub(r"\s+", " ", s).strip()[:n].strip()
    return s or "無題"


def unique_rel(vault: Path, folder: str, name: str, ext: str = ".md") -> str:
    rel = f"{folder}/{name}{ext}"
    i = 1
    while safe_path(vault, rel).exists():
        rel = f"{folder}/{name} {i}{ext}"
        i += 1
    return rel


def ymd(d: dt.datetime | None = None) -> str:
    return (d or dt.datetime.now()).strftime("%Y-%m-%d")


# ---------------------------------------------------------------------------
# Markdown 部品
# ---------------------------------------------------------------------------
def yaml_scalar(v) -> str:
    if v is None or v == "":
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return str(v)
    s = str(v)
    if (
        re.match(r"^[\s\-?:,\[\]{}#&*!|>'\"%@`]", s)
        or re.search(r":\s|\s#|:$", s)
        or re.match(r"^(true|false|null|yes|no|on|off|~)$", s, re.I)
        or s != s.strip()
        or "\n" in s
    ):
        return json.dumps(s, ensure_ascii=False)
    return s


def frontmatter(d: dict) -> str:
    lines = ["---"]
    for k, v in d.items():
        if v is None:
            continue
        if isinstance(v, list):
            if not v:
                lines.append(f"{k}: []")
            else:
                lines.append(f"{k}:")
                lines += [f"  - {yaml_scalar(x)}" for x in v]
        else:
            s = yaml_scalar(v)
            lines.append(f"{k}:" if s == "" else f"{k}: {s}")
    return "\n".join(lines + ["---", ""])


def fence(text: str, lang: str = "") -> str:
    f = "```"
    while f in text:
        f += "`"
    return f"{f}{lang}\n{text}\n{f}"


def md_table(rows, head) -> str:
    if not rows:
        return ""
    cell = lambda v: str(v).replace("|", "\\|").replace("\n", " ")
    out = [f"| {' | '.join(head)} |", f"| {' | '.join('---' for _ in head)} |"]
    out += [f"| {' | '.join(cell(c) for c in r)} |" for r in rows]
    return "\n".join(out) + "\n"


def link(name):
    if not name:
        return ""
    s = str(name).strip()
    return s if s.startswith("[[") else f"[[{s}]]"


def replace_auto(existing: str, fresh: str) -> str:
    a, b = existing.find(AUTO_START), existing.find(AUTO_END)
    fa, fb = fresh.find(AUTO_START), fresh.find(AUTO_END)
    if a < 0 or b < a or fa < 0 or fb < fa:
        return fresh
    return existing[:a] + fresh[fa:fb] + existing[b:]


def set_status(text: str, status: str) -> str:
    return re.sub(r"(?m)^status:.*$", f"status: {status}", text, count=1)


AUTO_KEYS = ("status", "command", "git_commit", "git_branch", "git_dirty", "duration", "exit_code", "host", "source")


def merge_frontmatter(existing: str, fresh: str, keys=AUTO_KEYS) -> str:
    """自動で決まるキーだけ新しい値にする（自分で書き換えた project・tags などは残す）"""
    m_old = re.match(r"^---\n(.*?)\n---\n", existing, re.S)
    m_new = re.match(r"^---\n(.*?)\n---\n", fresh, re.S)
    if not m_old or not m_new:
        return existing
    old_lines = m_old.group(1).split("\n")
    new_vals = {}
    for line in m_new.group(1).split("\n"):
        k = line.split(":", 1)[0]
        if k in keys:
            new_vals[k] = line
    for k, line in new_vals.items():
        idx = next((i for i, l in enumerate(old_lines) if l.split(":", 1)[0] == k and not l.startswith(" ")), None)
        if idx is None:
            old_lines.append(line)
        else:
            old_lines[idx] = line
    return "---\n" + "\n".join(old_lines) + "\n---\n" + existing[m_old.end():]


# ---------------------------------------------------------------------------
# git
# ---------------------------------------------------------------------------
def git_info(cwd: str) -> dict:
    def g(*args):
        try:
            return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, timeout=5).stdout.strip()
        except Exception:
            return ""

    commit = g("rev-parse", "--short", "HEAD")
    if not commit:
        return {}
    status = g("status", "--porcelain")
    return {"commit": commit, "branch": g("rev-parse", "--abbrev-ref", "HEAD"), "dirty": bool(status), "status": status}


def git_diff(cwd: str) -> str:
    try:
        out = subprocess.run(["git", "diff", "HEAD"], cwd=cwd, capture_output=True, text=True, timeout=10).stdout
    except Exception:
        return ""
    return out[:MAX_DIFF_BYTES]


# ---------------------------------------------------------------------------
# 実験ログ
# ---------------------------------------------------------------------------
METRIC_JSON = re.compile(r"^\s*MDLOG\s+(\{.*\})\s*$")
METRIC_KV = re.compile(r"^\s*mdlog:\s*(.+)$", re.I)


def parse_metric_line(line: str) -> dict | None:
    m = METRIC_JSON.match(line)
    if m:
        try:
            d = json.loads(m.group(1))
            return {k: v for k, v in d.items() if isinstance(v, (int, float, str, bool))}
        except Exception:
            return None
    m = METRIC_KV.match(line)
    if m:
        out = {}
        for kv in re.findall(r"([\w.\-/]+)\s*=\s*([^\s,]+)", m.group(1)):
            k, v = kv
            try:
                out[k] = float(v) if re.match(r"^-?\d+(\.\d+)?(e-?\d+)?$", v, re.I) else v
            except ValueError:
                out[k] = v
        return out or None
    return None


class Experiment:
    """実験 1 回分の記録。with 文で使うと、終わったときに自動で結果を書き込む"""

    def __init__(self, title: str, project: str | None = None, params: dict | None = None, purpose: str = "",
                 tags=None, vault: str | None = None, command: str | None = None, cwd: str | None = None):
        self.vault = find_vault(vault)
        if self.vault is None:
            raise RuntimeError("保管庫が見つかりません。--vault か環境変数 MDNOTE_VAULT で指定してください")
        self.title = title
        self.project = project
        self.params = dict(params or {})
        self.purpose = purpose
        self.tags = list(tags or [])
        self.command = command
        self.cwd = cwd or os.getcwd()
        self.git = git_info(self.cwd)
        self.history: list[dict] = []
        self.last: dict = {}
        self.best: dict = {}
        self.notes: list[str] = []
        self.artifacts: list[str] = []
        self.tail: deque[str] = deque(maxlen=MAX_TAIL_LINES)
        self.start = time.time()
        self.status = "running"
        self.exit_code: int | None = None
        self.rel = unique_rel(self.vault, EXPERIMENT_FOLDER, slug(f"{ymd()}_{title}"))
        self.attach_dir = f"{ATTACH_FOLDER}/{Path(self.rel).stem}"
        if self.git.get("dirty"):
            diff = git_diff(self.cwd)
            if diff:
                self._save_attachment_text("changes.diff", redact(diff))
        self.write()

    # --- 記録 ---
    def param(self, **kw):
        self.params.update(kw)

    def log(self, **metrics):
        row = {k: v for k, v in metrics.items() if isinstance(v, (int, float, str, bool))}
        if not row:
            return
        self.history.append(row)
        for k, v in row.items():
            self.last[k] = v
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                lo = any(w in k.lower() for w in ("loss", "err", "rmse", "mae", "time"))
                cur = self.best.get(k)
                if cur is None or (v < cur if lo else v > cur):
                    self.best[k] = v
        if len(self.history) % 50 == 0:
            self.write()

    def note(self, text: str):
        self.notes.append(str(text))

    def artifact(self, pattern: str):
        for f in sorted(glob.glob(pattern, recursive=True)):
            p = Path(f)
            if not p.is_file() or p.stat().st_size > MAX_ARTIFACT_BYTES or p.name.startswith("."):
                continue
            rel = unique_rel(self.vault, self.attach_dir, slug(p.stem), p.suffix.lower())
            dest = safe_path(self.vault, rel)
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(p, dest)
            self.artifacts.append(rel)

    def _save_attachment_text(self, name: str, text: str):
        rel = f"{self.attach_dir}/{name}"
        dest = safe_path(self.vault, rel)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(text, "utf-8")
        self.artifacts.append(rel)

    # --- 書き出し ---
    def render(self) -> str:
        dur = time.time() - self.start
        fm = frontmatter({
            "type": "experiment",
            "status": self.status,
            "date": ymd(dt.datetime.fromtimestamp(self.start)),
            "project": link(self.project),
            "hypothesis": redact(self.purpose),
            "data_path": "",
            "command": redact(self.command) if self.command else None,
            "git_commit": self.git.get("commit"),
            "git_branch": self.git.get("branch"),
            "git_dirty": self.git.get("dirty") if self.git else None,
            "duration": f"{int(dur // 60)}分{int(dur % 60)}秒",
            "exit_code": self.exit_code,
            "host": socket.gethostname(),
            "source": "mdlog",
            "tags": ["auto-log", *self.tags],
        })
        metrics_rows = []
        for k, v in self.last.items():
            metrics_rows.append([k, v, self.best.get(k, ""), sum(1 for h in self.history if k in h)])
        body = [
            f"# {self.title}",
            "",
            "## 目的・仮説",
            redact(self.purpose),
            "",
            "## 条件・設定",
            md_table([[k, json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else v] for k, v in self.params.items()], ["項目", "値"]),
            AUTO_START,
            "## 実行",
            fence(redact(self.command), "bash") if self.command else "",
            f"- 場所: `{self.cwd}`",
            f"- git: `{self.git.get('branch')}@{self.git.get('commit')}`" + ("（未コミットの変更あり → changes.diff）" if self.git.get("dirty") else "") if self.git else "- git: なし",
            f"- 環境: Python {platform.python_version()} / {platform.platform()}",
            f"- 状態: **{self.status}**" + (f"（終了コード {self.exit_code}）" if self.exit_code is not None else ""),
            "",
            "## 結果",
            md_table(metrics_rows, ["指標", "最後の値", "最良の値", "記録回数"]) if metrics_rows else "（指標の記録なし）",
            "",
        ]
        if self.history:
            csv_lines = []
            keys = sorted({k for h in self.history for k in h})
            csv_lines.append(",".join(keys))
            for h in self.history[-5000:]:
                csv_lines.append(",".join(str(h.get(k, "")) for k in keys))
            name = "metrics.csv"
            rel = f"{self.attach_dir}/{name}"
            dest = safe_path(self.vault, rel)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text("\n".join(csv_lines) + "\n", "utf-8")
            if rel not in self.artifacts:
                self.artifacts.append(rel)
        if self.artifacts:
            body.append("## 生成物")
            for a in self.artifacts:
                body.append(f"![[{a}]]" if re.search(r"\.(png|jpe?g|gif|webp|svg)$", a, re.I) else f"- [[{a}]]")
            body.append("")
        if self.tail:
            body += ["<details><summary>出力の末尾（最大 200 行）</summary>", "", fence(redact("\n".join(self.tail))), "", "</details>", ""]
        body += [AUTO_END, "", "## 考察", redact("\n\n".join(self.notes)), "", "## 次の実験", "- [ ] ", ""]
        text = fm + "\n".join(x for i, x in enumerate(body) if not (x == "" and i > 0 and body[i - 1] == ""))
        return text

    def write(self):
        dest = safe_path(self.vault, self.rel)
        dest.parent.mkdir(parents=True, exist_ok=True)
        fresh = self.render()
        if dest.exists():
            cur = dest.read_text("utf-8")
            # 自分で書いた考察などは残し、自動の部分と実行結果のプロパティだけ最新にする
            fresh = merge_frontmatter(replace_auto(cur, fresh), fresh)
        dest.write_text(fresh, "utf-8")

    def finish(self, status: str = "done", exit_code: int | None = None):
        self.status = status
        self.exit_code = exit_code
        self.write()
        return self.rel

    def __enter__(self):
        return self

    def __exit__(self, et, ev, tb):
        if et is not None:
            self.tail.append(f"{et.__name__}: {ev}")
        self.finish("failed" if et else "done")
        return False


def cmd_run(args):
    cmd = args.command
    if cmd and cmd[0] == "--":
        cmd = cmd[1:]
    if not cmd:
        print("使い方: mdlog run [--title T] [--project P] -- python train.py ...", file=sys.stderr)
        return 2
    if Path(".mdlog-ignore").exists() or os.environ.get("MDLOG_DISABLE"):
        return subprocess.call(cmd)
    params = {}
    for kv in args.param or []:
        if "=" in kv:
            k, v = kv.split("=", 1)
            params[k] = v
    title = args.title or " ".join(Path(cmd[0]).name if i == 0 else c for i, c in enumerate(cmd[:4]))
    try:
        ex = Experiment(title, project=args.project, params=params, purpose=args.purpose or "", tags=args.tag, vault=args.vault, command=" ".join(cmd))
    except Exception as e:
        print(f"[mdlog] 記録を始められませんでした（実行はします）: {e}", file=sys.stderr)
        return subprocess.call(cmd)
    print(f"[mdlog] 記録中: {ex.rel}", file=sys.stderr)
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, bufsize=1, text=True, errors="replace")
    except FileNotFoundError as e:
        ex.tail.append(str(e))
        ex.finish("failed", 127)
        print(f"[mdlog] 実行できませんでした: {e}", file=sys.stderr)
        return 127
    last_write = time.time()
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            sys.stdout.write(line)
            sys.stdout.flush()
            ex.tail.append(line.rstrip("\n"))
            m = parse_metric_line(line)
            if m:
                ex.log(**m)
            if time.time() - last_write > 30:  # 長い実験は 30 秒ごとに途中経過を書く
                ex.write()
                last_write = time.time()
        code = proc.wait()
    except KeyboardInterrupt:
        proc.terminate()
        code = proc.wait()
        ex.tail.append("（中断されました）")
    for pat in args.artifact or []:
        ex.artifact(pat)
    rel = ex.finish("done" if code == 0 else "failed", code)
    print(f"[mdlog] 記録しました: {rel}", file=sys.stderr)
    return code


# ---------------------------------------------------------------------------
# AI との対話ログ（全記録 と まとめ の 2 つに分けて、会話ごとに上書き更新する）
# ---------------------------------------------------------------------------
AILOG_FULL = "10_Research/AI-Logs/全記録"
AILOG_SUM = "10_Research/AI-Logs/まとめ"
SUMMARY_MARK = "<!-- ailog:summary -->"
AI_AUTO_KEYS = ("date_end", "turns", "model", "git_branch", "host", "updated", "tool_calls", "files_changed")
EDIT_TOOLS = ("Edit", "MultiEdit", "Write", "NotebookEdit")
SKIP_USER_PREFIX = ("<command-", "<local-command", "<system-reminder", "Caveat: The messages below")
STATE_DIR = Path.home() / ".mdlog"
AILOG_CONFIG = Path.home() / ".config" / "mdnote" / "ailog.json"


def to_local(v) -> dt.datetime | None:
    """ISO 文字列（UTC の Z 付きも可）や UNIX 時刻を、この PC の時刻に直す"""
    try:
        if v is None or v == "":
            return None
        if isinstance(v, (int, float)):
            return dt.datetime.fromtimestamp(float(v))
        s = str(v).strip()
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        s = re.sub(r"(\.\d{6})\d+", r"\1", s)
        d = dt.datetime.fromisoformat(s)
        if d.tzinfo is not None:
            d = d.astimezone().replace(tzinfo=None)
        return d
    except Exception:
        return None


def fmt_time(d: dt.datetime | None, with_date=True) -> str:
    if not d:
        return ""
    return d.strftime("%m/%d %H:%M" if with_date else "%H:%M")


# Claude Code や VS Code が自分の発言に自動で付け足すもの（本人の発言ではない）
STRIP_REMINDER = re.compile(
    r"<(system-reminder|ide_opened_file|ide_selection|ide_diagnostics|user-prompt-submit-hook|"
    r"local-command-stdout|local-command-stderr|local-command-caveat|command-message|command-name|command-args)>[\s\S]*?</\1>"
)
TASK_NOTE = re.compile(r"<task-notification>([\s\S]*?)</task-notification>")
INTERRUPT = re.compile(r"^\[Request interrupted by user[^\]]*\]$")


def clean_user_text(text: str) -> str:
    return STRIP_REMINDER.sub("", TASK_NOTE.sub("", text or "")).strip()


def _tool_brief(name: str, inp: dict) -> tuple[str, str | None]:
    """ツール呼び出しを 1 行にする。編集なら変更したファイルも返す"""
    inp = inp if isinstance(inp, dict) else {}
    f = inp.get("file_path") or inp.get("notebook_path") or inp.get("path")
    if name in EDIT_TOOLS and f:
        return f"{name} → {f}", str(f)
    brief = inp.get("command") or f or inp.get("pattern") or inp.get("url") or inp.get("query") or inp.get("description") or inp.get("subject")
    if not brief:
        brief = json.dumps(inp, ensure_ascii=False)
    brief = " ".join(str(brief).split())
    return f"{name} → {brief[:160]}", None


def _blocks(content) -> list:
    if isinstance(content, str):
        return [{"type": "text", "text": content}]
    return [c for c in (content or []) if isinstance(c, dict)]


def parse_claude_code(path: Path) -> tuple[dict, list]:
    """Claude Code の会話記録（~/.claude/projects/<フォルダ>/<セッション>.jsonl）を読む

    turns は {"role": user|assistant|tool|event, "text", "at"(datetime), ...}。
    サブエージェント（isSidechain）は本筋に含めず、件数だけ数える。
    """
    turns, meta = [], {"tool": "claude-code", "sidechains": 0}
    titles = {}
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            try:
                rec = json.loads(line)
            except Exception:
                continue
            typ = rec.get("type")
            if typ == "summary" and rec.get("summary"):
                titles["summary"] = rec["summary"]
            if typ == "custom-title" and rec.get("customTitle"):
                titles["custom"] = rec["customTitle"]
            if typ not in ("user", "assistant") or rec.get("isMeta"):
                continue
            if rec.get("isSidechain"):
                meta["sidechains"] += 1
                continue
            meta.setdefault("cwd", rec.get("cwd"))
            meta.setdefault("session_id", rec.get("sessionId"))
            if rec.get("gitBranch"):
                meta["git_branch"] = rec.get("gitBranch")
            at = to_local(rec.get("timestamp"))
            if at:
                meta.setdefault("start", at)
                meta["end"] = at
            msg = rec.get("message") or {}
            if msg.get("model") and not str(msg["model"]).startswith("<"):
                meta["model"] = msg["model"]
            if rec.get("isCompactSummary"):
                turns.append({"role": "event", "text": "ここで会話が自動で圧縮されました（それより前の内容は、Claude には要約だけが渡っています）", "at": at})
                continue
            role = msg.get("role", typ)
            texts = []
            for c in _blocks(msg.get("content")):
                t = c.get("type")
                if t == "text":
                    texts.append(c.get("text", ""))
                elif t == "tool_use":
                    brief, edited = _tool_brief(c.get("name", ""), c.get("input", {}))
                    turns.append({"role": "tool", "name": c.get("name", ""), "text": brief, "file": edited, "at": at,
                                  "detail": json.dumps(c.get("input", {}), ensure_ascii=False, indent=1)[:3000]})
                elif t == "tool_result":
                    body = c.get("content")
                    if isinstance(body, list):
                        body = "\n".join(x.get("text", "") for x in body if isinstance(x, dict))
                    turns.append({"role": "result", "text": str(body or "")[:2000], "error": bool(c.get("is_error")), "at": at})
            text = "\n".join(texts)
            if role == "user":
                for tn in TASK_NOTE.findall(text):
                    sm = re.search(r"<summary>([\s\S]*?)</summary>", tn)
                    turns.append({"role": "event", "text": "バックグラウンドの作業から通知: " + headline(sm.group(1) if sm else tn, 120), "at": at})
                cm = re.search(r"<command-name>\s*(/?[^<\s]+)\s*</command-name>", text)
                if cm:
                    args_m = re.search(r"<command-args>([\s\S]*?)</command-args>", text)
                    name = cm.group(1) if cm.group(1).startswith("/") else "/" + cm.group(1)
                    turns.append({"role": "command", "text": (name + " " + (args_m.group(1).strip() if args_m else "")).strip(), "at": at})
                    continue
                text = clean_user_text(text)
                if INTERRUPT.match(text):
                    turns.append({"role": "event", "text": "（自分で AI の作業を中断）", "at": at})
                    continue
                if not text or text.lstrip().startswith(SKIP_USER_PREFIX):
                    continue
            if text.strip():
                turns.append({"role": role, "text": text.strip(), "at": at})
    cwd = meta.get("cwd") or ""
    meta["repo"] = Path(cwd).name if cwd else path.parent.name
    meta["tags"] = [f"repo/{slug(meta['repo'], 40).replace(' ', '-')}"]
    first = next((x["text"] for x in turns if x["role"] == "user"), "")
    meta["title"] = titles.get("custom") or titles.get("summary") or (headline(first, 40, one_line=True) if first else "Claude Code のセッション")
    return meta, turns


def headline(text: str, n: int = 200, one_line: bool = False) -> str:
    """長い文章から、最初の意味のある数行を 1 行にまとめる（コードの囲みや見出し記号は外す）"""
    lines = []
    for raw in (text or "").splitlines():
        s = raw.strip()
        if not s or s.startswith(("```", "~~~", "<!--", "---", "|---", "| ---")):
            continue
        s = re.sub(r"^#+\s*|^>\s*|^[-*]\s+|\*\*", "", s).strip()
        if s:
            lines.append(s)
        if one_line and lines:
            break
        if sum(len(x) for x in lines) >= n:
            break
    out = " / ".join(lines)
    return out if len(out) <= n else out[: n - 1] + "…"


def first_paragraph(text: str, n: int = 400) -> str:
    paras = [p for p in re.split(r"\n\s*\n", text or "") if p.strip() and not p.strip().startswith(("```", SUMMARY_MARK))]
    return headline(paras[0] if paras else "", n)


def exchanges_of(turns: list) -> list:
    """自分の発言 1 回と、それに続く AI の返答・ツールを「往復」としてまとめる"""
    ex = []
    cur = None
    for t in turns:
        if t["role"] in ("user", "command") or cur is None:
            cur = {"user": t if t["role"] in ("user", "command") else None, "items": [], "at": t.get("at")}
            ex.append(cur)
            if t["role"] in ("user", "command"):
                continue
        cur["items"].append(t)
    for e in ex:
        texts = [i for i in e["items"] if i["role"] == "assistant" and SUMMARY_MARK not in i["text"]]
        e["final"] = texts[-1]["text"] if texts else ""
        e["files"] = list(dict.fromkeys(i["file"] for i in e["items"] if i.get("file")))
        e["tools"] = sum(1 for i in e["items"] if i["role"] == "tool")
    return ex


def find_ai_summary(turns: list) -> str:
    """AI に /ailog-summary で書かせた要約（目印つき）の最新版を取り出す"""
    for t in reversed(turns):
        if t["role"] == "assistant" and SUMMARY_MARK in t["text"]:
            return t["text"].split(SUMMARY_MARK, 1)[1].strip()
    return ""


def quote(text: str) -> str:
    return "\n".join(("> " + l) if l.strip() else ">" for l in (text or "").split("\n"))


def render_full(meta: dict, ex: list, sum_name: str, tools_mode: str = "brief") -> str:
    out = []
    for i, e in enumerate(ex, 1):
        out += [f"## 往復 {i}", ""]
        if e["user"] and e["user"]["role"] == "command":
            out += [f"> [!abstract] ⌨️ コマンド `{e['user']['text']}` · {fmt_time(e['user'].get('at'))}", ""]
        elif e["user"]:
            out += [f"> [!question] 👤 自分 · {fmt_time(e['user'].get('at'))}", quote(redact(e["user"]["text"])), ""]
        buf = []

        def flush():
            if not any(b["role"] == "tool" for b in buf) or tools_mode == "none":
                buf.clear()
                return
            n_edit = sum(1 for b in buf if b.get("file"))
            out.append(f"> [!example]- 🔧 ツール {sum(1 for b in buf if b['role'] == 'tool')} 件" + (f"（ファイル変更 {n_edit} 件）" if n_edit else ""))
            for b in buf:
                if b["role"] == "tool":
                    out.append("> - " + redact(b["text"]).replace("\n", " "))
                elif tools_mode == "full" and b["role"] == "result":
                    out.append(quote(fence(redact(b["text"])[:1500])))
            out.append("")
            buf.clear()

        for it in e["items"]:
            if it["role"] in ("tool", "result"):
                buf.append(it)
            elif it["role"] == "assistant":
                flush()
                out += [f"> [!note] 🤖 AI · {fmt_time(it.get('at'), with_date=False)}", quote(redact(it["text"])), ""]
            elif it["role"] == "event":
                flush()
                out += [f"> [!warning] {it['text']}", ""]
        flush()
    head = [
        f"# 全記録：{meta.get('title')}",
        "",
        f"まとめ → [[{sum_name}]]",
        "",
        AUTO_START,
        "",
    ]
    return head + out + [AUTO_END, ""]


def render_summary(meta: dict, ex: list, full_name: str, ai_summary: str) -> list:
    files = {}
    for e in ex:
        for f in e["files"]:
            files[f] = files.get(f, 0) + 1
    n_tools = sum(e["tools"] for e in ex)
    period = f"{fmt_time(meta.get('start'))} 〜 {fmt_time(meta.get('end'))}" if meta.get("start") else ""
    rows = [(k, v) for k, v in [
        ("ツール", meta.get("tool")), ("場所", meta.get("host") or "この PC"), ("リポジトリ", meta.get("repo")),
        ("ブランチ", meta.get("git_branch")), ("モデル", meta.get("model")), ("期間", period),
        ("往復", sum(1 for e in ex if e["user"] and e["user"]["role"] == "user")), ("ツール実行", n_tools), ("変更したファイル", len(files)),
        ("サブエージェントの記録", meta.get("sidechains") or None),
    ] if v not in (None, "")]
    out = [
        f"# まとめ：{meta.get('title')}",
        "",
        "## メモ",
        "（ここは自由に書けます。自動更新でも消えません）",
        "",
        AUTO_START,
        "## 概要",
        "",
        md_table(rows, ["項目", "内容"]),
        f"全文 → [[{full_name}]]",
        "",
        "## AI による要約",
        "",
        redact(ai_summary) if ai_summary else "（まだありません。Claude Code で `/ailog-summary` を実行すると、ここに入ります）",
        "",
        "## 自分の指示・判断と、その結果",
        "",
    ]
    for i, e in enumerate(ex, 1):
        if not e["user"] or e["user"]["role"] != "user":
            continue
        out.append(f"### {i}. {fmt_time(e['user'].get('at'))}")
        out.append(f"- **指示:** {redact(headline(e['user']['text'], 240))}　[[{full_name}#往復 {i}|全文]]")
        if e["final"]:
            out.append(f"- **結果:** {redact(first_paragraph(e['final'], 360))}")
        if e["files"]:
            shown = ", ".join(f"`{Path(f).name}`" for f in e["files"][:8])
            out.append(f"- **変更:** {shown}" + (f" ほか {len(e['files']) - 8} 件" if len(e["files"]) > 8 else ""))
        out.append("")
    if files:
        out += ["## 変更したファイル", ""]
        cwd = (meta.get("cwd") or "").rstrip("/")
        rel = lambda f: f[len(cwd) + 1:] if cwd and f.startswith(cwd + "/") else f
        out += [f"- `{rel(f)}`" + (f"（{n} 回）" if n > 1 else "") for f, n in sorted(files.items())]
        out.append("")
    out += [AUTO_END, ""]
    return out


def _find_by_key(vault: Path, folder: str, key: str) -> Path | None:
    fdir = safe_path(vault, folder)
    if not fdir.is_dir():
        return None
    pat = re.compile(rf"(?m)^(session_id|source_id): \"?{re.escape(key)}\"?$")
    for p in fdir.glob("*.md"):
        try:
            with open(p, encoding="utf-8") as fh:
                head = fh.read(3000)
        except Exception:
            continue
        if pat.search(head.split("\n---", 1)[0] if head.startswith("---") else ""):
            return p
    return None


AUTO_NAME = re.compile(r"^\d{4}-\d{2}-\d{2} .* (全記録|まとめ)$")


def write_ai_log(vault: Path, meta: dict, turns: list, key: str, tools_mode: str = "brief", rename: bool = False) -> tuple[str, str]:
    """会話 1 つを「全記録」と「まとめ」の 2 ノートにする。同じ会話（key）なら作り直さず更新する

    rename=True のときは、自動で付けた名前のノートを、新しい題名に合わせて付け直す
    """
    ex = exchanges_of(turns)
    full_p = _find_by_key(vault, AILOG_FULL, key)
    sum_p = _find_by_key(vault, AILOG_SUM, key)
    date = (meta.get("start") or dt.datetime.now()).strftime("%Y-%m-%d")
    if rename and full_p and sum_p and AUTO_NAME.match(full_p.stem) and AUTO_NAME.match(sum_p.stem):
        want = slug(f"{date} {meta.get('repo') or meta.get('tool')} {meta.get('title')}", 70)
        if not (full_p.stem.startswith(want) and sum_p.stem.startswith(want)):
            old_full, old_sum = full_p, sum_p
            i = 0
            while True:
                b = want if i == 0 else f"{want} {i}"
                nf, ns = safe_path(vault, f"{AILOG_FULL}/{b} 全記録.md"), safe_path(vault, f"{AILOG_SUM}/{b} まとめ.md")
                if not nf.exists() and not ns.exists():
                    break
                i += 1
            old_full.rename(nf)
            old_sum.rename(ns)
            full_p, sum_p = nf, ns
    if full_p is None or sum_p is None:
        base = slug(f"{date} {meta.get('repo') or meta.get('tool')} {meta.get('title')}", 70)
        i = 0
        while True:
            b = base if i == 0 else f"{base} {i}"
            f_rel, s_rel = f"{AILOG_FULL}/{b} 全記録.md", f"{AILOG_SUM}/{b} まとめ.md"
            if (full_p or not safe_path(vault, f_rel).exists()) and (sum_p or not safe_path(vault, s_rel).exists()):
                break
            i += 1
        full_p = full_p or safe_path(vault, f_rel)
        sum_p = sum_p or safe_path(vault, s_rel)
    full_name, sum_name = full_p.stem, sum_p.stem
    key_field = "session_id" if meta.get("tool") == "claude-code" else "source_id"
    files_changed = len({f for e in ex for f in e["files"]})
    common = {
        "tool": meta.get("tool"),
        "date": date,
        "date_end": meta["end"].strftime("%Y-%m-%d") if meta.get("end") else None,
        "repo": meta.get("repo"),
        "host": meta.get("host"),
        "model": meta.get("model"),
        "git_branch": meta.get("git_branch"),
        "turns": sum(1 for e in ex if e["user"] and e["user"]["role"] == "user"),
        "updated": dt.datetime.now().strftime("%Y-%m-%d %H:%M"),
    }
    proj = ""
    try:
        import research_digest

        name = research_digest.project_for_repo(vault, meta.get("repo") or "")
        proj = f"[[{name}]]" if name else ""
    except Exception:
        pass
    fm_full = frontmatter({"type": "ai-log-full", **common, "project": proj, "summary": f"[[{sum_name}]]", key_field: key, "tags": ["ai-log", *meta.get("tags", [])]})
    fm_sum = frontmatter({"type": "ai-summary", **common, "tool_calls": sum(e["tools"] for e in ex), "files_changed": files_changed,
                          "project": proj, "full": f"[[{full_name}]]", key_field: key, "tags": ["ai-summary", *meta.get("tags", [])]})
    fresh_full = fm_full + "\n".join(render_full(meta, ex, sum_name, tools_mode))
    fresh_sum = fm_sum + "\n".join(render_summary(meta, ex, full_name, find_ai_summary(turns)))
    for p, fresh in ((full_p, fresh_full), (sum_p, fresh_sum)):
        p.parent.mkdir(parents=True, exist_ok=True)
        if p.exists():
            cur = p.read_text("utf-8")
            new = merge_frontmatter(replace_auto(cur, fresh), fresh, AI_AUTO_KEYS)
            if proj:  # 研究テーマが空のままなら、あとから repos で決まったテーマを入れる（自分で入れた値は変えない）
                new = re.sub(r'(?m)^project:\s*(""|\'\')?\s*$', f'project: "{proj}"', new, count=1)
            if new != cur:
                p.write_text(new, "utf-8")
        else:
            p.write_text(fresh, "utf-8")
    return str(full_p.relative_to(vault)), str(sum_p.relative_to(vault))


def cmd_hook_claude_code(args):
    """この PC で動く Claude Code の Stop フックから呼ばれる。失敗しても Claude Code を止めない"""
    try:
        data = json.loads(sys.stdin.read() or "{}")
        tp = data.get("transcript_path")
        cwd = data.get("cwd") or os.getcwd()
        if not tp or os.environ.get("MDLOG_DISABLE") or Path(cwd, ".mdlog-ignore").exists():
            return 0
        p = Path(os.path.expanduser(tp))
        if not p.exists():
            return 0
        vault = find_vault(args.vault)
        if not vault:
            return 0
        meta, turns = parse_claude_code(p)
        if not any(t["role"] == "user" for t in turns):
            return 0
        key = data.get("session_id") or meta.get("session_id") or p.stem
        write_ai_log(vault, meta, turns, key, load_ailog_config().get("tools", "brief"))
    except Exception as e:  # noqa: BLE001
        print(f"[mdlog] {e}", file=sys.stderr)
    return 0


def _since_ok(date: str, since: str | None) -> bool:
    return not since or (date or "") >= since


def _import_transcripts(vault: Path, paths, host=None, since=None, tools_mode="brief", quiet=False, rename=False) -> int:
    n = 0
    for p in paths:
        try:
            meta, turns = parse_claude_code(p)
        except Exception as e:  # noqa: BLE001
            print(f"  読めませんでした: {p.name}（{e}）", file=sys.stderr)
            continue
        if not any(t["role"] == "user" for t in turns):
            continue
        if since and meta.get("end") and meta["end"].strftime("%Y-%m-%d") < since:
            continue
        if host:
            meta["host"] = host
        key = meta.get("session_id") or p.stem
        f_rel, s_rel = write_ai_log(vault, meta, turns, key, tools_mode, rename=rename)
        n += 1
        if not quiet:
            print(f"  {s_rel}")
    return n


def cmd_import_claude_code(args):
    vault = find_vault(args.vault)
    if not vault:
        print("保管庫が見つかりません", file=sys.stderr)
        return 1
    root = Path(os.path.expanduser(args.file)) if args.file else Path.home() / ".claude" / "projects"
    paths = [root] if root.is_file() else [p for p in sorted(root.glob("*/*.jsonl")) if not args.project or args.project.lower() in p.parent.name.lower()]
    n = _import_transcripts(vault, paths, since=args.since, tools_mode=args.tools or load_ailog_config().get("tools", "brief"))
    print(f"{n} 件の会話を取り込みました")
    return 0


# --- サーバー（ssh 先）で動く Claude Code の記録を取りに行く ---
def load_ailog_config() -> dict:
    try:
        return json.loads(AILOG_CONFIG.read_text("utf-8"))
    except Exception:
        return {}


def _host_dir(host: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", host)


SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=10"]
REMOTE_LIST = (
    'cd ~/.claude/projects 2>/dev/null || exit 0; '
    'find . -mindepth 2 -maxdepth 2 -name "*.jsonl" -printf "%T@\\t%s\\t%P\\n"'
)


def _ssh(host: str, cmd: str, data: bytes | None = None, timeout=300, interactive=False) -> bytes:
    """interactive=True のときはパスワードを聞く。1 回入れれば、続く接続（2 分以内）は同じ接続を使い回す"""
    if interactive:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        os.chmod(STATE_DIR, 0o700)
        opts = ["-o", "ConnectTimeout=20", "-o", "ServerAliveInterval=10", "-o", "ControlMaster=auto",
                "-o", f"ControlPath={STATE_DIR}/cm-%C", "-o", "ControlPersist=120"]
    else:
        opts = SSH_OPTS
    r = subprocess.run(["ssh", *opts, host, cmd], input=data, capture_output=True, timeout=timeout)
    if r.returncode != 0:
        msg = r.stderr.decode("utf-8", "replace").strip().splitlines()
        raise RuntimeError(msg[-1] if msg else f"ssh の終了コード {r.returncode}")
    return r.stdout


def pull_host(vault: Path, host: str, projects: list, days: int, tools_mode: str, state: dict, quiet=False, interactive=False) -> int:
    import io
    import tarfile

    listing = _ssh(host, REMOTE_LIST, timeout=120, interactive=interactive).decode("utf-8", "replace")
    hstate = state.setdefault(host, {})
    done = state.setdefault("_summary_command", [])
    if host not in done:  # 初回だけ、サーバーの Claude Code に /ailog-summary を入れる
        try:
            _ssh(host, "mkdir -p ~/.claude/commands && cat > ~/.claude/commands/ailog-summary.md", data=SUMMARY_COMMAND.encode(), timeout=60, interactive=interactive)
            done.append(host)
            if not quiet:
                print(f"  {host} の Claude Code に /ailog-summary を入れました")
        except Exception:
            pass
    cutoff = time.time() - days * 86400 if days else 0
    want = []
    for line in listing.splitlines():
        parts = line.split("\t")
        if len(parts) != 3:
            continue
        mtime, size, rel = float(parts[0]), int(parts[1]), parts[2]
        if rel.count("/") != 1 or ".." in rel or not rel.endswith(".jsonl"):
            continue
        if projects and not any(p.lower() in rel.split("/")[0].lower() for p in projects):
            continue
        if mtime < cutoff and rel not in hstate:
            continue
        if hstate.get(rel) == [mtime, size]:
            continue
        want.append((rel, mtime, size))
    if not want:
        return 0
    mirror = STATE_DIR / "remote" / _host_dir(host)
    raw = _ssh(host, "cd ~/.claude/projects && tar -cf - --null -T -", data=b"\0".join(r.encode() for r, _, _ in want), timeout=600, interactive=interactive)
    names = {r for r, _, _ in want}
    got = []
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as tf:
        for m in tf.getmembers():
            name = m.name[2:] if m.name.startswith("./") else m.name
            if name not in names or not m.isfile():
                continue  # 頼んだファイル以外は書かない
            dest = (mirror / name).resolve()
            dest.relative_to(mirror.resolve())
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(tf.extractfile(m).read())
            got.append(dest)
    n = _import_transcripts(vault, got, host=host, tools_mode=tools_mode, quiet=quiet)
    for rel, mtime, size in want:
        if (mirror / rel).exists():
            hstate[rel] = [mtime, size]
    return n


def cmd_pull(args):
    cfg = load_ailog_config()
    vault = find_vault(args.vault or cfg.get("vault"))
    if not vault:
        print("保管庫が見つかりません（--vault で指定）", file=sys.stderr)
        return 1
    hosts = args.host or cfg.get("hosts") or []
    projects = args.project or cfg.get("projects") or []
    days = args.days if args.days is not None else cfg.get("days", 14)
    tools_mode = args.tools or cfg.get("tools", "brief")
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(STATE_DIR, 0o700)
    state_p = STATE_DIR / "pull-state.json"
    try:
        state = json.loads(state_p.read_text("utf-8"))
    except Exception:
        state = {}
    code = 0
    stamp = dt.datetime.now().strftime("%Y-%m-%d %H:%M")
    if args.rebuild:
        # サーバーにはつながず、前に取ってきた控え（~/.mdlog/remote）からノートを作り直す
        n = 0
        for host in hosts:
            mirror = STATE_DIR / "remote" / _host_dir(host)
            paths = [p for p in sorted(mirror.glob("*/*.jsonl")) if not projects or any(x.lower() in p.parent.name.lower() for x in projects)]
            n += _import_transcripts(vault, paths, host=host, tools_mode=tools_mode, quiet=args.quiet, rename=True)
        print(f"[{stamp}] 控えから {n} 件の会話を作り直しました（サーバーには接続していません）")
        return 0
    for host in hosts:
        try:
            if args.ask_password and not args.quiet:
                print(f"{host} に接続します（パスワードを聞かれたら入力してください。入力中の文字は表示されません）")
            n = pull_host(vault, host, projects, days, tools_mode, state, quiet=args.quiet, interactive=args.ask_password)
            print(f"[{stamp}] {host}: {n} 件の会話を更新しました")
        except Exception as e:  # noqa: BLE001
            hint = "VPN につながっているか、ユーザー名（例: user@gpu-server）とパスワードを確認してください" if args.ask_password else "ネットワークや ssh の鍵を確認してください。次回また試します"
            print(f"[{stamp}] {host}: 取得できませんでした（{e}）。{hint}", file=sys.stderr)
            code = 1
    if args.local or cfg.get("local"):
        root = Path.home() / ".claude" / "projects"
        lst = state.setdefault("_local", {})
        paths = []
        for p in sorted(root.glob("*/*.jsonl")):
            st = p.stat()
            k = str(p.relative_to(root))
            if lst.get(k) != [st.st_mtime, st.st_size] and (not projects or any(x.lower() in p.parent.name.lower() for x in projects)):
                paths.append(p)
                lst[k] = [st.st_mtime, st.st_size]
        n = _import_transcripts(vault, paths, tools_mode=tools_mode, quiet=args.quiet)
        print(f"[{stamp}] この PC: {n} 件の会話を更新しました")
    state_p.write_text(json.dumps(state, ensure_ascii=False), "utf-8")
    return code


SUMMARY_COMMAND = """---
description: この会話の要約を作り、保管庫の「まとめ」ノートに入れる
---
この会話（セッション）全体を、あとで研究ノートとして読み返せるように日本語で要約してください。
ファイルは作らず、ツールも使わず、返答として次の形式だけを出力してください（1 行目の目印は必ず残す）。

<!-- ailog:summary -->
**目的:** （1〜2 文）

**決まったこと・承認したこと**
-

**実施したこと**（変更したファイル・実行したコマンド・作った成果物）
-

**結果・数値**（テスト件数、実験結果、ハッシュなど、あとで照合が要るものは正確に）
-

**未解決・次にやること**
-

**注意・リスク**
-

$ARGUMENTS
"""

PLIST = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{python}</string>
    <string>{script}</string>
    <string>pull</string>
    <string>--quiet</string>
  </array>
  <key>StartInterval</key><integer>{interval}</integer>
  <key>RunAtLoad</key><true/>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>{log}</string>
  <key>StandardErrorPath</key><string>{log}</string>
</dict>
</plist>
"""
LAUNCH_LABEL = "local.mdnote.ailog-pull"


def cmd_schedule(args):
    """設定を保存し、サーバーに /ailog-summary を入れ、Mac なら定期実行を登録する"""
    plist_p = Path.home() / "Library" / "LaunchAgents" / f"{LAUNCH_LABEL}.plist"
    if args.remove:
        if plist_p.exists():
            subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}", str(plist_p)], capture_output=True)
            plist_p.unlink()
        print("定期実行を止めました（取り込み済みのノートはそのまま残ります）")
        return 0
    cfg = load_ailog_config()
    vault = find_vault(args.vault or cfg.get("vault"))
    if not vault:
        print("保管庫が見つかりません（--vault で指定）", file=sys.stderr)
        return 1
    hosts = args.host or cfg.get("hosts") or []
    if args.manual:
        return _setup_manual(args, cfg, vault, hosts, plist_p)
    for h in hosts:
        print(f"{h} に ssh で接続できるか確かめます…")
        try:
            _ssh(h, "true", timeout=30)
        except Exception as e:  # noqa: BLE001
            print(f"  接続できませんでした: {e}\n  パスワードなしで入れるよう ssh の鍵を設定してから、もう一度実行してください（手順は 06_AI・実験ログ連携 にあります）", file=sys.stderr)
            return 1
        if not args.no_command:
            _ssh(h, "mkdir -p ~/.claude/commands && cat > ~/.claude/commands/ailog-summary.md", data=SUMMARY_COMMAND.encode(), timeout=30)
            print(f"  {h} の Claude Code に /ailog-summary を入れました")
    cfg.update({"vault": str(vault), "hosts": hosts, "projects": args.project or cfg.get("projects") or [],
                "days": args.days if args.days is not None else cfg.get("days", 14), "tools": args.tools or cfg.get("tools", "brief")})
    if args.local:
        cfg["local"] = True
    AILOG_CONFIG.parent.mkdir(parents=True, exist_ok=True)
    AILOG_CONFIG.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), "utf-8")
    print(f"設定を保存しました: {AILOG_CONFIG}")
    if platform.system() != "Darwin":
        print("Mac 以外なので定期実行は登録しません。cron などで `mdlog pull --quiet` を呼んでください")
        return 0
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    plist_p.parent.mkdir(parents=True, exist_ok=True)
    plist_p.write_text(PLIST.format(label=LAUNCH_LABEL, python=sys.executable, script=str(Path(__file__).resolve()),
                                    interval=max(5, args.every) * 60, log=str(STATE_DIR / "pull.log")), "utf-8")
    subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}", str(plist_p)], capture_output=True)
    r = subprocess.run(["launchctl", "bootstrap", f"gui/{os.getuid()}", str(plist_p)], capture_output=True, text=True)
    if r.returncode != 0:
        print(f"定期実行の登録に失敗しました: {r.stderr.strip()}", file=sys.stderr)
        return 1
    print(f"{args.every} 分ごとに取りに行くよう登録しました（今すぐ 1 回目を実行しています）。記録: {STATE_DIR / 'pull.log'}")
    return 0


MANUAL_SCRIPT = """#!/bin/zsh
# ダブルクリック（または Obsidian の「サーバーから AI ログを取得」）で、
# サーバーで動いた Claude Code の会話を保管庫に取り込む。VPN につないでから実行する。
echo "サーバーから AI ログを取り込みます（VPN につながっていないと失敗します）"
echo
{python} {script} pull --ask-password
echo
read -k 1 "?終わりました。何かキーを押すと閉じます"
echo
"""
MANUAL_NAME = "AIログを取得.command"


def _setup_manual(args, cfg, vault, hosts, plist_p) -> int:
    """定期実行はせず、自分で押したときだけ取りに行く（パスワード入力・VPN 前提）"""
    import shlex

    if not hosts:
        print("--host を指定してください（例: --host user@gpu-server）", file=sys.stderr)
        return 1
    if plist_p.exists():
        subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}", str(plist_p)], capture_output=True)
        plist_p.unlink()
        print("15 分ごとの自動取得は止めました")
    cfg.update({"vault": str(vault), "hosts": hosts, "projects": args.project or cfg.get("projects") or [],
                "days": args.days if args.days is not None else cfg.get("days", 14), "tools": args.tools or cfg.get("tools", "brief"), "manual": True})
    AILOG_CONFIG.parent.mkdir(parents=True, exist_ok=True)
    AILOG_CONFIG.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), "utf-8")
    cmd_p = vault.parent / MANUAL_NAME
    cmd_p.write_text(MANUAL_SCRIPT.format(python=shlex.quote(sys.executable), script=shlex.quote(str(Path(__file__).resolve()))), "utf-8")
    os.chmod(cmd_p, 0o755)
    print(f"設定を保存しました: {AILOG_CONFIG}")
    print(f"取得ボタンを作りました: {cmd_p}")
    print("使い方: VPN につないでから、このファイルをダブルクリック（または Obsidian で ⌘P →「サーバーから AI ログを取得」）。")
    print("        ターミナルが開いてパスワードを 1 回聞かれます。今すぐ試すなら: mdlog pull --ask-password")
    return 0


# --- ChatGPT / Claude.ai のデータエクスポート ---
def parse_chatgpt(data) -> list:
    convs = []
    for c in data if isinstance(data, list) else []:
        mapping = c.get("mapping") or {}
        node = c.get("current_node")
        chain = []
        seen = set()
        while node and node in mapping and node not in seen:
            seen.add(node)
            chain.append(mapping[node])
            node = mapping[node].get("parent")
        turns = []
        model = None
        for n in reversed(chain):
            m = n.get("message") or {}
            role = (m.get("author") or {}).get("role")
            if role not in ("user", "assistant"):
                continue
            if (m.get("metadata") or {}).get("is_visually_hidden_from_conversation"):
                continue
            content = m.get("content") or {}
            if content.get("content_type") not in (None, "text", "multimodal_text"):
                continue
            parts = content.get("parts") or []
            text = "\n".join(p if isinstance(p, str) else "" for p in parts).strip()
            if not text:
                continue
            model = (m.get("metadata") or {}).get("model_slug") or model
            turns.append({"role": role, "text": text, "at": to_local(m.get("create_time"))})
        start, end = to_local(c.get("create_time")), to_local(c.get("update_time"))
        convs.append(({"tool": "chatgpt", "title": c.get("title") or "ChatGPT の会話", "start": start, "end": end or start,
                       "model": model, "source_id": c.get("id") or c.get("conversation_id"),
                       "chatgpt_project": c.get("gizmo_id") or c.get("conversation_template_id"), "tags": ["chatgpt"]}, turns))
    return convs


def parse_claude_export(data) -> list:
    convs = []
    for c in data if isinstance(data, list) else []:
        turns = []
        for m in c.get("chat_messages") or []:
            role = "user" if m.get("sender") == "human" else "assistant"
            text = m.get("text") or "\n".join(x.get("text", "") for x in (m.get("content") or []) if isinstance(x, dict) and x.get("type") == "text")
            if text.strip():
                turns.append({"role": role, "text": text, "at": to_local(m.get("created_at"))})
        start, end = to_local(c.get("created_at")), to_local(c.get("updated_at"))
        convs.append(({"tool": "claude", "title": c.get("name") or "Claude の会話", "start": start, "end": end or start,
                       "source_id": c.get("uuid"), "tags": ["claude"]}, turns))
    return convs


def load_export(path: Path):
    """conversations.json か、エクスポートの zip をそのまま読む"""
    import zipfile

    if zipfile.is_zipfile(path):
        out = []
        with zipfile.ZipFile(path) as z:
            for name in z.namelist():
                if re.search(r"(^|/)conversations(-\d+)?\.json$", name):
                    d = json.loads(z.read(name).decode("utf-8"))
                    out += d if isinstance(d, list) else []
        if not out:
            raise ValueError("zip の中に conversations.json がありません")
        return out
    return json.loads(path.read_text("utf-8"))


def cmd_import_export(args, kind):
    if not (args.all or args.since or args.match or args.same_project_as):
        print("全部の会話を取り込まないよう、--since YYYY-MM-DD・--match キーワード・--same-project-as 会話名 のどれか（または --all）を指定してください", file=sys.stderr)
        return 2
    vault = find_vault(args.vault)
    if not vault:
        print("保管庫が見つかりません", file=sys.stderr)
        return 1
    data = load_export(Path(os.path.expanduser(args.file)))
    convs = parse_chatgpt(data) if kind == "chatgpt" else parse_claude_export(data)
    proj_ids = set()
    if args.same_project_as:
        proj_ids = {m.get("chatgpt_project") for m, _ in convs if args.same_project_as.lower() in (m.get("title") or "").lower() and m.get("chatgpt_project")}
        if not proj_ids:
            print(f"「{args.same_project_as}」という題の、プロジェクトに入った会話が見つかりません", file=sys.stderr)
            return 1
    n = 0
    for meta, turns in convs:
        if not turns:
            continue
        if args.since and meta.get("end") and meta["end"].strftime("%Y-%m-%d") < args.since:
            continue
        if args.match and args.match.lower() not in (meta.get("title", "") + " " + " ".join(t["text"] for t in turns[:3])).lower():
            continue
        if proj_ids and meta.get("chatgpt_project") not in proj_ids:
            continue
        key = meta.get("source_id") or f"{meta.get('start')}_{meta.get('title')}"
        f_rel, s_rel = write_ai_log(vault, meta, turns, key, "brief")
        n += 1
        print(f"  {s_rel}")
    print(f"{n} 件の会話を取り込みました（同じ会話は上書き更新）")
    return 0


# ---------------------------------------------------------------------------
def main(argv=None):
    ap = argparse.ArgumentParser(prog="mdlog", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--vault", help="保管庫のフォルダ（省略時は自動で探す）")
    sub = ap.add_subparsers(dest="cmd")

    r = sub.add_parser("run", help="コマンドを実行して実験ログを残す")
    r.add_argument("--title")
    r.add_argument("--project")
    r.add_argument("--purpose", help="目的・仮説")
    r.add_argument("--param", action="append", help="条件 key=value（複数可）")
    r.add_argument("--tag", action="append")
    r.add_argument("--artifact", action="append", help='添付するファイル（例: "outputs/*.png"）')
    r.add_argument("command", nargs=argparse.REMAINDER)

    h = sub.add_parser("hook", help="AI ツールのフックから呼ぶ")
    h.add_argument("tool", choices=["claude-code"])

    im = sub.add_parser("import", help="過去の会話を取り込む")
    im.add_argument("source", choices=["claude-code", "chatgpt", "claude"])
    im.add_argument("file", nargs="?", help="chatgpt / claude: エクスポートの zip か conversations.json。claude-code: 記録ファイルやフォルダ（省略時 ~/.claude/projects）")
    im.add_argument("--since", help="この日付以降（YYYY-MM-DD）")
    im.add_argument("--match", help="題名・冒頭にこの語を含むものだけ")
    im.add_argument("--same-project-as", help="chatgpt: この題の会話と同じ ChatGPT プロジェクトの会話だけ")
    im.add_argument("--project", help="claude-code: このプロジェクト名を含むものだけ")
    im.add_argument("--tools", choices=["none", "brief", "full"], help="全記録にツールの実行をどこまで入れるか（既定 brief）")
    im.add_argument("--all", action="store_true", help="すべて取り込む")

    pl = sub.add_parser("pull", help="ssh 先のサーバーで動いた Claude Code の会話を取りに行く")
    pl.add_argument("--host", action="append", help="ssh の接続先（例: gpu-server）。複数可")
    pl.add_argument("--project", action="append", help="このフォルダ名を含むプロジェクトだけ（例: myproj）。複数可")
    pl.add_argument("--days", type=int, help="初回は何日前までさかのぼるか（既定 14）")
    pl.add_argument("--tools", choices=["none", "brief", "full"])
    pl.add_argument("--local", action="store_true", help="この PC の Claude Code の会話も取り込む")
    pl.add_argument("--rebuild", action="store_true", help="サーバーにつながず、取ってきた控えからノートを作り直す（題名も付け直す）")
    pl.add_argument("--ask-password", action="store_true", help="ssh のパスワードを聞く（鍵を使わない・VPN 接続中に手で実行するとき）")
    pl.add_argument("--quiet", action="store_true")

    sc = sub.add_parser("schedule", help="pull の設定を保存し、Mac で定期実行を登録する")
    sc.add_argument("--host", action="append")
    sc.add_argument("--project", action="append")
    sc.add_argument("--days", type=int)
    sc.add_argument("--tools", choices=["none", "brief", "full"])
    sc.add_argument("--every", type=int, default=15, help="何分ごとに取りに行くか（既定 15）")
    sc.add_argument("--local", action="store_true")
    sc.add_argument("--no-command", action="store_true", help="サーバーに /ailog-summary を入れない")
    sc.add_argument("--remove", action="store_true", help="定期実行をやめる")
    sc.add_argument("--manual", action="store_true", help="定期実行はせず、押したときだけ取りに行く「AIログを取得.command」を作る")

    dg = sub.add_parser("digest", help="研究テーマごとの現在地（作業の要約）や週報を AI で作る")
    dg.add_argument("kind", nargs="?", choices=["status", "weekly", "map"], help="status: 現在地（全期間の要約）を更新 / weekly: 週報を作る / map: 研究マップ（既存研究・目的・到達点・完了条件）")
    dg.add_argument("--project", help="研究テーマの名前（40_Projects のノート名）。省略すると一覧を表示")
    dg.add_argument("--since", help="期間の始め（YYYY-MM-DD）。週報の既定は前回の週報の翌日（無ければ 7 日前）")
    dg.add_argument("--until", help="期間の終わり（既定は今日）")
    dg.add_argument("--full", action="store_true", help="status・map: これまでの内容を使わず、全期間の記録から作り直す")
    dg.add_argument("--prompt-only", action="store_true", help="AI を呼ばず、材料と指示文を保存してクリップボードにコピー")
    dg.add_argument("--answer", help="AI の返答を書いたファイル（貼り付け方式のとき）")
    dg.add_argument("--overwrite", action="store_true", help="weekly: 同じ週の週報を上書きする")
    dg.add_argument("--list", action="store_true", help="研究テーマの一覧")
    dg.add_argument("--quiet", action="store_true")

    sub.add_parser("where", help="記録先の保管庫を表示")

    args = ap.parse_args(argv)
    if args.cmd == "run":
        return cmd_run(args)
    if args.cmd == "hook":
        return cmd_hook_claude_code(args)
    if args.cmd == "import":
        if args.source == "claude-code":
            return cmd_import_claude_code(args)
        if not args.file:
            print("conversations.json のパスを指定してください", file=sys.stderr)
            return 2
        return cmd_import_export(args, args.source)
    if args.cmd == "pull":
        return cmd_pull(args)
    if args.cmd == "digest":
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import research_digest

        return research_digest.run(args, load_ailog_config())
    if args.cmd == "schedule":
        return cmd_schedule(args)
    if args.cmd == "where":
        v = find_vault(args.vault)
        print(v if v else "保管庫が見つかりません（--vault または MDNOTE_VAULT で指定）")
        return 0 if v else 1
    ap.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
