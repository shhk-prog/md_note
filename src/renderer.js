// 画面側の本体：タブ・保存（自動保存）・保管庫・リンク・閲覧モード・データベース表示
import { EditorView } from '@codemirror/view';
import { marked } from 'marked';
import { createState, setEditorContext } from './editor.js';
import { store, setInfo, subscribe, resolve, fileUrl, isImage, config, hasVault } from './store.js';
import { initSidebar, setActivePath, setPanel } from './sidebar.js';
import { mountDbView, setDbContext } from './dbview.js';
import { initProps, updateHead, toggleProps } from './props.js';
import { openPicker, fuzzyFilter } from './palette.js';
import { el, escapeHtml, askText } from './ui.js';
import { splitFrontmatter, setProperty } from '../lib/yaml.mjs';
import { mergeTemplate } from '../lib/template.mjs';
import { parseBase } from '../lib/bases.mjs';
import { parseWikiTarget, extOf } from '../lib/links.mjs';
import { sanitizeInto } from './sanitize.js';
import { prefs, setPrefs, onPrefs } from './prefs.js';
import { openSettings, setSettingsContext } from './settings.js';
import { initOutline, refreshOutline } from './outline.js';

const $ = (id) => document.getElementById(id);
const api = window.api;

// ------------------------------------------------------------
// タブ
//   kind: 'note'（Markdown）| 'base'（データベース）
//   rel: 保管庫内のパス（保管庫のファイル）/ path: 絶対パス（保管庫の外のファイル）
// ------------------------------------------------------------
const tabs = [];
const closedTabs = []; // ⇧⌘T で戻すための履歴
let active = null;
let reading = false;
let nextId = 1;
let dbHandle = null;

const view = new EditorView({ parent: $('editor'), state: createState('', onDocChanged) });

const baseOf = (p) => (p ? p.split('/').pop() : '');
const tabName = (t) => {
  if (t.rel) return baseOf(t.rel).replace(/\.(md|base)$/i, '');
  if (t.path) return baseOf(t.path);
  return '無題';
};
const tabState = (t) => (t === active ? view.state : t.state);
const tabText = (t) => (t.kind === 'note' ? tabState(t).doc.toString() : '');
const isBlankTab = (t) => t && t.kind === 'note' && !t.rel && !t.path && !t.dirty && tabText(t) === '';
const folderOf = (rel) => (rel && rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');

function onDocChanged() {
  if (!active || active.kind !== 'note') return;
  const text = view.state.doc.toString();
  const dirty = text !== active.savedText;
  if (dirty !== active.dirty) {
    active.dirty = dirty;
    renderTabs();
    report();
  }
  if (dirty && active.rel) scheduleAutosave(active);
  refreshStats();
  updateHead(active.rel, text);
  updateWelcome();
  refreshOutline(text);
  if (reading) renderPreview();
}

function newTab({ kind = 'note', rel = null, path = null, content = '', dirty = false, baseView = null } = {}) {
  const tab = {
    id: nextId++,
    kind,
    rel,
    path,
    savedText: dirty ? '' : content,
    state: kind === 'note' ? createState(content, onDocChanged) : null,
    scrollTop: 0,
    reading: false,
    dirty,
    baseView,
    conflict: null,
    deleted: false,
    saveTimer: null,
  };
  const at = active ? tabs.indexOf(active) + 1 : tabs.length;
  tabs.splice(at, 0, tab);
  activateTab(tab);
  return tab;
}

function activateTab(tab) {
  if (!tab) return;
  if (active && active !== tab && active.kind === 'note' && tabs.includes(active)) {
    active.state = view.state;
    active.scrollTop = view.scrollDOM.scrollTop;
    active.reading = reading;
  }
  const changed = active !== tab;
  active = tab;
  document.body.classList.toggle('kind-base', tab.kind === 'base');
  if (tab.kind === 'note') {
    if (dbHandle) {
      dbHandle.destroy();
      dbHandle = null;
      $('dbview').replaceChildren();
    }
    if (changed || view.state !== tab.state) {
      view.setState(tab.state);
      const top = tab.scrollTop;
      requestAnimationFrame(() => {
        view.scrollDOM.scrollTop = top;
      });
    }
    setReading(tab.reading);
    updateHead(tab.rel, tabText(tab), { force: changed });
  } else {
    setReading(false);
    updateHead(null, '');
    if (changed || !dbHandle) {
      if (dbHandle) dbHandle.destroy();
      $('dbview').replaceChildren();
      dbHandle = mountDbView($('dbview'), {
        basePath: tab.rel,
        viewName: tab.baseView,
        onViewChange: (name) => {
          tab.baseView = name;
          saveSession();
        },
      });
    }
  }
  setActivePath(tab.rel);
  refreshOutline(tab.kind === 'note' ? tabText(tab) : null, { immediate: true });
  if (tab.rel) rememberRecent(tab.rel);
  renderTabs();
  renderBanner();
  refreshStats();
  updateWelcome();
  report();
  saveSession();
}

async function closeTab(tab = active, { force = false } = {}) {
  if (!tab) return false;
  if (tab.saveTimer) await saveTab(tab);
  if (!force && tab.dirty && !tab.rel) {
    activateTab(tab);
    const choice = await api.confirmCloseTab(tabName(tab));
    if (choice === 2) return false;
    if (choice === 0 && !(await saveTab(tab))) return false;
  }
  closedTabs.push(tab.rel ? { rel: tab.rel, kind: tab.kind } : tab.path ? { path: tab.path } : { content: tabText(tab) });
  if (closedTabs.length > 30) closedTabs.shift();

  if (tabs.length === 1) {
    // 最後のタブは閉じずに空にする（保管庫を使っているとき）
    if (hasVault()) {
      tabs.splice(0, 1);
      active = null;
      newTab();
      return true;
    }
    api.closeWindow();
    return true;
  }
  const i = tabs.indexOf(tab);
  tabs.splice(i, 1);
  if (tab === active) {
    active = null;
    activateTab(tabs[Math.min(i, tabs.length - 1)]);
  } else {
    renderTabs();
    report();
    saveSession();
  }
  return true;
}

function reopenClosedTab() {
  const c = closedTabs.pop();
  if (!c) return;
  if (c.rel) openFile(c.rel, { newTab: true });
  else if (c.path) api.openPath(c.path);
  else newTab({ content: c.content, dirty: c.content !== '' });
}

function cycleTab(dir) {
  if (tabs.length < 2) return;
  const i = tabs.indexOf(active);
  activateTab(tabs[(i + dir + tabs.length) % tabs.length]);
}

function selectTabNumber(n) {
  activateTab(n === 9 ? tabs[tabs.length - 1] : tabs[n - 1]);
}

// ------------------------------------------------------------
// 保存（保管庫のノートは自動保存）
// ------------------------------------------------------------
function setSaveState(text, cls = '') {
  const s = $('save-state');
  s.textContent = text;
  s.className = cls;
}

function scheduleAutosave(tab) {
  if (!prefs.autosave || !tab.rel || tab.kind !== 'note' || tab.conflict || tab.deleted) return;
  clearTimeout(tab.saveTimer);
  tab.saveTimer = setTimeout(() => saveTab(tab), prefs.autosaveDelay);
  if (tab === active) setSaveState('編集中…');
}

async function saveTab(tab = active, saveAs = false) {
  if (!tab || tab.kind !== 'note') return false;
  clearTimeout(tab.saveTimer);
  tab.saveTimer = null;
  const content = tabText(tab);
  if (tab.rel && !saveAs) {
    if (tab.conflict) {
      setSaveState('他の変更と食い違っています（上の表示から選んでください）', 'warn');
      return false;
    }
    try {
      await api.vault.write(tab.rel, content);
    } catch (e) {
      setSaveState('保存できませんでした: ' + e.message, 'warn');
      return false;
    }
    tab.deleted = false;
  } else {
    const res = await api.save(content, tab.path, saveAs);
    if (!res) return false;
    if (res.rel) {
      tab.rel = res.rel;
      tab.path = null;
    } else tab.path = res.path;
  }
  tab.savedText = content;
  tab.dirty = tabText(tab) !== content;
  if (tab === active) setSaveState('保存済み');
  renderTabs();
  renderBanner();
  report();
  saveSession();
  return true;
}

async function flushSaves() {
  await Promise.all(tabs.filter((t) => t.saveTimer).map((t) => saveTab(t)));
}

async function saveAllAndClose() {
  await flushSaves();
  for (const t of [...tabs]) {
    if (!t.dirty || t.rel) continue;
    activateTab(t);
    if (!(await saveTab(t))) return;
  }
  api.closeWindow();
}

// ウィンドウを閉じる前：自動保存を済ませ、保管庫の外の未保存ファイルだけ確認
async function requestClose() {
  await flushSaves();
  const pending = tabs.filter((t) => t.dirty && (!t.rel || t.conflict || !prefs.autosave));
  if (!pending.length) return api.closeWindow();
  const choice = await api.confirm({
    type: 'warning',
    message: '保存されていない変更があります。',
    detail: pending.map(tabName).join('、'),
    buttons: ['すべて保存', '保存しない', 'キャンセル'],
  });
  if (choice === 0) await saveAllAndClose();
  else if (choice === 1) api.closeWindow();
}

window.addEventListener('blur', () => flushSaves());

// 他の端末（Syncthing）や他のアプリでの変更
function replaceTabContent(tab, content, cursor = null) {
  const old = tabText(tab);
  let a = 0;
  while (a < old.length && a < content.length && old[a] === content[a]) a++;
  let b = 0;
  while (b < old.length - a && b < content.length - a && old[old.length - 1 - b] === content[content.length - 1 - b]) b++;
  const spec = { changes: { from: a, to: old.length - b, insert: content.slice(a, content.length - b) } };
  if (cursor !== null) spec.selection = { anchor: cursor };
  tab.savedText = content;
  if (tab === active) view.dispatch(spec);
  else tab.state = tab.state.update(spec).state;
  tab.dirty = false;
  renderTabs();
}

api.vault.onFileChanged(({ path, content }) => {
  if (content === null) return;
  for (const t of tabs) {
    if (t.rel !== path || t.kind !== 'note') continue;
    if (tabText(t) === content) {
      t.savedText = content;
      t.dirty = false;
      t.conflict = null;
      continue;
    }
    if (!t.dirty && !t.saveTimer) {
      replaceTabContent(t, content);
      if (t === active) setSaveState('他の端末の変更を反映しました');
    } else {
      t.conflict = { content };
      clearTimeout(t.saveTimer);
      t.saveTimer = null;
    }
  }
  renderBanner();
});

api.vault.onFileDeleted(({ path }) => {
  for (const t of tabs) if (t.rel === path) t.deleted = true;
  renderBanner();
});

function renderBanner() {
  const b = $('banner');
  const t = active;
  b.replaceChildren();
  b.hidden = true;
  if (!t) return;
  if (t.conflict) {
    b.hidden = false;
    b.append(
      el('span', { text: '⚠ このノートは他の端末（またはアプリ）で変更されました。こちらにも未保存の変更があります。' }),
      el('button', {
        class: 'btn',
        text: '向こうの版を読み込む',
        onclick: () => {
          const c = t.conflict.content;
          t.conflict = null;
          replaceTabContent(t, c);
          renderBanner();
        },
      }),
      el('button', {
        class: 'btn',
        text: 'こちらの版で上書き',
        onclick: async () => {
          t.conflict = null;
          await saveTab(t);
        },
      }),
      el('button', {
        class: 'btn',
        text: '向こうの版を別タブで見る',
        onclick: () => newTab({ content: t.conflict.content, dirty: true }),
      })
    );
  } else if (t.deleted) {
    b.hidden = false;
    b.append(
      el('span', { text: 'このファイルは削除または移動されました。' }),
      el('button', { class: 'btn', text: 'もう一度保存', onclick: () => saveTab(t) }),
      el('button', { class: 'btn', text: 'タブを閉じる', onclick: () => closeTab(t, { force: true }) })
    );
  }
}

// メインプロセスへ現在のタブ状況を伝える（タイトル・未保存マーク・重複オープン防止）
function report() {
  if (!active) return;
  api.reportTabs({
    paths: tabs.map((t) => t.rel || t.path).filter(Boolean),
    dirty: tabs.some((t) => (t.dirty && (!t.rel || !prefs.autosave)) || t.conflict),
    activePath: active.rel || active.path,
    title: tabName(active),
  });
  document.title = tabName(active);
}

// ------------------------------------------------------------
// セッション（保管庫ごとに開いていたタブを覚える）
// ------------------------------------------------------------
const sessionKey = () => (store.info ? `mdnote.session:${store.info.root}` : null);
let restoring = false;
function saveSession() {
  if (restoring || !sessionKey()) return;
  try {
    localStorage.setItem(
      sessionKey(),
      JSON.stringify({
        tabs: tabs.filter((t) => t.rel).map((t) => ({ rel: t.rel, kind: t.kind, baseView: t.baseView })),
        active: active && active.rel,
      })
    );
  } catch {
    /* 無視 */
  }
}

async function restoreSession() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(sessionKey()) || 'null');
  } catch {
    saved = null;
  }
  restoring = true;
  try {
    const list = prefs.startup === 'restore' ? (saved && saved.tabs ? saved.tabs : []).filter((t) => store.byPath.has(t.rel)) : [];
    if (prefs.startup === 'daily') {
      const rel = await api.vault.daily().catch(() => null);
      if (rel) await openFile(rel, { quiet: true });
    } else if (list.length) {
      // 1 つ目は起動時の空タブと入れ替える
      for (const [i, t] of list.entries()) await openFile(t.rel, { newTab: i > 0, view: t.baseView, quiet: true });
      const act = tabs.find((t) => t.rel === saved.active);
      if (act) activateTab(act);
    } else {
      const home = resolve('Home');
      if (home) await openFile(home, { quiet: true });
    }
  } finally {
    restoring = false;
  }
  saveSession();
}

// ------------------------------------------------------------
// 保管庫のファイルを開く・作る・名前を変える
// ------------------------------------------------------------
async function openFile(rel, { newTab: forceNew = false, line = null, sub = null, view: baseView = null, quiet = false } = {}) {
  const ext = extOf(rel);
  if (ext !== 'md' && ext !== 'base') {
    try {
      await api.vault.openExternal(rel);
    } catch (e) {
      toast(e.message);
    }
    return;
  }
  const existing = tabs.find((t) => t.rel === rel);
  if (existing) {
    activateTab(existing);
    if (baseView && dbHandle) dbHandle.setView(baseView);
  } else {
    let content = '';
    if (ext === 'md') {
      try {
        content = await api.vault.read(rel);
      } catch (e) {
        toast('開けませんでした: ' + e.message);
        return;
      }
    }
    if (!forceNew && isBlankTab(active)) {
      const i = tabs.indexOf(active);
      tabs.splice(i, 1);
      active = null;
    }
    newTab({ kind: ext === 'base' ? 'base' : 'note', rel, content, baseView: baseView || (ext === 'base' ? sub : null) });
  }
  if (ext === 'md') {
    if (line) jumpToLine(line);
    else if (sub) jumpToHeading(sub);
    if (!reading && !quiet) view.focus();
  }
}

function jumpToLine(n) {
  const doc = view.state.doc;
  const line = doc.line(Math.max(1, Math.min(doc.lines, n)));
  view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) });
}

function jumpToHeading(sub) {
  const doc = view.state.doc;
  const want = sub.trim().toLowerCase();
  for (let i = 1; i <= doc.lines; i++) {
    const m = /^#{1,6}\s+(.*)$/.exec(doc.line(i).text);
    if (m && m[1].trim().toLowerCase() === want) return jumpToLine(i);
  }
}

function defaultFolder() {
  const c = config();
  if (!c) return '';
  if (c.newFileFolder === null) return folderOf(active && active.rel);
  return c.newFileFolder || '';
}

let templatesCache = [];
async function refreshTemplates() {
  if (!hasVault()) {
    templatesCache = [];
    return;
  }
  try {
    templatesCache = await api.vault.templates();
  } catch {
    templatesCache = [];
  }
}

// opts: { folder, name, props, type, template, content, exact, focusTitle }
async function createNote(opts = {}) {
  if (!hasVault()) {
    newTab();
    view.focus();
    return null;
  }
  let template = opts.template || null;
  if (!template && opts.type) {
    const t = templatesCache.find((x) => x.type === opts.type);
    if (t) template = t.path;
  }
  let rel;
  try {
    rel = await api.vault.createNote({
      folder: opts.folder ?? defaultFolder(),
      name: opts.name || '無題',
      props: opts.props || null,
      template,
      content: opts.content,
      exact: !!opts.exact,
    });
  } catch (e) {
    toast('作成できませんでした: ' + e.message);
    return null;
  }
  await openFile(rel, { quiet: true });
  if (opts.focusTitle !== false && prefs.focusTitleOnCreate) {
    const title = $('page-title');
    title.focus();
    title.select();
  }
  return rel;
}

// 保管庫の中で名前を変える。開いているタブとリンクも追従させる
async function renamePath(rel, newRel, isDir = false) {
  if (rel === newRel) return true;
  await flushSaves();
  let res;
  try {
    res = await api.vault.rename(rel, newRel);
  } catch (e) {
    toast(e.message);
    return false;
  }
  for (const t of tabs) {
    if (t.rel === rel) t.rel = newRel;
    else if (isDir && t.rel && t.rel.startsWith(rel + '/')) t.rel = newRel + t.rel.slice(rel.length);
  }
  for (const u of res.updated || []) {
    const t = tabs.find((x) => x.rel === u.path);
    if (t && t.kind === 'note' && !t.dirty) replaceTabContent(t, u.content);
  }
  if (res.updated && res.updated.length) toast(`${res.updated.length} 件のノートのリンクを書き換えました`);
  renderTabs();
  report();
  saveSession();
  if (active) {
    setActivePath(active.rel);
    if (active.kind === 'note') updateHead(active.rel, tabText(active), { force: true });
  }
  return true;
}

async function renameItem(rel, isDir) {
  const name = baseOf(rel);
  const ext = !isDir && name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
  const shown = ext === '.md' ? name.slice(0, -3) : name;
  const v = await askText({ title: '新しい名前', value: shown });
  if (!v || !v.trim() || v.trim() === shown) return;
  let newName = v.trim().replace(/[\\/:]/g, ' ');
  if (ext === '.md' && !/\.md$/i.test(newName)) newName += '.md';
  const folder = folderOf(rel);
  await renamePath(rel, (folder ? folder + '/' : '') + newName, isDir);
}

async function renameFileTo(rel, base) {
  if (!rel || !store.byPath.has(rel)) return;
  const clean = base.replace(/[\\/:*?"<>|#^\[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return;
  const folder = folderOf(rel);
  await renamePath(rel, (folder ? folder + '/' : '') + clean + '.md');
}

async function moveItem(rel, toFolder) {
  const target = (toFolder ? toFolder + '/' : '') + baseOf(rel);
  if (target === rel) return;
  const isDir = store.info && store.info.dirs.includes(rel);
  await renamePath(rel, target, isDir);
}

async function trashItem(rel, isDir) {
  const choice = await api.confirm({
    type: 'warning',
    message: `「${baseOf(rel)}」を削除しますか？`,
    detail: '保管庫の .trash フォルダに移動します（Finder から戻せます）。',
    buttons: ['削除', 'キャンセル'],
  });
  if (choice !== 0) return;
  try {
    await api.vault.trash(rel);
  } catch (e) {
    toast(e.message);
    return;
  }
  for (const t of [...tabs]) {
    if (t.rel === rel || (isDir && t.rel && t.rel.startsWith(rel + '/'))) {
      clearTimeout(t.saveTimer);
      t.saveTimer = null;
      t.dirty = false;
      await closeTab(t, { force: true });
    }
  }
}

async function duplicate(rel) {
  try {
    const content = await api.vault.read(rel);
    await createNote({ folder: folderOf(rel), name: baseOf(rel).replace(/\.md$/, '') + ' のコピー', content, focusTitle: true });
  } catch (e) {
    toast(e.message);
  }
}

async function newFolder(parent) {
  const v = await askText({ title: '新しいフォルダの名前', value: '新しいフォルダ' });
  if (!v || !v.trim()) return;
  try {
    await api.vault.mkdir((parent ? parent + '/' : '') + v.trim().replace(/[\\/:]/g, ' '));
  } catch (e) {
    toast(e.message);
  }
}

// ノートのプロパティを書き換える（開いているタブがあればそちらを編集）
async function setPropertyOnFile(rel, key, value) {
  const t = tabs.find((x) => x.rel === rel && x.kind === 'note');
  if (t) {
    const next = setProperty(tabText(t), key, value);
    applyText(t, next);
    await saveTab(t);
    return;
  }
  try {
    const text = await api.vault.read(rel);
    await api.vault.write(rel, setProperty(text, key, value));
  } catch (e) {
    toast(e.message);
  }
}

// 本文全体を新しい内容にする（差分だけ置き換えて、カーソルをなるべく保つ）
function applyText(tab, next, cursor = null) {
  const old = tabText(tab);
  if (old === next) return;
  let a = 0;
  while (a < old.length && a < next.length && old[a] === next[a]) a++;
  let b = 0;
  while (b < old.length - a && b < next.length - a && old[old.length - 1 - b] === next[next.length - 1 - b]) b++;
  const spec = { changes: { from: a, to: old.length - b, insert: next.slice(a, next.length - b) } };
  if (cursor !== null) spec.selection = { anchor: cursor };
  if (tab === active) view.dispatch(spec);
  else {
    tab.state = tab.state.update(spec).state;
    tab.dirty = tabText(tab) !== tab.savedText;
    if (tab.dirty) scheduleAutosave(tab);
  }
}

// ------------------------------------------------------------
// リンク
// ------------------------------------------------------------
async function openLink(target, { sub = null, kind = 'wiki', newTab: nt = false, from = null } = {}) {
  if (!hasVault()) return toast('リンク先を開くには保管庫を開いてください');
  const source = from ?? (active && active.rel) ?? '';
  const rel = resolve(target, source, kind);
  if (rel) return openFile(rel, { newTab: nt, sub, view: sub });
  if (kind === 'md') return toast(`見つかりません: ${target}`);
  // まだ無いノートへのリンク → 作る（Obsidian と同じ）
  const parts = target.split('/');
  const name = parts.pop();
  const folder = parts.length ? parts.join('/') : defaultFolder();
  await createNote({ folder, name, exact: true, focusTitle: false });
  view.focus();
}

// リンクとして書くときの名前（同名が無ければファイル名だけ）
function linkTextFor(rel) {
  const name = baseOf(rel);
  const short = /\.md$/i.test(name) ? name.slice(0, -3) : name;
  const same = store.files.filter((f) => f.name.toLowerCase() === name.toLowerCase()).length;
  if (same <= 1) return short;
  return /\.md$/i.test(rel) ? rel.slice(0, -3) : rel;
}

let noteNamesCache = { v: -1, list: [] };
function noteNames() {
  if (noteNamesCache.v === store.version) return noteNamesCache.list;
  const list = store.files
    .filter((f) => f.ext === 'md' || f.ext === 'base' || isImage(f.path) || f.ext === 'pdf')
    .sort((a, b) => b.mtime - a.mtime)
    .map((f) => ({
      name: f.ext === 'md' ? f.basename : f.name,
      detail: f.folder,
      insert: linkTextFor(f.path),
      icon: f.ext === 'base' ? '▦' : f.ext === 'md' ? '' : '🖼',
    }));
  noteNamesCache = { v: store.version, list };
  return list;
}

let baseViewsCache = { v: -1, list: [] };
async function refreshBaseViews() {
  const v = store.version;
  const list = [];
  for (const f of store.files.filter((x) => x.ext === 'base')) {
    try {
      const def = parseBase(await api.vault.read(f.path));
      for (const vw of def.views) list.push({ base: f.basename, view: vw.name });
    } catch {
      /* 読めない .base は飛ばす */
    }
  }
  baseViewsCache = { v, list };
}

// ------------------------------------------------------------
// 埋め込み（![[...]]）の表示：画像・PDF・データベース・ノート
// ------------------------------------------------------------
function renderEmbed(dom, target, sub, source, onResize = () => {}) {
  dom.classList.add('embed');
  const rel = hasVault() ? resolve(target, source || '') : null;
  if (!rel) {
    dom.append(el('div', { class: 'embed-missing', text: `見つかりません: ${target}` }));
    return null;
  }
  const ext = extOf(rel);
  if (isImage(rel)) {
    const f = store.byPath.get(rel);
    const img = el('img', { class: 'embed-image', src: fileUrl(rel) + (f ? `?v=${Math.round(f.mtime)}` : ''), alt: target });
    img.addEventListener('load', onResize);
    img.addEventListener('dblclick', () => api.vault.openExternal(rel));
    dom.append(img);
    return null;
  }
  if (ext === 'base') {
    const handle = mountDbView(dom, { basePath: rel, viewName: sub, thisPath: source, embedded: true, onResize });
    return () => handle.destroy();
  }
  if (ext === 'md') {
    const box = el('div', { class: 'embed-note' });
    dom.append(box);
    let lastMtime = -1;
    const draw = async () => {
      const f = store.byPath.get(rel);
      if (!f || f.mtime === lastMtime) return;
      lastMtime = f.mtime;
      let text = '';
      try {
        text = await api.vault.read(rel);
      } catch {
        return;
      }
      let body = splitFrontmatter(text).body;
      if (sub) body = sectionOf(body, sub) ?? body;
      const head = el('a', { class: 'embed-note-title', text: f.basename + (sub ? ` › ${sub}` : ''), onclick: (e) => (e.preventDefault(), openFile(rel, { sub })) });
      const content = el('div', { class: 'markdown-body' });
      renderMarkdownInto(content, body, rel, 1);
      box.replaceChildren(head, content);
      onResize();
    };
    draw();
    return subscribe(draw);
  }
  dom.append(
    el('a', {
      class: 'embed-file',
      text: `📄 ${baseOf(rel)} を開く`,
      onclick: (e) => {
        e.preventDefault();
        api.vault.openExternal(rel);
      },
    })
  );
  return null;
}

function sectionOf(body, heading) {
  const lines = body.split('\n');
  const want = heading.trim().toLowerCase();
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(#{1,6})\s+(.*)$/.exec(lines[i]);
    if (!m) continue;
    if (start < 0 && m[2].trim().toLowerCase() === want) {
      start = i;
      level = m[1].length;
    } else if (start >= 0 && m[1].length <= level) {
      return lines.slice(start, i).join('\n');
    }
  }
  return start >= 0 ? lines.slice(start).join('\n') : null;
}

// ------------------------------------------------------------
// 閲覧モード（Markdown → HTML）
// ------------------------------------------------------------
let mdSource = '';
marked.use({
  gfm: true,
  extensions: [
    {
      name: 'wiki',
      level: 'inline',
      start(src) {
        const i = src.indexOf('[[');
        if (i < 0) return undefined;
        return i > 0 && src[i - 1] === '!' ? i - 1 : i;
      },
      tokenizer(src) {
        const m = /^(!?)\[\[([^\[\]\n]+?)\]\]/.exec(src);
        if (!m) return undefined;
        const t = parseWikiTarget(m[2]);
        return { type: 'wiki', raw: m[0], embed: m[1] === '!', target: t.target, sub: t.sub, alias: t.alias };
      },
      renderer(tok) {
        const attrs = `data-target="${escapeHtml(tok.target)}" data-sub="${escapeHtml(tok.sub || '')}"`;
        if (tok.embed) return `<span class="md-embed" ${attrs}></span>`;
        const label = tok.alias || (tok.sub ? `${tok.target} › ${tok.sub}` : tok.target);
        const ok = hasVault() && resolve(tok.target, mdSource) ? '' : ' unresolved';
        return `<a class="wikilink${ok}" ${attrs}>${escapeHtml(label)}</a>`;
      },
    },
  ],
});

const previewCleanups = [];
function renderMarkdownInto(container, text, rel, depth = 0) {
  mdSource = rel || '';
  // ノートに書かれた HTML はそのまま使わず、無害化してから表示する
  sanitizeInto(container, marked.parse(text));
  const dir = rel ? folderOf(rel) : active && active.path ? active.path.slice(0, active.path.lastIndexOf('/')) : null;
  container.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src') || '';
    if (!src || /^([a-z]+:|\/)/i.test(src)) return;
    let decoded = src;
    try {
      decoded = decodeURIComponent(src);
    } catch {
      /* そのまま */
    }
    const r = rel && hasVault() ? resolve(decoded, rel, 'md') : null;
    if (r) img.src = fileUrl(r);
    else if (dir && !rel) img.src = new URL(src, 'file://' + encodeURI(dir) + '/').href;
  });
  container.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href');
    if (/^https?:/i.test(href)) {
      a.setAttribute('target', '_blank');
      return;
    }
    if (href.startsWith('#')) return;
    a.addEventListener('click', (e) => {
      e.preventDefault();
      let target = href.split('#')[0];
      try {
        target = decodeURIComponent(target);
      } catch {
        /* そのまま */
      }
      openLink(target, { kind: 'md', from: rel, sub: href.includes('#') ? href.slice(href.indexOf('#') + 1) : null, newTab: e.metaKey });
    });
  });
  container.querySelectorAll('a.wikilink').forEach((a) => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      openLink(a.dataset.target, { sub: a.dataset.sub || null, from: rel, newTab: e.metaKey });
    });
  });
  container.querySelectorAll('.md-embed').forEach((span) => {
    if (depth >= 2) {
      span.replaceWith(el('a', { class: 'wikilink', text: span.dataset.target, onclick: () => openLink(span.dataset.target, { from: rel }) }));
      return;
    }
    const cleanup = renderEmbed(span, span.dataset.target, span.dataset.sub || null, rel);
    if (cleanup && depth === 0) previewCleanups.push(cleanup);
  });
  // コールアウト  > [!note] タイトル
  container.querySelectorAll('blockquote').forEach((bq) => {
    const p = bq.querySelector('p');
    if (!p) return;
    const m = /^\[!(\w+)\]([+-]?)\s*([^\n]*)/.exec(p.textContent);
    if (!m) return;
    bq.classList.add('callout', 'callout-' + m[1].toLowerCase());
    const first = p.firstChild;
    if (first && first.nodeType === 3) first.textContent = first.textContent.replace(/^\[!\w+\][+-]?\s*/, '');
    const title = el('div', { class: 'callout-title', text: m[3] || m[1] });
    if (m[3] && first && first.nodeType === 3) first.textContent = first.textContent.replace(m[3], '').replace(/^\s*\n?/, '');
    bq.prepend(title);
  });
}

function renderPreview() {
  while (previewCleanups.length) {
    const fn = previewCleanups.pop();
    try {
      fn();
    } catch {
      /* 無視 */
    }
  }
  const text = view.state.doc.toString();
  const body = active && active.rel ? splitFrontmatter(text).body : text;
  renderMarkdownInto($('preview'), body, active && active.rel);
}

function setReading(on) {
  reading = on;
  document.body.classList.toggle('reading', on);
  $('mode-toggle').textContent = on ? '編集' : '閲覧';
  if (on) renderPreview();
  if (active && active.kind === 'note') refreshOutline(tabText(active), { immediate: true });
}

$('mode-toggle').addEventListener('click', () => {
  if (!active || active.kind !== 'note') return;
  setReading(!reading);
  if (reading) $('preview').scrollTop = 0;
  else view.focus();
});

// ------------------------------------------------------------
// タブバー・ステータスバー・お知らせ
// ------------------------------------------------------------
function renderTabs() {
  const bar = $('tabs');
  bar.innerHTML = '';
  for (const t of tabs) {
    const tabEl = document.createElement('div');
    tabEl.className = 'tab' + (t === active ? ' active' : '') + (t.dirty && (!t.rel || !prefs.autosave) ? ' dirty' : '') + (t.kind === 'base' ? ' base' : '');
    tabEl.title = t.rel || t.path || '無題';

    const name = document.createElement('span');
    name.className = 'tab-name';
    name.textContent = (t.kind === 'base' ? '▦ ' : '') + tabName(t);

    const close = document.createElement('button');
    close.className = 'tab-close';
    close.title = 'タブを閉じる (⌘W)';
    close.innerHTML = '<span class="x">×</span><span class="dot">●</span>';
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTab(t);
    });

    tabEl.addEventListener('mousedown', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        closeTab(t);
      } else if (e.button === 0 && !e.target.closest('.tab-close')) {
        activateTab(t);
        if (!reading && t.kind === 'note') view.focus();
      }
    });
    tabEl.append(name, close);
    bar.append(tabEl);
  }
  const plus = document.createElement('button');
  plus.className = 'tab-new';
  plus.title = '新規ノート (⌘N)';
  plus.textContent = '+';
  plus.addEventListener('click', () => (hasVault() ? createNote({}) : (newTab(), view.focus())));
  bar.append(plus);
  const activeEl = bar.querySelector('.tab.active');
  if (activeEl) activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function refreshStats() {
  if (!active || active.kind !== 'note') {
    $('stats').textContent = '';
    return;
  }
  const doc = view.state.doc;
  const chars = doc.toString().replace(/\s/g, '').length;
  $('stats').textContent = `${chars.toLocaleString()} 文字 · ${doc.lines.toLocaleString()} 行`;
  if (!active.saveTimer) {
    if (active.rel && !prefs.autosave && active.dirty) setSaveState('未保存（⌘S で保存）', 'warn');
    else setSaveState(active.rel ? (active.dirty ? '' : '保存済み') : active.dirty ? '未保存' : '');
  }
}

let toastTimer = null;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.hidden = true;
  }, 3500);
}

function updateWelcome() {
  const show = !hasVault() && (!active || isBlankTab(active)) && tabs.length <= 1;
  $('welcome').hidden = !show;
}

// ------------------------------------------------------------
// 保管庫
// ------------------------------------------------------------
async function setVaultInfo(info, { restore = false } = {}) {
  const prevRoot = store.info ? store.info.root : null;
  setInfo(info);
  document.body.classList.toggle('has-vault', !!info);
  $('vault-name').textContent = info ? info.name : '';
  refreshTemplates();
  refreshBaseViews();
  if (info && (restore || info.root !== prevRoot)) {
    if (prevRoot && info.root !== prevRoot) {
      // 前の保管庫のタブは閉じる
      await flushSaves();
      for (const t of [...tabs]) if (t.rel) await closeTab(t, { force: true });
    }
    await restoreSession();
  }
  updateWelcome();
}

async function chooseVault() {
  try {
    await api.vault.choose();
  } catch (e) {
    toast(e.message);
  }
}

api.vault.onOpened((info) => setVaultInfo(info, { restore: true }));
api.vault.onIndex((info) => {
  if (!info) return;
  setInfo(info);
  refreshTemplates();
  if (baseViewsCache.v !== store.version) refreshBaseViews();
  if (active && active.kind === 'note' && active.rel) setActivePath(active.rel);
});
api.vault.onOpen(({ path }) => openFile(path));

// エディタ・サイドバー・DB 表示・プロパティ欄に渡す操作
setEditorContext({
  getPath: () => (active && active.rel) || '',
  resolve: (target, kind = 'wiki') => (hasVault() ? resolve(target, (active && active.rel) || '', kind) : null),
  openLink: (target, opts = {}) => openLink(target, opts),
  noteNames: () => (hasVault() ? noteNames() : []),
  renderEmbed: (dom, target, sub, source, onResize) => renderEmbed(dom, target, sub, source, onResize),
  saveImage: async (file) => {
    if (!hasVault() || !active || !active.rel) {
      toast('画像を貼るには、保管庫のノートを開いてください');
      return null;
    }
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const name = file.name && file.name !== 'image.png' ? file.name : `Pasted image ${stamp}.png`;
    try {
      const rel = await api.vault.saveAttachment({ name, data: new Uint8Array(await file.arrayBuffer()), fromPath: active.rel });
      return `![[${linkTextFor(rel)}]]`;
    } catch (e) {
      toast(e.message);
      return null;
    }
  },
  pickTemplate: () => pickTemplate(),
  templateNames: () => templatesCache.map((t) => t.name),
  insertTemplate: (name) => insertTemplate(name),
  baseViews: () => baseViewsCache.list,
  // 「/新しいページ」：今のノートと同じフォルダにページを作り、リンクを返す
  createPage: async () => {
    if (!hasVault()) return toast('ページを作るには保管庫を開いてください'), null;
    const name = await askText({ title: '新しいページの名前', value: '', placeholder: '例: 条件Aの考察' });
    if (!name || !name.trim()) return null;
    try {
      const rel = await api.vault.createNote({ folder: active && active.rel ? folderOf(active.rel) : defaultFolder(), name: name.trim() });
      return `[[${linkTextFor(rel)}]]`;
    } catch (e) {
      toast(e.message);
      return null;
    }
  },
  pickBaseView: () =>
    new Promise((resolve) => {
      if (!baseViewsCache.list.length) {
        toast('データベース（.base）がまだありません');
        return resolve(null);
      }
      openPicker({
        placeholder: '埋め込むデータベースとビューを選ぶ',
        items: async (q) => fuzzyFilter(baseViewsCache.list, q, (b) => [`${b.base} ${b.view}`]).map((b) => ({ label: `${b.base} / ${b.view}`, icon: '▦', value: b })),
        onPick: (it) => resolve(`![[${it.value.base}.base#${it.value.view}]]`),
      });
      // 閉じられたときは何もしない（Promise は解決されないまま破棄される）
    }),
  pickAttachment: async () => {
    if (!hasVault() || !active || !active.rel) return toast('添付するには保管庫のノートを開いてください'), [];
    try {
      const rels = await api.vault.pickAttachment(active.rel);
      return rels.map((rel) => `![[${linkTextFor(rel)}]]`);
    } catch (e) {
      toast(e.message);
      return [];
    }
  },
});

const appCtx = {
  openFile: (rel, opts) => openFile(rel, opts),
  openLink: (name, from) => openLink(name, { from }),
  setProperty: (rel, key, value) => setPropertyOnFile(rel, key, value),
  createNote: (opts) => createNote(opts),
  duplicate: (rel) => duplicate(rel),
  trash: (rel, isDir) => trashItem(rel, isDir),
  rename: (rel, isDir) => renameItem(rel, isDir),
  move: (rel, folder) => moveItem(rel, folder),
  newFolder: (parent) => newFolder(parent),
  chooseVault: () => chooseVault(),
  setVaultInfo: (info) => setVaultInfo(info),
};
setDbContext(appCtx);
initSidebar({ ...appCtx, openSettings: () => openSettings() });
setSettingsContext({
  toast: (t) => toast(t),
  chooseVault: () => chooseVault(),
  openHelp: (prefix) => openHelp(prefix),
  rescan: async () => setVaultInfo(await api.vault.rescan()),
});
api.settings.onChanged((p) => setPrefs(p));
onPrefs(() => {
  renderTabs();
  report();
  refreshStats();
  refreshOutline(active && active.kind === 'note' ? tabText(active) : null, { immediate: true });
});
initOutline({ view, isReading: () => reading, previewEl: $('preview'), enabled: () => prefs.showOutline && !!active && active.kind === 'note' });
initProps({
  focusEditor: () => view.focus(),
  renameFile: (rel, name) => renameFileTo(rel, name),
  openLink: (name) => openLink(name),
  refreshHead: () => active && active.kind === 'note' && updateHead(active.rel, tabText(active), { force: true }),
  // rel のノートの frontmatter を書き換える（開いていなければファイルを直接）
  editFrontmatter: async (rel, fn) => {
    if (!rel) return;
    const t = tabs.find((x) => x.rel === rel && x.kind === 'note');
    if (t) return applyText(t, fn(tabText(t)));
    try {
      await api.vault.write(rel, fn(await api.vault.read(rel)));
    } catch (e) {
      toast(e.message);
    }
  },
});

// ------------------------------------------------------------
// テンプレート・クイックオープン・日記
// ------------------------------------------------------------
function pickTemplate() {
  if (!hasVault()) return toast('テンプレートは保管庫を開くと使えます');
  if (!active || active.kind !== 'note') return;
  openPicker({
    placeholder: 'テンプレートを選ぶ',
    hint: 'Enter で挿入 · Esc で閉じる',
    items: async (q) => fuzzyFilter(templatesCache, q, (t) => t.name).map((t) => ({ label: t.name, detail: t.type ? `type: ${t.type}` : '', icon: '📄', value: t.path })),
    onPick: (it) => insertTemplate(it.value),
  });
}

async function insertTemplate(nameOrPath) {
  if (!active || active.kind !== 'note') return;
  const tab = active;
  let text;
  try {
    text = await api.vault.templateText(nameOrPath, tabName(tab));
  } catch (e) {
    return toast(e.message);
  }
  const cur = tabText(tab);
  const res = mergeTemplate(cur, text, tab === active ? view.state.selection.main.head : null);
  applyText(tab, res.text, Math.min(res.cursor, res.text.length));
  view.focus();
}

function quickOpen() {
  if (!hasVault()) return chooseVault();
  let recent = [];
  try {
    recent = JSON.parse(localStorage.getItem(`mdnote.recent:${store.info.root}`) || '[]');
  } catch {
    recent = [];
  }
  const files = store.files.filter((f) => f.ext === 'md' || f.ext === 'base' || f.ext === 'pdf');
  openPicker({
    placeholder: 'ノート名で検索（⇧Enter で新規作成）',
    hint: 'Enter で開く · ⌘Enter で新しいタブ · ⇧Enter で作成 · Esc で閉じる',
    items: async (q) => {
      let list;
      if (!q.trim()) {
        const rank = (p) => {
          const i = recent.indexOf(p);
          return i < 0 ? 1e9 : i;
        };
        list = [...files].sort((a, b) => rank(a.path) - rank(b.path) || b.mtime - a.mtime).slice(0, 40);
      } else list = fuzzyFilter(files, q, (f) => [f.basename, f.path]);
      return list.map((f) => ({ label: f.ext === 'md' ? f.basename : f.name, detail: f.folder, icon: f.ext === 'base' ? '▦' : f.ext === 'pdf' ? '📄' : '', value: f.path }));
    },
    onPick: (it, e) => openFile(it.value, { newTab: !!(e && e.metaKey) }),
    onCreate: (q) => createNote({ name: q, focusTitle: false }).then(() => view.focus()),
  });
}

// 最近開いたノート（クイックオープンの並び順用）
function rememberRecent(rel) {
  if (!rel || !store.info) return;
  const key = `mdnote.recent:${store.info.root}`;
  try {
    const list = JSON.parse(localStorage.getItem(key) || '[]').filter((p) => p !== rel);
    list.unshift(rel);
    localStorage.setItem(key, JSON.stringify(list.slice(0, 50)));
  } catch {
    /* 無視 */
  }
}

async function openDaily() {
  if (!hasVault()) return chooseVault();
  try {
    const rel = await api.vault.daily();
    await openFile(rel);
  } catch (e) {
    toast(e.message);
  }
}

// 説明書（保管庫の「このアプリについて」フォルダ）を開く。prefix で特定のファイル（"03" など）
async function openHelp(prefix = null) {
  if (!hasVault()) return toast('説明書は保管庫を開くと「このアプリについて」フォルダに置かれます');
  try {
    let rel = await api.settings.firstHelp();
    if (prefix) {
      const hit = store.files.find((f) => f.folder === 'このアプリについて' && f.name.startsWith(prefix));
      if (hit) rel = hit.path;
    }
    if (rel) await openFile(rel);
    else toast('説明書が見つかりません');
  } catch (e) {
    toast(e.message);
  }
}

function openHome() {
  if (!hasVault()) return chooseVault();
  const home = resolve('Home');
  if (home) openFile(home);
  else toast('Home.md が見つかりません');
}

// ------------------------------------------------------------
// サイドバーの表示・幅
// ------------------------------------------------------------
function setSidebar(open) {
  document.body.classList.toggle('no-sidebar', !open);
  try {
    localStorage.setItem('mdnote.sidebar', open ? '1' : '0');
  } catch {
    /* 無視 */
  }
}
$('sidebar-toggle').addEventListener('click', () => setSidebar(document.body.classList.contains('no-sidebar')));
try {
  if (localStorage.getItem('mdnote.sidebar') === '0') document.body.classList.add('no-sidebar');
  const w = Number(localStorage.getItem('mdnote.sidebarWidth'));
  if (w) document.documentElement.style.setProperty('--sidebar-w', w + 'px');
} catch {
  /* 無視 */
}
$('sidebar-resizer').addEventListener('mousedown', (e) => {
  e.preventDefault();
  const startX = e.clientX;
  const startW = $('sidebar').getBoundingClientRect().width;
  const move = (ev) => {
    const w = Math.max(180, Math.min(520, startW + ev.clientX - startX));
    document.documentElement.style.setProperty('--sidebar-w', w + 'px');
  };
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    try {
      localStorage.setItem('mdnote.sidebarWidth', String(Math.round($('sidebar').getBoundingClientRect().width)));
    } catch {
      /* 無視 */
    }
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});

// ようこそ画面
$('welcome').replaceChildren(
  el(
    'div',
    { class: 'welcome-box' },
    el('h1', { text: 'MDNote' }),
    el('p', { text: 'フォルダを「保管庫」として開くと、ノート・タスク・日記をまとめて扱えます。Obsidian の保管庫もそのまま開けます。' }),
    el('button', { class: 'btn primary', text: '保管庫を開く…（⇧⌘O）', onclick: () => chooseVault() }),
    el('button', { class: 'btn', text: 'ファイルを 1 つだけ開く…（⌘O）', onclick: () => api.openFileDialog() })
  )
);

// ------------------------------------------------------------
// メインプロセス（メニュー・Finder）からの通知
// ------------------------------------------------------------
api.onFileOpened(({ path, content }) => {
  const existing = tabs.find((t) => t.path === path);
  if (existing) return activateTab(existing);
  if (isBlankTab(active)) {
    tabs.splice(tabs.indexOf(active), 1);
    active = null;
  }
  newTab({ path, content });
  if (!reading) view.focus();
});
api.onFocusPath((p) => {
  const root = store.info ? store.info.root : null;
  const rel = root && p.startsWith(root + '/') ? p.slice(root.length + 1) : null;
  activateTab(tabs.find((t) => (rel && t.rel === rel) || t.path === p));
});

api.onFullscreen((on) => document.body.classList.toggle('fullscreen', on));

api.onMenu(async (cmd) => {
  switch (cmd) {
    case 'save': await saveTab(active, false); break;
    case 'save-as': await saveTab(active, true); break;
    case 'toggle-reading':
      if (!active || active.kind !== 'note') break;
      setReading(!reading);
      if (!reading) view.focus();
      break;
    case 'new-tab': newTab(); view.focus(); break;
    case 'new-note': await createNote({}); break;
    case 'close-tab': await closeTab(); break;
    case 'reopen-tab': reopenClosedTab(); break;
    case 'next-tab': cycleTab(1); break;
    case 'prev-tab': cycleTab(-1); break;
    case 'save-all-and-close': await saveAllAndClose(); break;
    case 'request-close': await requestClose(); break;
    case 'quick-open': quickOpen(); break;
    case 'daily-note': await openDaily(); break;
    case 'open-home': openHome(); break;
    case 'insert-template': pickTemplate(); break;
    case 'vault-search':
      setSidebar(true);
      setPanel('search');
      break;
    case 'toggle-sidebar': setSidebar(document.body.classList.contains('no-sidebar')); break;
    case 'toggle-props': toggleProps(); break;
    case 'reveal':
      if (active && active.rel) api.vault.reveal(active.rel);
      break;
    case 'open-settings': openSettings(); break;
    case 'open-settings:security': openSettings('check'); break;
    case 'open-help': openHelp(); break;
  }
});

// ⌃Tab / ⌃⇧Tab / ⌘1〜9
window.addEventListener(
  'keydown',
  (e) => {
    if (e.ctrlKey && !e.metaKey && e.key === 'Tab') {
      e.preventDefault();
      cycleTab(e.shiftKey ? -1 : 1);
    } else if (e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && /^[1-9]$/.test(e.key)) {
      e.preventDefault();
      selectTabNumber(Number(e.key));
    }
  },
  true
);

// ファイルのドロップ：.md はタブで開く、それ以外（画像・PDF など）は添付として取り込んでリンクを入れる
window.addEventListener('dragover', (e) => {
  if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault();
}, true);
window.addEventListener(
  'drop',
  async (e) => {
    const files = [...((e.dataTransfer && e.dataTransfer.files) || [])];
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    const inEditor = $('editor').contains(e.target) && active && active.kind === 'note' && active.rel && hasVault();
    const pos = inEditor ? view.posAtCoords({ x: e.clientX, y: e.clientY }) : null;
    const links = [];
    for (const f of files) {
      const p = api.pathForFile(f);
      if (!p) continue;
      if (/\.(md|markdown|txt)$/i.test(p)) api.openPath(p);
      else if (inEditor) {
        try {
          const rel = await api.vault.importFile(p, active.rel);
          links.push(`![[${linkTextFor(rel)}]]`);
        } catch (err) {
          toast(err.message);
        }
      }
    }
    if (links.length) {
      const at = pos ?? view.state.selection.main.head;
      view.dispatch({ changes: { from: at, insert: links.join('\n') + '\n' } });
      view.focus();
    }
  },
  true
);

// ------------------------------------------------------------
// 起動
// ------------------------------------------------------------
(async () => {
  try {
    setPrefs((await api.settings.get()).app);
  } catch {
    /* 既定値のまま */
  }
  newTab();
  let info = null;
  try {
    info = await api.vault.get();
  } catch {
    info = null;
  }
  if (info) await setVaultInfo(info, { restore: true });
  updateWelcome();
  if (active && active.kind === 'note') view.focus();
})();
