// 小さな共通部品：要素づくり・ポップアップメニュー・入力ダイアログ・値の表示
import { formatDate, toDate } from '../lib/bases.mjs';

export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}

export const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ------------------------------------------------------------
// ポップアップメニュー（右クリック・… ボタン）
// items: [{ label, icon, run, danger, disabled } | 'sep']
// ------------------------------------------------------------
let openMenu = null;
export function closeMenu() {
  if (openMenu) {
    openMenu.remove();
    openMenu = null;
  }
}
export function showMenu(x, y, items) {
  closeMenu();
  const menu = el('div', { class: 'pop-menu', role: 'menu' });
  for (const it of items) {
    if (it === 'sep') {
      menu.append(el('div', { class: 'pop-sep' }));
      continue;
    }
    const b = el(
      'button',
      { class: 'pop-item' + (it.danger ? ' danger' : ''), disabled: it.disabled },
      el('span', { class: 'pop-icon', text: it.icon || '' }),
      el('span', { text: it.label })
    );
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMenu();
      it.run && it.run();
    });
    menu.append(b);
  }
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
  openMenu = menu;
  return menu;
}
window.addEventListener('mousedown', (e) => {
  if (openMenu && !openMenu.contains(e.target)) closeMenu();
}, true);
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && openMenu) {
    closeMenu();
    e.stopPropagation();
  }
}, true);
window.addEventListener('blur', closeMenu);

// ------------------------------------------------------------
// 1 行入力ダイアログ（prompt の代わり。Electron では prompt が使えない）
// ------------------------------------------------------------
export function askText({ title, value = '', placeholder = '', ok = 'OK', select = true } = {}) {
  return new Promise((resolve) => {
    const input = el('input', { class: 'ask-input', value, placeholder, spellcheck: 'false' });
    const done = (v) => {
      overlay.remove();
      resolve(v);
    };
    const overlay = el(
      'div',
      { class: 'overlay', onmousedown: (e) => e.target === overlay && done(null) },
      el(
        'div',
        { class: 'ask-box' },
        el('div', { class: 'ask-title', text: title || '' }),
        input,
        el(
          'div',
          { class: 'ask-buttons' },
          el('button', { class: 'btn', text: 'キャンセル', onclick: () => done(null) }),
          el('button', { class: 'btn primary', text: ok, onclick: () => done(input.value) })
        )
      )
    );
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        done(input.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        done(null);
      }
    });
    document.body.append(overlay);
    input.focus();
    if (select) {
      // 拡張子の手前まで選択（Finder と同じ）
      const dot = value.lastIndexOf('.');
      input.setSelectionRange(0, dot > 0 && value.length - dot <= 6 ? dot : value.length);
    }
  });
}

// ------------------------------------------------------------
// 値の表示（表・カード・プロパティ欄で共通）
// ------------------------------------------------------------
const PILL_KEYS = new Set(['status', 'priority', 'type', 'state', 'ステータス', '状態', '優先度']);

// 文字列から安定した色相を作る（同じ値は同じ色）
export function hueOf(s) {
  const known = {
    todo: 210, doing: 35, waiting: 280, done: 140, high: 0, mid: 40, low: 200,
    active: 140, idea: 50, archived: 0, planned: 210, running: 35, failed: 0,
    'to-read': 210, reading: 35, read: 140, paused: 280,
  };
  if (Object.prototype.hasOwnProperty.call(known, s)) return known[s];
  let h = 0;
  for (const c of String(s)) h = (h * 31 + c.codePointAt(0)) % 360;
  return h;
}

export function pill(text) {
  return el('span', { class: 'pill', style: { '--h': hueOf(text) }, text });
}

// v を DOM にする。onLink(name) が渡されたら [[リンク]] をクリックできるように
export function renderValue(v, { key = '', onLink = null, pillLike = false } = {}) {
  const frag = document.createDocumentFragment();
  if (v === null || v === undefined || v === '') return frag;
  if (Array.isArray(v)) {
    v.forEach((x) => {
      const span = el('span', { class: 'chip' });
      span.append(renderValue(x, { key, onLink }));
      frag.append(span);
    });
    return frag;
  }
  if (v instanceof Date) {
    frag.append(formatDate(v, true));
    return frag;
  }
  if (typeof v === 'boolean') {
    frag.append(el('span', { class: 'bool ' + (v ? 'on' : 'off'), text: v ? '✓' : '' }));
    return frag;
  }
  if (typeof v === 'object') {
    frag.append(JSON.stringify(v));
    return frag;
  }
  const s = String(v);
  if (/\[\[[^\]]+\]\]/.test(s)) {
    let last = 0;
    for (const m of s.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g)) {
      if (m.index > last) frag.append(s.slice(last, m.index));
      const a = el('a', { class: 'wikilink', text: m[2] || m[1] });
      if (onLink) a.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onLink(m[1].trim(), e);
      });
      frag.append(a);
      last = m.index + m[0].length;
    }
    if (last < s.length) frag.append(s.slice(last));
    return frag;
  }
  if (pillLike || PILL_KEYS.has(key)) {
    frag.append(pill(s));
    return frag;
  }
  if (/^https?:\/\/[^\s"'<>]+$/.test(s)) {
    frag.append(el('a', { href: s, target: '_blank', rel: 'noopener noreferrer', text: s.replace(/^https?:\/\//, '') }));
    return frag;
  }
  frag.append(s);
  return frag;
}

export const looksLikeDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim());
export const DATE_KEYS = new Set(['due', 'date', 'start', 'end', 'scheduled', 'created', 'updated', 'added', 'deadline', '期限', '日付', '締切', '開始', '終了']);
export { formatDate, toDate };

// 文字列の「あいまい一致」スコア（大きいほど良い。一致しなければ -1）
export function fuzzyScore(query, text) {
  query = query.toLowerCase();
  text = String(text).toLowerCase();
  if (!query) return 0;
  const idx = text.indexOf(query);
  if (idx >= 0) return 1000 - idx * 2 - (text.length - query.length) * 0.1;
  let ti = 0;
  let score = 0;
  let streak = 0;
  for (const qc of query) {
    const found = text.indexOf(qc, ti);
    if (found < 0) return -1;
    streak = found === ti ? streak + 1 : 0;
    score += 10 + streak * 5 - (found - ti) * 0.5;
    ti = found + 1;
  }
  return score;
}
