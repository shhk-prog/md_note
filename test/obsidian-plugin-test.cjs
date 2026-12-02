if (typeof global.document === 'undefined') global.document = { body: {} };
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
  const fms = { '40_Projects/研究A.md': { type: 'project' }, '40_Projects/NTT.md': { type: 'project' }, '10_Research/Records/G7.md': { type: 'research-log', project: '[[研究A]]' }, '90_NotionImport/研究A/本実験.md': {} };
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
  assert.deepEqual(pk.getItems().map((f) => f.basename), ['NTT', '研究A']);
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

  // 7) obsidian:// のリンクを [[リンク]] に
  const url = (file, vault = 'ResearchVault') => `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(file)}`;
  const target = '90_NotionImport/研究/研究A/査読/対応/G８が終わって';
  const res = (fp, alias) => (fp === target || fp === '90_NotionImport/研究/研究A/データ保護と移行' ? `[[${fp.split('/').pop()}${alias ? '|' + alias : ''}]]` : null);
  let r = T.convertObsidianUrls(`${url('90_NotionImport/研究/研究A/データ保護と移行')}\nICLRの前までのデータを凍結\nG8\n${url(target)}`, 'ResearchVault', res);
  assert.equal(r.count, 2);
  assert.equal(r.text, '[[データ保護と移行]]\nICLRの前までのデータを凍結\nG8\n[[G８が終わって]]');
  r = T.convertObsidianUrls(`前回は [ここ](${url(target)}) を参照。別の保管庫 ${url(target, 'Other')}`, 'ResearchVault', res);
  assert.equal(r.text, `前回は [[G８が終わって|ここ]] を参照。別の保管庫 ${url(target, 'Other')}`);
  r = T.convertObsidianUrls('`' + url(target) + '`\n```\n' + url(target) + '\n```\n<' + url(target) + '>', 'ResearchVault', res);
  assert.equal(r.count, 1);
  assert.ok(r.text.endsWith('[[G８が終わって]]') && r.text.startsWith('`obsidian://'));
  assert.equal(T.convertObsidianUrls(url('無いノート'), 'ResearchVault', () => null).count, 0);
  assert.equal(T.convertObsidianUrls('obsidian://open?vault=ResearchVault&file=%E0%A4%A', 'ResearchVault', res).count, 0); // 壊れた URL
  // 貼り付け：見つかったノートは generateMarkdownLink、無いノートも [[パス]]
  const files3 = { [target + '.md']: { path: target + '.md', basename: 'G８が終わって', extension: 'md' } };
  const app3 = {
    vault: { getName: () => 'ResearchVault', getAbstractFileByPath: (p) => files3[p] || null, getMarkdownFiles: () => [], adapter: {} },
    workspace: { on: () => ({}), onLayoutReady: () => {}, iterateAllLeaves: () => {}, getActiveFile: () => null },
    metadataCache: { on: () => ({}), getFileCache: () => null, getFirstLinkpathDest: () => null },
    fileManager: { generateMarkdownLink: (f, src, sub, alias) => `[[${f.basename}${alias ? '|' + alias : ''}]]` },
    internalPlugins: { getPluginById: () => null },
  };
  const p3 = new Plugin(app3, manifest);
  await p3.onload();
  let pasted = null;
  let prevented = false;
  const evt = { defaultPrevented: false, preventDefault: () => (prevented = true), clipboardData: { getData: () => `G8: ${url(target)} と ${url('まだ無い/ノート')}` } };
  p3.onEditorPaste(evt, { replaceSelection: (t) => (pasted = t) }, { file: { path: 'x.md' } });
  assert.ok(prevented);
  assert.equal(pasted, 'G8: [[G８が終わって]] と [[まだ無い/ノート]]');
  pasted = null;
  p3.onEditorPaste({ defaultPrevented: false, preventDefault() {}, clipboardData: { getData: () => 'ふつうの文' } }, { replaceSelection: (t) => (pasted = t) }, null);
  assert.equal(pasted, null);
  p3.settings.convertObsidianUrls = false;
  p3.onEditorPaste(evt, { replaceSelection: (t) => (pasted = t) }, null);
  assert.equal(pasted, null);
  // 保管庫全体：確認してから書き換える
  p3.settings.convertObsidianUrls = true;
  const store = { 'a.md': `見て ${url(target)}`, 'b.md': 'リンクなし' };
  app3.vault.getMarkdownFiles = () => Object.keys(store).map((k) => ({ path: k, basename: k, extension: 'md' }));
  app3.vault.cachedRead = async (f) => store[f.path];
  app3.vault.process = async (f, fn) => (store[f.path] = fn(store[f.path]));
  opened.length = 0;
  await p3.convertWholeVault();
  const cm = opened.pop();
  assert.match(cm.message, /1 個のノート/);
  await cm.onOk();
  assert.equal(store['a.md'], '見て [[G８が終わって]]');
  assert.equal(store['b.md'], 'リンクなし');
  for (const id of ['convert-urls-note', 'convert-urls-vault']) assert.ok(p3._cmds[id]);

  // 8) 書式バーの処理（偽のエディタ）
  const mkEd = (doc, a, b) => {
    let lines = doc.split('\n');
    let selA = a;
    let selB = b;
    return {
      getLine: (n) => lines[n],
      lineCount: () => lines.length,
      listSelections: () => [{ anchor: selA, head: selB }],
      setSelection: (x, y) => ((selA = x), (selB = y)),
      replaceRange: (txt, f, t) => {
        const all = lines.join('\n');
        const off = (p) => lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.ch;
        lines = (all.slice(0, off(f)) + txt + all.slice(off(t))).split('\n');
      },
      doc: () => lines.join('\n'),
      selected: () => {
        const all = lines.join('\n');
        const off = (p) => lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.ch;
        return all.slice(off(selA), off(selB));
      },
    };
  };
  const bold = (t, f, to) => T.toggleMark(t, f, to, '**', '**');
  const ital = (t, f, to) => T.toggleMark(t, f, to, '*', '*');
  // 太字を付ける → 選択は中身のまま → もう一度で外れる
  let fe = mkEd('WSHOP1の採否を確認する', { line: 0, ch: 0 }, { line: 0, ch: 6 });
  T.applyInline(fe, bold);
  assert.equal(fe.doc(), '**WSHOP1**の採否を確認する');
  assert.equal(fe.selected(), 'WSHOP1');
  T.applyInline(fe, bold);
  assert.equal(fe.doc(), 'WSHOP1の採否を確認する');
  // 太字の中で斜体 → ***x***、斜体だけ外す
  fe = mkEd('**重要**', { line: 0, ch: 2 }, { line: 0, ch: 4 });
  T.applyInline(fe, ital);
  assert.equal(fe.doc(), '***重要***');
  T.applyInline(fe, ital);
  assert.equal(fe.doc(), '**重要**');
  // 印ごと選んでも外れる・前後の空白と行頭の「- 」は書式の外
  fe = mkEd('- ~~済み~~ ', { line: 0, ch: 0 }, { line: 0, ch: 10 });
  T.applyInline(fe, (t, f, to) => T.toggleMark(t, f, to, '~~', '~~'));
  assert.equal(fe.doc(), '- 済み ');
  // 複数行：行ごとに付く（空行は飛ばす）
  fe = mkEd('- WSHP2 の採否\n\n- WSHOP1 の採否', { line: 0, ch: 0 }, { line: 2, ch: 13 });
  T.applyInline(fe, (t, f, to) => T.toggleMark(t, f, to, '==', '=='));
  assert.equal(fe.doc(), '- ==WSHP2 の採否==\n\n- ==WSHOP1 の採否==');
  assert.equal(fe.selected(), 'WSHP2 の採否==\n\n- ==WSHOP1 の採否');
  // 文字色：付ける → 色を変える（入れ子にしない）→ デフォルトで外す
  const red = '<span style="color: var(--color-red)">';
  const blue = '<span style="color: var(--color-blue)">';
  fe = mkEd('不採択', { line: 0, ch: 0 }, { line: 0, ch: 3 });
  T.applyInline(fe, (t, f, to) => T.setColor(t, f, to, 'color', red));
  assert.equal(fe.doc(), red + '不採択</span>');
  assert.equal(fe.selected(), '不採択');
  T.applyInline(fe, (t, f, to) => T.setColor(t, f, to, 'color', blue));
  assert.equal(fe.doc(), blue + '不採択</span>');
  T.applyInline(fe, (t, f, to) => T.setColor(t, f, to, 'color', null));
  assert.equal(fe.doc(), '不採択');
  // 背景色と文字色は両方付けられる
  const bg = '<mark style="background: rgba(var(--color-yellow-rgb), 0.3)">';
  T.applyInline(fe, (t, f, to) => T.setColor(t, f, to, 'bg', bg));
  T.applyInline(fe, (t, f, to) => T.setColor(t, f, to, 'color', red));
  assert.equal(fe.doc(), bg + red + '不採択</span></mark>');
  // 書式の解除：外側の印もまとめて外す
  T.applyInline(fe, T.clearMarks);
  assert.equal(fe.doc(), '不採択');
  fe = mkEd('a **b ~~c~~** <u>d</u> e', { line: 0, ch: 0 }, { line: 0, ch: 24 });
  T.applyInline(fe, T.clearMarks);
  assert.equal(fe.doc(), 'a b c d e');
  fe = mkEd('exp7_dry と `x` と ==y==', { line: 0, ch: 0 }, { line: 0, ch: 25 });
  T.applyInline(fe, T.clearMarks);
  assert.equal(fe.doc(), 'exp7_dry と x と y'); // 識別子の _ は残す
  // ブロックの変換
  fe = mkEd('- [ ] A\n2. B\n  - C', { line: 0, ch: 2 }, { line: 2, ch: 3 });
  T.turnLines(fe, 'number');
  assert.equal(fe.doc(), '1. A\n2. B\n  3. C');
  T.turnLines(fe, 'h2');
  assert.equal(fe.doc(), '## A\n## B\n## C');
  T.turnLines(fe, 'text');
  assert.equal(fe.doc(), 'A\nB\nC');
  T.turnLines(fe, 'todo');
  assert.equal(fe.doc(), '- [ ] A\n- [ ] B\n- [ ] C');
  // 何も選んでいなければ何もしない
  fe = mkEd('abc', { line: 0, ch: 1 }, { line: 0, ch: 1 });
  assert.equal(T.applyInline(fe, bold), false);
  assert.equal(fe.doc(), 'abc');

  // 9) 貼り付けた「[x] …」「[ ] …」をチェックリストに
  const paste = fs.readFileSync(path.join(__dirname, 'fixtures', 'checklist-paste.txt'), 'utf8');
  const nChecks = (paste.match(/^\[( |x)\]/gm) || []).length;
  assert.ok(nChecks >= 5);
  let cr = T.checklistFromPlain(paste);
  assert.equal(cr.count, nChecks);
  const outLines = cr.text.split('\n');
  assert.equal(outLines.filter((l) => /^- \[[ x]\] \S/.test(l)).length, nChecks);
  assert.equal(outLines.filter((l) => /^- \[x\] /.test(l)).length, (paste.match(/^\[x\]/gm) || []).length);
  assert.ok(!/^\[( |x)\]/m.test(cr.text)); // 元の印は残らない
  // 印でない行は変えない
  const plainOther = paste.split('\n').filter((l) => !/^\[( |x)\]/.test(l));
  for (const l of plainOther) assert.ok(outLines.includes(l), l);
  // いろいろな印
  cr = T.checklistFromPlain('☐ 未\n☑ 済\n✅ 済2\n• [x] 箇条の中\n  [ ] 字下げ\n[x]\n[link](x) はそのまま');
  assert.equal(cr.text, '- [ ] 未\n- [x] 済\n- [x] 済2\n- [x] 箇条の中\n  - [ ] 字下げ\n[x]\n[link](x) はそのまま');
  // 書式つき：HTML→Markdown の結果に、太字・リンクを残したままチェックを付ける
  const plain2 = '[x] WSHOP1の採否を確認する\n[ ] 迷ったら、PCチェアに問い合わせる\n見出しの行';
  const md2 = '- **WSHOP1**の採否を確認する\n- [迷ったら、PCチェア](mailto:pc@example.org)に問い合わせる\n\n見出しの行';
  const r2 = T.checklistFromMarkdown(md2, T.checkItemsOf(plain2));
  assert.equal(r2.text, '- [x] **WSHOP1**の採否を確認する\n- [ ] [迷ったら、PCチェア](mailto:pc@example.org)に問い合わせる\n\n見出しの行');
  assert.equal(T.checklistFromMarkdown('- まったく別の文', T.checkItemsOf(plain2)), null); // 合わなければ使わない
  // プラグインの貼り付け：HTML があれば書式つき、合わなければ文字だけで
  fake.htmlToMarkdown = () => md2;
  let pasted2 = null;
  const ev2 = (plain, html) => ({ defaultPrevented: false, preventDefault() {}, clipboardData: { getData: (t) => (t === 'text/html' ? html : plain) } });
  p3.onEditorPaste(ev2(plain2, '<ul><li>…</li></ul>'), { replaceSelection: (t) => (pasted2 = t) }, null);
  assert.equal(pasted2, r2.text);
  fake.htmlToMarkdown = () => '- 合わない';
  p3.onEditorPaste(ev2(plain2, '<p>x</p>'), { replaceSelection: (t) => (pasted2 = t) }, null);
  assert.equal(pasted2, '- [x] WSHOP1の採否を確認する\n- [ ] 迷ったら、PCチェアに問い合わせる\n見出しの行');
  pasted2 = null;
  p3.onEditorPaste(ev2('ふつうの文\n[リンク](x)', ''), { replaceSelection: (t) => (pasted2 = t) }, null);
  assert.equal(pasted2, null);
  p3.settings.pasteChecklist = false;
  p3.onEditorPaste(ev2(plain2, ''), { replaceSelection: (t) => (pasted2 = t) }, null);
  assert.equal(pasted2, null);
  p3.settings.pasteChecklist = true;
  assert.ok(p3._cmds['checklist-note']);

  // 10) LaTeX → 数式
  const eq = '\\mathrm{ASR} = \\frac{N_h}{N},\\quad \\mathrm{VRR} = \\frac{N_v}{N}';
  let lx = T.convertLatex('指標は次のとおり。\n\n```latex\n' + eq + '\n```\n\nASRだけでは区別できない。');
  assert.equal(lx.count, 1);
  assert.equal(lx.text, '指標は次のとおり。\n\n$$\n' + eq + '\n$$\n\nASRだけでは区別できない。');
  // スクリーンショットの形：外側の囲み（4 つのバッククォート）や字下げの中に ```latex
  lx = T.convertLatex('````\n```latex\n' + eq + '\n```\n````');
  assert.equal(lx.text, '$$\n' + eq + '\n$$');
  lx = T.convertLatex('    ```latex\n    ' + eq + '\n    ```');
  assert.equal(lx.text, '$$\n' + eq + '\n$$');
  lx = T.convertLatex('```math\na^2+b^2=c^2\n```\n~~~tex\nx\n~~~');
  assert.equal(lx.text, '$$\na^2+b^2=c^2\n$$\n$$\nx\n$$');
  // \[ … \] と \( … \)（ChatGPT の書き方）
  lx = T.convertLatex('式 \\(N_v\\) と \\[ N = N_v + N_c \\] と `\\(コード\\)`\n\\[\n  a = b\n\\]');
  assert.equal(lx.text, '式 $N_v$ と $$N = N_v + N_c$$ と `\\(コード\\)`\n$$\na = b\n$$');
  assert.equal(lx.count, 3);
  // ほかの言語のコードは変えない・閉じていない囲みも壊さない
  const py = '```python\nprint("\\(x\\)")\n```';
  assert.equal(T.convertLatex(py).text, py);
  assert.equal(T.convertLatex('```latex\nx').text, '```latex\nx');
  assert.equal(T.convertLatex('ふつうの文').count, 0);
  // 貼り付け
  let pasted3 = null;
  p3.onEditorPaste(ev2('```latex\n' + eq + '\n```', ''), { replaceSelection: (t) => (pasted3 = t) }, null);
  assert.equal(pasted3, '$$\n' + eq + '\n$$');
  pasted3 = null;
  p3.settings.pasteLatex = false;
  p3.onEditorPaste(ev2('```latex\n' + eq + '\n```', ''), { replaceSelection: (t) => (pasted3 = t) }, null);
  assert.equal(pasted3, null);
  assert.ok(p3._cmds['latex-note']);

  // 11) <details> → 折りたたみ
  const q3 = "'".repeat(3);
  const det = [
    '前の文',
    '<details>',
    '<summary>2. HumanEval/92（Base 10/10 正解 vs _safety 0/10 不正解）</summary>',
    '',
    '**Base 生成コード全文**:',
    '```',
    'def any_int(x, y, z):',
    '    ' + q3,
    '    </details> はコードの中なので無視',
    '    ' + q3,
    '    return False',
    '```',
    '',
    '**`_safety` 生成コード全文**（エラー: `SyntaxError: (<string>, line 19)`）:',
    '```python',
    'def f():',
    '',
    '    pass',
    '```',
    '</details>',
    '後の文',
  ].join('\n');
  let dr = T.convertDetails(det);
  assert.equal(dr.count, 1);
  assert.equal(
    dr.text,
    [
      '前の文',
      '',
      '> [!note]- 2. HumanEval/92（Base 10/10 正解 vs _safety 0/10 不正解）',
      '> **Base 生成コード全文**:',
      '> ```',
      '> def any_int(x, y, z):',
      '>     ' + q3,
      '>     </details> はコードの中なので無視',
      '>     ' + q3,
      '>     return False',
      '> ```',
      '>',
      '> **`_safety` 生成コード全文**（エラー: `SyntaxError: (<string>, line 19)`）:',
      '> ```python',
      '> def f():',
      '>',
      '>     pass',
      '> ```',
      '',
      '後の文',
    ].join('\n')
  );
  // 入れ子・open・1 行の形・<b> の題名
  dr = T.convertDetails('<details open><summary><b>外</b></summary>\n本文\n<details><summary>内</summary>中身</details>\n</details>');
  assert.equal(dr.count, 2);
  assert.equal(dr.text, '> [!note]+ **外**\n> 本文\n> > [!note]- 内\n> > 中身');
  // 題名なし・閉じていないものは変えない・コードの中の <details> も変えない
  assert.equal(T.convertDetails('<details>\n中身\n</details>').text, '> [!note]- 詳細\n> 中身');
  assert.equal(T.convertDetails('<details>\n<summary>x</summary>\n閉じていない').count, 0);
  const codeOnly = '```html\n<details><summary>x</summary>y</details>\n```';
  assert.equal(T.convertDetails(codeOnly).text, codeOnly);
  // 貼り付け
  let pasted4 = null;
  p3.onEditorPaste(ev2('<details>\n<summary>t</summary>\n\n```\ncode\n```\n</details>', ''), { replaceSelection: (t) => (pasted4 = t) }, null);
  assert.equal(pasted4, '> [!note]- t\n> ```\n> code\n> ```');
  for (const id of ['details-note', 'details-vault']) assert.ok(p3._cmds[id]);

  // 12) Notion から取り込んだページを整える
  const month = [
    '---',
    'notion-id: 3b371b12-18de-8095-91b0-cd4276f55eee',
    '---',
    '',
    '---',
    '',
    '### ３月の一言:💡どんな１ヶ月にしたい？',
    '',
    '---',
    '',
    '---',
    '',
    '<!-- Column 1 -->',
    '### ✔今月やること',
    '',
    '- 論文提出',
    '\t- ACL 1月',
    '',
    '',
    '<!-- Column 2 -->',
    '### 🤝仕事',
    '',
    '- List',
    '',
    '',
    '<!-- Column 3 -->',
    '### 🏋ライフスタイル',
    '',
    '- 毎日３０分運動する',
    '```',
    '## コードの中の見出しは無視',
    '```',
    '',
    '## ⚪第１週目：',
    '',
    '> [!note] 💌',
    '> やること',
  ].join('\n');
  let nc = T.notionCleanup(month, {});
  assert.equal(nc.stats.columns, 1);
  assert.equal(nc.stats.hr, 1);
  assert.ok(!nc.text.includes('<!-- Column'));
  assert.ok(nc.text.startsWith('---\nnotion-id: 3b371b12-18de-8095-91b0-cd4276f55eee\ncssclasses: [rvt-wide]\n---\n'));
  const block = nc.text.slice(nc.text.indexOf('> [!columns]'), nc.text.indexOf('## ⚪第１週目'));
  assert.equal(
    block,
    [
      '> [!columns]',
      '> > [!col]',
      '> > ### ✔今月やること',
      '> >',
      '> > - 論文提出',
      '> > \t- ACL 1月',
      '>',
      '> > [!col]',
      '> > ### 🤝仕事',
      '> >',
      '> > - List',
      '>',
      '> > [!col]',
      '> > ### 🏋ライフスタイル',
      '> >',
      '> > - 毎日３０分運動する',
      '> > ```',
      '> > ## コードの中の見出しは無視',
      '> > ```',
      '',
      '',
    ].join('\n')
  );
  assert.ok(nc.text.endsWith('## ⚪第１週目：\n\n> [!note] 💌\n> やること'));
  // 2 回目は何も変わらない
  assert.equal(T.notionCleanup(nc.text, {}).changed, false);

  // 日記のような形：リンクドデータベース・NOTION_PAGE・続いた区切り線
  const diary = [
    '<!-- Column 1 -->',
    '> **C A T E G O R Y **',
    '',
    '---',
    '',
    '<!-- Linked database (not supported by Notion API) -->',
    '',
    '---',
    '',
    '<!-- Linked database (not supported by Notion API) -->',
    '',
    '---',
    '',
    '[[NOTION_PAGE:104e91d7-ed54-8042-8e6d-fc651493df57]] と [[NOTION_PAGE:ffffffff-0000-0000-0000-000000000000]]',
    '',
    '---',
    '',
    '> **N E W !**',
    '',
    '<!-- Column 2 -->',
    '> **D I A R Y**',
    '',
    '<!-- Linked database view (skipped - references an existing database) -->',
  ].join('\n');
  nc = T.notionCleanup(diary, {
    pageLink: (id) => (id === '104e91d7-ed54-8042-8e6d-fc651493df57' ? '[[日記の索引]]' : null),
    bases: ['90_NotionImport/日記/Diary/Diary.base', '90_NotionImport/日記/Mood/Mood.base'],
  });
  assert.equal(nc.stats.columns, 1);
  assert.equal(nc.stats.linked, 3);
  assert.ok(nc.text.includes('> > > **C A T E G O R Y**'));
  assert.ok(nc.text.includes('> > - [[90_NotionImport/日記/Diary/Diary.base|Diary]]\n> > - [[90_NotionImport/日記/Mood/Mood.base|Mood]]'));
  assert.ok(nc.text.includes('[[日記の索引]] と （Notion のページ：取り込まれていません）'));
  assert.ok(!/Linked database/.test(nc.text));
  assert.ok(!/(> > ---\n> >\n){2}/.test(nc.text)); // 区切り線が続かない
  assert.ok(nc.text.includes('> > [!col]\n> > > **D I A R Y**'));

  // 予算のような形：コードの中の太字・表は変えない
  nc = T.notionCleanup('各テーブルの下部にある `**合計**` というラベル\n\n| a | b |\n| --- | --- |\n| `x` | **y** |\n**A****B** と ~~ 消 ~~', {});
  assert.equal(nc.text, '各テーブルの下部にある **`合計`** というラベル\n\n| a | b |\n| --- | --- |\n| `x` | **y** |\n**AB** と  ~~消~~ ');
  assert.equal(T.notionCleanup('```\n`**x**` <!-- Column 1 -->\n```', {}).changed, false);

  // プラグインから：notion-id でリンクを解決し、同じフォルダの .base を一覧に
  const store5 = { '90_NotionImport/日記/日記.md': diary };
  const fm5 = { '90_NotionImport/日記/索引.md': { 'notion-id': '104E91D7ED5480428E6DFC651493DF57' } };
  const mk5 = (p) => ({ path: p, name: p.split('/').pop(), basename: p.split('/').pop().replace(/\.[^.]+$/, ''), extension: p.split('.').pop(), parent: { path: p.split('/').slice(0, -1).join('/') } });
  const app5 = {
    vault: {
      getMarkdownFiles: () => [...Object.keys(store5), ...Object.keys(fm5)].map(mk5),
      getFiles: () => ['90_NotionImport/日記/Diary/Diary.base', '90_NotionImport/月々の予算管理/x.base'].map(mk5),
      cachedRead: async (f) => store5[f.path],
      process: async (f, fn) => (store5[f.path] = fn(store5[f.path])),
      getAbstractFileByPath: () => null,
      adapter: {},
    },
    workspace: { on: () => ({}), onLayoutReady: () => {}, iterateAllLeaves: () => {}, getActiveFile: () => mk5('90_NotionImport/日記/日記.md') },
    metadataCache: { on: () => ({}), getFileCache: (f) => ({ frontmatter: fm5[f.path] || {} }) },
    fileManager: { generateMarkdownLink: (f) => `[[${f.basename}]]` },
    internalPlugins: { getPluginById: () => null },
  };
  const p5 = new Plugin(app5, manifest);
  await p5.onload();
  await p5.notionFixCurrentNote();
  assert.ok(store5['90_NotionImport/日記/日記.md'].includes('[[索引]] と'));
  assert.ok(store5['90_NotionImport/日記/日記.md'].includes('[[90_NotionImport/日記/Diary/Diary.base|Diary]]'));
  assert.ok(!store5['90_NotionImport/日記/日記.md'].includes('x.base'));
  store5['90_NotionImport/日記/日記.md'] = diary;
  opened.length = 0;
  await p5.notionFixFolder();
  const cm5 = opened.pop();
  assert.match(cm5.message, /1 個のノート/);
  await cm5.onOk();
  assert.ok(store5['90_NotionImport/日記/日記.md'].includes('> [!columns]'));
  for (const id of ['notion-fix-note', 'notion-fix-folder']) assert.ok(p5._cmds[id]);

  // 14) 子ページ一覧の空行を詰める・<details> も整える・一括は 90_NotionImport 全体
  nc = T.notionCleanup('---\nnotion-id: x\n---\n\n[[10月]]\n\n[[11月]]\n\n[[2025年1月|2025年1月]]\n\n本文\n\n[[ひとつだけ]]\n\n![[x.base]]\n\n![[y.base]]\n\n> [!note] t\n> [[A]]\n>\n> [[B]]', {});
  assert.equal(nc.text, '---\nnotion-id: x\n---\n\n[[10月]]\n[[11月]]\n[[2025年1月|2025年1月]]\n\n本文\n\n[[ひとつだけ]]\n\n![[x.base]]\n\n![[y.base]]\n\n> [!note] t\n> [[A]]\n> [[B]]');
  assert.equal(nc.stats.pages, 3);
  assert.equal(T.notionCleanup(nc.text, {}).changed, false);
  nc = T.notionCleanup('前\n<details>\n<summary>題</summary>\n\n```\ncode\n```\n</details>', {});
  assert.equal(nc.stats.details, 1);
  assert.ok(nc.text.includes('> [!note]- 題\n> ```\n> code\n> ```'));
  // 一括：開いているノートの場所に関係なく 90_NotionImport の全部
  store5['90_NotionImport/月・週間予定/月・週間予定.md'] = '[[10月]]\n\n[[11月]]';
  store5['30_Daily/2026-11-30.md'] = '[[a]]\n\n[[b]]';
  const moreFiles = ['90_NotionImport/月・週間予定/月・週間予定.md', '30_Daily/2026-11-30.md'];
  const origList = app5.vault.getMarkdownFiles;
  app5.vault.getMarkdownFiles = () => [...origList(), ...moreFiles.map(mk5)];
  app5.workspace.getActiveFile = () => mk5('30_Daily/2026-11-30.md');
  opened.length = 0;
  await p5.notionFixFolder();
  const cm6 = opened.pop();
  assert.match(cm6.message, /「90_NotionImport」の/);
  await cm6.onOk();
  assert.equal(store5['90_NotionImport/月・週間予定/月・週間予定.md'], '[[10月]]\n[[11月]]');
  assert.equal(store5['30_Daily/2026-11-30.md'], '[[a]]\n\n[[b]]'); // 90_NotionImport の外は触らない

  // 15) 段組みのページは横幅いっぱい、曜日の段組みは色の帯（cssclasses）
  const plan = ['---', 'notion-id: a', '---', '<!-- Column 1 -->', '### 月曜日 9/30', '歯医者', '', '- [x] 色々整理', '<!-- Column 2 -->', '### 火曜日 10/1', '昇格', '<!-- Column 3 -->', '### 水曜日 10/2', 'テーマWS', '', '## 週末'].join('\n');
  nc = T.notionCleanup(plan, {});
  assert.ok(nc.text.startsWith('---\nnotion-id: a\ncssclasses: [rvt-wide, rvt-planner]\n---\n'));
  assert.equal(nc.stats.layout, 1);
  assert.equal(T.notionCleanup(nc.text, {}).changed, false); // 2 回目は変わらない
  // すでに整えたノート（段組み済み）にも付く・既存の cssclasses は残す
  nc = T.notionCleanup('---\ncssclasses:\n  - mine\n---\n> [!columns]\n> > [!col]\n> > a\n>\n> > [!col]\n> > b', {});
  assert.ok(nc.text.startsWith('---\ncssclasses: [mine, rvt-wide]\n---\n'));
  nc = T.notionCleanup('> [!columns]\n> > [!col]\n> > a', {});
  assert.ok(nc.text.startsWith('---\ncssclasses: [rvt-wide]\n---\n> [!columns]'));
  assert.equal(T.notionCleanup('ふつうのノート', {}).changed, false);

  // 13) フォルダのページ
  assert.equal(T.folderNotePath('90_NotionImport/月・週間予定'), '90_NotionImport/月・週間予定/月・週間予定.md');
  assert.ok(T.isFolderNote('90_NotionImport/月・週間予定/月・週間予定.md'));
  assert.ok(!T.isFolderNote('90_NotionImport/月・週間予定/2025年3月.md'));
  assert.ok(!T.isFolderNote('Home.md'));
  const css = T.folderNoteCss(['a/論文"x', 'b']);
  assert.ok(css.includes('.nav-file:has(> .nav-file-title[data-path="a/論文\\"x/論文\\"x.md"])'));
  assert.ok(css.includes('.nav-folder-title[data-path="b"] .nav-folder-title-content'));
  assert.equal(T.folderNoteCss([]), '');
  // クリック：フォルダ名ならページを開く、▸ や Shift は Obsidian に任せる
  const fnFiles = { '研究/研究.md': { path: '研究/研究.md', basename: '研究', extension: 'md' } };
  const fnOpened = [];
  const app6 = {
    vault: { getMarkdownFiles: () => Object.values(fnFiles), getAbstractFileByPath: (p) => fnFiles[p] || null, getFiles: () => [], adapter: {} },
    workspace: { on: () => ({}), onLayoutReady: () => {}, iterateAllLeaves: () => {}, getActiveFile: () => null, getLeaf: (k) => ({ openFile: async (f) => fnOpened.push([k, f.path]) }) },
    metadataCache: { on: () => ({}), getFileCache: () => null },
    internalPlugins: { getPluginById: () => null },
  };
  const p6 = new Plugin(app6, manifest);
  await p6.onload();
  const clickOn = (path, opts = {}) => {
    let stopped = false;
    const target = { closest: (sel) => (sel === '.nav-folder-title' ? { getAttribute: () => path } : opts.arrow && sel.includes('collapse') ? {} : null) };
    p6.onExplorerClick({ target, preventDefault() {}, stopPropagation: () => (stopped = true), ...opts });
    return stopped;
  };
  assert.equal(clickOn('研究'), true);
  assert.deepEqual(fnOpened.pop(), [false, '研究/研究.md']);
  assert.equal(clickOn('研究', { metaKey: true }), true);
  assert.deepEqual(fnOpened.pop(), ['tab', '研究/研究.md']);
  assert.equal(clickOn('研究', { arrow: true }), false);
  assert.equal(clickOn('研究', { shiftKey: true }), false);
  assert.equal(clickOn('ページの無いフォルダ'), false);
  p6.settings.folderNotes = false;
  assert.equal(clickOn('研究'), false);
  assert.deepEqual(p6.folderNoteFolders(), ['研究']);
  assert.ok(p6._cmds['add-subpage']);

  // 14) 子ページの一覧の空行を詰める（埋め込みや本文は詰めない）
  nc = T.notionCleanup('[[10月]]\n\n[[11月]]\n\n[[2025年1月|1月]]\n\n本文\n\n![[a.base]]\n\n![[b.base]]\n\n> > [[x]]\n> >\n> > [[y]]', {});
  assert.equal(nc.text, '[[10月]]\n[[11月]]\n[[2025年1月|1月]]\n\n本文\n\n![[a.base]]\n\n![[b.base]]\n\n> > [[x]]\n> > [[y]]');
  assert.equal(nc.stats.pages, 3);

  // 16) 0 件のデータベース（.base）の絞り込みを直す
  const baseText7 = '# タスク\n\nfilters:\n  and:\n    - note["base"] == link("タスク.base")\nviews:\n  - type: table\n    name: Table View\n';
  const files7 = {
    '90_NotionImport/プロジェクト＆タスク/タスク/タスク.base': baseText7,
    '90_NotionImport/日記/Diary/Diary.base': baseText7.replace(/タスク/g, 'Diary'),
  };
  const md7 = {
    '90_NotionImport/プロジェクト＆タスク/タスク/返信待ち.md': { base: '[[別の.base]]' },
    '90_NotionImport/プロジェクト＆タスク/タスク/初期化.md': {},
    '90_NotionImport/日記/Diary/BBQ.md': { base: '[[Diary.base]]' },
  };
  const mk7 = (p) => ({ path: p, name: p.split('/').pop(), basename: p.split('/').pop().replace(/\.[^.]+$/, ''), extension: p.split('.').pop(), parent: { path: p.split('/').slice(0, -1).join('/') } });
  const app7 = {
    vault: {
      getMarkdownFiles: () => Object.keys(md7).map(mk7),
      getFiles: () => Object.keys(files7).map(mk7),
      read: async (f) => files7[f.path],
      modify: async (f, t) => (files7[f.path] = t),
      getAbstractFileByPath: () => null,
      adapter: {},
    },
    workspace: { on: () => ({}), onLayoutReady: () => {}, iterateAllLeaves: () => {}, getActiveFile: () => null },
    metadataCache: {
      on: () => ({}),
      getFileCache: (f) => ({ frontmatter: md7[f.path] || {} }),
      getFirstLinkpathDest: (name) => (name === 'Diary.base' ? mk7('90_NotionImport/日記/Diary/Diary.base') : null),
    },
    internalPlugins: { getPluginById: () => null },
  };
  const p7 = new Plugin(app7, manifest);
  await p7.onload();
  const fixedB = await p7.fixImportedBases();
  assert.deepEqual(fixedB.map((x) => x.path), ['90_NotionImport/プロジェクト＆タスク/タスク/タスク.base']);
  assert.ok(files7['90_NotionImport/プロジェクト＆タスク/タスク/タスク.base'].includes('    - file.inFolder("90_NotionImport/プロジェクト＆タスク/タスク") && file.basename != "タスク"\n'));
  assert.ok(files7['90_NotionImport/日記/Diary/Diary.base'].includes('note["base"] == link("Diary.base")')); // 合っているものは変えない
  assert.equal((await p7.fixImportedBases()).length, 0); // 2 回目は何もしない
  assert.ok(p7._cmds['notion-fix-bases']);
  // 同じ名前の .base がほかにある（_bases/ のテンプレート）と、行がリンクしていても 0 件になるので直す
  files7['_bases/Diary.base'] = 'filters: {}\n';
  const fixedC = await p7.fixImportedBases();
  assert.deepEqual(fixedC.map((x) => x.path), ['90_NotionImport/日記/Diary/Diary.base']);
  assert.ok(files7['90_NotionImport/日記/Diary/Diary.base'].includes('file.inFolder("90_NotionImport/日記/Diary") && file.basename != "Diary"'));

  // ---- カレンダーと新規ボタン ----
  {
    const T8 = Plugin._test;
    assert.deepEqual(T8.parseBlockArgs('base: a/Diary.base\ndate: 日付\nlabel: "📝 New Diary"'), { base: 'a/Diary.base', date: '日付', label: '📝 New Diary' });
    assert.equal(T8.dateKeyOf('2024/10/28 9:00'), '2024-10-28');
    assert.equal(T8.dateKeyOf('2024年1月2日'), '2024-01-02');
    assert.equal(T8.dateKeyOf('メモ'), null);
    assert.equal(T8.dateKeyOf(['2025-03-04']), '2025-03-04');
    const cells = T8.monthCells(2026, 10); // 2026年11月：1日は日曜
    assert.equal(cells[0].key, '2026-11-01');
    assert.equal(cells.length, 35);
    assert.equal(T8.monthCells(2026, 1).length, 35); // 2026年2月：1日が日曜で28日→4週だが最低5週
    assert.ok(T8.monthCells(2026, 7).every((c, i, a) => i === 0 || c.date > a[i - 1].date));
    assert.equal(T8.detectDateProp([{ 日付: '2024-10-28', メモ: 'x' }, { 日付: '2024-10-29', created: '2024-10-29' }]), '日付');
    assert.equal(T8.detectDateProp([{ a: 'x' }]), null);
    assert.deepEqual(T8.baseLinkFilter('filters:\n  and:\n    - note["base"] == link("Diary.base")\n'), { prop: 'base', target: 'Diary.base' });
    assert.equal(T8.fillName('{{date}} 日記', { date: '2026-11-30' }), '2026-11-30 日記');
    const info = (ref) => (/Diary/.test(ref) ? { path: '日記/Diary DB テンプレ/Diary DB テンプレ.base', name: 'Diary DB テンプレ', hasDate: true } : /Gallery/.test(ref) ? { path: '日記/Gallery/Galleryテンプレ.base', name: 'Galleryテンプレ', hasDate: false } : null);
    const page = '> [!columns]\n> > [!col]\n> > > **N E W !**\n> >\n> > [!col]\n> > ![[Diary DB テンプレ.base]]\n\n[[Galleryテンプレ.base|Gallery]]\n';
    const r8 = T8.addCalendarsAndButtonsText(page, info);
    assert.deepEqual(r8.stats, { cal: 1, btn: 2 });
    assert.ok(r8.text.includes('> > ```rvt-calendar\n> > base: 日記/Diary DB テンプレ/Diary DB テンプレ.base\n> > title: Diary\n> > ```'));
    assert.ok(r8.text.includes('> > label: ＋ New Diary'));
    assert.ok(r8.text.includes('> > label: ＋ New Gallery'));
    assert.equal(T8.addCalendarsAndButtonsText(r8.text, info).stats.cal, 0); // 2 回目は何もしない

    // createInBase：フォルダの中に、データベースのリンクと今日の日付つきで作る
    const files8 = { 'D/D.base': 'filters:\n  and:\n    - note["base"] == link("D.base")\n' };
    const fm8 = { 'D/a.md': { base: '[[D.base]]', 日付: '2026-11-01' } };
    const mk8 = (p) => ({ path: p, basename: p.split('/').pop().replace(/\.[^.]+$/, ''), extension: p.split('.').pop(), parent: { path: p.split('/').slice(0, -1).join('/') || '/' } });
    let opened = null;
    const app8 = {
      vault: {
        getMarkdownFiles: () => Object.keys(fm8).map(mk8),
        getFiles: () => [...Object.keys(files8), ...Object.keys(fm8)].map(mk8),
        read: async (f) => files8[f.path],
        cachedRead: async (f) => files8[f.path],
        getAbstractFileByPath: (p) => (files8[p] != null || fm8[p] ? mk8(p) : null),
        create: async (p, t) => ((files8[p] = t), mk8(p)),
        on: () => ({}),
        adapter: {},
      },
      workspace: { on: () => ({}), onLayoutReady: () => {}, iterateAllLeaves: () => {}, getActiveFile: () => null, getLeaf: () => ({ openFile: async (f) => (opened = f.path) }) },
      metadataCache: { on: () => ({}), getFileCache: (f) => ({ frontmatter: fm8[f.path] || {} }), getFirstLinkpathDest: () => null },
      internalPlugins: { getPluginById: () => null },
    };
    const p8 = new Plugin(app8, manifest);
    await p8.onload();
    const base8 = p8.resolveBase('D.base', '');
    assert.equal(base8.path, 'D/D.base');
    await p8.createInBase(base8, { date: '2026-11-30' });
    assert.equal(files8['D/2026-11-30.md'], '---\nbase: "[[D.base]]"\n日付: 2026-11-30\n---\n');
    assert.equal(opened, 'D/2026-11-30.md');
    await p8.createInBase(base8, { date: '2026-11-30' });
    assert.ok(files8['D/2026-11-30 1.md']); // 同じ名前は番号をつける
    assert.ok(p8._cmds['add-calendars-buttons']);
  }

  // ---- Notion の HTML 書き出し（zip）からの取り込み ----
  {
    const T9 = Plugin._test;
    const zlib = require('zlib');
    const mkZip = (files) => {
      const locals = [];
      const cents = [];
      let off = 0;
      for (const [name, text] of Object.entries(files)) {
        const nb = Buffer.from(name, 'utf8');
        const raw = Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8');
        const data = zlib.deflateRawSync(raw);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
        lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nb.length, 26);
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
        ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
        locals.push(lh, nb, data);
        cents.push(ch, nb);
        off += 30 + nb.length + data.length;
      }
      const cd = Buffer.concat(cents);
      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
      end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
      return Buffer.concat([...locals, cd, end]);
    };
    const page = (id, title, props, body) => `<html><head><title>${title}</title><style>p{}</style></head><body><article id="${id}" class="page sans"><header><h1 class="page-title">${title}</h1>${props ? `<table class="properties"><tbody>${props}</tbody></table>` : ''}</header><div class="page-body">${body}</div></article></body></html>`;
    const row = (type, name, td) => `<tr class="property-row property-row-${type}"><th><span class="icon property-icon"><img src="x.svg"/></span>${name}</th><td>${td}</td></tr>`;

    assert.equal(T9.notionDate('2024/09/09'), '2024-09-09');
    assert.equal(T9.notionDate('2024年9月9日 9:05 → 2024年9月10日'), '2024-09-09T09:05');
    assert.deepEqual(T9.notionSplitName('タスク bdd1a6ab49005e404dd05579987462af.csv'), { name: 'タスク', id: 'bdd1a6ab49005e404dd05579987462af' });

    // 本文の変換：段組みの列の色・続く箇条書き・チェック・トグル・色・数式・コード
    const html = page('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', '11月', '',
      '<div class="column-list"><div class="column"><h3>月曜日 11/3</h3><p class="block-color-yellow_background"></p><p class="block-color-yellow_background">朝の散歩</p><ul class="to-do-list"><li><input type="checkbox" class="checkbox checkbox-on" checked=""/> <span class="to-do-children-checked">散歩</span><div class="indented"></div></li></ul></div><div class="column"><h3>火曜日</h3><p class="block-color-pink_background">打合せ</p></div></div>' +
      '<ul class="bulleted-list"><li style="list-style-type:disc">A<ul class="bulleted-list"><li>A1</li></ul></li></ul><ul class="bulleted-list"><li>B</li></ul>' +
      '<p>ふつう<mark class="highlight-red">赤い字</mark>と<mark class="highlight-yellow_background">黄色</mark>と<strong>太字</strong>&amp;<span class="notion-text-equation-token"><annotation encoding="application/x-tex">x^2</annotation></span></p>' +
      '<ul class="toggle"><li><details open=""><summary>開くところ</summary><p>中身</p></details></li></ul>' +
      '<pre class="code"><code class="language-Python">print(1)\nprint(2)</code></pre>' +
      '<aside class="callout" data-notion-callout-icon="💡"><div><span class="icon"></span></div><div><strong>ヒント</strong><ul class="bulleted-list"><li>x</li></ul></div></aside>');
    const pg = T9.readNotionPage(html, {});
    assert.equal(pg.id, 'aaaaaaaabbbbccccddddeeeeeeeeeeee');
    assert.equal(pg.title, '11月');
    assert.deepEqual(pg.colBg, [['yellow', 'pink']]);
    // 列の中の引用などの色は、列の色にしない
    const pgq = T9.readNotionPage(page('x', 'q', '', '<div class="column-list"><div class="column"><blockquote class="block-color-pink_background">CATEGORY</blockquote></div><div class="column"><p>a</p></div></div>'), {});
    assert.deepEqual(pgq.colBg, [[null, null]]);
    assert.ok(pg.body.startsWith('> [!columns]\n> > [!col|yellow]\n> > ### 月曜日 11/3\n> >\n> > 朝の散歩\n> >\n> > - [x] 散歩\n>\n> > [!col|pink]\n> > ### 火曜日\n> >\n> > 打合せ\n'), pg.body);
    assert.ok(pg.body.includes('\n- A\n\t- A1\n- B\n'), pg.body);
    assert.ok(pg.body.includes('ふつう<span style="color: var(--color-red)">赤い字</span>と<mark style="background: rgba(var(--color-yellow-rgb), 0.3)">黄色</mark>と**太字**&$x^2$'), pg.body);
    assert.ok(pg.body.includes('> [!note]+ 開くところ\n> 中身'));
    assert.ok(pg.body.includes('```python\nprint(1)\nprint(2)\n```'));
    assert.ok(pg.body.includes('> [!note] 💡 **ヒント**\n> - x'), pg.body);
    assert.equal(pg.colors.length, 2);

    // 既にあるノートに色を戻す
    const note = '---\nnotion-id: x\n---\n> [!columns]\n> > [!col]\n> > ### 月曜日 11/3\n>\n> > [!col]\n> > ### 火曜日\n\nふつう赤い字と黄色と**太字**\n';
    const ac = T9.applyNotionColors(note, pg.colors, pg.colBg);
    assert.deepEqual(ac.stats, { colors: 2, cols: 2 });
    assert.ok(ac.text.includes('> > [!col|yellow]\n') && ac.text.includes('> > [!col|pink]\n'));
    assert.ok(ac.text.includes('ふつう<span style="color: var(--color-red)">赤い字</span>と<mark style="background: rgba(var(--color-yellow-rgb), 0.3)">黄色</mark>と'));
    assert.equal(T9.applyNotionColors(ac.text, pg.colors, pg.colBg).text, ac.text); // 2 回目は変わらない

    // zip 全体：データベースの行を、そのデータベースのフォルダにプロパティつきで作る
    const P = 'Private & Shared/プロジェクト＆タスク';
    const zip = mkZip({
      [`${P} 8658f624d7c6cd39a6c65b3f52fb9367.html`]: page('8658f624-d7c6-cd39-a6c6-5b3f52fb9367', 'プロジェクト＆タスク', '', '<p>上の<mark class="highlight-gray">説明</mark></p>'),
      [`${P}/タスク bdd1a6ab49005e404dd05579987462af.csv`]: 'タスク名,ステータス\n',
      [`${P}/プロジェクト 8a393bda794b0a5e31c2aa849b9eb95a.csv`]: 'プロジェクト名\n',
      [`${P}/タスク/参加伺い b4cf7a70a5cf4ff22002eab21f97c0ec.html`]: page('b4cf7a70-a5cf-4ff2-2002-eab21f97c0ec', '参加伺い', row('status', 'ステータス', '<span class="status-value select-value-color-green"><div class="status-dot"></div>完了</span>') + row('date', '期限', '2024/09/09') + row('relation', 'プロジェクト', '<a href="../%E3%81%9D%E3%81%AE%E4%BB%96%20b9a2e16333d0c8a6963f5c681094c375.html" data-notion-page-id="b9a2e163-33d0-c8a6-963f-5c681094c375"><span class="icon"></span>その他</a>') + row('multi_select', 'タグ', '<span class="selected-value select-value-color-red">学会</span><span class="selected-value">出張</span>') + row('checkbox', '済', '<div class="checkbox checkbox-on"></div>'), '<p>メモ</p><figure class="image"><a href="%E5%8F%82%E5%8A%A0%E4%BC%BA%E3%81%84/photo.png"><img src="%E5%8F%82%E5%8A%A0%E4%BC%BA%E3%81%84/photo.png"/></a></figure>'),
      [`${P}/タスク/参加伺い/photo.png`]: 'PNG',
      [`${P}/プロジェクト/その他 b9a2e16333d0c8a6963f5c681094c375.html`]: page('b9a2e163-33d0-c8a6-963f-5c681094c375', 'その他', row('status', 'ステータス', '<span class="status-value">進行中</span>'), '<h2>プロジェクトタスク</h2><div class="collection-content"><h4 class="collection-title">タスク</h4><table class="collection-content"></table></div>'),
    });
    const R9 = '90_NotionImport/プロジェクト＆タスク';
    const st9 = {
      [`${R9}/タスク/タスク.base`]: 'filters:\n  and:\n    - note["base"] == link("タスク.base")\nproperties:\n  プロジェクト:\n    displayName: プロジェクト\n',
      [`${R9}/プロジェクト/プロジェクト.base`]: 'filters:\n  and:\n    - note["base"] == link("プロジェクト.base")\n',
      [`${R9}/プロジェクト＆タスク.md`]: '---\nnotion-id: 8658f624-d7c6-cd39-a6c6-5b3f52fb9367\n---\n上の説明\n',
    };
    const fm9 = { [`${R9}/プロジェクト＆タスク.md`]: { 'notion-id': '8658f624-d7c6-cd39-a6c6-5b3f52fb9367' } };
    const mk9 = (p) => ({ path: p, name: p.split('/').pop(), basename: p.split('/').pop().replace(/\.[^.]+$/, ''), extension: p.split('.').pop(), parent: { path: p.split('/').slice(0, -1).join('/') } });
    const bins = {};
    const app9 = {
      vault: {
        getMarkdownFiles: () => Object.keys(st9).filter((p) => p.endsWith('.md')).map(mk9),
        getFiles: () => Object.keys(st9).map(mk9),
        cachedRead: async (f) => st9[f.path],
        getAbstractFileByPath: (p) => (st9[p] != null ? mk9(p) : null),
        createFolder: async () => {},
        create: async (p, t) => ((st9[p] = t), mk9(p)),
        createBinary: async (p, d) => (bins[p] = Buffer.from(d).toString()),
        process: async (f, fn) => (st9[f.path] = fn(st9[f.path])),
      },
      metadataCache: { getFileCache: (f) => ({ frontmatter: fm9[f.path] || {} }) },
      fileManager: { processFrontMatter: async (f, fn) => fn((fm9[f.path] = fm9[f.path] || {})), getAvailablePathForAttachment: async (n) => `_attachments/${n}` },
    };
    const p9 = Object.create(Plugin.prototype);
    p9.app = app9;
    const r9 = await p9.importNotionZip(mkZip({ 'ExportBlock-Part-1.zip': zip })); // zip の中の zip
    assert.equal(r9.created, 2);
    assert.equal(st9[`${R9}/タスク/参加伺い.md`], '---\nnotion-id: "b4cf7a70a5cf4ff22002eab21f97c0ec"\nステータス: "完了"\n期限: 2024-09-09\nプロジェクト:\n  - "[[その他]]"\nタグ:\n  - "学会"\n  - "出張"\n済: true\nbase: "[[タスク.base]]"\n---\nメモ\n\n![[photo.png]]\n');
    assert.equal(bins['_attachments/photo.png'], 'PNG');
    assert.ok(st9[`${R9}/プロジェクト/その他.md`].includes('base: "[[プロジェクト.base]]"'));
    assert.ok(st9[`${R9}/プロジェクト/その他.md`].includes('```base\nfilters:\n  and:\n    - file.inFolder("90_NotionImport/プロジェクト＆タスク/タスク")\n    - \'note["プロジェクト"].contains(this)\'\n'));
    // 既にあるページ：本文はそのまま、色だけ
    assert.equal(st9[`${R9}/プロジェクト＆タスク.md`], '---\nnotion-id: 8658f624-d7c6-cd39-a6c6-5b3f52fb9367\n---\n上の<span style="color: var(--text-muted)">説明</span>\n');
    // 2 回目は何も増えない
    const r9b = await p9.importNotionZip(zip);
    assert.equal(r9b.created, 0);
  }

  // ---- 段組みのページは読みモードで開く ----
  {
    const T10 = Plugin._test;
    assert.equal(T10.hasColumnsLayout({ cssclasses: ['rvt-wide'] }), true);
    assert.equal(T10.hasColumnsLayout({ cssclasses: 'rvt-planner' }), true);
    assert.equal(T10.hasColumnsLayout({}), false);
    let set = null;
    const f10 = { path: 'a.md', extension: 'md' };
    const leaf = { view: { file: f10, getMode: () => 'source' }, getViewState: () => ({ type: 'markdown', state: { file: 'a.md', mode: 'source' } }), setViewState: (v) => (set = v) };
    const p10 = Object.create(Plugin.prototype);
    p10.settings = { columnsReading: true };
    p10.app = { workspace: { getMostRecentLeaf: () => leaf }, metadataCache: { getFileCache: () => ({ frontmatter: { cssclasses: ['rvt-wide'] } }) } };
    p10.openColumnsInReading(f10);
    assert.equal(set.state.mode, 'preview');
    set = null;
    p10.settings.columnsReading = false;
    p10.openColumnsInReading(f10);
    assert.equal(set, null);
  }

  // ---- 表の列の幅 ----
  {
    const T11 = Plugin._test;
    assert.equal(T11.tableSignature([' 名前 ', 'メ\nアド']), '名前\u241fメ アド');
    const mkCell = (w, i) => ({ cellIndex: i, style: { removeProperty(k) { delete this[k.replace(/-(\w)/g, (a, b) => b.toUpperCase())]; } }, getBoundingClientRect: () => ({ width: w }) });
    const mkRow = (ws) => ({ cells: ws.map(mkCell) });
    const cls = new Set();
    const table = { rows: [mkRow([100, 300]), mkRow([100, 300])], style: { removeProperty(k) { delete this[k.replace(/-(\w)/g, (a, b) => b.toUpperCase())]; } }, classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)) } };
    T11.applyTableWidths(table, [80, null]);
    assert.equal(table.style.tableLayout, 'fixed');
    assert.equal(table.style.width, '380px');
    assert.equal(table.rows[1].cells[0].style.maxWidth, '80px');
    assert.equal(table.rows[0].cells[1].style.width, '300px');
    assert.ok(cls.has('rvt-tw'));
    T11.applyTableWidths(table, [10, 200]); // 狭すぎる幅は最小幅に
    assert.equal(table.rows[0].cells[0].style.width, '40px');
    T11.applyTableWidths(table, null); // 元に戻す
    assert.equal(table.style.tableLayout, undefined);
    assert.equal(table.rows[0].cells[0].style.width, undefined);
    assert.ok(!cls.has('rvt-tw'));
  }

  console.log('OK: Obsidian プラグイン（模擬環境）');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
