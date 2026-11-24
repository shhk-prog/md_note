#!/usr/bin/env python3
"""Notion から取り込んだノートのプロパティ名・値を、この保管庫の決まりに一括変換します。

Notion の「ステータス: 進行中」を「status: doing」にする、type: task を付ける、など。
最初は必ず「確認だけ」モードで動きます。--apply を付けたときだけ書き換え、
書き換える前のファイルは _tools/backup_日時/ に自動で保存します。

使い方:
    python3 _tools/map_properties.py _tools/mapping_tasks.json           # 何が変わるか確認
    python3 _tools/map_properties.py _tools/mapping_tasks.json --apply   # 実際に書き換え

設定ファイル（JSON）の例は _tools/mapping_tasks.example.json を参照。
  folder       : 対象フォルダ（保管庫からの相対パス）。サブフォルダも含む
  set          : 全ノートに設定する値（例: {"type": "task"}）。既にあれば上書き
  set_if_missing: 無いときだけ設定する値
  rename_keys  : プロパティ名の変更（例: {"ステータス": "status"}）
  map_values   : 値の変換（変更後のプロパティ名で指定。例: {"status": {"完了": "done"}}）
  move_to      : 変換後にファイルを移すフォルダ（省略可）
"""
import argparse
import datetime as dt
import json
import os
import re
import shutil
import sys

KEY_LINE = re.compile(r"^([^\s#\-][^:]*?):(\s*)(.*)$")


def split_fm(text):
    if not text.startswith("---\n") and not text.startswith("---\r\n"):
        return None, text
    end = text.find("\n---", 3)
    if end == -1:
        return None, text
    close_end = text.find("\n", end + 4)
    close_end = len(text) if close_end == -1 else close_end + 1
    fm = text[text.find("\n") + 1:end + 1]
    return fm, text[close_end:]


def map_scalar(v, table):
    raw = v.strip()
    quoted = len(raw) >= 2 and raw[0] == raw[-1] and raw[0] in "\"'"
    inner = raw[1:-1] if quoted else raw
    if inner in table:
        new = str(table[inner])
        return (f'"{new}"' if quoted else new), True
    return v, False


def convert(fm_text, cfg):
    rename = cfg.get("rename_keys", {})
    mapv = cfg.get("map_values", {})
    lines = fm_text.splitlines()
    out, changes, present = [], [], set()
    cur_key = None
    for line in lines:
        m = KEY_LINE.match(line)
        if m:
            key, sp, val = m.group(1).strip(), m.group(2), m.group(3)
            new_key = rename.get(key, key)
            if new_key != key:
                changes.append(f"名前 {key} → {new_key}")
            cur_key = new_key
            present.add(new_key)
            if new_key in cfg.get("set", {}):
                new_val = json.dumps(cfg["set"][new_key], ensure_ascii=False) if not isinstance(cfg["set"][new_key], str) else cfg["set"][new_key]
                if val.strip() != new_val:
                    changes.append(f"{new_key}: {val.strip() or '(空)'} → {new_val}")
                out.append(f"{new_key}: {new_val}")
                continue
            if new_key in mapv and val.strip():
                if val.strip().startswith("["):  # インラインのリスト [a, b]
                    items = [x.strip() for x in val.strip()[1:-1].split(",") if x.strip()]
                    new_items = [map_scalar(x, mapv[new_key])[0] for x in items]
                    if new_items != items:
                        changes.append(f"{new_key}: {val.strip()} → [{', '.join(new_items)}]")
                    val = "[" + ", ".join(new_items) + "]"
                else:
                    nv, hit = map_scalar(val, mapv[new_key])
                    if hit:
                        changes.append(f"{new_key}: {val.strip()} → {nv.strip()}")
                    val = nv
            out.append(f"{new_key}:{sp}{val}")
            continue
        li = re.match(r"^(\s+-\s+)(.*)$", line)
        if li and cur_key in mapv:
            nv, hit = map_scalar(li.group(2), mapv[cur_key])
            if hit:
                changes.append(f"{cur_key}: - {li.group(2).strip()} → {nv.strip()}")
            out.append(li.group(1) + nv)
            continue
        out.append(line)

    for k, v in {**cfg.get("set_if_missing", {}), **cfg.get("set", {})}.items():
        if k not in present:
            sv = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
            out.append(f"{k}: {sv}")
            changes.append(f"{k} を追加: {sv}")
    return "\n".join(out) + "\n", changes


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("config", help="変換ルールの JSON ファイル")
    ap.add_argument("--vault", default=".", help="保管庫のフォルダ（省略時は今いる場所）")
    ap.add_argument("--apply", action="store_true", help="実際に書き換える（付けなければ確認だけ）")
    args = ap.parse_args()

    root = os.path.abspath(os.path.expanduser(args.vault))
    with open(args.config, encoding="utf-8") as fh:
        cfg = json.load(fh)
    target = os.path.join(root, cfg["folder"])
    if not os.path.isdir(target):
        sys.exit(f"フォルダが見つかりません: {target}")

    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    backup_root = os.path.join(root, "_tools", f"backup_{stamp}")
    move_to = os.path.join(root, cfg["move_to"]) if cfg.get("move_to") else None
    n_files = n_changed = 0

    for d, dirs, files in os.walk(target):
        dirs[:] = [x for x in dirs if not x.startswith(".")]
        for f in sorted(files):
            if not f.endswith(".md"):
                continue
            path = os.path.join(d, f)
            rel = os.path.relpath(path, root)
            with open(path, encoding="utf-8") as fh:
                text = fh.read()
            n_files += 1
            fm, body = split_fm(text)
            if fm is None:
                fm, body = "", text
            new_fm, changes = convert(fm, cfg)
            if not changes and not move_to:
                continue
            n_changed += 1
            print(f"\n■ {rel}")
            for c in changes:
                print(f"    {c}")
            if move_to:
                print(f"    移動 → {os.path.relpath(move_to, root)}/")
            if args.apply:
                bpath = os.path.join(backup_root, rel)
                os.makedirs(os.path.dirname(bpath), exist_ok=True)
                shutil.copy2(path, bpath)
                with open(path, "w", encoding="utf-8") as fh:
                    fh.write("---\n" + new_fm + "---\n" + body)
                if move_to:
                    os.makedirs(move_to, exist_ok=True)
                    dest = os.path.join(move_to, f)
                    if os.path.exists(dest):
                        print(f"    ※ 移動先に同名ファイルがあるので移動しませんでした")
                    else:
                        shutil.move(path, dest)

    print(f"\n対象 {n_files} ノート中 {n_changed} ノートが変更対象です。")
    if args.apply:
        print(f"書き換えました。元のファイルは {os.path.relpath(backup_root, root)}/ にあります。")
        print("※ 移動したノートへのリンクは、Obsidian の中で移動した場合と違い自動更新されません。")
        print("   同名ノートが他になければ [[ノート名]] のリンクはそのまま有効です。")
    else:
        print("確認だけ行いました。問題なければ --apply を付けて再実行してください。")


if __name__ == "__main__":
    main()
