// Notion 風ブロック操作：行の左のハンドル（⋮⋮）、クリックでメニュー、ドラッグで並べ替え
import { ViewPlugin } from '@codemirror/view';
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language';

// ------------------------------------------------------------
// ブロックの検出
//   トップレベルの要素（段落・見出し・コード・表・引用…）を 1 ブロック、
//   リストは項目ごとに 1 ブロック（入れ子の項目は親と一緒に動く）
// ------------------------------------------------------------
const blockCache = new WeakMap();

export function getBlocks(state) {
  const cached = blockCache.get(state);
  if (cached) return cached;
  const tree = ensureSyntaxTree(state, state.doc.length, 200) || syntaxTree(state);
  const doc = state.doc;
  const blocks = [];
  const push = (node, kind) => {
    const start = doc.lineAt(node.from);
    let end = doc.lineAt(node.to);
    if (end.from === node.to && node.to > node.from) end = doc.line(end.number - 1);
    while (end.number > start.number && end.text.trim() === '') end = doc.line(end.number - 1);
    if (blocks.length && blocks[blocks.length - 1].to >= start.from) return; // 念のため重複を避ける
    blocks.push({ from: start.from, to: end.to, startLine: start.number, endLine: end.number, kind, type: node.name });
  };
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name === 'BulletList' || node.name === 'OrderedList') {
      for (let item = node.firstChild; item; item = item.nextSibling) {
        if (item.name === 'ListItem') push(item, 'list');
      }
    } else {
      push(node, 'block');
    }
  }
  blockCache.set(state, blocks);
  return blocks;
}

function blockAt(state, pos) {
  return getBlocks(state).find((b) => pos >= b.from && pos <= b.to) || null;
}

function indexOfBlock(state, block) {
  return getBlocks(state).findIndex((b) => b.from === block.from);
}

// ブロックを消すときの範囲（後ろの改行と、段落なら空行 1 つも一緒に）
function removalRange(state, b) {
  const doc = state.doc;
  let from = b.from;
  let to = b.to;
  if (to < doc.length) {
    to += 1;
    if (b.kind !== 'list' && to < doc.length) {
      const next = doc.lineAt(to);
      if (next.text.trim() === '') to = Math.min(next.to + 1, doc.length);
    }
  } else if (from > 0) {
    from -= 1;
    const prev = doc.lineAt(from);
    if (prev.text.trim() === '' && prev.from > 0) from = prev.from - 1;
  }
  return { from, to };
}

const separator = (a, b) => (a.kind === 'list' && b.kind === 'list' ? '\n' : '\n\n');

// ------------------------------------------------------------
// ブロック操作
// ------------------------------------------------------------
export function moveBlock(view, src, dst, before) {
  const state = view.state;
  const i = indexOfBlock(state, src);
  const j = indexOfBlock(state, dst);
  if (i < 0 || j < 0 || i === j) return false;
  if ((before && j === i + 1) || (!before && j === i - 1)) return false;
  const text = state.doc.sliceString(src.from, src.to);
  const sep = separator(src, dst);
  const rm = removalRange(state, src);
  const at = before ? dst.from : dst.to;
  const changes = state.changes([
    { from: rm.from, to: rm.to },
    { from: at, insert: before ? text + sep : sep + text },
  ]);
  const start = changes.mapPos(at, -1) + (before ? 0 : sep.length);
  view.dispatch({ changes, selection: { anchor: start }, scrollIntoView: true, userEvent: 'move.block' });
  view.focus();
  return true;
}

export function moveBlockBy(view, block, dir) {
  const blocks = getBlocks(view.state);
  const i = indexOfBlock(view.state, block);
  const target = blocks[i + dir];
  if (!target) return false;
  return moveBlock(view, block, target, dir < 0);
}

export function duplicateBlock(view, b) {
  const text = view.state.doc.sliceString(b.from, b.to);
  const sep = b.kind === 'list' ? '\n' : '\n\n';
  view.dispatch({
    changes: { from: b.to, insert: sep + text },
    selection: { anchor: b.to + sep.length },
    scrollIntoView: true,
    userEvent: 'input.duplicate',
  });
  view.focus();
}

export function deleteBlock(view, b) {
  const rm = removalRange(view.state, b);
  view.dispatch({ changes: rm, selection: { anchor: rm.from }, userEvent: 'delete.block' });
  view.focus();
}

function insertBelow(view, b) {
  view.dispatch({ changes: { from: b.to, insert: '\n\n' }, selection: { anchor: b.to + 2 }, scrollIntoView: true });
  view.focus();
}

function copyBlock(view, b) {
  navigator.clipboard.writeText(view.state.doc.sliceString(b.from, b.to)).catch(() => {});
  view.focus();
}

// 「変換」：行頭の記法を付け替える
const PREFIX_RE = /^(\s*)(?:#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/;

function stripPrefix(line) {
  let indent = null;
  let text = line;
  for (let k = 0; k < 3; k++) {
    const m = PREFIX_RE.exec(text);
    if (!m) break;
    if (indent === null) indent = m[1];
    text = text.slice(m[0].length);
  }
  return { indent: indent || '', text };
}

export const TURN_TYPES = [
  { id: 'p', label: '本文', icon: '¶', keys: ['text', 'paragraph', 'honbun', 'ほんぶん'] },
  { id: 'h1', label: '見出し1', icon: 'H1', keys: ['h1', 'heading', 'みだし', '#'] },
  { id: 'h2', label: '見出し2', icon: 'H2', keys: ['h2', 'heading', 'みだし', '##'] },
  { id: 'h3', label: '見出し3', icon: 'H3', keys: ['h3', 'heading', 'みだし', '###'] },
  { id: 'ul', label: '箇条書きリスト', icon: '•', keys: ['bullet', 'list', 'リスト', '-'] },
  { id: 'ol', label: '番号付きリスト', icon: '1.', keys: ['number', 'list', 'リスト'] },
  { id: 'todo', label: 'チェックリスト', icon: '☑', keys: ['todo', 'task', 'check', 'チェック'] },
  { id: 'quote', label: '引用', icon: '❝', keys: ['quote', 'いんよう', '>'] },
  { id: 'code', label: 'コードブロック', icon: '{}', keys: ['code', 'こーど', '```'] },
];

export function turnInto(view, b, type) {
  const doc = view.state.doc;
  let from = b.from;
  let to = b.to;
  let lines = [];
  for (let n = b.startLine; n <= b.endLine; n++) lines.push(doc.line(n).text);
  if (b.kind === 'list') {
    // リスト項目は先頭行だけ変換（入れ子の子項目はそのまま）
    to = doc.line(b.startLine).to;
    lines = lines.slice(0, 1);
  }
  if (b.type === 'FencedCode') {
    lines = lines.slice(1);
    if (lines.length && /^\s*(```|~~~)/.test(lines[lines.length - 1])) lines.pop();
    lines = lines.map((text) => ({ indent: '', text }));
  } else {
    lines = lines.map(stripPrefix);
  }

  let out;
  switch (type) {
    case 'h1':
    case 'h2':
    case 'h3': {
      const level = '#'.repeat(Number(type[1]));
      out = `${level} ${lines.map((l) => l.text.trim()).filter(Boolean).join(' ')}`;
      break;
    }
    case 'ul': out = lines.map((l) => `${l.indent}- ${l.text}`).join('\n'); break;
    case 'ol': out = lines.map((l, i) => `${l.indent}${i + 1}. ${l.text}`).join('\n'); break;
    case 'todo': out = lines.map((l) => `${l.indent}- [ ] ${l.text}`).join('\n'); break;
    case 'quote': out = lines.map((l) => `> ${l.text}`).join('\n'); break;
    case 'code': out = '```\n' + lines.map((l) => l.text).join('\n') + '\n```'; break;
    default: out = lines.map((l) => l.text).join('\n');
  }
  view.dispatch({ changes: { from, to, insert: out }, selection: { anchor: from + out.length }, userEvent: 'input.turninto' });
  view.focus();
}

// ⌘D・⌥↑・⌥↓ をカーソル位置のブロックに対して
const atCursor = (fn) => (view) => {
  const b = blockAt(view.state, view.state.selection.main.head);
  if (!b) return false;
  fn(view, b);
  return true;
};

export const blockKeymap = [
  { key: 'Mod-d', run: atCursor(duplicateBlock), preventDefault: true },
  { key: 'Alt-ArrowUp', run: (v) => { const b = blockAt(v.state, v.state.selection.main.head); return b ? (moveBlockBy(v, b, -1), true) : false; } },
  { key: 'Alt-ArrowDown', run: (v) => { const b = blockAt(v.state, v.state.selection.main.head); return b ? (moveBlockBy(v, b, 1), true) : false; } },
];

// ------------------------------------------------------------
// UI 部品
// ------------------------------------------------------------
const svg = (body) =>
  `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

const ICONS = {
  grip: `<svg viewBox="0 0 10 16" width="10" height="16" fill="currentColor"><circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/><circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/><circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></svg>`,
  turn: svg('<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>'),
  duplicate: svg('<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>'),
  up: svg('<path d="M12 19V5"/><path d="M5 12l7-7 7 7"/>'),
  down: svg('<path d="M12 5v14"/><path d="M19 12l-7 7-7-7"/>'),
  plus: svg('<path d="M12 5v14"/><path d="M5 12h14"/>'),
  copy: svg('<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4V3h6v1"/><path d="M9 10h6M9 14h6"/>'),
  trash: svg('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>'),
  chevron: svg('<path d="M9 6l6 6-6 6"/>'),
};

function el(tag, className, html) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (html != null) e.innerHTML = html;
  return e;
}

function textLeftOf(view) {
  const rect = view.contentDOM.getBoundingClientRect();
  const pad = parseFloat(getComputedStyle(view.contentDOM).paddingLeft) || 0;
  return { left: rect.left + pad, right: rect.right - (parseFloat(getComputedStyle(view.contentDOM).paddingRight) || 0) };
}

// ------------------------------------------------------------
// ハンドル・メニュー・ドラッグ（ViewPlugin）
// ------------------------------------------------------------
class BlockHandles {
  constructor(view) {
    this.view = view;
    this.block = null;
    this.menu = null;
    this.dragging = false;

    this.handle = el('div', 'block-handle', ICONS.grip);
    this.handle.title = 'クリックでメニュー／ドラッグで移動';
    this.indicator = el('div', 'drop-indicator');
    document.body.append(this.handle, this.indicator);

    this.onMouseMove = (e) => this.track(e);
    this.onMouseLeave = (e) => {
      if (!this.busy() && !this.handle.contains(e.relatedTarget)) this.hide();
    };
    this.onHandleLeave = (e) => {
      if (!this.busy() && !view.dom.contains(e.relatedTarget)) this.hide();
    };
    this.onScroll = () => {
      if (!this.busy()) this.hide();
    };
    this.onHandleDown = (e) => this.pointerDown(e);

    view.dom.addEventListener('mousemove', this.onMouseMove);
    view.dom.addEventListener('mouseleave', this.onMouseLeave);
    view.scrollDOM.addEventListener('scroll', this.onScroll);
    this.handle.addEventListener('mouseleave', this.onHandleLeave);
    this.handle.addEventListener('mousedown', this.onHandleDown);
  }

  busy() {
    return this.dragging || !!this.menu;
  }

  update(u) {
    if ((u.docChanged || u.geometryChanged) && !this.busy()) this.hide();
  }

  destroy() {
    this.closeMenu(false);
    this.view.dom.removeEventListener('mousemove', this.onMouseMove);
    this.view.dom.removeEventListener('mouseleave', this.onMouseLeave);
    this.view.scrollDOM.removeEventListener('scroll', this.onScroll);
    this.handle.remove();
    this.indicator.remove();
  }

  hide() {
    this.handle.classList.remove('visible');
    this.block = null;
  }

  // マウス位置のブロックにハンドルを出す
  track(e) {
    if (this.busy() || document.body.classList.contains('reading')) return;
    const view = this.view;
    const { left } = textLeftOf(view);
    const pos = view.posAtCoords({ x: Math.max(e.clientX, left + 2), y: e.clientY }, false);
    const b = pos == null ? null : blockAt(view.state, pos);
    if (!b) return this.hide();
    const top = view.coordsAtPos(b.from, 1);
    const bottom = view.coordsAtPos(b.to, -1);
    if (!top || !bottom || e.clientY < top.top - 6 || e.clientY > bottom.bottom + 6) return this.hide();
    const lineHeight = top.bottom - top.top;
    this.handle.style.top = `${Math.round(top.top + lineHeight / 2 - 12)}px`;
    this.handle.style.left = `${Math.round(left - 26)}px`;
    this.handle.classList.add('visible');
    this.block = b;
  }

  // クリック＝メニュー、4px 以上動いたらドラッグ
  pointerDown(e) {
    if (e.button !== 0 || !this.block) return;
    e.preventDefault();
    const block = this.block;
    const sx = e.clientX;
    const sy = e.clientY;
    let started = false;
    const move = (ev) => {
      if (!started && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 4) {
        started = true;
        this.dragging = true;
        this.closeMenu(false);
        document.body.classList.add('block-dragging');
      }
      if (started) this.dragOver(ev, block);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (started) this.drop(block);
      else if (this.menu) this.closeMenu();
      else this.openMenu(block);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  dragOver(ev, src) {
    const view = this.view;
    // 端に近づいたら自動スクロール
    const sr = view.scrollDOM.getBoundingClientRect();
    if (ev.clientY < sr.top + 40) view.scrollDOM.scrollTop -= 14;
    else if (ev.clientY > sr.bottom - 40) view.scrollDOM.scrollTop += 14;

    const { from: vf, to: vt } = view.viewport;
    const blocks = getBlocks(view.state).filter((b) => b.to >= vf && b.from <= vt);
    let target = null;
    for (const b of blocks) {
      const top = view.coordsAtPos(b.from, 1);
      const bottom = view.coordsAtPos(b.to, -1);
      if (!top || !bottom) continue;
      if (ev.clientY < (top.top + bottom.bottom) / 2) {
        target = { block: b, before: true, y: top.top - 4 };
        break;
      }
      target = { block: b, before: false, y: bottom.bottom + 2 };
    }
    this.target = target;
    if (!target || target.block.from === src.from) {
      this.indicator.classList.remove('visible');
      return;
    }
    const { left, right } = textLeftOf(view);
    Object.assign(this.indicator.style, { top: `${Math.round(target.y)}px`, left: `${left}px`, width: `${right - left}px` });
    this.indicator.classList.add('visible');
    this.handle.style.top = `${Math.round(ev.clientY - 12)}px`;
  }

  drop(src) {
    this.dragging = false;
    document.body.classList.remove('block-dragging');
    this.indicator.classList.remove('visible');
    const t = this.target;
    this.target = null;
    this.hide();
    if (t) moveBlock(this.view, src, t.block, t.before);
  }

  // ---------------- メニュー ----------------
  openMenu(block) {
    const view = this.view;
    const run = (fn) => () => {
      this.closeMenu(false);
      fn();
    };
    const actions = [
      { section: 'ブロック' },
      { label: '変換', icon: ICONS.turn, keys: ['turn', 'henkan', 'へんかん'], submenu: TURN_TYPES.map((tt) => ({
          label: tt.label, iconText: tt.icon, keys: tt.keys, run: run(() => turnInto(view, block, tt.id)),
        })) },
      { sep: true },
      { label: '複製', icon: ICONS.duplicate, shortcut: '⌘D', keys: ['duplicate', 'fukusei', 'ふくせい', 'copy'], run: run(() => duplicateBlock(view, block)) },
      { label: '上へ移動', icon: ICONS.up, shortcut: '⌥↑', keys: ['move', 'up', 'ue', 'うえ'], run: run(() => moveBlockBy(view, block, -1)) },
      { label: '下へ移動', icon: ICONS.down, shortcut: '⌥↓', keys: ['move', 'down', 'shita', 'した'], run: run(() => moveBlockBy(view, block, 1)) },
      { label: '下に行を追加', icon: ICONS.plus, keys: ['add', 'insert', 'tsuika', 'ついか'], run: run(() => insertBelow(view, block)) },
      { label: 'テキストをコピー', icon: ICONS.copy, keys: ['copy', 'kopi', 'こぴー'], run: run(() => copyBlock(view, block)) },
      { sep: true },
      { label: '削除', icon: ICONS.trash, shortcut: 'Del', danger: true, keys: ['delete', 'remove', 'sakujo', 'さくじょ'], run: run(() => deleteBlock(view, block)) },
    ];

    const menu = el('div', 'block-menu');
    const input = el('input', 'block-menu-search');
    input.placeholder = 'アクションを検索…';
    input.spellcheck = false;
    const list = el('div', 'block-menu-list');
    const text = view.state.doc.sliceString(block.from, block.to);
    const chars = text.replace(/\s/g, '').length;
    const lines = block.startLine === block.endLine ? `${block.startLine} 行目` : `${block.startLine}–${block.endLine} 行目`;
    const footer = el('div', 'block-menu-footer');
    footer.textContent = `${lines} · ${chars.toLocaleString()} 文字`;
    menu.append(input, list, footer);
    document.body.append(menu);

    this.menu = { el: menu, input, list, actions, rows: [], index: 0, sub: null };
    this.renderMenu('');

    // 位置：ハンドルの右下。はみ出すなら上に
    const hr = this.handle.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    let top = hr.bottom + 4;
    if (top + mr.height > window.innerHeight - 8) top = Math.max(8, hr.top - mr.height - 4);
    const left = Math.min(Math.max(8, hr.left), window.innerWidth - mr.width - 8);
    Object.assign(menu.style, { top: `${top}px`, left: `${left}px` });
    this.handle.classList.add('active');

    input.addEventListener('input', () => this.renderMenu(input.value.trim().toLowerCase()));
    input.addEventListener('keydown', (e) => this.menuKey(e, block));
    this.onOutside = (e) => {
      if (!menu.contains(e.target) && !this.handle.contains(e.target) &&
          !(this.menu && this.menu.sub && this.menu.sub.el.contains(e.target))) this.closeMenu();
    };
    window.addEventListener('mousedown', this.onOutside, true);
    input.focus();
  }

  renderMenu(query) {
    const m = this.menu;
    this.closeSubmenu();
    m.list.innerHTML = '';
    m.rows = [];
    let items = m.actions;
    if (query) {
      // 検索中はサブメニューも平らにして絞り込む
      const flat = [];
      for (const a of m.actions) {
        if (a.submenu) a.submenu.forEach((s) => flat.push({ ...s, label: `${a.label}：${s.label}` }));
        else if (a.run) flat.push(a);
      }
      items = flat.filter((a) => a.label.toLowerCase().includes(query) || (a.keys || []).some((k) => k.toLowerCase().includes(query)));
      if (!items.length) m.list.append(el('div', 'block-menu-empty', '該当なし'));
    }
    for (const a of items) {
      if (a.section) { m.list.append(el('div', 'block-menu-section', a.section)); continue; }
      if (a.sep) { m.list.append(el('div', 'block-menu-sep')); continue; }
      const row = this.makeRow(a);
      const idx = m.rows.length;
      row.addEventListener('mouseenter', () => {
        this.select(idx);
        if (a.submenu) this.openSubmenu(row, a.submenu);
        else this.closeSubmenu();
      });
      row.addEventListener('mousedown', (e) => e.preventDefault());
      row.addEventListener('click', () => {
        if (a.submenu) this.openSubmenu(row, a.submenu, true);
        else a.run();
      });
      m.rows.push({ row, action: a });
      m.list.append(row);
    }
    this.select(0);
  }

  makeRow(a) {
    const row = el('div', 'block-menu-item' + (a.danger ? ' danger' : ''));
    const icon = el('span', 'block-menu-icon', a.icon || '');
    if (a.iconText) { icon.textContent = a.iconText; icon.classList.add('text'); }
    row.append(icon, el('span', 'block-menu-label', ''));
    row.lastChild.textContent = a.label;
    if (a.shortcut) row.append(el('span', 'block-menu-shortcut', a.shortcut));
    if (a.submenu) row.append(el('span', 'block-menu-chevron', ICONS.chevron));
    return row;
  }

  select(i, inSub = false) {
    const m = inSub ? this.menu.sub : this.menu;
    if (!m || !m.rows.length) return;
    m.index = (i + m.rows.length) % m.rows.length;
    m.rows.forEach((r, k) => r.row.classList.toggle('selected', k === m.index));
    m.rows[m.index].row.scrollIntoView({ block: 'nearest' });
  }

  openSubmenu(row, items, focusFirst = false) {
    const m = this.menu;
    if (m.sub && m.sub.anchor === row) {
      if (focusFirst) { m.sub.active = true; this.select(0, true); }
      return;
    }
    this.closeSubmenu();
    const sub = el('div', 'block-menu block-submenu');
    const rows = [];
    items.forEach((a, idx) => {
      const r = this.makeRow(a);
      r.addEventListener('mouseenter', () => { m.sub.active = true; this.select(idx, true); });
      r.addEventListener('mousedown', (e) => e.preventDefault());
      r.addEventListener('click', () => a.run());
      rows.push({ row: r, action: a });
      sub.append(r);
    });
    document.body.append(sub);
    const rr = row.getBoundingClientRect();
    const mr = m.el.getBoundingClientRect();
    const sr = sub.getBoundingClientRect();
    let left = mr.right + 4;
    if (left + sr.width > window.innerWidth - 8) left = mr.left - sr.width - 4;
    const top = Math.min(rr.top - 5, window.innerHeight - sr.height - 8);
    Object.assign(sub.style, { left: `${left}px`, top: `${Math.max(8, top)}px` });
    m.sub = { el: sub, rows, index: 0, anchor: row, active: focusFirst };
    if (focusFirst) this.select(0, true);
  }

  closeSubmenu() {
    if (this.menu && this.menu.sub) {
      this.menu.sub.el.remove();
      this.menu.sub = null;
    }
  }

  menuKey(e, block) {
    const m = this.menu;
    const sub = m.sub && m.sub.active ? m.sub : null;
    const cur = sub || m;
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); this.select(cur.index + 1, !!sub); break;
      case 'ArrowUp': e.preventDefault(); this.select(cur.index - 1, !!sub); break;
      case 'ArrowRight': {
        const r = m.rows[m.index];
        if (!sub && r && r.action.submenu) { e.preventDefault(); this.openSubmenu(r.row, r.action.submenu, true); }
        break;
      }
      case 'ArrowLeft':
        if (sub) { e.preventDefault(); this.closeSubmenu(); }
        break;
      case 'Enter': {
        e.preventDefault();
        const r = cur.rows[cur.index];
        if (!r) break;
        if (r.action.submenu) this.openSubmenu(r.row, r.action.submenu, true);
        else r.action.run();
        break;
      }
      case 'Escape':
        e.preventDefault();
        if (sub) this.closeSubmenu();
        else this.closeMenu();
        break;
      case 'Backspace':
      case 'Delete':
        if (!m.input.value) { e.preventDefault(); this.closeMenu(false); deleteBlock(this.view, block); }
        break;
      default:
        if (e.metaKey && e.key.toLowerCase() === 'd') { e.preventDefault(); this.closeMenu(false); duplicateBlock(this.view, block); }
    }
  }

  closeMenu(refocus = true) {
    if (!this.menu) return;
    this.closeSubmenu();
    this.menu.el.remove();
    this.menu = null;
    window.removeEventListener('mousedown', this.onOutside, true);
    this.handle.classList.remove('active');
    this.hide();
    if (refocus) this.view.focus();
  }
}

export const blockHandles = ViewPlugin.fromClass(BlockHandles);
