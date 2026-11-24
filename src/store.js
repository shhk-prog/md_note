// 画面側で持つ保管庫の情報（ファイル一覧・プロパティ・リンク）と、変更の通知
import { buildLinkIndex, resolveLink, extOf } from '../lib/links.mjs';

export const store = {
  info: null, // { root, name, dirs, files, config }
  files: [],
  byPath: new Map(),
  linkIndex: buildLinkIndex([]),
  backlinkMap: new Map(),
  version: 0,
};

const listeners = new Set();

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setInfo(info) {
  store.info = info;
  store.files = info ? info.files : [];
  store.byPath = new Map(store.files.map((f) => [f.path, f]));
  store.linkIndex = buildLinkIndex(store.files.map((f) => f.path));
  store.backlinkMap = new Map();
  for (const f of store.files) {
    for (const p of f.links || []) {
      if (!store.backlinkMap.has(p)) store.backlinkMap.set(p, []);
      store.backlinkMap.get(p).push(f.path);
    }
  }
  store.version++;
  for (const fn of [...listeners]) {
    try {
      fn(store);
    } catch (e) {
      console.error(e);
    }
  }
}

export const hasVault = () => !!store.info;
export const config = () => (store.info ? store.info.config : null);

export function resolve(target, from = '', kind = 'wiki') {
  return resolveLink(store.linkIndex, target, from, kind);
}

export function backlinks(rel) {
  return (store.backlinkMap.get(rel) || []).slice().sort();
}

export function fileUrl(rel) {
  if (!store.info) return '';
  const abs = store.info.root.replace(/\\/g, '/') + '/' + rel;
  return 'file://' + abs.split('/').map((s, i) => (i === 0 && /^[A-Za-z]:$/.test(s) ? s : encodeURIComponent(s))).join('/');
}

export const notes = () => store.files.filter((f) => f.ext === 'md');
export const isImage = (rel) => ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'].includes(extOf(rel));

// 同じ type のノートで使われているプロパティの値（選択肢の候補）
export function valueOptions(key, type) {
  const counts = new Map();
  for (const f of store.files) {
    if (f.ext !== 'md' || !f.props) continue;
    if (type && f.props.type !== type) continue;
    const v = f.props[key];
    const add = (x) => {
      if (x === null || x === undefined || x === '' || typeof x === 'object') return;
      counts.set(String(x), (counts.get(String(x)) || 0) + 1);
    };
    if (Array.isArray(v)) v.forEach(add);
    else add(v);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([v]) => v);
}

// 同じ type のノートでよく使われているキー
export function keyOptions(type) {
  const counts = new Map();
  for (const f of store.files) {
    if (f.ext !== 'md' || !f.props) continue;
    if (type && f.props.type !== type) continue;
    for (const k of Object.keys(f.props)) counts.set(k, (counts.get(k) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
}
