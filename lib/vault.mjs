// 保管庫（フォルダ）の読み取り・索引づくり・検索（メインプロセスと Node のテストで使う）
import fs from 'node:fs';
import path from 'node:path';
import { splitFrontmatter } from './yaml.mjs';
import { extractLinks, extractInlineTags, buildLinkIndex, resolveLink, extOf, stem, dirOf } from './links.mjs';
import { hasHiddenSegment } from './security.mjs';

// 同期ソフトや Obsidian の内部フォルダは見ない
export const SKIP_DIRS = new Set(['.obsidian', '.trash', '.git', '.stversions', '.stfolder', 'node_modules', '.DS_Store']);
export const isHiddenPart = (name) => name.startsWith('.') || SKIP_DIRS.has(name);

export function toRel(root, abs) {
  return path.relative(root, abs).split(path.sep).join('/').normalize('NFC');
}

const inside = (root, abs) => {
  const r = path.relative(root, abs);
  return r !== '' && !r.startsWith('..') && !path.isAbsolute(r);
};

// 保管庫の中のパスか確かめて絶対パスに。次のものは拒否する：
//   ・保管庫の外に出るパス（../ や絶対パス）
//   ・隠しフォルダ・隠しファイル（.git .obsidian .stversions や、同期で紛れ込んだ .ssh など）
//   ・シンボリックリンクをたどると保管庫の外に出るもの
export function safeAbs(root, rel) {
  if (typeof rel !== 'string' || rel === '' || rel.includes('\0')) throw new Error('不正なパスです');
  if (hasHiddenSegment(rel.replace(/\\/g, '/'))) throw new Error('隠しファイルは扱えません');
  const abs = path.resolve(root, rel.split('/').join(path.sep));
  if (!inside(root, abs)) throw new Error('保管庫の外のパスは扱えません');
  // 実体（リンク先）も保管庫の中か。まだ無いファイルは、存在する親フォルダで確かめる
  let realRoot;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    realRoot = root;
  }
  let probe = abs;
  while (!fs.existsSync(probe) && path.dirname(probe) !== probe && probe !== root) probe = path.dirname(probe);
  let real;
  try {
    real = fs.realpathSync(probe);
  } catch {
    real = probe;
  }
  if (real !== realRoot && !inside(realRoot, real)) throw new Error('保管庫の外を指すリンクは扱えません');
  return abs;
}

export function listAll(root) {
  const files = [];
  const dirs = [];
  const walk = (absDir) => {
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (isHiddenPart(e.name)) continue;
      const abs = path.join(absDir, e.name);
      if (e.isDirectory()) {
        dirs.push(toRel(root, abs));
        walk(abs);
      } else if (e.isFile()) {
        files.push(toRel(root, abs));
      }
    }
  };
  walk(root);
  return { files, dirs };
}

function tagsFrom(props, body) {
  const out = new Set();
  const t = props.tags ?? props.tag;
  const add = (x) => {
    if (x === null || x === undefined) return;
    String(x)
      .split(/[,\s]+/)
      .map((s) => s.replace(/^#/, '').trim())
      .filter(Boolean)
      .forEach((s) => out.add(s));
  };
  if (Array.isArray(t)) t.forEach(add);
  else add(t);
  extractInlineTags(body).forEach((x) => out.add(x));
  return [...out];
}

// 1 ファイル分の索引情報（links は未解決の生データ。resolveAll で解決する）
export function indexEntry(root, rel, text, stat) {
  const ext = extOf(rel);
  const entry = {
    path: rel,
    name: rel.split('/').pop(),
    basename: stem(rel),
    folder: dirOf(rel),
    ext,
    mtime: stat ? stat.mtimeMs : 0,
    ctime: stat ? stat.birthtimeMs || stat.ctimeMs : 0,
    size: stat ? stat.size : 0,
    props: {},
    tags: [],
    rawLinks: [],
    links: [],
    embeds: [],
  };
  if (ext === 'md' && typeof text === 'string') {
    const fm = splitFrontmatter(text);
    entry.props = fm.data || {};
    entry.fmError = fm.error || null;
    entry.tags = tagsFrom(entry.props, fm.body);
    entry.rawLinks = extractLinks(text).map((l) => ({ kind: l.kind, embed: l.embed, target: l.target }));
    // frontmatter の値に書かれた [[リンク]] もリンクとして扱う（project: "[[X]]" など）
    const walk = (v) => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (typeof v === 'string') for (const m of v.matchAll(/\[\[([^\]|#]+)/g)) entry.rawLinks.push({ kind: 'wiki', embed: false, target: m[1].trim() });
    };
    Object.values(entry.props).forEach(walk);
  }
  return entry;
}

export class VaultIndex {
  constructor(root) {
    this.root = root;
    this.entries = new Map(); // rel → entry
    this.dirs = new Set();
    this.linkIndex = buildLinkIndex([]);
    this.backlinkMap = new Map();
  }

  readText(rel) {
    return fs.readFileSync(safeAbs(this.root, rel), 'utf8');
  }

  scan() {
    const { files, dirs } = listAll(this.root);
    this.entries.clear();
    this.dirs = new Set(dirs);
    for (const rel of files) this.updateFile(rel, { resolve: false });
    this.resolveAll();
  }

  // ファイルを（再）読み込み。存在しなければ索引から消す
  updateFile(rel, { resolve = true } = {}) {
    let stat;
    try {
      stat = fs.statSync(safeAbs(this.root, rel));
    } catch {
      stat = null;
    }
    if (!stat || !stat.isFile()) {
      const had = this.entries.delete(rel);
      if (resolve && had) this.resolveAll();
      return null;
    }
    let text = null;
    if (extOf(rel) === 'md' && stat.size < 5 * 1024 * 1024) {
      try {
        text = fs.readFileSync(safeAbs(this.root, rel), 'utf8');
      } catch {
        text = '';
      }
    }
    const isNew = !this.entries.has(rel);
    const e = indexEntry(this.root, rel, text, stat);
    this.entries.set(rel, e);
    let d = e.folder;
    while (d) {
      this.dirs.add(d);
      d = dirOf(d);
    }
    if (resolve) {
      if (isNew) this.resolveAll();
      else this.resolveEntry(e, true);
    }
    return e;
  }

  resolveEntry(e, updateBacklinks = false) {
    const old = e.links;
    e.links = [];
    e.embeds = [];
    for (const l of e.rawLinks) {
      const p = resolveLink(this.linkIndex, l.target, e.path, l.kind);
      if (!p) continue;
      if (l.embed) e.embeds.push(p);
      else if (!e.links.includes(p)) e.links.push(p);
    }
    if (updateBacklinks) {
      for (const p of old || []) this.backlinkMap.get(p)?.delete(e.path);
      for (const p of e.links) {
        if (!this.backlinkMap.has(p)) this.backlinkMap.set(p, new Set());
        this.backlinkMap.get(p).add(e.path);
      }
    }
  }

  resolveAll() {
    this.linkIndex = buildLinkIndex([...this.entries.keys()]);
    this.backlinkMap = new Map();
    for (const e of this.entries.values()) {
      this.resolveEntry(e, false);
      for (const p of e.links) {
        if (!this.backlinkMap.has(p)) this.backlinkMap.set(p, new Set());
        this.backlinkMap.get(p).add(e.path);
      }
    }
  }

  resolve(target, from = '', kind = 'wiki') {
    return resolveLink(this.linkIndex, target, from, kind);
  }

  backlinks(rel) {
    return [...(this.backlinkMap.get(rel) || [])].sort();
  }

  // 画面側に渡す軽い形
  snapshot() {
    return {
      root: this.root,
      name: path.basename(this.root),
      dirs: [...this.dirs].sort(),
      files: [...this.entries.values()].map((e) => ({
        path: e.path,
        name: e.name,
        basename: e.basename,
        folder: e.folder,
        ext: e.ext,
        mtime: e.mtime,
        ctime: e.ctime,
        size: e.size,
        props: e.props,
        tags: e.tags,
        links: e.links,
        embeds: e.embeds,
      })),
    };
  }

  // 全文検索：空白区切りの語をすべて含むノート。行ごとの抜粋つき
  search(query, limit = 200) {
    const terms = String(query)
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (!terms.length) return [];
    const results = [];
    for (const e of this.entries.values()) {
      if (e.ext !== 'md') continue;
      let text;
      try {
        text = this.readText(e.path);
      } catch {
        continue;
      }
      const lower = text.toLowerCase();
      const nameLower = e.basename.toLowerCase();
      if (!terms.every((t) => lower.includes(t) || nameLower.includes(t))) continue;
      const lines = text.split('\n');
      const hits = [];
      for (let i = 0; i < lines.length && hits.length < 5; i++) {
        const l = lines[i].toLowerCase();
        if (terms.some((t) => l.includes(t))) hits.push({ line: i + 1, text: lines[i].trim().slice(0, 160) });
      }
      const score = terms.filter((t) => nameLower.includes(t)).length * 10 + hits.length;
      results.push({ path: e.path, basename: e.basename, hits, score });
    }
    results.sort((a, b) => b.score - a.score || b.hits.length - a.hits.length);
    return results.slice(0, limit);
  }
}

// 同じフォルダに無い名前を作る（「無題」「無題 1」…）
export function uniquePath(root, folder, baseName, ext = '.md') {
  const dir = folder ? folder + '/' : '';
  let candidate = `${dir}${baseName}${ext}`;
  let n = 1;
  while (fs.existsSync(safeAbs(root, candidate))) candidate = `${dir}${baseName} ${n++}${ext}`;
  return candidate;
}

// ファイル名に使えない文字を置き換える（Obsidian・Android でも安全な範囲）
export function sanitizeName(name) {
  return String(name)
    .replace(/[\\/:*?"<>|#^\[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 120) || '無題';
}
