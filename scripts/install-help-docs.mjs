#!/usr/bin/env node
// 説明書（docs/このアプリについて）を保管庫に置く／更新する（MDNote を開かなくても使える）
//   node scripts/install-help-docs.mjs <保管庫> [--force]
// 自分で書き換えたノート（mdnote_doc_version の印が無いもの）は上書きしない。--force で上書き
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [vault, flag] = process.argv.slice(2);
if (!vault || !fs.existsSync(vault)) {
  console.error('使い方: node scripts/install-help-docs.mjs <保管庫のフォルダ> [--force]');
  process.exit(1);
}
const version = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version;
const src = path.join(APP, 'docs', 'このアプリについて');
const dest = path.join(vault, 'このアプリについて');
fs.mkdirSync(dest, { recursive: true });
let written = 0;
let skipped = 0;
for (const name of fs.readdirSync(src).filter((n) => n.endsWith('.md')).sort()) {
  const text = fs.readFileSync(path.join(src, name), 'utf8').replace(/\{\{version\}\}/g, version);
  const out = path.join(dest, name);
  if (fs.existsSync(out) && flag !== '--force') {
    const cur = fs.readFileSync(out, 'utf8');
    const m = /^mdnote_doc_version:\s*"?([^"\n]+)"?/m.exec(cur);
    if (!m) {
      skipped++;
      continue;
    }
    if (m[1] === version || cur === text) continue;
  }
  fs.writeFileSync(out, text);
  written++;
}
console.log(`==> 説明書：${written} 件を追加・更新${skipped ? `（自分で編集した ${skipped} 件はそのまま）` : ''}`);
