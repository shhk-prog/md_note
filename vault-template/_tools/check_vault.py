#!/usr/bin/env python3
"""保管庫の健康診断（Notion 移行後の確認用）。ファイルは一切変更しません。

使い方（Mac のターミナル）:
    python3 _tools/check_vault.py                    # 保管庫のルートで実行
    python3 _tools/check_vault.py ~/ResearchVault --report 00_Inbox/診断結果.md

調べること:
  1. 切れたリンク（[[ノート名]] や ![[画像.png]]、[文字](相対パス) の行き先が無い）
  2. Notion の ID が残ったファイル名（例: 会議メモ 1a2b3c...32桁.md）
  3. 同期の衝突ファイル（*.sync-conflict-*）
  4. type ごとのノート数と、決まりにない status の値
"""
import argparse
import os
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from urllib.parse import unquote

SKIP_DIRS = {".obsidian", ".trash", ".git", ".stversions", "node_modules", "_tools"}
STATUS_RULES = {
    "task": {"todo", "doing", "waiting", "done"},
    "research": {"idea", "active", "archived"},
    "experiment": {"planned", "running", "done", "failed"},
    "paper": {"to-read", "reading", "read"},
    "project": {"active", "paused", "done"},
}
WIKILINK = re.compile(r"!?\[\[([^\]\n]+?)\]\]")
MDLINK = re.compile(r"!?\[[^\]\n]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
NOTION_ID = re.compile(r"[ _-][0-9a-f]{32}(?=\.[^.]+$|$)", re.I)
FENCE = re.compile(r"^(```|~~~)")


def nfc(s):
    # macOS はファイル名を濁点分離形(NFD)で返すことがあるので揃える
    return unicodedata.normalize("NFC", s)


def walk(root):
    for d, dirs, files in os.walk(root):
        dirs[:] = [x for x in dirs if x not in SKIP_DIRS]
        for f in files:
            yield os.path.join(d, f)


def read_frontmatter(text):
    if not text.startswith("---"):
        return None
    end = text.find("\n---", 3)
    if end == -1:
        return None
    fm = {}
    for line in text[3:end].splitlines():
        m = re.match(r"^([^\s#][^:]*):\s*(.*)$", line)
        if m:
            fm[m.group(1).strip()] = m.group(2).strip().strip("\"'")
    return fm


def strip_code(text):
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    out, in_code = [], False
    for line in text.splitlines():
        if FENCE.match(line.strip()):
            in_code = not in_code
            continue
        if not in_code:
            out.append(re.sub(r"`[^`]*`", "", line))
    return "\n".join(out)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("vault", nargs="?", default=".", help="保管庫のフォルダ（省略時は今いる場所）")
    ap.add_argument("--report", help="結果を Markdown で保存する場所（保管庫からの相対パス可）")
    args = ap.parse_args()
    root = os.path.abspath(os.path.expanduser(args.vault))
    if not os.path.isdir(root):
        sys.exit(f"フォルダが見つかりません: {root}")

    files = [nfc(os.path.relpath(p, root)) for p in walk(root)]
    rel_set = {f.lower() for f in files}
    names = set()
    for f in files:
        base = os.path.basename(f).lower()
        names.add(base)
        if base.endswith(".md"):
            names.add(base[:-3])
        names.add(f.lower())
        if f.lower().endswith(".md"):
            names.add(f.lower()[:-3])

    broken = defaultdict(list)
    notion_ids, conflicts = [], []
    type_count = Counter()
    bad_status = defaultdict(list)
    no_fm = 0

    for rel in files:
        if ".sync-conflict-" in rel:
            conflicts.append(rel)
        if NOTION_ID.search(os.path.basename(rel)):
            notion_ids.append(rel)
        if not rel.lower().endswith(".md") or rel.startswith("_templates" + os.sep):
            continue
        try:
            with open(os.path.join(root, rel), encoding="utf-8") as fh:
                text = fh.read()
        except (UnicodeDecodeError, FileNotFoundError):
            # NFD 名のファイルは NFC 名で開けない場合があるので元の名前で探し直す
            continue

        fm = read_frontmatter(text)
        if fm is None:
            no_fm += 1
        else:
            t = fm.get("type", "")
            type_count[t or "(type なし)"] += 1
            st = fm.get("status", "")
            if t in STATUS_RULES and st and st not in STATUS_RULES[t]:
                bad_status[t].append((rel, st))

        body = strip_code(text)
        for m in WIKILINK.finditer(body):
            target = m.group(1).split("|")[0].split("#")[0].strip()
            if not target:
                continue  # [[#見出し]] は同じノート内
            if nfc(target).lower() not in names:
                broken[rel].append(f"[[{target}]]")
        for m in MDLINK.finditer(body):
            href = m.group(1)
            if re.match(r"^[a-z][a-z0-9+.-]*:", href, re.I) or href.startswith("#"):
                continue  # http:, obsidian:, mailto: など
            path = nfc(unquote(href.split("#")[0]))
            if not path:
                continue
            cand1 = os.path.normpath(os.path.join(os.path.dirname(rel), path)).lower()
            cand2 = os.path.normpath(path.lstrip("/")).lower()
            if cand1 not in rel_set and cand2 not in rel_set and os.path.basename(path).lower() not in names:
                broken[rel].append(f"({href})")

    lines = ["# 保管庫の診断結果", "", f"対象: `{root}`", f"ファイル数: {len(files)}", ""]
    lines.append("## ノートの種類 (type)")
    for t, n in type_count.most_common():
        lines.append(f"- {t}: {n}")
    lines.append(f"- frontmatter なし: {no_fm}")
    lines.append("")

    n_broken = sum(len(v) for v in broken.values())
    lines.append(f"## 切れたリンク: {n_broken} 件（{len(broken)} ノート）")
    for rel in sorted(broken):
        lines.append(f"- `{rel}`: " + ", ".join(sorted(set(broken[rel]))[:10]))
    lines.append("")

    lines.append(f"## Notion の ID が残ったファイル名: {len(notion_ids)} 件")
    lines += [f"- `{r}`" for r in sorted(notion_ids)[:200]]
    lines.append("")

    lines.append(f"## 同期の衝突ファイル: {len(conflicts)} 件")
    lines += [f"- `{r}`" for r in sorted(conflicts)]
    lines.append("")

    n_bad = sum(len(v) for v in bad_status.values())
    lines.append(f"## 決まりにない status の値: {n_bad} 件")
    for t, items in bad_status.items():
        vals = Counter(v for _, v in items)
        lines.append(f"- {t}: " + ", ".join(f"`{v}`×{c}" for v, c in vals.most_common())
                     + f"（使える値: {', '.join(sorted(STATUS_RULES[t]))}）")
    lines.append("")
    if n_bad:
        lines.append("→ `_tools/map_properties.py` で一括変換できます。")

    report = "\n".join(lines)
    print(report)
    if args.report:
        out = args.report if os.path.isabs(args.report) else os.path.join(root, args.report)
        os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
        with open(out, "w", encoding="utf-8") as fh:
            fh.write(report + "\n")
        print(f"\n保存しました: {out}")


if __name__ == "__main__":
    main()
