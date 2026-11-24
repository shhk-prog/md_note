// データベース表示（.base ファイル）：表・ボード（カンバン）・カード・リスト
// ボードはカードをドラッグすると、ノートのプロパティ（status など）が書き換わる
import { parseBase, runView, defaultsFromFilters, folderFromFilters, formatDate } from '../lib/bases.mjs';
import { store, subscribe, resolve, backlinks, config, valueOptions } from './store.js';
import { el, renderValue, showMenu, looksLikeDate, DATE_KEYS } from './ui.js';

let app = null; // renderer.js から受け取る操作（開く・書き換える・作る）
export function setDbContext(ctx) {
  app = ctx;
}

const baseCache = new Map(); // パス → { mtime, def }

async function loadBase(rel) {
  const f = store.byPath.get(rel);
  const mtime = f ? f.mtime : 0;
  const c = baseCache.get(rel);
  if (c && c.mtime === mtime) return c.def;
  const text = await window.api.vault.read(rel);
  const def = parseBase(text);
  baseCache.set(rel, { mtime, def });
  return def;
}

const NULL_LABEL = '未設定';
const keyOf = (id) => (id.startsWith('note.') ? id.slice(5) : null);

function run(def, viewName, thisPath) {
  return runView(def, viewName, store.files, {
    thisPath,
    resolve: (name) => resolve(name),
    backlinks: (p) => backlinks(p),
  });
}

// 値の比較（列見出しクリックの並べ替え用）
function cmpValues(a, b) {
  const empty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
  if (empty(a) && empty(b)) return 0;
  if (empty(a)) return 1;
  if (empty(b)) return -1;
  if (a instanceof Date || b instanceof Date) return new Date(a) - new Date(b);
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), 'ja', { numeric: true });
}

// ------------------------------------------------------------
// マウント
// opts: { basePath, viewName, thisPath, embedded, onViewChange(name), onResize() }
// ------------------------------------------------------------
export function mountDbView(container, opts) {
  let viewName = opts.viewName || null;
  let localSort = null; // { id, dir }
  let destroyed = false;
  let renderToken = 0;
  container.classList.add('db');
  if (opts.embedded) container.classList.add('db-embedded');

  async function render() {
    const token = ++renderToken;
    let def;
    try {
      def = await loadBase(opts.basePath);
    } catch (e) {
      if (token !== renderToken || destroyed) return;
      container.replaceChildren(el('div', { class: 'db-error', text: `データベースを読めません: ${e.message}` }));
      return;
    }
    if (token !== renderToken || destroyed) return;
    if (viewName && !def.views.some((v) => v.name === viewName)) viewName = null;
    const res = run(def, viewName || def.views[0].name, opts.thisPath);
    viewName = res.view.name;
    const scroll = container.querySelector('.db-body')?.scrollLeft || 0;
    container.replaceChildren(header(def, res), body(def, res));
    const b = container.querySelector('.db-body');
    if (b) b.scrollLeft = scroll;
    opts.onResize && opts.onResize();
  }

  function header(def, res) {
    const baseName = opts.basePath.split('/').pop().replace(/\.base$/, '');
    const h = el('div', { class: 'db-header' });
    if (opts.embedded) {
      h.append(
        el('a', {
          class: 'db-title',
          text: `▦ ${baseName}`,
          title: 'データベースを開く',
          onclick: (e) => {
            e.preventDefault();
            app.openFile(opts.basePath, { view: viewName });
          },
        })
      );
    }
    const tabs = el('div', { class: 'db-tabs' });
    for (const name of res.viewNames) {
      const v = def.views.find((x) => x.name === name);
      const icon = { table: '▤', kanban: '▥', cards: '▦', list: '☰' }[v.type] || '▤';
      tabs.append(
        el('button', {
          class: 'db-tab' + (name === viewName ? ' active' : ''),
          text: `${icon} ${name}`,
          onclick: () => {
            viewName = name;
            localSort = null;
            opts.onViewChange && opts.onViewChange(name);
            render();
          },
        })
      );
    }
    h.append(tabs);
    h.append(el('span', { class: 'db-count', text: `${res.count} 件` }));
    h.append(el('button', { class: 'db-new', text: '＋ 新規', title: 'このデータベースに新しいノートを追加', onclick: () => createIn(def, res, null) }));
    const wrap = el('div', {}, h);
    if (res.errors.length) {
      wrap.append(
        el('div', { class: 'db-warn', title: res.errors.join('\n'), text: `⚠ 一部の条件はこのアプリでは使えないため無視しています（${res.errors.length}）` })
      );
    }
    return wrap;
  }

  function body(def, res) {
    switch (res.type) {
      case 'kanban':
        return kanban(def, res);
      case 'cards':
        return cards(def, res);
      case 'list':
        return list(def, res);
      default:
        return table(def, res);
    }
  }

  // ---------------- 表 ----------------
  function table(def, res) {
    const wrap = el('div', { class: 'db-body db-table-wrap' });
    const t = el('table', { class: 'db-table' });
    const tr = el('tr');
    for (const c of res.columns) {
      const th = el('th', { text: c.label, title: c.id });
      if (localSort && localSort.id === c.id) th.append(el('span', { class: 'sort-mark', text: localSort.dir > 0 ? ' ↑' : ' ↓' }));
      th.addEventListener('click', () => {
        localSort = localSort && localSort.id === c.id ? (localSort.dir > 0 ? { id: c.id, dir: -1 } : null) : { id: c.id, dir: 1 };
        render();
      });
      tr.append(th);
    }
    t.append(el('thead', {}, tr));
    const tbody = el('tbody');
    const sortRows = (rows) => {
      if (!localSort) return rows;
      return [...rows].sort((a, b) => localSort.dir * cmpValues(a.values[localSort.id], b.values[localSort.id]));
    };
    const pillCols = selectLikeColumns(res);
    const addRows = (rows) => {
      for (const r of sortRows(rows)) tbody.append(rowEl(r, res, pillCols));
    };
    if (res.groups) {
      for (const g of res.groups) {
        tbody.append(
          el('tr', { class: 'db-group-row' }, el('td', { colspan: res.columns.length }, groupLabel(g.key, res.groupProp), el('span', { class: 'db-count', text: ` ${g.rows.length}` })))
        );
        addRows(g.rows);
      }
    } else addRows(res.rows);
    if (!res.count) tbody.append(el('tr', {}, el('td', { class: 'db-empty', colspan: res.columns.length, text: '該当するノートはありません' })));
    t.append(tbody);
    wrap.append(t);
    return wrap;
  }

  function groupLabel(key, groupProp) {
    if (key === null) return el('span', { class: 'muted', text: NULL_LABEL });
    return renderValue(key, { key: keyOf(groupProp || '') || '', pillLike: true, onLink: (n) => app.openLink(n, opts.basePath) });
  }

  // 値の種類が少ない列は「選択肢」として色付きで表示
  function selectLikeColumns(res) {
    const rows = res.rows || res.groups.flatMap((g) => g.rows);
    const set = new Set();
    for (const c of res.columns) {
      if (!c.id.startsWith('note.')) continue;
      const vals = new Set();
      let ok = true;
      for (const r of rows) {
        const v = r.values[c.id];
        if (v === null || v === undefined || v === '') continue;
        if (typeof v !== 'string' || v.length > 24 || /\s|\[\[/.test(v) || looksLikeDate(v)) {
          ok = false;
          break;
        }
        vals.add(v);
      }
      if (ok && vals.size > 0 && vals.size <= 8 && rows.length >= 2) set.add(c.id);
    }
    return set;
  }

  function rowEl(r, res, pillCols) {
    const tr = el('tr', { class: 'db-row' });
    for (const c of res.columns) {
      const td = el('td');
      const v = r.values[c.id];
      if (c.id === 'file.name' || c.id === 'file.basename') {
        td.className = 'db-name';
        td.append(
          el('a', {
            class: 'db-open',
            text: r.basename,
            title: r.path,
            onclick: (e) => {
              e.preventDefault();
              app.openFile(r.path);
            },
          })
        );
      } else {
        td.append(renderValue(v, { key: keyOf(c.id) || '', pillLike: pillCols.has(c.id), onLink: (n) => app.openLink(n, r.path) }));
        const key = keyOf(c.id);
        if (key) {
          td.classList.add('editable');
          td.title = 'ダブルクリックで編集';
          td.addEventListener('dblclick', () => editCell(td, r, key, v));
        }
      }
      tr.append(td);
    }
    tr.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showMenu(e.clientX, e.clientY, [
        { icon: '↗', label: '開く', run: () => app.openFile(r.path) },
        { icon: '⧉', label: '複製', run: () => app.duplicate(r.path) },
        'sep',
        { icon: '🗑', label: '削除', danger: true, run: () => app.trash(r.path) },
      ]);
    });
    return tr;
  }

  // セルをその場で編集
  function editCell(td, r, key, v) {
    if (td.querySelector('input')) return;
    const isList = Array.isArray(v);
    const isDate = DATE_KEYS.has(key) || looksLikeDate(v);
    const input = el('input', {
      class: 'cell-input',
      type: isDate ? 'date' : 'text',
      value: isList ? v.join(', ') : v === null || v === undefined ? '' : v instanceof Date ? formatDate(v) : String(v),
    });
    const listId = 'opts-' + Math.random().toString(36).slice(2);
    if (!isDate) {
      const dl = el('datalist', { id: listId });
      valueOptions(key, r.props.type).slice(0, 30).forEach((o) => dl.append(el('option', { value: o })));
      input.setAttribute('list', listId);
      td.append(dl);
    }
    td.replaceChildren(input, ...(td.querySelector('datalist') ? [td.querySelector('datalist')] : []));
    input.focus();
    if (!isDate) input.select();
    let done = false;
    const commit = async (save) => {
      if (done) return;
      done = true;
      if (save) {
        let nv = input.value.trim();
        let value = nv === '' ? null : nv;
        if (isList) value = nv ? nv.split(',').map((s) => s.trim()).filter(Boolean) : [];
        else if (/^-?\d+(\.\d+)?$/.test(nv) && typeof v === 'number') value = Number(nv);
        await app.setProperty(r.path, key, value);
      }
      render();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) commit(true);
      else if (e.key === 'Escape') commit(false);
    });
    input.addEventListener('blur', () => commit(true));
  }

  // ---------------- ボード ----------------
  function kanban(def, res) {
    const wrap = el('div', { class: 'db-body db-board' });
    const key = keyOf(res.groupProp || '');
    if (!res.groups) {
      wrap.append(el('div', { class: 'db-empty', text: 'ボード表示には「グループ化（groupBy）」の設定が必要です' }));
      return wrap;
    }
    const cardCols = res.columns.filter((c) => c.id !== res.groupProp && c.id !== 'file.name' && c.id !== 'file.basename');
    const pillCols = selectLikeColumns(res);
    for (const g of res.groups) {
      const col = el('div', { class: 'db-col' });
      col.append(el('div', { class: 'db-col-head' }, groupLabel(g.key, res.groupProp), el('span', { class: 'db-count', text: String(g.rows.length) })));
      const list = el('div', { class: 'db-col-cards' });
      for (const r of g.rows) list.append(cardEl(r, cardCols, pillCols, true));
      col.append(list);
      col.append(el('button', { class: 'db-col-add', text: '＋ 追加', onclick: () => createIn(def, res, { key, value: g.key }) }));
      if (key) {
        col.addEventListener('dragover', (e) => {
          if (![...e.dataTransfer.types].includes('application/x-mdnote-card')) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          col.classList.add('drop-target');
        });
        col.addEventListener('dragleave', (e) => {
          if (!col.contains(e.relatedTarget)) col.classList.remove('drop-target');
        });
        col.addEventListener('drop', async (e) => {
          const p = e.dataTransfer.getData('application/x-mdnote-card');
          col.classList.remove('drop-target');
          if (!p) return;
          e.preventDefault();
          e.stopPropagation();
          await app.setProperty(p, key, g.key);
          render();
        });
      }
      wrap.append(col);
    }
    return wrap;
  }

  function cardEl(r, cols, pillCols, draggable) {
    const card = el('div', { class: 'db-card', draggable: draggable ? 'true' : null, title: r.path });
    card.append(el('div', { class: 'db-card-title', text: r.basename }));
    for (const c of cols) {
      const v = r.values[c.id];
      if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue;
      const line = el('div', { class: 'db-card-prop' });
      line.append(el('span', { class: 'db-card-key', text: c.label }));
      const val = el('span', { class: 'db-card-val' });
      val.append(renderValue(v, { key: keyOf(c.id) || '', pillLike: pillCols.has(c.id), onLink: (n) => app.openLink(n, r.path) }));
      line.append(val);
      card.append(line);
    }
    card.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      app.openFile(r.path);
    });
    if (draggable) {
      card.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('application/x-mdnote-card', r.path);
        e.dataTransfer.setData('text/plain', `[[${r.basename}]]`);
        e.dataTransfer.effectAllowed = 'move';
        card.classList.add('dragging');
      });
      card.addEventListener('dragend', () => card.classList.remove('dragging'));
    }
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showMenu(e.clientX, e.clientY, [
        { icon: '↗', label: '開く', run: () => app.openFile(r.path) },
        { icon: '⧉', label: '複製', run: () => app.duplicate(r.path) },
        'sep',
        { icon: '🗑', label: '削除', danger: true, run: () => app.trash(r.path) },
      ]);
    });
    return card;
  }

  // ---------------- カード・リスト ----------------
  function cards(def, res) {
    const wrap = el('div', { class: 'db-body db-cards' });
    const cols = res.columns.filter((c) => c.id !== 'file.name' && c.id !== 'file.basename');
    const pillCols = selectLikeColumns(res);
    const rows = res.rows || res.groups.flatMap((g) => g.rows);
    for (const r of rows) wrap.append(cardEl(r, cols, pillCols, false));
    if (!rows.length) wrap.append(el('div', { class: 'db-empty', text: '該当するノートはありません' }));
    return wrap;
  }

  function list(def, res) {
    const wrap = el('div', { class: 'db-body db-list' });
    const cols = res.columns.filter((c) => c.id !== 'file.name' && c.id !== 'file.basename').slice(0, 3);
    const rows = res.rows || res.groups.flatMap((g) => g.rows);
    const ul = el('ul');
    for (const r of rows) {
      const li = el('li');
      li.append(el('a', { class: 'db-open', text: r.basename, onclick: (e) => (e.preventDefault(), app.openFile(r.path)) }));
      for (const c of cols) {
        const v = r.values[c.id];
        if (v === null || v === undefined || v === '') continue;
        const s = el('span', { class: 'db-list-prop' });
        s.append(renderValue(v, { key: keyOf(c.id) || '', onLink: (n) => app.openLink(n, r.path) }));
        li.append(s);
      }
      ul.append(li);
    }
    wrap.append(ul);
    if (!rows.length) wrap.append(el('div', { class: 'db-empty', text: '該当するノートはありません' }));
    return wrap;
  }

  // ---------------- 新規作成 ----------------
  async function createIn(def, res, group) {
    const props = defaultsFromFilters(def, res.view);
    if (group && group.key) props[group.key] = group.value === null ? null : group.value;
    if (opts.thisPath && /hasLink\(\s*this\.file\s*\)/.test(JSON.stringify([def.filters, res.view.filters]))) {
      // 「このページにリンクしているもの」ビューからの追加は、このページへのリンクを付ける
      const self = store.byPath.get(opts.thisPath);
      if (self) props.project = `[[${self.basename}]]`;
    }
    const rows = res.rows || res.groups.flatMap((g) => g.rows);
    const folderCount = new Map();
    rows.forEach((r) => folderCount.set(r.folder, (folderCount.get(r.folder) || 0) + 1));
    const common = [...folderCount.entries()].sort((a, b) => b[1] - a[1])[0];
    const folder = folderFromFilters(def) || (common ? common[0] : config()?.newFileFolder ?? '');
    await app.createNote({ folder, props, type: props.type || null });
  }

  // セルを編集中は描き直さない（入力欄が消えるため）。編集を終えると render() される
  const unsub = subscribe(() => {
    const a = document.activeElement;
    if (a && a.classList && a.classList.contains('cell-input') && container.contains(a)) return;
    render();
  });
  render();
  return {
    refresh: render,
    setView(name) {
      viewName = name;
      render();
    },
    destroy() {
      destroyed = true;
      unsub();
    },
  };
}
