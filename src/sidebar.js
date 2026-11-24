// 左のサイドバー：ブックマーク・ファイルツリー・全文検索・リンク元（バックリンク）
import { store, subscribe, backlinks } from './store.js';
import { el, showMenu } from './ui.js';
import { prefs, onPrefs } from './prefs.js';

let app = null;
const $ = (id) => document.getElementById(id);

const ICON = { md: '', base: '▦', canvas: '◫', pdf: '📄' };
const isShown = (f) =>
  f.ext === 'md' || f.ext === 'base' || f.ext === 'canvas' || (prefs.showAttachments && (f.ext === 'pdf' || /^(png|jpe?g|gif|webp|svg)$/.test(f.ext)));

let expanded = new Set();
let panel = 'files';
let activePath = null;
let searchTimer = null;
let lastQuery = '';

const expKey = () => `mdnote.expanded:${store.info ? store.info.root : ''}`;
function loadExpanded() {
  try {
    expanded = new Set(JSON.parse(localStorage.getItem(expKey()) || '[]'));
  } catch {
    expanded = new Set();
  }
}
function saveExpanded() {
  try {
    localStorage.setItem(expKey(), JSON.stringify([...expanded]));
  } catch {
    /* 無視 */
  }
}

const naturalCmp = (a, b) => a.localeCompare(b, 'ja', { numeric: true, sensitivity: 'base' });

export function initSidebar(ctx) {
  app = ctx;
  const root = $('sidebar');
  root.replaceChildren(
    el(
      'div',
      { class: 'sb-head' },
      el('button', { id: 'sb-vault', class: 'sb-vault', title: '保管庫' }),
      el('button', { class: 'sb-btn', title: '新規ノート (⌘N)', text: '✎', onclick: () => app.createNote({}) }),
      el('button', { class: 'sb-btn', title: '新規フォルダ', text: '⊞', onclick: () => app.newFolder('') }),
      el('button', { class: 'sb-btn', title: '設定 (⌘,)', text: '⚙', onclick: () => app.openSettings() }),
      el('button', {
        class: 'sb-btn',
        title: 'フォルダをすべて閉じる',
        text: '⇤',
        onclick: () => {
          expanded.clear();
          saveExpanded();
          render();
        },
      })
    ),
    el(
      'div',
      { class: 'sb-switch' },
      el('button', { id: 'sb-tab-files', class: 'sb-switch-btn active', text: 'ファイル', onclick: () => setPanel('files') }),
      el('button', { id: 'sb-tab-search', class: 'sb-switch-btn', text: '検索', onclick: () => setPanel('search') })
    ),
    el('div', { id: 'sb-files', class: 'sb-scroll' }),
    el(
      'div',
      { id: 'sb-search', class: 'sb-scroll', hidden: true },
      el('input', { id: 'sb-search-input', class: 'sb-search-input', placeholder: '保管庫を全文検索（空白で AND）', spellcheck: 'false' }),
      el('div', { id: 'sb-search-results' })
    ),
    el('div', { id: 'sb-backlinks', class: 'sb-backlinks' })
  );
  $('sb-vault').addEventListener('click', (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    showMenu(r.left, r.bottom + 4, [
      { icon: '📂', label: '別の保管庫を開く…', run: () => app.chooseVault() },
      { icon: '🔍', label: 'Finder で表示', run: () => window.api.vault.reveal('') },
      { icon: '↻', label: '再読み込み', run: () => window.api.vault.rescan().then((info) => app.setVaultInfo(info)) },
    ]);
  });
  $('sb-search-input').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => doSearch(e.target.value), 250);
  });
  $('sb-search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setPanel('files');
  });
  // ルートへのドロップ（フォルダの外に出す）
  const filesEl = $('sb-files');
  filesEl.addEventListener('dragover', (e) => {
    if ([...e.dataTransfer.types].includes('application/x-mdnote-path')) e.preventDefault();
  });
  filesEl.addEventListener('drop', (e) => {
    const p = e.dataTransfer.getData('application/x-mdnote-path');
    if (!p || e.target.closest('.tree-folder')) return;
    e.preventDefault();
    app.move(p, '');
  });
  filesEl.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.tree-row')) return;
    e.preventDefault();
    showMenu(e.clientX, e.clientY, [
      { icon: '✎', label: '新規ノート', run: () => app.createNote({ folder: '' }) },
      { icon: '⊞', label: '新規フォルダ', run: () => app.newFolder('') },
    ]);
  });
  subscribe(() => render());
  onPrefs(() => render());
}

export function setPanel(name) {
  panel = name;
  $('sb-tab-files').classList.toggle('active', name === 'files');
  $('sb-tab-search').classList.toggle('active', name === 'search');
  $('sb-files').hidden = name !== 'files';
  $('sb-search').hidden = name !== 'search';
  if (name === 'search') {
    const input = $('sb-search-input');
    input.focus();
    input.select();
  }
}

export function setActivePath(rel) {
  activePath = rel;
  if (rel) {
    // 親フォルダを開いておく
    let d = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    let changed = false;
    while (d) {
      if (!expanded.has(d)) {
        expanded.add(d);
        changed = true;
      }
      d = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '';
    }
    if (changed) saveExpanded();
  }
  render();
  requestAnimationFrame(() => document.querySelector('.tree-row.active')?.scrollIntoView({ block: 'nearest' }));
}

let lastRoot = null;
function render() {
  if (!store.info) return;
  if (store.info.root !== lastRoot) {
    lastRoot = store.info.root;
    loadExpanded();
  }
  $('sb-vault').textContent = store.info.name + ' ▾';
  renderTree();
  renderBacklinks();
  if (panel === 'search' && lastQuery) doSearch(lastQuery, true);
}

// ------------------------------------------------------------
// ファイルツリー
// ------------------------------------------------------------
function buildTree() {
  const rootNode = { name: '', path: '', dirs: new Map(), files: [] };
  const getDir = (p) => {
    if (!p) return rootNode;
    let node = rootNode;
    let acc = '';
    for (const part of p.split('/')) {
      acc = acc ? acc + '/' + part : part;
      if (!node.dirs.has(part)) node.dirs.set(part, { name: part, path: acc, dirs: new Map(), files: [] });
      node = node.dirs.get(part);
    }
    return node;
  };
  for (const d of store.info.dirs) getDir(d);
  for (const f of store.files) if (isShown(f)) getDir(f.folder).files.push(f);
  return rootNode;
}

function renderTree() {
  const box = $('sb-files');
  const frag = document.createDocumentFragment();
  const bm = (store.info.config.bookmarks || []).filter((b) => store.byPath.has(b.path));
  if (bm.length) {
    frag.append(el('div', { class: 'sb-section', text: 'ブックマーク' }));
    for (const b of bm) {
      const f = store.byPath.get(b.path);
      frag.append(fileRow(f, 0, b.title || f.basename));
    }
    frag.append(el('div', { class: 'sb-section', text: 'ファイル' }));
  }
  const tree = buildTree();
  const walk = (node, depth) => {
    const dirs = [...node.dirs.values()].sort((a, b) => naturalCmp(a.name, b.name));
    for (const d of dirs) {
      const open = expanded.has(d.path);
      frag.append(folderRow(d, depth, open));
      if (open) walk(d, depth + 1);
    }
    const files = node.files.sort((a, b) => naturalCmp(a.basename, b.basename));
    for (const f of files) frag.append(fileRow(f, depth));
  };
  walk(tree, 0);
  box.replaceChildren(frag);
}

function folderRow(d, depth, open) {
  const row = el(
    'div',
    { class: 'tree-row tree-folder', style: { paddingLeft: 8 + depth * 14 + 'px' }, title: d.path, draggable: 'true' },
    el('span', { class: 'tree-caret', text: open ? '▾' : '▸' }),
    el('span', { class: 'tree-label', text: d.name })
  );
  row.addEventListener('click', () => {
    if (expanded.has(d.path)) expanded.delete(d.path);
    else expanded.add(d.path);
    saveExpanded();
    render();
  });
  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showMenu(e.clientX, e.clientY, [
      { icon: '✎', label: 'ここに新規ノート', run: () => app.createNote({ folder: d.path }) },
      { icon: '⊞', label: 'ここに新規フォルダ', run: () => app.newFolder(d.path) },
      'sep',
      { icon: '✏️', label: '名前を変更', run: () => app.rename(d.path, true) },
      { icon: '🔍', label: 'Finder で表示', run: () => window.api.vault.reveal(d.path) },
      'sep',
      { icon: '🗑', label: '削除（.trash へ）', danger: true, run: () => app.trash(d.path, true) },
    ]);
  });
  dragSource(row, d.path);
  row.addEventListener('dragover', (e) => {
    if (![...e.dataTransfer.types].includes('application/x-mdnote-path')) return;
    e.preventDefault();
    row.classList.add('drop-target');
  });
  row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
  row.addEventListener('drop', (e) => {
    row.classList.remove('drop-target');
    const p = e.dataTransfer.getData('application/x-mdnote-path');
    if (!p) return;
    e.preventDefault();
    e.stopPropagation();
    if (p === d.path || d.path.startsWith(p + '/')) return;
    app.move(p, d.path);
  });
  return row;
}

function fileRow(f, depth, label) {
  const row = el(
    'div',
    {
      class: 'tree-row tree-file' + (f.path === activePath ? ' active' : '') + (f.ext !== 'md' && f.ext !== 'base' ? ' dim' : ''),
      style: { paddingLeft: 8 + depth * 14 + 14 + 'px' },
      title: f.path,
      draggable: 'true',
    },
    ICON[f.ext] ? el('span', { class: 'tree-icon', text: ICON[f.ext] }) : null,
    el('span', { class: 'tree-label', text: label || (f.ext === 'md' ? f.basename : f.name) })
  );
  row.addEventListener('click', (e) => app.openFile(f.path, { newTab: e.metaKey }));
  row.addEventListener('auxclick', (e) => {
    if (e.button === 1) app.openFile(f.path, { newTab: true });
  });
  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showMenu(e.clientX, e.clientY, [
      { icon: '↗', label: '新しいタブで開く', run: () => app.openFile(f.path, { newTab: true }) },
      ...(f.ext === 'md' ? [{ icon: '⧉', label: '複製', run: () => app.duplicate(f.path) }] : []),
      { icon: '✏️', label: '名前を変更', run: () => app.rename(f.path, false) },
      { icon: '🔍', label: 'Finder で表示', run: () => window.api.vault.reveal(f.path) },
      'sep',
      { icon: '🗑', label: '削除（.trash へ）', danger: true, run: () => app.trash(f.path, false) },
    ]);
  });
  dragSource(row, f.path, f.ext === 'md' || f.ext === 'base' ? (f.ext === 'base' ? `![[${f.name}]]` : `[[${f.basename}]]`) : `![[${f.name}]]`);
  return row;
}

function dragSource(row, rel, text) {
  row.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('application/x-mdnote-path', rel);
    if (text) e.dataTransfer.setData('text/plain', text); // エディタに落とすとリンクになる
    e.dataTransfer.effectAllowed = 'copyMove';
  });
}

// ------------------------------------------------------------
// 全文検索
// ------------------------------------------------------------
async function doSearch(q, quiet = false) {
  lastQuery = q;
  const box = $('sb-search-results');
  if (!q.trim()) {
    box.replaceChildren();
    return;
  }
  if (!quiet) box.replaceChildren(el('div', { class: 'sb-muted', text: '検索中…' }));
  let results;
  try {
    results = await window.api.vault.search(q);
  } catch (e) {
    box.replaceChildren(el('div', { class: 'sb-muted', text: e.message }));
    return;
  }
  if (q !== lastQuery) return;
  const frag = document.createDocumentFragment();
  frag.append(el('div', { class: 'sb-muted', text: `${results.length} 件` }));
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  for (const r of results) {
    const item = el('div', { class: 'sr-item' });
    item.append(el('div', { class: 'sr-title', text: r.basename, onclick: () => app.openFile(r.path) }));
    for (const h of r.hits) {
      const line = el('div', { class: 'sr-hit', onclick: () => app.openFile(r.path, { line: h.line }) });
      line.append(highlight(h.text, terms));
      item.append(line);
    }
    frag.append(item);
  }
  box.replaceChildren(frag);
}

function highlight(text, terms) {
  const frag = document.createDocumentFragment();
  const lower = text.toLowerCase();
  let i = 0;
  while (i < text.length) {
    let best = -1;
    let len = 0;
    for (const t of terms) {
      const j = lower.indexOf(t, i);
      if (j >= 0 && (best < 0 || j < best)) {
        best = j;
        len = t.length;
      }
    }
    if (best < 0) {
      frag.append(text.slice(i));
      break;
    }
    frag.append(text.slice(i, best), el('mark', { text: text.slice(best, best + len) }));
    i = best + len;
  }
  return frag;
}

// ------------------------------------------------------------
// リンク元
// ------------------------------------------------------------
function renderBacklinks() {
  const box = $('sb-backlinks');
  if (!activePath || !store.byPath.has(activePath)) {
    box.replaceChildren();
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const list = backlinks(activePath).filter((p) => p !== activePath);
  box.replaceChildren(el('div', { class: 'sb-section', text: `リンク元 ${list.length}` }));
  for (const p of list.slice(0, 50)) {
    const f = store.byPath.get(p);
    box.append(
      el('div', {
        class: 'tree-row tree-file',
        style: { paddingLeft: '12px' },
        title: p,
        text: f ? f.basename : p,
        onclick: () => app.openFile(p),
      })
    );
  }
  if (!list.length) box.append(el('div', { class: 'sb-muted', text: 'このノートへのリンクはまだありません' }));
}
