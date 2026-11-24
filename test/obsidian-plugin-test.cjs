// node test/obsidian-plugin-test.cjs … Obsidian を偽物に差し替えて、自作プラグインの「/」メニューを確かめる
const Module = require('module');
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

// ---- 偽の obsidian モジュール ----
const opened = [];
class Base { constructor(app) { this.app = app; } }
const fake = {
  Plugin: class extends Base {
    constructor(app, manifest) { super(app); this.manifest = manifest; this._events = []; }
    async loadData() { return this._data || null; }
    async saveData(d) { this._data = d; }
    registerEditorSuggest(s) { this._suggest = s; }
    registerEvent(e) { this._events.push(e); }
    registerDomEvent() {}
    addSettingTab(t) { this._tab = t; }
    addCommand(c) { (this._cmds = this._cmds || {})[c.id] = c; }
  },
  EditorSuggest: class extends Base { close() { this.closed = true; } setInstructions(i) { this.instr = i; } },
  Modal: class extends Base { open() { opened.push(this); } close() {} },
  FuzzySuggestModal: class extends Base { setPlaceholder() {} open() { opened.push(this); } },
  PluginSettingTab: class extends Base { constructor(app, plugin) { super(app); this.plugin = plugin; } },
  Setting: class {},
  Notice: class { constructor(msg) { fake.notices.push(msg); } },
  MarkdownView: class {},
  normalizePath: (p) => p.replace(/\/+/g, '/').replace(/^\//, ''),
  Platform: { isMobile: false },
  notices: [],
};
const orig = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'obsidian') return fake;
  return orig.call(this, req, ...rest);
};

const pluginDir = path.join(__dirname, '..', 'obsidian-plugin', 'researchvault-tools');
const Plugin = require(path.join(pluginDir, 'main.js'));
const T = Plugin._test;
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
assert.equal(manifest.id, 'researchvault-tools');
assert.equal(manifest.isDesktopOnly, false);

// ---- 偽のエディタ ----
class Editor {
  constructor(text) { this.lines = text.split('\n'); this.cursor = { line: 0, ch: 0 }; this.sel = null; }
  getLine(i) { return this.lines[i] ?? ''; }
  get text() { return this.lines.join('\n'); }
  off(pos) { let o = 0; for (let i = 0; i < pos.line; i++) o += this.lines[i].length + 1; return o + pos.ch; }
  replaceRange(text, from, to) {
    const t = this.text;
    const a = this.off(from);
    const b = to ? this.off(to) : a;
    this.lines = (t.slice(0, a) + text + t.slice(b)).split('\n');
  }
  setCursor(p) { this.cursor = p; this.sel = null; }
  getCursor() { return this.cursor; }
  setSelection(a, b) { this.sel = [a, b]; }
  selectedText() { return this.sel ? this.text.slice(this.off(this.sel[0]), this.off(this.sel[1])) : ''; }
}

// ---- 偽のアプリ ----
const files = new Map();
const baseText = fs.readFileSync(path.join(__dirname, 'fixture-vault', '_bases', 'タスク.base'), 'utf8');
const app = {
  vault: {
    getFiles: () => [{ path: '_bases/タスク.base', basename: 'タスク', extension: 'base' }, { path: 'Home.md', basename: 'Home', extension: 'md' }],
    cachedRead: async () => baseText,
    getAbstractFileByPath: (p) => (files.has(p) ? {} : null),
    create: async (p, d) => { files.set(p, d); return { path: p, basename: p.split('/').pop().replace(/\.md$/, '') }; },
  },
  workspace: { on: () => ({}), onLayoutReady: () => {}, iterateAllLeaves: () => {} },
  metadataCache: { on: () => ({}) },
  fileManager: { generateMarkdownLink: (f) => `[[${f.basename}]]` },
  commands: { executeCommandById: (id) => { app.ran = id; return true; } },
  internalPlugins: { getPluginById: () => ({ enabled: true }) },
};

(async () => {
  const plugin = new Plugin(app, manifest);
  await plugin.onload();
  assert.ok(plugin._suggest, 'suggest registered');
  assert.ok(fake.notices.some((n) => n.includes('スラッシュコマンド')), 'warns about core slash plugin');
  const sug = plugin._suggest;

  // 1) 出る・出ない
  let ed = new Editor('/');
  let trig = sug.onTrigger({ line: 0, ch: 1 }, ed);
  assert.deepEqual(trig, { start: { line: 0, ch: 0 }, end: { line: 0, ch: 1 }, query: '' });
  ed = new Editor('本文 /h2');
  trig = sug.onTrigger({ line: 0, ch: 6 }, ed);
  assert.equal(trig.query, 'h2');
  assert.equal(trig.start.ch, 3);
  assert.equal(sug.onTrigger({ line: 0, ch: 3 }, new Editor('a/b')), null, 'no menu inside words / paths');
  assert.equal(sug.onTrigger({ line: 2, ch: 1 }, new Editor('```\ncode\n/\n```')), null, 'no menu inside code');
  assert.ok(sug.onTrigger({ line: 3, ch: 1 }, new Editor('```\ncode\n```\n/')), 'menu after code block');
  plugin.settings.slashMenu = false;
  assert.equal(sug.onTrigger({ line: 0, ch: 1 }, new Editor('/')), null);
  plugin.settings.slashMenu = true;

  // 2) 一覧
  let list = sug.getSuggestions({ query: '' });
  assert.equal(list[0].section, 'おすすめ');
  assert.equal(list[0].showHeader, true);
  assert.equal(list[1].showHeader, false);
  const sections = [...new Set(list.map((x) => x.section))];
  assert.deepEqual(sections, ['おすすめ', '基本ブロック', 'コールアウト', 'コード・数式・メディア', 'ページ・データベース', '文字・日付']);
  assert.equal(list.filter((x) => x.showHeader).length, 6);
  list = sug.getSuggestions({ query: '##' });
  assert.equal(list[0].label, '見出し2');
  assert.equal(list[0].section, '一致');
  assert.ok(sug.getSuggestions({ query: 'トグル' }).some((x) => x.label === 'トグル'));
  assert.ok(sug.getSuggestions({ query: '表' }).some((x) => x.label === '表'));
  assert.ok(sug.getSuggestions({ query: 'mermaid' }).some((x) => x.label === '図（Mermaid）'));
  assert.equal(sug.getSuggestions({ query: 'zzzz' }).length, 0);
  assert.ok(!sug.getSuggestions({ query: 'てんぷれ' }).some((x) => x.only === 'empty'), 'suggest-only items hidden when typing');

  // 3) 選んだときに入る文字
  const pick = (text, cursorCh, label, line = 0) => {
    const e = new Editor(text);
    const t = sug.onTrigger({ line, ch: cursorCh }, e);
    sug.context = { ...t, editor: e, file: { path: 'note.md', parent: { path: '10_Research' } } };
    const item = sug.getSuggestions(t).find((x) => x.label === label);
    assert.ok(item, label);
    sug.selectSuggestion(item);
    return e;
  };
  ed = pick('/h2', 3, '見出し2');
  assert.equal(ed.text, '## ');
  assert.deepEqual(ed.cursor, { line: 0, ch: 3 });
  ed = pick('本文 /h2', 6, '見出し2');
  assert.equal(ed.text, '本文 \n## ', 'new line when text before');
  assert.deepEqual(ed.cursor, { line: 1, ch: 3 });
  ed = pick('/トグル', 4, 'トグル');
  assert.equal(ed.text, '> [!note]- タイトル\n> 中身');
  assert.equal(ed.selectedText(), 'タイトル');
  ed = pick('/表', 2, '表');
  assert.ok(ed.text.startsWith('| 列1 | 列2 | 列3 |'));
  assert.equal(ed.selectedText(), '列1');
  ed = pick('/コード', 4, 'コードブロック');
  assert.equal(ed.text, '```\n\n```');
  assert.deepEqual(ed.cursor, { line: 1, ch: 0 });
  ed = pick('/注意', 3, '注意');
  assert.equal(ed.text, '> [!warning] 注意\n> ');
  ed = pick('文字 /太字', 6, '太字');
  assert.equal(ed.text, '文字 ****');
  assert.deepEqual(ed.cursor, { line: 0, ch: 5 });
  ed = pick('/mermaid', 8, '図（Mermaid）');
  assert.equal(ed.selectedText(), '開始');
  ed = pick('/link', 5, 'ノートへのリンク');
  assert.equal(ed.text, '[[]]');
  ed = pick('/template', 9, 'テンプレートから…');
  assert.equal(app.ran, 'insert-template');
  assert.equal(ed.text, '');

  // 4) 新しいページ（名前入力 → 同じフォルダに作成 → リンク）
  opened.length = 0;
  ed = pick('メモ /page', 8, '新しいページ');
  const prompt = opened.pop();
  await prompt.onSubmit('条件A の考察');
  assert.ok(files.has('10_Research/条件A の考察.md'));
  assert.equal(ed.text, 'メモ [[条件A の考察]]');
  ed = pick('/page', 5, '新しいページ');
  await opened.pop().onSubmit('条件A の考察');
  assert.ok(files.has('10_Research/条件A の考察 1.md'), 'never overwrites');

  // 5) データベースの埋め込み（.base のビュー名を拾って選ぶ）
  assert.deepEqual(T.viewNamesOf(baseText), ['ボード', '今日やる', '未完了（期限順）', 'プロジェクト別', '今週完了']);
  ed = pick('/db', 3, 'データベースを埋め込む…');
  await new Promise((r) => setTimeout(r, 10));
  const picker = opened.pop();
  assert.equal(picker.getItems().length, 5);
  picker.onChooseItem(picker.getItems()[1]);
  assert.equal(ed.text, '![[タスク.base#今日やる]]\n');

  // 6) 研究テーマのコマンド
  for (const id of ['new-project', 'add-record', 'assign-note', 'assign-folder', 'digest-status', 'digest-weekly', 'digest-map', 'pull-ai-logs']) assert.ok(plugin._cmds[id], 'command ' + id);
  const os = require('os');
  const { execFileSync } = require('child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rvt-'));
  const V = path.join(tmp, 'Vault');
  fs.mkdirSync(path.join(V, '40_Projects'), { recursive: true });
  fs.mkdirSync(path.join(V, '10_Research', 'Records'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'bin'));
  fs.writeFileSync(path.join(V, '40_Projects', '研究A.md'), T.PROJECT_TEMPLATE('研究A'));
  fs.writeFileSync(path.join(V, '10_Research', 'Records', 'G7.md'), T.RECORD_TEMPLATE('研究A', 'G7') + 'G7 dry-run 合格\n');
  fs.writeFileSync(path.join(tmp, 'bin', 'claude'), '#!/bin/bash\ncat > /dev/null\nprintf "## 1. 前回からの進捗\\nG7 を実施した\\n"\n', { mode: 0o755 });
  const mem = new Map();
  const mk = (p) => ({ path: p, basename: p.split('/').pop().replace(/\.md$/, ''), extension: 'md', parent: { path: p.split('/').slice(0, -1).join('/') } });
  const fms = { '40_Projects/研究A.md': { type: 'project' }, '40_Projects/共同研究B.md': { type: 'project' }, '10_Research/Records/G7.md': { type: 'research-log', project: '[[研究A]]' }, '90_NotionImport/研究A/本実験.md': {} };
  let active = mk('10_Research/Records/G7.md');
  const openedFiles = [];
  const app2 = {
    vault: {
      getMarkdownFiles: () => Object.keys(fms).map(mk),
      getFiles: () => [],
      getAbstractFileByPath: (p) => (mem.has(p) || fs.existsSync(path.join(V, p)) ? mk(p) : null),
      create: async (p, d) => { mem.set(p, d); return mk(p); },
      createFolder: async () => {},
      adapter: { getBasePath: () => V },
    },
    workspace: { on: () => ({}), onLayoutReady: () => {}, iterateAllLeaves: () => {}, getActiveFile: () => active, getLeaf: () => ({ openFile: async (f) => openedFiles.push(f.path) }) },
    metadataCache: { on: () => ({}), getFileCache: (f) => ({ frontmatter: fms[f.path] }) },
    fileManager: { processFrontMatter: async (f, fn) => { fms[f.path] = fms[f.path] || {}; fn(fms[f.path]); } },
    internalPlugins: { getPluginById: () => null },
  };
  const p2 = new Plugin(app2, manifest);
  await p2.onload();
  p2.settings.mdlogPath = path.join(__dirname, '..', 'tools', 'mdlog.py');
  // 研究記録を追加：開いているノートのテーマが自動で選ばれる
  opened.length = 0;
  p2.addRecord();
  await opened.pop().onSubmit('E1 の刺激集合');
  const rec = [...mem.keys()].find((k) => k.startsWith('10_Research/Records/') && k.includes('E1 の刺激集合'));
  assert.ok(rec, 'record created');
  assert.match(mem.get(rec), /^type: research-log$/m);
  assert.match(mem.get(rec), /^project: "\[\[研究A\]\]"$/m);
  // テーマの無いノート → 選ぶ → project が入る
  active = mk('90_NotionImport/研究A/本実験.md');
  opened.length = 0;
  p2.assignNote();
  const pk = opened.pop();
  assert.deepEqual(pk.getItems().map((f) => f.basename), ['共同研究B', '研究A']);
  await pk.onChooseItem(pk.getItems()[1]);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(fms['90_NotionImport/研究A/本実験.md'].project, '[[研究A]]');
  // フォルダごと → テーマの folders に入る（2 回しても重複しない）
  for (let i = 0; i < 2; i++) {
    opened.length = 0;
    p2.assignFolder();
    await opened.pop().onChooseItem(mk('40_Projects/研究A.md'));
  }
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(fms['40_Projects/研究A.md'].folders, ['90_NotionImport/研究A']);
  // 週報（本物の mdlog ＋ 偽の claude）
  active = mk('10_Research/Records/G7.md');
  process.env.PATH = path.join(tmp, 'bin') + ':' + process.env.PATH;
  process.env.HOME = tmp;
  fake.notices.length = 0;
  p2.runDigest('weekly');
  for (let i = 0; i < 300 && !fake.notices.some((n) => /週報を(作りました|作れません)/.test(n)); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(fake.notices.some((n) => n.startsWith('週報を作りました')), fake.notices.join(' | '));
  const wk = openedFiles.find((f) => f.includes('/週報/'));
  assert.ok(wk && fs.existsSync(path.join(V, wk)), 'weekly opened: ' + openedFiles.join(','));
  assert.match(fs.readFileSync(path.join(V, wk), 'utf8'), /G7 を実施した/);
  fs.rmSync(tmp, { recursive: true, force: true });

  console.log('OK: Obsidian プラグイン（模擬環境）');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
