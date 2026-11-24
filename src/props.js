// ページの頭：タイトル（＝ファイル名）とプロパティ欄（frontmatter を Notion 風に編集）
import { splitFrontmatter, setProperty, renameProperty } from '../lib/yaml.mjs';
import { valueOptions, keyOptions } from './store.js';
import { el, renderValue, showMenu, looksLikeDate, DATE_KEYS, askText } from './ui.js';

let app = null;
const $ = (id) => document.getElementById(id);
let current = { rel: null, raw: null, collapsed: false };
let titleRel = null; // タイトル欄を編集し始めたときのノート（途中でタブを切り替えても取り違えない）
const baseOfRel = (rel) => (rel ? rel.split('/').pop().replace(/\.md$/, '') : '');

export function initProps(ctx) {
  app = ctx;
  const title = $('page-title');
  title.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      title.blur();
      app.focusEditor();
    } else if (e.key === 'Escape') {
      title.value = baseOfRel(titleRel);
      title.blur();
    }
  });
  title.addEventListener('focus', () => {
    titleRel = current.rel;
  });
  title.addEventListener('blur', () => {
    const rel = titleRel;
    titleRel = null;
    const v = title.value.trim();
    title.value = baseOfRel(current.rel);
    if (rel && v && v !== baseOfRel(rel)) app.renameFile(rel, v);
  });
  try {
    current.collapsed = localStorage.getItem('mdnote.propsCollapsed') === '1';
  } catch {
    /* 無視 */
  }
}

export function toggleProps() {
  current.collapsed = !current.collapsed;
  try {
    localStorage.setItem('mdnote.propsCollapsed', current.collapsed ? '1' : '0');
  } catch {
    /* 無視 */
  }
  current.raw = null;
  app.refreshHead();
}

// 本文が変わるたびに呼ばれる。frontmatter が変わったときだけ描き直す
export function updateHead(rel, text, { force = false } = {}) {
  const head = $('page-head');
  if (!rel) {
    head.hidden = true;
    current = { ...current, rel: null, raw: null };
    return;
  }
  head.hidden = false;
  const title = $('page-title');
  const base = rel.split('/').pop().replace(/\.md$/, '');
  if (document.activeElement !== title) title.value = base;
  $('page-path').textContent = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')).split('/').join(' / ') : '';
  const fm = splitFrontmatter(text);
  if (!force && rel === current.rel && fm.raw === current.raw) return;
  // 入力中は描き直さない（カーソルが飛ぶため）
  if (!force && rel === current.rel && $('props').contains(document.activeElement)) return;
  current.rel = rel;
  current.raw = fm.raw;
  renderProps(fm);
}

let shownRel = null;
const edit = (fn) => app.editFrontmatter(shownRel, fn);

function renderProps(fm) {
  shownRel = current.rel;
  const box = $('props');
  box.replaceChildren();
  const keys = Object.keys(fm.data);
  const toggle = el('button', {
    class: 'props-toggle',
    text: (current.collapsed ? '▸' : '▾') + ` プロパティ${keys.length ? ' ' + keys.length : ''}`,
    onclick: () => toggleProps(),
  });
  box.append(toggle);
  if (fm.error) box.append(el('div', { class: 'props-error', text: `⚠ frontmatter を読めません: ${fm.error}` }));
  if (current.collapsed) return;
  const grid = el('div', { class: 'props-grid' });
  const type = fm.data.type ? String(fm.data.type) : null;
  for (const k of keys) grid.append(...propRow(k, fm.data[k], type));
  box.append(grid);
  box.append(el('button', { class: 'props-add', text: '＋ プロパティを追加', onclick: () => addProp(type, Object.keys(fm.data)) }));
}

function propRow(key, value, type) {
  const label = el('div', { class: 'prop-key', text: key, title: 'クリックで名前の変更・削除' });
  label.addEventListener('click', (e) => {
    showMenu(e.clientX, e.clientY, [
      {
        icon: '✏️',
        label: '名前を変更',
        run: async () => {
          const nk = await askText({ title: 'プロパティ名', value: key });
          if (nk && nk.trim() && nk.trim() !== key) edit((t) => renameProperty(t, key, nk.trim()));
        },
      },
      { icon: '🗑', label: '削除', danger: true, run: () => edit((t) => setProperty(t, key, undefined)) },
    ]);
  });
  return [label, valueEditor(key, value, type)];
}

function valueEditor(key, value, type) {
  const cell = el('div', { class: 'prop-val' });
  const commit = (v) => edit((t) => setProperty(t, key, v));

  // チェックボックス
  if (typeof value === 'boolean') {
    const cb = el('input', { type: 'checkbox' });
    cb.checked = value;
    cb.addEventListener('change', () => commit(cb.checked));
    cell.append(cb);
    return cell;
  }

  // リスト（タグなど）：チップ表示、クリックで編集
  if (Array.isArray(value)) {
    const view = el('div', { class: 'prop-chips' });
    view.append(renderValue(value, { key, onLink: (n) => app.openLink(n) }));
    if (!value.length) view.append(el('span', { class: 'muted', text: '空' }));
    view.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      const input = el('input', { class: 'prop-input', value: value.join(', '), placeholder: 'カンマ区切り' });
      cell.replaceChildren(input);
      input.focus();
      const done = (save) => {
        if (save) commit(input.value.split(',').map((s) => s.trim()).filter(Boolean));
        else cell.replaceChildren(view);
      };
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && !ev.isComposing) input.blur();
        if (ev.key === 'Escape') {
          input.onblur = null;
          done(false);
        }
      });
      input.onblur = () => done(true);
    });
    cell.append(view);
    return cell;
  }

  // 日付
  const str = value === null || value === undefined ? '' : String(value);
  if (DATE_KEYS.has(key) || looksLikeDate(str)) {
    const input = el('input', { class: 'prop-input', type: 'date', value: /^\d{4}-\d{2}-\d{2}/.test(str) ? str.slice(0, 10) : '' });
    input.addEventListener('change', () => commit(input.value || null));
    cell.append(input);
    if (str && !/^\d{4}-\d{2}-\d{2}$/.test(str)) cell.append(el('span', { class: 'muted small', text: str }));
    return cell;
  }

  // [[リンク]] は表示＋クリックで編集
  if (/\[\[/.test(str)) {
    const view = el('div', { class: 'prop-chips' });
    view.append(renderValue(str, { key, onLink: (n) => app.openLink(n) }));
    view.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      cell.replaceChildren(textInput(key, str, type, commit));
      cell.querySelector('input').focus();
    });
    cell.append(view);
    return cell;
  }

  cell.append(textInput(key, value, type, commit));
  return cell;
}

function textInput(key, value, type, commit) {
  const str = value === null || value === undefined ? '' : String(value);
  const input = el('input', { class: 'prop-input', value: str, placeholder: '空', spellcheck: 'false' });
  const opts = valueOptions(key, type).slice(0, 40);
  if (opts.length) {
    const id = 'dl-' + key.replace(/[^a-zA-Z0-9_-]/g, '_') + '-' + Math.random().toString(36).slice(2, 7);
    const dl = el('datalist', { id });
    opts.forEach((o) => dl.append(el('option', { value: o })));
    input.setAttribute('list', id);
    const wrap = el('div', { class: 'prop-text' }, input, dl);
    hookCommit(input, str, value, commit);
    return wrap;
  }
  hookCommit(input, str, value, commit);
  return input;
}

function hookCommit(input, str, value, commit) {
  const save = () => {
    const v = input.value.trim();
    if (v === str.trim()) return;
    if (v === '') commit(null);
    else if (typeof value === 'number' && /^-?\d+(\.\d+)?$/.test(v)) commit(Number(v));
    else commit(v);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      input.blur();
    } else if (e.key === 'Escape') {
      input.value = str;
      input.blur();
    }
  });
  input.addEventListener('blur', save);
  input.addEventListener('change', () => {
    // datalist から選んだときはすぐ反映
    if (document.activeElement !== input) return;
    if (input.list && [...input.list.options].some((o) => o.value === input.value)) input.blur();
  });
}

async function addProp(type, existing) {
  const candidates = keyOptions(type).filter((k) => !existing.includes(k));
  const hint = candidates.length ? `よく使う名前: ${candidates.slice(0, 6).join('、')}` : '';
  const key = await askText({ title: 'プロパティ名' + (hint ? `（${hint}）` : ''), value: candidates[0] || '', placeholder: '例: status' });
  if (!key || !key.trim()) return;
  const k = key.trim();
  const v = DATE_KEYS.has(k) ? null : '';
  edit((t) => setProperty(t, k, v === '' ? null : v));
}
