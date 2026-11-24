// リンクの抽出と解決（Obsidian と同じ考え方）
//   [[ノート名]] / [[フォルダ/ノート名|表示名]] / [[ノート#見出し]] / ![[画像.png]]
//   [文字](相対パス.md)

const WIKI_RE = /(!?)\[\[([^\[\]\n]+?)\]\]/g;
const MD_RE = /(!?)\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

export const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'heic'];

export const extOf = (p) => {
  const b = p.split('/').pop();
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(i + 1).toLowerCase() : '';
};
export const baseName = (p) => {
  const b = p.split('/').pop();
  return /\.md$/i.test(b) ? b.slice(0, -3) : b;
};
export const stem = (p) => {
  const b = p.split('/').pop();
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(0, i) : b;
};
export const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

// [[target#sub|alias]] を分解
export function parseWikiTarget(inner) {
  let alias = null;
  const bar = inner.indexOf('|');
  if (bar >= 0) {
    alias = inner.slice(bar + 1).trim();
    inner = inner.slice(0, bar);
  }
  let sub = null;
  const hash = inner.indexOf('#');
  if (hash >= 0) {
    sub = inner.slice(hash + 1).trim();
    inner = inner.slice(0, hash);
  }
  return { target: inner.trim(), sub, alias };
}

// コードブロック・インラインコードを空白に置き換える（位置は保つ）
export function maskCode(text) {
  let out = text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, (m) => m.replace(/[^\n]/g, ' '));
  out = out.replace(/`[^`\n]+`/g, (m) => ' '.repeat(m.length));
  out = out.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  return out;
}

export function extractLinks(text) {
  const src = maskCode(text);
  const links = [];
  for (const m of src.matchAll(WIKI_RE)) {
    const { target, sub, alias } = parseWikiTarget(m[2]);
    links.push({ kind: 'wiki', embed: m[1] === '!', target, sub, alias, index: m.index, length: m[0].length });
  }
  for (const m of src.matchAll(MD_RE)) {
    let href = m[2];
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) continue;
    let sub = null;
    const h = href.indexOf('#');
    if (h >= 0) {
      sub = href.slice(h + 1);
      href = href.slice(0, h);
    }
    try {
      href = decodeURIComponent(href);
    } catch {
      /* そのまま */
    }
    links.push({ kind: 'md', embed: m[1] === '!', target: href, sub, alias: null, index: m.index, length: m[0].length });
  }
  return links;
}

// 本文中の #タグ（見出しの # やコード内は除く）
export function extractInlineTags(text) {
  const src = maskCode(text).replace(/^#{1,6}\s.*$/gm, '');
  const tags = new Set();
  for (const m of src.matchAll(/(?:^|[\s(（、。,])#([^\s#.,;:!?()\[\]{}"'`<>、。「」（）]+)/gu)) {
    if (!/^\d+$/.test(m[1])) tags.add(m[1]);
  }
  return [...tags];
}

const nfc = (s) => String(s).normalize('NFC');

// ファイル一覧からリンク解決用の索引を作る
export function buildLinkIndex(paths) {
  const byName = new Map(); // 小文字の名前（.md は拡張子なし）→ パスの配列
  const byPath = new Map(); // 小文字のパス → パス
  for (const p0 of paths) {
    const p = nfc(p0);
    byPath.set(p.toLowerCase(), p);
    const b = p.split('/').pop().toLowerCase();
    const keys = [b];
    if (b.endsWith('.md')) keys.push(b.slice(0, -3));
    for (const k of keys) {
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k).push(p);
    }
  }
  return { byName, byPath };
}

// リンク先を保管庫内のパスに解決する。見つからなければ null
export function resolveLink(index, target, fromPath = '', kind = 'wiki') {
  if (!target) return fromPath || null;
  target = nfc(target).replace(/^\.\//, '');
  const lower = target.toLowerCase();
  const { byName, byPath } = index;

  if (kind === 'md' || target.includes('/')) {
    // 相対パス → 保管庫ルートからのパス の順に探す
    const fromDir = dirOf(fromPath);
    const candidates = [];
    if (!target.startsWith('/')) candidates.push(normalizePath(fromDir ? fromDir + '/' + target : target));
    candidates.push(normalizePath(target.replace(/^\/+/, '')));
    for (const c of candidates) {
      if (!c) continue;
      const lc = c.toLowerCase();
      if (byPath.has(lc)) return byPath.get(lc);
      if (byPath.has(lc + '.md')) return byPath.get(lc + '.md');
    }
    if (kind === 'md') return null;
    // [[フォルダ/名前]] はパスの末尾一致でも探す
    for (const [lp, p] of byPath) {
      if (lp.endsWith('/' + lower) || lp.endsWith('/' + lower + '.md')) return p;
    }
    return null;
  }

  const hits = byName.get(lower) || (lower.endsWith('.md') ? byName.get(lower.slice(0, -3)) : null);
  if (!hits || !hits.length) return null;
  if (hits.length === 1) return hits[0];
  // 同名が複数あるときは、リンク元に近いもの → .md → パスが短いもの
  const fromDir = dirOf(fromPath);
  return [...hits].sort((a, b) => {
    const da = dirOf(a) === fromDir ? 0 : 1;
    const db = dirOf(b) === fromDir ? 0 : 1;
    if (da !== db) return da - db;
    const ma = a.toLowerCase().endsWith('.md') ? 0 : 1;
    const mb = b.toLowerCase().endsWith('.md') ? 0 : 1;
    if (ma !== mb) return ma - mb;
    return a.length - b.length;
  })[0];
}

export function normalizePath(p) {
  const out = [];
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}

// ノートの名前が変わったとき、本文中の [[旧名]] を [[新名]] に書き換える
export function rewriteWikiLinks(text, oldName, newName) {
  const oldLower = nfc(oldName).toLowerCase();
  let changed = false;
  const masked = maskCode(text);
  let out = '';
  let last = 0;
  for (const m of masked.matchAll(WIKI_RE)) {
    const inner = text.slice(m.index + m[1].length + 2, m.index + m[0].length - 2);
    const bar = inner.indexOf('|');
    const head = bar >= 0 ? inner.slice(0, bar) : inner;
    const hash = head.indexOf('#');
    const name = (hash >= 0 ? head.slice(0, hash) : head).trim();
    const nameNoExt = name.toLowerCase().endsWith('.md') ? name.slice(0, -3) : name;
    if (nfc(nameNoExt).toLowerCase() !== oldLower) continue;
    const rest = inner.slice(head.indexOf(name) + name.length);
    out += text.slice(last, m.index) + m[1] + '[[' + newName + rest + ']]';
    last = m.index + m[0].length;
    changed = true;
  }
  if (!changed) return null;
  return out + text.slice(last);
}
