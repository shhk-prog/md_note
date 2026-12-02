/*
 * ResearchVault Tools（Obsidian プラグイン）
 *   ・Notion 風の「/」メニュー：見出し・リスト・トグル・コールアウト・コード・数式・表・新しいページ・
 *     データベースの埋め込み・ファイルの添付・テンプレート・日付など
 *   ・右側に浮かぶ目次：普段は細い線、マウスを乗せる（スマホはタップ）と見出しの一覧、クリックで移動
 *   ・研究テーマ：テーマを作る・研究記録を追加・ノートやフォルダをテーマに割り当てる
 *     （Mac では、現在地の更新・週報の作成も。mdlog digest を呼び、AI は Mac の Claude Code）
 * MDNote（md_reader）と同じ項目・同じ動きにしてあります。このプラグイン自体は外部へ通信しません
 * （現在地・週報だけは、mdlog を通して Claude Code に記録を送ります）。
 * ビルド不要の素の JavaScript です（obsidian-plugin/researchvault-tools/main.js）。
 */
'use strict';
const obsidian = require('obsidian');
const { Plugin, EditorSuggest, Modal, FuzzySuggestModal, PluginSettingTab, Setting, Notice, MarkdownView, normalizePath, Platform } = obsidian;

const DEFAULTS = { slashMenu: true, toc: true, tocMinHeadings: 2, tocHideOnMobile: false, mdlogPath: '', pythonPath: 'python3', recordFolder: '10_Research/Records', pullCommandPath: '', convertObsidianUrls: true, pasteChecklist: true, pasteLatex: true, pasteDetails: true, folderNotes: true, selectionToolbar: true, selectionToolbarMobile: false, columnsReading: true, tableWidths: {} };

// ------------------------------------------------------------
// 小物
// ------------------------------------------------------------
const pad = (n) => String(n).padStart(2, '0');
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const nowStamp = () => {
  const d = new Date();
  return `${today()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const TABLE = '| 列1 | 列2 | 列3 |\n| --- | --- | --- |\n|  |  |  |\n';
const cleanName = (s) => String(s || '').replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim();

// コードブロックの中か（カーソル行より上の ``` / ~~~ を数える）
function insideFence(editor, line) {
  let fence = null;
  const max = Math.min(line, 20000);
  for (let i = 0; i < max; i++) {
    const m = /^\s{0,3}(```+|~~~+)/.exec(editor.getLine(i));
    if (!m) continue;
    if (!fence) fence = m[1];
    else if (m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
  }
  return !!fence;
}

// 行の頭に入れるブロック。カーソルの前に文字があれば改行してから入れる
// sel: 挿入した文字列の中で選択（またはカーソル）にする位置 [開始, 終了]
function insertBlock(editor, from, to, text, sel) {
  const before = editor.getLine(from.line).slice(0, from.ch);
  const prefix = before.trim() !== '' ? '\n' : '';
  const insert = prefix + text;
  editor.replaceRange(insert, from, to);
  placeSelection(editor, from, insert, sel ? [sel[0] + prefix.length, sel[1] + prefix.length] : [insert.length, insert.length]);
}

function insertInline(editor, from, to, text, sel) {
  editor.replaceRange(text, from, to);
  placeSelection(editor, from, text, sel || [text.length, text.length]);
}

// 挿入した文字列の中の位置（文字数）を、行・列に変換して選択する
function placeSelection(editor, from, text, sel) {
  const at = (offset) => {
    const lines = text.slice(0, offset).split('\n');
    return lines.length === 1 ? { line: from.line, ch: from.ch + lines[0].length } : { line: from.line + lines.length - 1, ch: lines[lines.length - 1].length };
  };
  const a = at(sel[0]);
  const b = at(sel[1]);
  if (sel[0] === sel[1]) editor.setCursor(a);
  else editor.setSelection(a, b);
}

// ------------------------------------------------------------
// 「/」メニューの項目（MDNote と同じ）
// ------------------------------------------------------------
const SEC = {
  suggest: 'おすすめ',
  basic: '基本ブロック',
  callout: 'コールアウト',
  media: 'コード・数式・メディア',
  vault: 'ページ・データベース',
  inline: '文字・日付',
};

const callout = (type, label, icon, keys) => ({
  sec: 'callout',
  icon,
  label,
  hint: `> [!${type}]`,
  keys: [type, 'callout', 'こーるあうと', 'コールアウト', ...keys],
  run: (c) => insertBlock(c.editor, c.start, c.end, `> [!${type}] ${label}\n> `),
});

function buildItems(plugin) {
  return [
    { sec: 'suggest', only: 'empty', icon: '📄', label: 'テンプレートから…', hint: '', keys: [], run: (c) => plugin.runTemplate(c) },
    { sec: 'suggest', only: 'empty', icon: '＋', label: '新しいページ', hint: 'ページを作ってリンク', keys: [], run: (c) => plugin.newPage(c) },
    { sec: 'suggest', only: 'empty', icon: '▦', label: 'データベースを埋め込む…', hint: '表・ボード', keys: [], run: (c) => plugin.pickBase(c) },
    { sec: 'suggest', only: 'empty', icon: '{}', label: 'コード', hint: '```', keys: [], run: (c) => insertBlock(c.editor, c.start, c.end, '```\n\n```', [4, 4]) },
    { sec: 'suggest', only: 'empty', icon: '—', label: '区切り線', hint: '---', keys: [], run: (c) => insertBlock(c.editor, c.start, c.end, '---\n') },

    { sec: 'basic', icon: 'T', label: 'テキスト', hint: '', keys: ['text', 'p', 'tekisuto', 'てきすと', 'テキスト', '本文'], run: (c) => insertBlock(c.editor, c.start, c.end, '') },
    { sec: 'basic', icon: 'H1', label: '見出し1', hint: '#', keys: ['h1', 'heading1', 'midashi1', 'みだし1', '見出し1'], run: (c) => insertBlock(c.editor, c.start, c.end, '# ') },
    { sec: 'basic', icon: 'H2', label: '見出し2', hint: '##', keys: ['h2', 'heading2', 'midashi2', 'みだし2', '見出し2'], run: (c) => insertBlock(c.editor, c.start, c.end, '## ') },
    { sec: 'basic', icon: 'H3', label: '見出し3', hint: '###', keys: ['h3', 'heading3', 'midashi3', 'みだし3', '見出し3'], run: (c) => insertBlock(c.editor, c.start, c.end, '### ') },
    { sec: 'basic', icon: 'H4', label: '見出し4', hint: '####', keys: ['h4', 'heading4', 'midashi4', 'みだし4', '見出し4'], run: (c) => insertBlock(c.editor, c.start, c.end, '#### ') },
    { sec: 'basic', icon: '•', label: '箇条書きリスト', hint: '-', keys: ['bullet', 'list', 'ul', 'kajo', 'かじょう', '箇条書き', 'リスト'], run: (c) => insertBlock(c.editor, c.start, c.end, '- ') },
    { sec: 'basic', icon: '1.', label: '番号付きリスト', hint: '1.', keys: ['number', 'ol', 'numbered', 'bango', 'ばんごう', '番号', 'リスト'], run: (c) => insertBlock(c.editor, c.start, c.end, '1. ') },
    { sec: 'basic', icon: '☑', label: 'チェックリスト', hint: '- [ ]', keys: ['todo', 'task', 'check', 'tasuku', 'ちぇっく', 'チェック', 'タスク'], run: (c) => insertBlock(c.editor, c.start, c.end, '- [ ] ') },
    // Obsidian では「折りたたみコールアウト」がトグルの代わりになる（スマホでも開閉できる）
    { sec: 'basic', icon: '▸', label: 'トグル', hint: '> [!note]- 開閉できる', keys: ['toggle', 'details', 'fold', 'toguru', 'とぐる', 'トグル', '折りたたみ'], run: (c) => insertBlock(c.editor, c.start, c.end, '> [!note]- タイトル\n> 中身', [11, 15]) },
    { sec: 'basic', icon: '❝', label: '引用', hint: '>', keys: ['quote', 'blockquote', 'inyo', 'いんよう', '引用'], run: (c) => insertBlock(c.editor, c.start, c.end, '> ') },
    { sec: 'basic', icon: '—', label: '区切り線', hint: '---', keys: ['hr', 'divider', 'line', 'kugiri', 'くぎり', '区切り', '線'], run: (c) => insertBlock(c.editor, c.start, c.end, '---\n') },
    { sec: 'basic', icon: '▤', label: '表', hint: '3列の表', keys: ['table', 'hyo', 'ひょう', '表', 'テーブル'], run: (c) => insertBlock(c.editor, c.start, c.end, TABLE, [2, 4]) },

    callout('note', 'メモ', '✎', ['memo', 'めも', 'メモ']),
    callout('tip', 'ヒント', '💡', ['hint', 'ひんと', 'ヒント']),
    callout('important', '重要', '❗', ['juyo', 'じゅうよう', '重要']),
    callout('warning', '注意', '⚠', ['caution', 'chui', 'ちゅうい', '注意']),
    callout('question', '疑問', '?', ['q', 'gimon', 'ぎもん', '疑問', '質問']),
    callout('todo', 'やること', '☐', ['yarukoto', 'やること']),

    { sec: 'media', icon: '{}', label: 'コードブロック', hint: '```', keys: ['code', 'codeblock', 'kodo', 'こーど', 'コード'], run: (c) => insertBlock(c.editor, c.start, c.end, '```\n\n```', [4, 4]) },
    { sec: 'media', icon: 'Py', label: 'コード（Python）', hint: '```python', keys: ['python', 'py', 'paison', 'ぱいそん', 'パイソン'], run: (c) => insertBlock(c.editor, c.start, c.end, '```python\n\n```', [10, 10]) },
    { sec: 'media', icon: '$', label: '数式ブロック', hint: '$$', keys: ['math', 'latex', 'tex', 'equation', 'sushiki', 'すうしき', '数式'], run: (c) => insertBlock(c.editor, c.start, c.end, '$$\n\n$$\n', [3, 3]) },
    { sec: 'media', icon: '⇄', label: '図（Mermaid）', hint: '```mermaid', keys: ['mermaid', 'diagram', 'flow', 'zu', 'ず', '図', 'フロー'], run: (c) => insertBlock(c.editor, c.start, c.end, '```mermaid\nflowchart LR\n  A[開始] --> B[処理]\n```\n', [28, 30]) },
    { sec: 'media', icon: '🖼', label: '画像・ファイルを添付…', hint: '端末から選ぶ', keys: ['image', 'img', 'file', 'pdf', 'gazo', 'がぞう', '画像', 'ファイル', '添付'], run: (c) => plugin.attachFile(c) },

    { sec: 'vault', icon: '[[', label: 'ノートへのリンク', hint: '[[', keys: ['wiki', 'note', 'link', 'noto', 'のーと', 'ノート', 'リンク'], run: (c) => insertInline(c.editor, c.start, c.end, '[[]]', [2, 2]) },
    { sec: 'vault', icon: '＋', label: '新しいページ', hint: 'ページを作ってリンク', keys: ['page', 'subpage', 'peji', 'ぺーじ', 'ページ', '子ページ'], run: (c) => plugin.newPage(c) },
    { sec: 'vault', icon: '📅', label: 'カレンダー…', hint: 'データベースを月表示', keys: ['calendar', 'cal', 'karenda', 'かれんだー', 'カレンダー', '月表示'], run: (c) => plugin.pickBaseFor(c, 'calendar') },
    { sec: 'vault', icon: '🔘', label: '新規ボタン…', hint: 'New ○○', keys: ['button', 'botan', 'ぼたん', 'ボタン', 'new', '新規'], run: (c) => plugin.pickBaseFor(c, 'button') },
    { sec: 'vault', icon: '▦', label: 'データベースを埋め込む…', hint: '表・ボード', keys: ['db', 'database', 'base', 'でーたべーす', 'データベース', 'ボード', 'board'], run: (c) => plugin.pickBase(c) },
    { sec: 'vault', icon: '🧪', label: '研究記録を追加…', hint: 'テーマを選んで新しい記録', keys: ['record', 'log', 'kenkyu', 'kiroku', 'けんきゅう', 'きろく', '研究', '記録', '実験'], run: (c) => { c.editor.replaceRange('', c.start, c.end); plugin.addRecord(); } },
    { sec: 'vault', icon: '📄', label: 'テンプレートから…', hint: '', keys: ['template', 'tenpure', 'てんぷれ', 'テンプレート', 'ひながた', '雛形'], run: (c) => plugin.runTemplate(c) },

    { sec: 'inline', icon: 'B', label: '太字', hint: '**', keys: ['bold', 'strong', 'futoji', 'ふとじ', '太字'], run: (c) => insertInline(c.editor, c.start, c.end, '****', [2, 2]) },
    { sec: 'inline', icon: '==', label: 'ハイライト', hint: '==', keys: ['highlight', 'mark', 'maaka', 'まーかー', 'ハイライト', 'マーカー'], run: (c) => insertInline(c.editor, c.start, c.end, '====', [2, 2]) },
    { sec: 'inline', icon: '🔗', label: 'Web リンク', hint: '[テキスト](URL)', keys: ['link', 'url', 'rinku', 'りんく', 'リンク'], run: (c) => insertInline(c.editor, c.start, c.end, '[](https://)', [1, 1]) },
    { sec: 'inline', icon: '$', label: 'インライン数式', hint: '$x$', keys: ['math', 'inline', 'sushiki', 'すうしき', '数式'], run: (c) => insertInline(c.editor, c.start, c.end, '$$', [1, 1]) },
    { sec: 'inline', icon: '📅', label: '今日の日付', hint: today(), keys: ['date', 'today', 'hiduke', 'kyou', 'きょう', 'ひづけ', '日付', '今日'], run: (c) => insertInline(c.editor, c.start, c.end, today()) },
    { sec: 'inline', icon: '🕒', label: '現在の日時', hint: 'YYYY-MM-DD HH:mm', keys: ['now', 'time', 'jikoku', 'じこく', '時刻', '時間', '日時'], run: (c) => insertInline(c.editor, c.start, c.end, nowStamp()) },
  ];
}

// 絞り込み（MDNote と同じ規則）。表示用に分類の見出しを付けて返す
function filterItems(items, query) {
  const q = String(query || '').toLowerCase();
  const syntaxOf = (it) => (it.hint || '').split(' ')[0];
  const hit = items.filter((it) => {
    if (!q) return it.only !== 'query';
    if (it.only === 'empty') return false;
    return it.label.toLowerCase().includes(q) || (it.hint || '').toLowerCase().includes(q) || it.keys.some((k) => k.toLowerCase().includes(q));
  });
  const exact = q ? hit.filter((it) => syntaxOf(it) === q) : [];
  const rest = hit.filter((it) => !exact.includes(it));
  const order = Object.keys(SEC);
  rest.sort((a, b) => order.indexOf(a.sec) - order.indexOf(b.sec));
  const out = [...exact.map((it) => ({ ...it, section: '一致' })), ...rest.map((it) => ({ ...it, section: SEC[it.sec] }))];
  let prev = null;
  for (const it of out) {
    it.showHeader = it.section !== prev;
    prev = it.section;
  }
  return out;
}

class SlashSuggest extends EditorSuggest {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
    this.limit = 100;
    if (typeof this.setInstructions === 'function') {
      this.setInstructions([
        { command: '↑↓', purpose: '選ぶ' },
        { command: 'Enter', purpose: '入れる' },
        { command: 'Esc', purpose: '閉じる' },
      ]);
    }
  }

  onTrigger(cursor, editor) {
    if (!this.plugin.settings.slashMenu) return null;
    const before = editor.getLine(cursor.line).slice(0, cursor.ch);
    const m = /(?:^|\s)\/([^\s/]*)$/.exec(before);
    if (!m) return null;
    if (insideFence(editor, cursor.line)) return null;
    return { start: { line: cursor.line, ch: cursor.ch - m[1].length - 1 }, end: cursor, query: m[1] };
  }

  getSuggestions(ctx) {
    return filterItems(this.plugin.items, ctx.query);
  }

  renderSuggestion(item, el) {
    el.addClass('rvt-slash-item');
    if (item.showHeader) el.createDiv({ cls: 'rvt-slash-section', text: item.section });
    const row = el.createDiv({ cls: 'rvt-slash-row' });
    row.createSpan({ cls: 'rvt-slash-icon', text: item.icon || '' });
    row.createSpan({ cls: 'rvt-slash-label', text: item.label });
    if (item.hint) row.createSpan({ cls: 'rvt-slash-hint', text: item.hint });
  }

  selectSuggestion(item) {
    const ctx = this.context;
    if (!ctx) return;
    this.close();
    try {
      const r = item.run({ editor: ctx.editor, start: ctx.start, end: ctx.end, file: ctx.file });
      if (r && typeof r.catch === 'function') r.catch((e) => new Notice(`失敗しました: ${e.message}`));
    } catch (e) {
      new Notice(`失敗しました: ${e.message}`);
    }
  }
}

// ------------------------------------------------------------
// 入力・選択のための小さなウィンドウ
// ------------------------------------------------------------
class TextPrompt extends Modal {
  constructor(app, title, placeholder, onSubmit) {
    super(app);
    this.title = title;
    this.placeholder = placeholder;
    this.onSubmit = onSubmit;
    this.done = false;
  }
  onOpen() {
    this.titleEl.setText(this.title);
    const input = this.contentEl.createEl('input', { type: 'text', cls: 'rvt-prompt-input', attr: { placeholder: this.placeholder } });
    const submit = () => {
      if (this.done) return;
      this.done = true;
      const v = input.value.trim();
      this.close();
      if (v) this.onSubmit(v);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        submit();
      }
    });
    const btns = this.contentEl.createDiv({ cls: 'rvt-prompt-buttons' });
    btns.createEl('button', { text: 'キャンセル' }).addEventListener('click', () => this.close());
    btns.createEl('button', { text: '作成', cls: 'mod-cta' }).addEventListener('click', submit);
    setTimeout(() => input.focus(), 0);
  }
  onClose() {
    this.contentEl.empty();
  }
}

class BaseViewPicker extends FuzzySuggestModal {
  constructor(app, list, onChoose) {
    super(app);
    this.list = list;
    this.onChoose = onChoose;
    this.setPlaceholder('埋め込むデータベースとビューを選ぶ');
  }
  getItems() {
    return this.list;
  }
  getItemText(it) {
    return `${it.base} / ${it.view}`;
  }
  onChooseItem(it) {
    this.onChoose(it);
  }
}

// .base の中からビューの名前を拾う（views: の下の「name:」）
function viewNamesOf(text) {
  const names = [];
  let inViews = false;
  for (const line of String(text).split('\n')) {
    if (/^views\s*:/.test(line)) {
      inViews = true;
      continue;
    }
    if (inViews && /^\S/.test(line)) inViews = false;
    if (!inViews) continue;
    const m = /^\s*(?:-\s+)?name\s*:\s*(.+?)\s*$/.exec(line);
    if (m) names.push(m[1].replace(/^["']|["']$/g, ''));
  }
  return names;
}

// ------------------------------------------------------------
// 右側の目次
// ------------------------------------------------------------
class FloatingToc {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.boxes = new Map(); // leaf → { el, view, headings }
  }

  // 開いているすべての Markdown 表示を更新
  refreshAll() {
    const seen = new Set();
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view instanceof MarkdownView) {
        seen.add(leaf);
        this.refresh(leaf.view);
      }
    });
    for (const [leaf, b] of this.boxes) {
      if (!seen.has(leaf)) {
        b.el.remove();
        this.boxes.delete(leaf);
      }
    }
  }

  refresh(view) {
    const leaf = view.leaf;
    let b = this.boxes.get(leaf);
    const s = this.plugin.settings;
    const mobile = !!(Platform && Platform.isMobile);
    const file = view.file;
    const cache = file ? this.app.metadataCache.getFileCache(file) : null;
    const headings = (cache && cache.headings) || [];
    const show = s.toc && !(mobile && s.tocHideOnMobile) && headings.length >= s.tocMinHeadings;
    if (!show) {
      if (b) b.el.toggleClass('rvt-hidden', true);
      return;
    }
    if (!b || !view.contentEl.contains(b.el)) {
      if (b) b.el.remove();
      const el = view.contentEl.createDiv({ cls: 'rvt-toc' });
      el.addEventListener('mouseenter', () => el.addClass('open'));
      el.addEventListener('mouseleave', () => el.removeClass('open'));
      b = { el, view, headings: [], active: -1 };
      this.boxes.set(leaf, b);
      // スクロールは子要素で起きるので capture で拾う
      this.plugin.registerDomEvent(view.contentEl, 'scroll', () => this.scheduleActive(b), { capture: true, passive: true });
    }
    b.view = view;
    b.el.toggleClass('rvt-hidden', false);
    const key = headings.map((h) => `${h.level}:${h.heading}:${h.position.start.line}`).join('|');
    if (key === b.key) return this.updateActive(b);
    b.key = key;
    b.headings = headings;
    this.render(b);
  }

  render(b) {
    const { el, headings } = b;
    el.empty();
    const min = Math.min(...headings.map((h) => h.level));
    const bars = el.createDiv({ cls: 'rvt-toc-bars', attr: { 'aria-label': '目次' } });
    const list = el.createDiv({ cls: 'rvt-toc-list' });
    headings.forEach((h, i) => {
      const depth = h.level - min;
      const bar = bars.createDiv({ cls: 'rvt-toc-bar' });
      bar.style.width = Math.max(8, 20 - depth * 4) + 'px';
      const item = list.createEl('button', { cls: 'rvt-toc-item', text: h.heading.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1') });
      item.style.paddingLeft = 10 + depth * 12 + 'px';
      item.setAttribute('title', h.heading);
      item.addEventListener('click', (e) => {
        e.preventDefault();
        this.jump(b, i);
        el.removeClass('open');
      });
    });
    // スマホ（マウスが無い）ではタップで開閉
    bars.addEventListener('click', () => el.toggleClass('open', !el.hasClass('open')));
    b.active = -1;
    this.updateActive(b);
  }

  jump(b, i) {
    const h = b.headings[i];
    if (!h) return;
    const line = h.position.start.line;
    const view = b.view;
    // Obsidian が見出しリンクを開くときと同じ方法（編集・閲覧どちらでも動く）
    view.setEphemeralState({ line });
    if (view.getMode && view.getMode() === 'source' && view.editor) {
      view.editor.setCursor({ line, ch: view.editor.getLine(line).length });
      view.editor.focus();
    }
  }

  scheduleActive(b) {
    if (b.pending) return;
    b.pending = true;
    requestAnimationFrame(() => {
      b.pending = false;
      this.updateActive(b);
    });
  }

  updateActive(b) {
    if (!b.headings.length) return;
    let top = 0;
    try {
      top = b.view.currentMode && typeof b.view.currentMode.getScroll === 'function' ? b.view.currentMode.getScroll() : 0;
    } catch {
      top = 0;
    }
    let idx = 0;
    b.headings.forEach((h, i) => {
      if (h.position.start.line <= top + 1) idx = i;
    });
    if (idx === b.active) return;
    b.active = idx;
    const bars = b.el.querySelectorAll('.rvt-toc-bar');
    const items = b.el.querySelectorAll('.rvt-toc-item');
    bars.forEach((x, i) => x.toggleClass('active', i === idx));
    items.forEach((x, i) => x.toggleClass('active', i === idx));
  }

  destroy() {
    for (const b of this.boxes.values()) b.el.remove();
    this.boxes.clear();
  }
}

// ------------------------------------------------------------
// 研究テーマ（40_Projects の type: project のノート）
// ------------------------------------------------------------
class ProjectPicker extends FuzzySuggestModal {
  constructor(app, list, placeholder, onChoose) {
    super(app);
    this.list = list;
    this.onChoose = onChoose;
    this.setPlaceholder(placeholder);
  }
  getItems() {
    return this.list;
  }
  getItemText(f) {
    return f.basename;
  }
  onChooseItem(f) {
    this.onChoose(f);
  }
}

const PROJECT_TEMPLATE = (name) => `---
type: project
status: active
start: ${today()}
repos: []
folders: []
report_title: ${name} 週報
report_author:
tags: [研究テーマ]
---

## 目的


## このテーマに入る記録
- 研究記録（project: [[${name}]]）… コマンド「研究記録を追加」で作る
- AI との会話 … 上の repos にリポジトリ名（例: myproj）を書くと自動で入る
- Notion から移したフォルダ … 上の folders にフォルダ（例: 90_NotionImport/${name}）を書くとまとめて入る
- 日記など … [[${name}]] とリンクした行だけが入る

## 週報
（コマンド「週報を作る」で、この下のフォルダ ${name}/週報 にできます）
`;

const RECORD_TEMPLATE = (project, title) => `---
type: research-log
project: "[[${project}]]"
date: ${today()}
experiment: 
tags: [研究記録]
---
# ${title}

`;

function hasColumnsLayout(fm) {
  const c = fm && fm.cssclasses;
  const list = Array.isArray(c) ? c : typeof c === 'string' ? c.split(/[\s,]+/) : [];
  return list.some((x) => x === 'rvt-wide' || x === 'rvt-planner');
}

function frontmatterOf(app, file) {
  const c = app.metadataCache && app.metadataCache.getFileCache ? app.metadataCache.getFileCache(file) : null;
  return (c && c.frontmatter) || {};
}

function linkNames(v) {
  const arr = Array.isArray(v) ? v : v ? [v] : [];
  const out = [];
  for (const x of arr) {
    const s = String(x);
    const found = [...s.matchAll(/\[\[([^\]|#]+)/g)].map((m) => m[1].trim());
    out.push(...(found.length ? found : [s.trim()]));
  }
  return out.filter(Boolean);
}

// mdlog digest を呼ぶ（Mac・Windows・Linux のデスクトップ版だけ）
function runMdlog(plugin, args) {
  return new Promise((resolve) => {
    let cp;
    try {
      cp = require('child_process');
    } catch {
      return resolve({ code: -1, out: '', err: 'この端末ではコマンドを実行できません' });
    }
    const vaultPath = plugin.app.vault.adapter && plugin.app.vault.adapter.getBasePath ? plugin.app.vault.adapter.getBasePath() : '';
    const pathMod = require('path');
    const mdlog = plugin.settings.mdlogPath || pathMod.join(vaultPath, '..', 'md_reader', 'tools', 'mdlog.py');
    const env = Object.assign({}, process.env);
    const home = env.HOME || '';
    env.PATH = [env.PATH || '', '/usr/local/bin', '/opt/homebrew/bin', home && home + '/.local/bin'].filter(Boolean).join(':');
    cp.execFile(plugin.settings.pythonPath || 'python3', [mdlog, '--vault', vaultPath, ...args], { env, timeout: 30 * 60 * 1000, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code || 1 : 0, out: String(stdout || ''), err: String(stderr || (error && error.message) || '') });
    });
  });
}

const ResearchMixin = {
  projectFiles() {
    return this.app.vault
      .getMarkdownFiles()
      .filter((f) => frontmatterOf(this.app, f).type === 'project' && !f.path.startsWith('_templates/'))
      .sort((a, b) => a.basename.localeCompare(b.basename, 'ja'));
  },

  pickProject(placeholder, cb) {
    const list = this.projectFiles();
    if (!list.length) {
      new Notice('研究テーマがまだありません。コマンド「研究テーマを作る」で作ってください');
      return;
    }
    new ProjectPicker(this.app, list, placeholder, cb).open();
  },

  // 今開いているノートの研究テーマ（テーマのノートならそれ自身）。分からなければ選んでもらう
  withCurrentProject(placeholder, cb) {
    const f = this.app.workspace.getActiveFile && this.app.workspace.getActiveFile();
    if (f) {
      const fm = frontmatterOf(this.app, f);
      if (fm.type === 'project') return cb(f);
      const names = linkNames(fm.project);
      const hit = names.length === 1 ? this.projectFiles().find((p) => p.basename === names[0]) : null;
      if (hit) return cb(hit);
    }
    this.pickProject(placeholder, cb);
  },

  newProject() {
    new TextPrompt(this.app, '研究テーマの名前', '例: 研究A', async (name) => {
      const clean = cleanName(name);
      if (!clean) return;
      const path = normalizePath(`40_Projects/${clean}.md`);
      if (this.app.vault.getAbstractFileByPath(path)) return new Notice(`「${clean}」はもうあります`);
      const file = await this.app.vault.create(path, PROJECT_TEMPLATE(clean));
      if (this.app.workspace.getLeaf) await this.app.workspace.getLeaf(false).openFile(file);
      new Notice(`研究テーマ「${clean}」を作りました。repos・folders を書くと、記録が自動で入ります`);
    }).open();
  },

  addRecord() {
    this.withCurrentProject('どの研究テーマの記録ですか', (proj) => {
      new TextPrompt(this.app, `研究記録（${proj.basename}）の題名`, '例: G7 dry-run の結果', async (title) => {
        const clean = cleanName(title);
        if (!clean) return;
        const folder = normalizePath(this.settings.recordFolder || '10_Research/Records');
        let path = normalizePath(`${folder}/${today()} ${clean}.md`);
        for (let n = 1; this.app.vault.getAbstractFileByPath(path); n++) path = normalizePath(`${folder}/${today()} ${clean} ${n}.md`);
        if (this.app.vault.createFolder && !this.app.vault.getAbstractFileByPath(folder)) {
          try {
            await this.app.vault.createFolder(folder);
          } catch {
            /* 既にある */
          }
        }
        const file = await this.app.vault.create(path, RECORD_TEMPLATE(proj.basename, clean));
        if (this.app.workspace.getLeaf) await this.app.workspace.getLeaf(false).openFile(file);
        new Notice('研究記録を作りました。ここに貼り付けてください');
      }).open();
    });
  },

  assignNote() {
    const f = this.app.workspace.getActiveFile && this.app.workspace.getActiveFile();
    if (!f || f.extension !== 'md') return new Notice('割り当てるノートを開いてください');
    this.pickProject(`「${f.basename}」をどの研究テーマに入れますか`, async (proj) => {
      await this.app.fileManager.processFrontMatter(f, (fm) => {
        fm.project = `[[${proj.basename}]]`;
        if (!fm.type) fm.type = 'research-log';
      });
      new Notice(`「${f.basename}」を「${proj.basename}」に入れました`);
    });
  },

  assignFolder() {
    const f = this.app.workspace.getActiveFile && this.app.workspace.getActiveFile();
    const folder = f && f.parent ? f.parent.path : '';
    if (!folder || folder === '/') return new Notice('割り当てたいフォルダの中のノートを開いてください');
    this.pickProject(`フォルダ「${folder}」の中のノートを、どの研究テーマに入れますか`, async (proj) => {
      await this.app.fileManager.processFrontMatter(proj, (fm) => {
        const cur = Array.isArray(fm.folders) ? fm.folders : fm.folders ? [fm.folders] : [];
        if (!cur.includes(folder)) cur.push(folder);
        fm.folders = cur;
      });
      new Notice(`「${folder}」の中のノート（下の階層も）を「${proj.basename}」に入れました`);
    });
  },

  // VPN につないだ状態で押す：ターミナルが開き、パスワードを聞いてサーバーの AI ログを取り込む
  pullAiLogs() {
    if (Platform.isMobile) return new Notice('AI ログの取得は Mac で行ってください');
    const pathMod = require('path');
    const fs = require('fs');
    const vaultPath = this.app.vault.adapter && this.app.vault.adapter.getBasePath ? this.app.vault.adapter.getBasePath() : '';
    const file = this.settings.pullCommandPath || pathMod.join(vaultPath, '..', 'AIログを取得.command');
    if (!fs.existsSync(file)) {
      return new Notice('取得ボタンがまだありません。ターミナルで一度だけ\nmdlog schedule --manual --host user@h200-01 --project myproj\nを実行してください', 15000);
    }
    require('child_process').execFile('open', [file], (err) => {
      new Notice(err ? `開けませんでした: ${err.message}` : 'ターミナルでパスワードを入力してください（VPN 接続中に）。終わると保管庫に入ります', 8000);
    });
  },

  runDigest(kind) {
    if (Platform.isMobile) return new Notice('現在地の更新・週報の作成は Mac で行ってください');
    const label = kind === 'weekly' ? '週報' : kind === 'map' ? '研究マップ' : '現在地';
    this.withCurrentProject(`どの研究テーマの${label}を作りますか`, async (proj) => {
      if (this._digestBusy) return new Notice('いま別の要約を作っています。終わるまでお待ちください');
      this._digestBusy = true;
      const n = new Notice(`「${proj.basename}」の${label}を作っています…（記録の量により数分）`, 0);
      try {
        const r = await runMdlog(this, ['digest', kind, '--project', proj.basename]);
        if (n.hide) n.hide();
        if (r.code !== 0) {
          const msg = (r.err || r.out).trim().split('\n').slice(-2).join('\n');
          new Notice(`${label}を作れませんでした：\n${msg}`, 15000);
          return;
        }
        const m = /^RESULT\t(.+)$/m.exec(r.out);
        const target = m ? this.app.vault.getAbstractFileByPath(m[1].trim()) : proj;
        if (target && this.app.workspace.getLeaf) await this.app.workspace.getLeaf(false).openFile(target);
        const note = r.out.split('\n').find((l) => l.startsWith('※'));
        const unchanged = /は変えません/.test(r.out);
        new Notice(unchanged ? `前回から新しい記録がないので、${label}はそのままです` : `${label}を作りました${note ? '\n' + note : ''}`, 8000);
      } finally {
        this._digestBusy = false;
      }
    });
  },
};

// ------------------------------------------------------------
// obsidian://open?vault=…&file=… を [[ノート]] に変える（貼り付け時・まとめて）
// ------------------------------------------------------------
const OBS_URL = /(\[([^\]\n]*)\]\(\s*)?<?obsidian:\/\/open\?([^\s)>\]]+)>?(\s*\))?/g;

function parseObsidianUrl(query) {
  const out = {};
  for (const part of query.split('&')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    try {
      out[decodeURIComponent(part.slice(0, i))] = decodeURIComponent(part.slice(i + 1).replace(/\+/g, '%20'));
    } catch {
      return null;
    }
  }
  return out;
}

// text の中の obsidian:// リンクを変換する。resolve(path) → 作るリンク文字列（見つからなければ null）
// コードブロック・インラインコードの中は変えない
function convertObsidianUrls(text, vaultName, resolve) {
  let count = 0;
  let fence = false;
  const lines = String(text).split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence;
      return line;
    }
    if (fence || !line.includes('obsidian://open?')) return line;
    return line
      .split(/(`[^`]*`)/)
      .map((seg) => {
        if (seg.startsWith('`')) return seg;
        return seg.replace(OBS_URL, (all, mdOpen, label, query, mdClose) => {
          if (mdOpen && !mdClose) return all;
          const q = parseObsidianUrl(query);
          if (!q || !q.file) return all;
          if (q.vault && vaultName && q.vault !== vaultName) return all; // 別の保管庫へのリンクはそのまま
          const link = resolve(q.file, mdOpen ? label : '');
          if (!link) return all;
          count++;
          return link;
        });
      })
      .join('');
  });
  return { text: lines.join('\n'), count };
}

// ------------------------------------------------------------
// 貼り付けた「[x] …」「[ ] …」「☐ …」の行をチェックリスト（- [x] …）にする
// ------------------------------------------------------------
const CHECK_LINE = /^(\s*)(?:[-*+•・]\s*)?(?:\[( |x|X|✓|✔)\]|([☐□❏⬜])|([☑☒✅✓✔]))\s*(.*)$/;
const LIST_LINE = /^(\s*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/;

function checkKey(s) {
  return String(s)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/[*_`=~\\]/g, '')
    .replace(/\s+/g, '')
    .slice(0, 24);
}

// テキストの中の、チェックの印で始まる行の一覧
function checkItemsOf(text) {
  const items = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = CHECK_LINE.exec(line);
    if (!m || !m[5].trim()) continue;
    const mark = m[2] || m[3] || m[4];
    items.push({ indent: m[1].replace(/\t/g, '    '), checked: !!(m[4] || /[xX✓✔]/.test(m[2] || '')), text: m[5], key: checkKey(m[5]), mark });
  }
  return items;
}

// 書式の無いテキスト：印の行だけ「- [x] 」「- [ ] 」にする
function checklistFromPlain(text) {
  let n = 0;
  const out = String(text)
    .split(/\r?\n/)
    .map((line) => {
      const m = CHECK_LINE.exec(line);
      if (!m || !m[5].trim()) return line;
      n++;
      const checked = !!(m[4] || /[xX✓✔]/.test(m[2] || ''));
      return `${m[1]}- [${checked ? 'x' : ' '}] ${m[5]}`;
    })
    .join('\n');
  return { text: out, count: n };
}

// 書式つき（HTML から変換した Markdown）：書式を残したまま、対応する行にチェックを付ける
function checklistFromMarkdown(md, items) {
  let j = 0;
  const lines = String(md).split('\n');
  for (let i = 0; i < lines.length && j < items.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const li = LIST_LINE.exec(line);
    const body = li ? li[4] : line.replace(/^\s*(?:[-*+•・]\s*)?(?:\\?\[[ xX]\\?\]\s*|[☐□❏⬜☑☒✅✓✔]\s*)?/, '');
    const k = checkKey(body);
    const want = items[j].key;
    if (!k || !want || !(k.startsWith(want.slice(0, 12)) || want.startsWith(k.slice(0, 12)))) continue;
    const indent = li ? li[1] : items[j].indent;
    lines[i] = `${indent}- [${items[j].checked ? 'x' : ' '}] ${body}`;
    j++;
  }
  return j === items.length ? { text: lines.join('\n'), count: j } : null;
}

// ------------------------------------------------------------
// ```latex のコードブロックや \[ … \]・\( … \) を、Obsidian で表示できる $$ … $$・$ … $ に変える
// ------------------------------------------------------------
const MATH_LANGS = new Set(['latex', 'tex', 'math', 'katex', 'mathjax']);
const FENCE_OPEN = /^(\s*)(`{3,}|~{3,})\s*([A-Za-z]*)\s*$/;

function minIndent(lines) {
  let n = Infinity;
  for (const l of lines) if (l.trim()) n = Math.min(n, /^\s*/.exec(l)[0].length);
  return n === Infinity ? 0 : n;
}

function inlineMath(line) {
  let n = 0;
  const out = line
    .split(/(`[^`]*`)/)
    .map((seg) => {
      if (seg.startsWith('`')) return seg;
      return seg
        .replace(/\\\[(.+?)\\\]/g, (all, body) => (n++, '$$' + body.trim() + '$$'))
        .replace(/\\\((.+?)\\\)/g, (all, body) => (n++, '$' + body.trim() + '$'));
    })
    .join('');
  return { line: out, n };
}

function convertLatex(text) {
  const lines = String(text).split('\n');
  const out = [];
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = FENCE_OPEN.exec(lines[i]);
    if (m) {
      const fence = m[2];
      const closeRe = new RegExp('^\\s*' + (fence[0] === '`' ? '`' : '~') + '{' + fence.length + ',}\\s*$');
      let j = i + 1;
      while (j < lines.length && !closeRe.test(lines[j])) j++;
      if (j >= lines.length) {
        out.push(...lines.slice(i));
        break;
      }
      let body = lines.slice(i + 1, j);
      let isMath = MATH_LANGS.has(m[3].toLowerCase());
      if (!isMath && !m[3]) {
        // 外側の囲みの中に ```latex が 1 つだけ入っている形（表示すると ``` まで見えてしまう）
        const ne = body.filter((l) => l.trim());
        const inner = ne.length >= 2 ? FENCE_OPEN.exec(ne[0]) : null;
        if (inner && MATH_LANGS.has(inner[3].toLowerCase()) && /^\s*(`{3,}|~{3,})\s*$/.test(ne[ne.length - 1])) {
          body = body.slice(body.indexOf(ne[0]) + 1, body.lastIndexOf(ne[ne.length - 1]));
          isMath = true;
        }
      }
      if (isMath) {
        const ind = minIndent(body);
        const math = body.map((l) => l.slice(ind)).join('\n').trim();
        out.push('$$', math, '$$');
        count++;
      } else {
        out.push(...lines.slice(i, j + 1));
      }
      i = j;
      continue;
    }
    // 複数行の \[ … \]
    if (/^\s*\\\[\s*$/.test(lines[i])) {
      let j = i + 1;
      while (j < lines.length && !/^\s*\\\]\s*$/.test(lines[j])) j++;
      if (j < lines.length) {
        const body = lines.slice(i + 1, j);
        const ind = minIndent(body);
        out.push('$$', body.map((l) => l.slice(ind)).join('\n').trim(), '$$');
        count++;
        i = j;
        continue;
      }
    }
    const r = inlineMath(lines[i]);
    count += r.n;
    out.push(r.line);
  }
  return { text: out.join('\n'), count };
}

// ------------------------------------------------------------
// HTML の <details><summary>…</summary> … </details> を Obsidian の折りたたみ（> [!note]- …）にする
// （<details> の中の Markdown は Obsidian では表示されないため。中のコードブロックや表も表示されるようになる）
// ------------------------------------------------------------
const DETAILS_OPEN = /^\s*<details(\s+open)?\s*>\s*(.*)$/i;

function detailsTitle(s) {
  return String(s)
    .replace(/<\/?(?:b|strong)>/gi, '**')
    .replace(/<\/?(?:i|em)>/gi, '*')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function convertDetails(text) {
  const lines = String(text).split('\n');
  let count = 0;

  // lines[i] が <details> の行。対応する </details> までを読み、[出力の行, 次の位置] を返す
  function block(i) {
    const m = DETAILS_OPEN.exec(lines[i]);
    const open = !!m[1];
    let rest = m[2];
    let title = '';
    let k = i + 1;
    const take = (str) => {
      const sm = /^\s*<summary[^>]*>([\s\S]*?)<\/summary>\s*(.*)$/i.exec(str);
      if (!sm) return null;
      title = detailsTitle(sm[1]);
      return sm[2];
    };
    if (rest.trim()) {
      const after = take(rest);
      rest = after === null ? rest : after;
    } else {
      while (k < lines.length && !lines[k].trim()) k++;
      if (k < lines.length) {
        // <summary> が複数行に分かれている場合も読む
        let buf = lines[k];
        let e = k;
        while (!/<\/summary>/i.test(buf) && /^\s*<summary/i.test(lines[k]) && e + 1 < lines.length) buf += ' ' + lines[++e];
        const after = take(buf);
        if (after !== null) {
          rest = after;
          k = e + 1;
        }
      }
    }
    const body = [];
    if (rest && rest.trim()) {
      const closeSame = /^(.*?)<\/details>\s*$/i.exec(rest);
      if (closeSame) {
        if (closeSame[1].trim()) body.push(closeSame[1]);
        return [render(open, title, body), k];
      }
      body.push(rest);
    }
    let fence = null;
    while (k < lines.length) {
      const line = lines[k];
      const f = /^\s*(`{3,}|~{3,})/.exec(line);
      if (fence) {
        body.push(line);
        if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.trim().slice(f[1].length).trim()) fence = null;
        k++;
        continue;
      }
      if (f) {
        fence = f[1];
        body.push(line);
        k++;
        continue;
      }
      if (DETAILS_OPEN.test(line)) {
        const [inner, next] = block(k);
        body.push(...inner);
        k = next;
        continue;
      }
      const close = /^(.*?)<\/details>\s*(.*)$/i.exec(line);
      if (close) {
        if (close[1].trim()) body.push(close[1]);
        return [render(open, title, body), k + 1, close[2]];
      }
      body.push(line);
      k++;
    }
    return null; // 閉じていない：変えない
  }

  function render(open, title, body) {
    count++;
    while (body.length && !body[0].trim()) body.shift();
    while (body.length && !body[body.length - 1].trim()) body.pop();
    const out = [`> [!note]${open ? '+' : '-'} ${title || '詳細'}`];
    for (const l of body) out.push(l.trim() ? '> ' + l : '>');
    return out;
  }

  const out = [];
  let fence = null;
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      out.push(line);
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      i++;
      continue;
    }
    if (f) {
      fence = f[1];
      out.push(line);
      i++;
      continue;
    }
    if (DETAILS_OPEN.test(line)) {
      const r = block(i);
      if (r) {
        if (out.length && out[out.length - 1].trim()) out.push('');
        out.push(...r[0]);
        out.push('');
        if (r[2] && r[2].trim()) out.push(r[2]);
        i = r[1];
        while (i < lines.length && !lines[i].trim()) i++;
        continue;
      }
    }
    out.push(line);
    i++;
  }
  return { text: count ? out.join('\n').replace(/\n+$/, String(text).endsWith('\n') ? '\n' : '') : String(text), count };
}

// ------------------------------------------------------------
// Notion から取り込んだページを整える
//   ・段組み（<!-- Column 1 --> …）→ 横に並ぶ列（> [!columns] / > > [!col]）
//   ・`**合計**` → **`合計`**、「**C A T E G O R Y **」→「**C A T E G O R Y**」など、太字・取り消し線の崩れ
//   ・[[NOTION_PAGE:…]] → 取り込んだノートへのリンク（notion-id で探す）
//   ・<!-- Linked database … --> → 同じフォルダのデータベース（.base）へのリンク
//   ・続けて並んだ区切り線（---）を 1 本に
// ------------------------------------------------------------
const COLUMN_MARK = /^<!-- Column (\d+) -->\s*$/;
const LINKED_DB = /^\s*(?:>\s?)*\s*(?:<!-- Linked database[^>]*-->|\*（Notion のリンクドデータベースがありました。[^*]*）\*)\s*$/;
const baseLabel = (p) => p.split('/').pop().replace(/\.base$/, '').replace(/\s*(?:DB\s*)?テンプレ(?:ート)?$/i, '').trim() || p.split('/').pop().replace(/\.base$/, '');
const HR_LINE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const HEADING = /^(#{1,6})\s+\S/;

function fixInlineMarks(line) {
  return line
    .split(/(`[^`]*`)/)
    .map((seg, i, arr) => {
      if (seg.startsWith('`') && seg.endsWith('`') && seg.length > 1) {
        // `**合計**` → **`合計`**（コードの中に入ってしまった書式を外に出す）
        let inner = seg.slice(1, -1);
        let wrap = '';
        for (const m of ['**', '~~', '==', '*']) {
          if (inner.length > m.length * 2 && inner.startsWith(m) && inner.endsWith(m)) {
            inner = inner.slice(m.length, -m.length);
            wrap = m + wrap;
          }
        }
        if (inner.startsWith('<u>') && inner.endsWith('</u>')) return '<u>`' + inner.slice(3, -4) + '`</u>';
        return wrap ? wrap + '`' + inner + '`' + [...wrap.match(/\*\*|~~|==|\*/g)].reverse().join('') : seg;
      }
      let s = seg;
      // **A****B** → **AB**（同じ書式が続いて分かれているもの）
      for (const m of ['**', '~~', '==']) {
        const e = m.replace(/[*=~]/g, '\\$&');
        s = s.replace(new RegExp(e + e, 'g'), '');
      }
      // 「** 文字 **」のように内側に空白があると太字にならない → 空白を外へ
      for (const m of ['**', '~~', '==']) {
        const e = m.replace(/[*=~]/g, '\\$&');
        s = s.replace(new RegExp(e + '([^\\n]*?)' + e, 'g'), (all, inner) => {
          if (!inner.trim()) return all;
          const lead = /^[\s　]*/.exec(inner)[0];
          const trail = /[\s　]*$/.exec(inner)[0];
          if (!lead && !trail) return all;
          return lead + m + inner.trim() + m + trail;
        });
      }
      return s;
    })
    .join('');
}

// lines[start] が <!-- Column 1 --> の行。列の組を読み、[列ごとの行の配列, 次の位置] を返す
function readColumns(lines, start) {
  const cols = [];
  let cur = null;
  let fence = null;
  let i = start;
  let expected = 1;
  // 1) 次の番号の印がある所までは、印で区切る
  for (; i < lines.length; i++) {
    const line = lines[i];
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      cur.push(line);
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    const m = COLUMN_MARK.exec(line);
    if (m && Number(m[1]) === expected) {
      cur = [];
      cols.push(cur);
      expected++;
      continue;
    }
    if (m && Number(m[1]) === 1 && cols.length) break; // 次の段組み
    if (f) fence = f[1];
    cur.push(line);
  }
  // 2) 最後の列の終わりは書かれていないので推定する：
  //    列の見出しと同じか上の階層の見出し・次の段組みの印・ファイルの終わり
  const last = cols[cols.length - 1];
  const levels = cols
    .slice(0, -1)
    .map((c) => {
      const h = c.find((l) => HEADING.test(l));
      return h ? HEADING.exec(h)[1].length : null;
    })
    .filter((x) => x);
  let limit = levels.length ? Math.min(...levels) : null;
  let cut = last.length;
  let seenHeading = false;
  let inFence = null;
  for (let k = 0; k < last.length; k++) {
    const line = last[k];
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (inFence) {
      if (f && f[1][0] === inFence[0]) inFence = null;
      continue;
    }
    if (f) {
      inFence = f[1];
      continue;
    }
    const h = HEADING.exec(line);
    if (!h) continue;
    const lv = h[1].length;
    if (!seenHeading && !last.slice(0, k).some((l) => l.trim())) {
      seenHeading = true; // この列の最初の見出し
      if (limit === null) limit = lv;
      continue;
    }
    seenHeading = true;
    if (limit === null || lv <= limit) {
      cut = k;
      break;
    }
  }
  const rest = last.splice(cut);
  // 列の後ろの空行は外に出す
  while (last.length && !last[last.length - 1].trim()) rest.unshift(last.pop());
  return { cols, next: i, rest };
}

function renderColumns(cols) {
  const out = ['> [!columns]'];
  cols.forEach((c, n) => {
    while (c.length && !c[0].trim()) c.shift();
    while (c.length && !c[c.length - 1].trim()) c.pop();
    if (n > 0) out.push('>');
    out.push('> > [!col]');
    for (const l of c) out.push(l.trim() ? '> > ' + l : '> >');
  });
  return out;
}

function convertColumns(lines) {
  const out = [];
  let count = 0;
  let fence = null;
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      out.push(line);
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      i++;
      continue;
    }
    if (f) fence = f[1];
    const m = COLUMN_MARK.exec(line);
    if (m && m[1] === '1') {
      const { cols, next, rest } = readColumns(lines, i);
      if (cols.length >= 2) {
        if (out.length && out[out.length - 1].trim()) out.push('');
        out.push(...renderColumns(cols), '');
        count++;
        const tail = [...rest];
        while (tail.length && !tail[0].trim()) tail.shift();
        out.push(...tail);
        i = next;
        continue;
      }
    }
    if (m) {
      i++; // 組にならない列の印は消す
      continue;
    }
    out.push(line);
    i++;
  }
  return { lines: out, count };
}

// ctx: { pageLink(id) → "[[…]]" | null, bases: ["path/x.base", …] }
function notionCleanup(text, ctx = {}) {
  const stats = { columns: 0, links: 0, linked: 0, marks: 0, hr: 0, pages: 0 };
  let lines = String(text).split('\n');
  // frontmatter はそのまま
  let head = [];
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) {
      head = lines.slice(0, end + 1);
      lines = lines.slice(end + 1);
    }
  }
  // 1) 行の中の書式・リンク（コードブロックの外だけ）
  let fence = null;
  lines = lines.map((line) => {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      return line;
    }
    if (f) {
      fence = f[1];
      return line;
    }
    let s = fixInlineMarks(line);
    if (s !== line) stats.marks++;
    s = s.replace(/\[\[NOTION_(PAGE|DB):([0-9a-f-]+)(?:\|([^\]]*))?\]\]/gi, (all, kind, id, alias) => {
      stats.links++;
      const link = ctx.pageLink ? ctx.pageLink(id, alias) : null;
      return link || `（Notion の${kind.toUpperCase() === 'DB' ? 'データベース' : 'ページ'}：取り込まれていません）`;
    });
    return s;
  });
  // 2) リンクドデータベース → 同じフォルダのデータベースへのリンク（最初の 1 か所に一覧、残りは消す）
  const out = [];
  let listed = false;
  for (let i = 0; i < lines.length; i++) {
    if (!LINKED_DB.test(lines[i])) {
      out.push(lines[i]);
      continue;
    }
    stats.linked++;
    if (listed) continue;
    listed = true;
    const prefix = /^(\s*(?:>\s?)*)/.exec(lines[i])[1];
    const bases = ctx.bases || [];
    if (bases.length) {
      for (const b of bases) out.push(`${prefix}- [[${b}|${baseLabel(b)}]]`);
    } else {
      out.push(`${prefix}*（Notion のリンクドデータベースがありました。Obsidian には取り込めないため、元のデータベースのノートから開いてください）*`);
    }
  }
  lines = out;
  // 3) 段組み
  const c = convertColumns(lines);
  lines = c.lines;
  stats.columns = c.count;
  // 4) 続けて並んだ区切り線を 1 本に（間の空行も詰める。段組みの中の「> > ---」も）
  const splitQ = (l) => {
    const m = /^((?:>\s?)*)(.*)$/.exec(l);
    return [m[1].replace(/\s+/g, ''), m[2]];
  };
  const out2 = [];
  for (const line of lines) {
    const [pre, rest] = splitQ(line);
    if (HR_LINE.test(rest)) {
      let k = out2.length - 1;
      while (k >= 0) {
        const [p2, r2] = splitQ(out2[k]);
        if (!r2.trim() && (p2 === pre || !p2)) k--;
        else break;
      }
      if (k >= 0) {
        const [p2, r2] = splitQ(out2[k]);
        if (p2 === pre && HR_LINE.test(r2)) {
          out2.length = k + 1;
          stats.hr++;
          continue;
        }
      }
    }
    // 同じ深さの空行が続くのは 1 つに
    if (!rest.trim() && pre && out2.length) {
      const [p2, r2] = splitQ(out2[out2.length - 1]);
      if (p2 === pre && !r2.trim()) continue;
    }
    out2.push(line);
  }
  // 5) 子ページへのリンクだけの行が空行をはさんで続くところ → 空行を詰めて一覧に（Notion の子ページの並び）
  const LINK_ONLY = /^\s*(?:\[\[[^\]]+\]\]|\[[^\]]+\]\([^)]+\))\s*$/;
  const split = (l) => {
    const m = /^((?:>\s?)*)(.*)$/.exec(l);
    return [m[1].replace(/\s+$/, ''), m[2]];
  };
  const out3 = [];
  for (let k = 0; k < out2.length; k++) {
    const [pre, rest] = split(out2[k]);
    if (!rest.trim() && out3.length && k + 1 < out2.length) {
      const [ppre, prest] = split(out3[out3.length - 1]);
      const [npre, nrest] = split(out2[k + 1]);
      if (ppre === pre && npre === pre && LINK_ONLY.test(prest) && LINK_ONLY.test(nrest)) {
        stats.pages++;
        continue;
      }
    }
    out3.push(out2[k]);
  }
  // 空行が 3 つ以上続くところは 1 つに
  let body = out3.join('\n').replace(/\n{3,}/g, '\n\n');
  // 6) <details> → 折りたたみ（中のコードブロックも表示される）
  const dt = convertDetails(body);
  if (dt.count) {
    body = dt.text;
    stats.details = dt.count;
  }
  // 7) 段組みのあるページは横幅いっぱいに、曜日の段組みは Notion の予定表の色に（cssclasses）
  const classes = [];
  if (/^> \[!columns\]/m.test(body)) classes.push('rvt-wide');
  const days = (body.match(/^> > #{1,6}\s*[^\n]*?[月火水木金土日]曜日/gm) || []).length;
  if (days >= 3) classes.push('rvt-planner');
  if (classes.length) {
    if (!head.length) head = ['---', '---'];
    const ci = head.findIndex((l) => /^cssclasses:/.test(l));
    let cur = [];
    if (ci >= 0) {
      const inline = /^cssclasses:\s*\[(.*)\]\s*$/.exec(head[ci]);
      if (inline) cur = inline[1].split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
      else if (/^cssclasses:\s*\S/.test(head[ci])) cur = [head[ci].replace(/^cssclasses:\s*/, '').trim()];
      else for (let k = ci + 1; k < head.length - 1 && /^\s+-\s*/.test(head[k]); k++) cur.push(head[k].replace(/^\s+-\s*/, '').trim());
    }
    const merged = [...new Set([...cur, ...classes])];
    if (merged.length !== cur.length) {
      const line = `cssclasses: [${merged.join(', ')}]`;
      if (ci >= 0) {
        let e = ci + 1;
        while (e < head.length - 1 && /^\s+-\s*/.test(head[e])) e++;
        head.splice(ci, e - ci, line);
      } else head.splice(head.length - 1, 0, line);
      stats.layout = 1;
    }
  }
  const result = (head.length ? head.join('\n') + '\n' : '') + body;
  const changed = result !== text;
  return { text: result, changed, stats };
}

// ------------------------------------------------------------
// フォルダのページ（Notion のように、フォルダ名をクリックするとそのページが開く）
//   「月・週間予定/月・週間予定.md」のように、フォルダの中にある同じ名前のノートをフォルダのページとする
//   ・ファイル一覧では、そのノートを隠し、フォルダ名に印を付ける
//   ・▸ をクリックすると、これまでどおり開閉
//   ・右クリック：「フォルダのページを作る」「この下にページを追加」
// ------------------------------------------------------------
function folderNotePath(folderPath) {
  const name = folderPath.split('/').pop();
  return `${folderPath}/${name}.md`;
}

function isFolderNote(filePath) {
  const parts = filePath.split('/');
  if (parts.length < 2) return false;
  return parts[parts.length - 1] === parts[parts.length - 2] + '.md';
}

function cssString(s) {
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ') + '"';
}

// フォルダのページを持つフォルダの一覧から、ファイル一覧用の CSS を作る
function folderNoteCss(folders) {
  if (!folders.length) return '';
  const hide = folders.map((f) => `.nav-file:has(> .nav-file-title[data-path=${cssString(folderNotePath(f))}])`).join(',\n');
  const mark = folders.map((f) => `.nav-folder-title[data-path=${cssString(f)}] .nav-folder-title-content`).join(',\n');
  return `${hide} { display: none; }\n${mark} { cursor: pointer; text-decoration: underline; text-decoration-color: var(--background-modifier-border-hover); text-underline-offset: 3px; }\n`;
}

const FolderNoteMixin = {
  folderNoteFolders() {
    const out = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (isFolderNote(f.path)) out.push(f.path.split('/').slice(0, -1).join('/'));
    }
    return out.sort();
  },

  refreshFolderNoteCss() {
    if (!this._fnStyle) {
      this._fnStyle = document.head.createEl('style', { attr: { id: 'rvt-folder-notes' } });
    }
    this._fnStyle.textContent = this.settings.folderNotes ? folderNoteCss(this.folderNoteFolders()) : '';
    this.markActiveFolderNote();
  },

  scheduleFolderNoteCss() {
    clearTimeout(this._fnTimer);
    this._fnTimer = setTimeout(() => this.refreshFolderNoteCss(), 300);
  },

  // 開いているのがフォルダのページなら、そのフォルダ名を選択中の色にする
  markActiveFolderNote() {
    for (const el of document.querySelectorAll('.nav-folder-title.rvt-fn-active')) el.removeClass('rvt-fn-active');
    const f = this.app.workspace.getActiveFile && this.app.workspace.getActiveFile();
    if (!this.settings.folderNotes || !f || !isFolderNote(f.path)) return;
    const folder = f.path.split('/').slice(0, -1).join('/');
    for (const el of document.querySelectorAll(`.nav-folder-title[data-path=${cssString(folder)}]`)) el.addClass('rvt-fn-active');
  },

  onExplorerClick(evt) {
    if (!this.settings.folderNotes) return;
    const title = evt.target && evt.target.closest ? evt.target.closest('.nav-folder-title') : null;
    if (!title || evt.target.closest('.nav-folder-collapse-indicator, .collapse-icon')) return; // ▸ はふつうに開閉
    if (evt.shiftKey || evt.altKey) return; // 複数選択などは Obsidian に任せる
    const folder = title.getAttribute('data-path');
    const file = folder && this.app.vault.getAbstractFileByPath(folderNotePath(folder));
    if (!file) return;
    evt.preventDefault();
    evt.stopPropagation();
    const newTab = evt.metaKey || evt.ctrlKey || evt.button === 1;
    this.app.workspace.getLeaf(newTab ? 'tab' : false).openFile(file);
  },

  async createFolderNote(folder) {
    const path = folderNotePath(folder.path);
    let file = this.app.vault.getAbstractFileByPath(path);
    if (!file) file = await this.app.vault.create(path, `# ${folder.name}\n\n`);
    await this.app.workspace.getLeaf(false).openFile(file);
  },

  // Notion の「この下にページを追加」：ノートをフォルダのページにして、その中に新しいページを作る
  async addSubpage(file) {
    let folderPath;
    if (isFolderNote(file.path)) {
      folderPath = file.path.split('/').slice(0, -1).join('/');
    } else {
      const parent = file.parent && file.parent.path !== '/' ? file.parent.path + '/' : '';
      folderPath = parent + file.basename;
      if (this.app.vault.getAbstractFileByPath(folderPath) && this.app.vault.getAbstractFileByPath(folderNotePath(folderPath))) {
        return new Notice(`「${folderPath}」にはもう別のフォルダのページがあります`);
      }
      if (!this.app.vault.getAbstractFileByPath(folderPath)) await this.app.vault.createFolder(folderPath);
      // リンクは Obsidian が自動で付け替える
      await this.app.fileManager.renameFile(file, folderNotePath(folderPath));
    }
    new TextPrompt(this.app, '新しいページの名前', '例: 2026年12月', async (name) => {
      const clean = cleanName(name);
      if (!clean) return;
      let path = normalizePath(`${folderPath}/${clean}.md`);
      for (let n = 1; this.app.vault.getAbstractFileByPath(path); n++) path = normalizePath(`${folderPath}/${clean} ${n}.md`);
      const created = await this.app.vault.create(path, `# ${clean}\n\n`);
      await this.app.workspace.getLeaf(false).openFile(created);
      this.scheduleFolderNoteCss();
    }).open();
  },

  setupFolderNotes() {
    this.registerDomEvent(document, 'click', (e) => this.onExplorerClick(e), { capture: true });
    if (this.app.vault.on) for (const ev of ['create', 'delete', 'rename']) this.registerEvent(this.app.vault.on(ev, () => this.scheduleFolderNoteCss()));
    this.registerEvent(this.app.workspace.on('file-open', () => this.markActiveFolderNote()));
    this.registerEvent(this.app.workspace.on('layout-change', () => this.markActiveFolderNote()));
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file) => {
        if (!this.settings.folderNotes || !file) return;
        if (file.children) {
          if (!this.app.vault.getAbstractFileByPath(folderNotePath(file.path))) {
            menu.addItem((i) => i.setTitle('フォルダのページを作る').setIcon('file-plus').onClick(() => this.createFolderNote(file)));
          }
          const fn = this.app.vault.getAbstractFileByPath(folderNotePath(file.path));
          if (fn) menu.addItem((i) => i.setTitle('この下にページを追加').setIcon('file-plus-2').onClick(() => this.addSubpage(fn)));
        } else if (file.extension === 'md') {
          menu.addItem((i) => i.setTitle('この下にページを追加').setIcon('file-plus-2').onClick(() => this.addSubpage(file)));
        }
      })
    );
    this.app.workspace.onLayoutReady(() => this.refreshFolderNoteCss());
  },
};

// 埋め込んだデータベースに「最近」（日付の新しい順に 10 件）のビューを足す。足せないときは null
const DATE_KEY = /日付|日時|作成日|開始|期限|date|created/i;
function addRecentView(baseText, limit = 10) {
  const text = String(baseText);
  if (/^\s{2}- type: \w+\n\s{4}name: 最近\s*$/m.test(text) || /name: 最近\s*$/m.test(text)) return { text, added: false, ok: true };
  const pm = /^properties:\n((?: {2}.*\n?)+)/m.exec(text);
  if (!pm) return null;
  const keys = [...pm[1].matchAll(/^ {2}([^\s][^:\n]*):\s*$/gm)].map((m) => m[1].trim());
  const dateKey = keys.find((k) => DATE_KEY.test(k) && !/^file\./.test(k));
  if (!dateKey) return null;
  const vm = /^views:\n/m.exec(text);
  if (!vm) return null;
  const om = /^ {4}order:\n((?: {6}- .*\n?)+)/m.exec(text.slice(vm.index));
  const order = om ? om[1].replace(/\n?$/, '\n') : `      - file.name\n      - ${dateKey}\n`;
  const view = `  - type: table\n    name: 最近\n    order:\n${order}    sort:\n      - property: ${dateKey}\n        direction: DESC\n    limit: ${limit}\n`;
  return { text: text.replace(/\n*$/, '\n') + view, added: true, ok: true };
}

// ------------------------------------------------------------
// カレンダー表示と「新規」ボタン（Notion の Calendar ビューと New ○○ ボタン）
//   ```rvt-calendar          ```rvt-button
//   base: Diary.base         label: 📝 New Diary
//   date: 日付（省略可）      base: Diary.base
//   ```                      name: {{date}}（省略可）
//                            ```
// ------------------------------------------------------------
function parseBlockArgs(src) {
  const out = {};
  for (const line of String(src || '').split('\n')) {
    const m = /^\s*([A-Za-z_]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1].toLowerCase()] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function ymd(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// プロパティの値（"2024-10-28"・"2024/10/28 9:00"・Date など）→ "YYYY-MM-DD"
function dateKeyOf(v) {
  if (v == null || v === '') return null;
  if (Array.isArray(v)) v = v[0];
  if (v && typeof v === 'object' && v.start) v = v.start;
  const m = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(String(v));
  return m ? `${m[1]}-${pad2(+m[2])}-${pad2(+m[3])}` : null;
}

// その月のカレンダーの 6 週分（日曜はじまり）
function monthCells(year, month) {
  const first = new Date(year, month, 1);
  const start = new Date(year, month, 1 - first.getDay());
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    cells.push({ date: d, key: ymd(d), inMonth: d.getMonth() === month });
  }
  // 最後の週がまるごと翌月なら 5 週にする
  return cells.slice(35).every((c) => !c.inMonth) ? cells.slice(0, 35) : cells;
}

// ノートたちの中で、日付の値がいちばん多く入っているプロパティ
function detectDateProp(frontmatters) {
  const score = new Map();
  for (const fm of frontmatters) {
    for (const [k, v] of Object.entries(fm || {})) {
      if (['notion-id', 'created', 'updated', 'cover'].includes(k)) continue;
      if (dateKeyOf(v)) score.set(k, (score.get(k) || 0) + 1);
    }
  }
  const prefer = ['日付', '日にち', 'Date', 'date', '日時', '期限', 'due'];
  let best = null;
  for (const [k, n] of score) {
    const b = best ? score.get(best) : -1;
    if (n > b || (n === b && prefer.indexOf(k) >= 0 && (prefer.indexOf(best) < 0 || prefer.indexOf(k) < prefer.indexOf(best)))) best = k;
  }
  return best;
}

function baseLinkFilter(baseText) {
  const m = /note\[(["'])([^"']+)\1\]\s*==\s*link\((["'])([^"']+)\3\)/.exec(String(baseText || ''));
  return m ? { prop: m[2], target: m[4] } : null;
}

function fillName(tpl, vars) {
  return String(tpl || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (all, k) => (vars[k] != null ? vars[k] : all));
}

const CalendarMixin = {
  resolveBase(ref, sourcePath) {
    if (!ref) return null;
    const clean = ref.replace(/^\[\[|\]\]$/g, '').replace(/\|.*$/, '').trim();
    const v = this.app.vault;
    let f = v.getAbstractFileByPath(clean) || v.getAbstractFileByPath(clean + '.base');
    if (!f && this.app.metadataCache.getFirstLinkpathDest) f = this.app.metadataCache.getFirstLinkpathDest(clean.endsWith('.base') ? clean : clean + '.base', sourcePath || '');
    if (!f) {
      const name = clean.split('/').pop().replace(/\.base$/, '');
      f = (v.getFiles ? v.getFiles() : []).find((x) => x.extension === 'base' && x.basename === name) || null;
    }
    return f && f.extension === 'base' ? f : null;
  },

  // データベースの行 = .base と同じフォルダ（とその下）のノート。データベース自身のページは除く
  baseRows(base) {
    const folder = base.parent && base.parent.path && base.parent.path !== '/' ? base.parent.path : '';
    const self = folder ? `${folder}/${folder.split('/').pop()}.md` : '';
    return this.app.vault.getMarkdownFiles().filter((f) => (folder ? f.path.startsWith(folder + '/') : true) && f.path !== self && !f.path.startsWith('_templates/'));
  },

  async createInBase(base, opts = {}) {
    const text = String((await (this.app.vault.read ? this.app.vault.read(base) : this.app.vault.cachedRead(base))) || '');
    const link = baseLinkFilter(text);
    const rows = this.baseRows(base);
    const dateProp = opts.dateProp || detectDateProp(rows.map((f) => frontmatterOf(this.app, f)));
    const date = opts.date || ymd(new Date());
    const folder = base.parent && base.parent.path !== '/' ? base.parent.path : '';
    const name = cleanName(fillName(opts.name || (dateProp ? '{{date}}' : opts.label || '新しいページ'), { date, label: opts.label || '', base: base.basename })) || date;
    let path = normalizePath(`${folder ? folder + '/' : ''}${name}.md`);
    for (let n = 1; this.app.vault.getAbstractFileByPath(path); n++) path = normalizePath(`${folder ? folder + '/' : ''}${name} ${n}.md`);
    const fm = ['---'];
    if (link) fm.push(`${link.prop}: "[[${link.target}]]"`);
    if (dateProp) fm.push(`${/^[\p{L}\p{N}_-]+$/u.test(dateProp) ? dateProp : JSON.stringify(dateProp)}: ${date}`);
    fm.push('---', '');
    let body = '';
    if (opts.template) {
      const t = this.app.vault.getAbstractFileByPath(opts.template) || this.app.metadataCache.getFirstLinkpathDest(opts.template.replace(/\.md$/, ''), '');
      if (t) body = String(await this.app.vault.cachedRead(t)).replace(/^---\n[\s\S]*?\n---\n?/, '');
    }
    const file = await this.app.vault.create(path, (fm.length > 3 ? fm.join('\n') : '') + body);
    await this.app.workspace.getLeaf(opts.newTab ? 'tab' : false).openFile(file);
    return file;
  },

  renderButton(src, el, ctx) {
    const a = parseBlockArgs(src);
    el.empty ? el.empty() : (el.innerHTML = '');
    const btn = el.createEl('button', { cls: 'rvt-db-button', text: a.label || '＋ 新規' });
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      const base = this.resolveBase(a.base, ctx.sourcePath);
      if (!base) return new Notice(`データベース「${a.base || ''}」が見つかりません`);
      await this.createInBase(base, { name: a.name, label: (a.label || '').replace(/^[^\p{L}\p{N}]+/u, '').trim(), dateProp: a.date, template: a.template, newTab: e.metaKey || e.ctrlKey });
    });
  },

  renderCalendar(src, el, ctx) {
    const a = parseBlockArgs(src);
    const state = { y: null, m: null, showNoDate: false };
    const now = new Date();
    state.y = now.getFullYear();
    state.m = now.getMonth();
    const draw = () => {
      el.empty ? el.empty() : (el.innerHTML = '');
      const base = this.resolveBase(a.base, ctx.sourcePath);
      const root = el.createDiv({ cls: 'rvt-cal' });
      if (!base) {
        root.createDiv({ cls: 'rvt-cal-empty', text: `データベース「${a.base || '（base: が未指定）'}」が見つかりません` });
        return;
      }
      const rows = this.baseRows(base);
      const fms = rows.map((f) => frontmatterOf(this.app, f));
      const dateProp = a.date || detectDateProp(fms);
      const byDay = new Map();
      const noDate = [];
      rows.forEach((f, i) => {
        const k = dateProp ? dateKeyOf(fms[i][dateProp]) : null;
        if (!k) return noDate.push(f);
        if (!byDay.has(k)) byDay.set(k, []);
        byDay.get(k).push(f);
      });
      const head = root.createDiv({ cls: 'rvt-cal-head' });
      head.createSpan({ cls: 'rvt-cal-title', text: a.title || base.basename });
      head.createSpan({ cls: 'rvt-cal-month', text: `${state.y}年${state.m + 1}月` });
      head.createDiv({ cls: 'rvt-cal-spacer' });
      const nd = head.createEl('button', { cls: 'rvt-cal-btn', text: `日付なし (${noDate.length})` });
      nd.addEventListener('click', () => {
        state.showNoDate = !state.showNoDate;
        draw();
      });
      const nav = (label, dm) => {
        const b = head.createEl('button', { cls: 'rvt-cal-btn', text: label });
        b.addEventListener('click', () => {
          if (dm === 0) {
            state.y = now.getFullYear();
            state.m = now.getMonth();
          } else {
            const d = new Date(state.y, state.m + dm, 1);
            state.y = d.getFullYear();
            state.m = d.getMonth();
          }
          draw();
        });
      };
      nav('‹', -1);
      nav('今日', 0);
      nav('›', 1);
      const add = head.createEl('button', { cls: 'rvt-cal-btn mod-cta', text: '＋ 新規' });
      add.addEventListener('click', () => this.createInBase(base, { dateProp, label: a.title || base.basename, name: a.name }));
      if (!dateProp) root.createDiv({ cls: 'rvt-cal-empty', text: '日付のプロパティが見つかりません（```rvt-calendar の中に「date: プロパティ名」を書いてください）' });
      const dow = root.createDiv({ cls: 'rvt-cal-dow' });
      for (const d of ['日', '月', '火', '水', '木', '金', '土']) dow.createDiv({ text: d });
      const grid = root.createDiv({ cls: 'rvt-cal-grid' });
      const todayKey = ymd(now);
      for (const c of monthCells(state.y, state.m)) {
        const cell = grid.createDiv({ cls: 'rvt-cal-cell' + (c.inMonth ? '' : ' is-other') + (c.key === todayKey ? ' is-today' : '') });
        const top = cell.createDiv({ cls: 'rvt-cal-day' });
        const plus = top.createEl('button', { cls: 'rvt-cal-plus', text: '＋', attr: { title: `${c.key} のページを作る` } });
        plus.addEventListener('click', () => this.createInBase(base, { dateProp, date: c.key, name: a.name, label: a.title || base.basename }));
        top.createSpan({ cls: 'rvt-cal-num', text: c.date.getDate() === 1 ? `${c.date.getMonth() + 1}/1` : String(c.date.getDate()) });
        const items = byDay.get(c.key) || [];
        for (const f of items.slice(0, 4)) {
          const link = cell.createEl('a', { cls: 'rvt-cal-item internal-link', text: f.basename, attr: { 'data-href': f.path, href: f.path } });
          link.addEventListener('click', (e) => {
            e.preventDefault();
            this.app.workspace.openLinkText(f.path, ctx.sourcePath, e.metaKey || e.ctrlKey);
          });
        }
        if (items.length > 4) cell.createDiv({ cls: 'rvt-cal-more', text: `ほか ${items.length - 4} 件` });
      }
      if (state.showNoDate) {
        const list = root.createDiv({ cls: 'rvt-cal-nodate' });
        for (const f of noDate) {
          const link = list.createEl('a', { cls: 'internal-link', text: f.basename, attr: { 'data-href': f.path, href: f.path } });
          link.addEventListener('click', (e) => {
            e.preventDefault();
            this.app.workspace.openLinkText(f.path, ctx.sourcePath, e.metaKey || e.ctrlKey);
          });
        }
      }
    };
    draw();
    this._calendars = this._calendars || new Set();
    const entry = { el, draw };
    this._calendars.add(entry);
    if (ctx.addChild && obsidian.MarkdownRenderChild) {
      const child = new obsidian.MarkdownRenderChild(el);
      child.onunload = () => this._calendars.delete(entry);
      ctx.addChild(child);
    }
  },

  redrawCalendars() {
    clearTimeout(this._calTimer);
    this._calTimer = setTimeout(() => {
      for (const c of [...(this._calendars || [])]) {
        if (c.el.isConnected === false) this._calendars.delete(c);
        else c.draw();
      }
    }, 400);
  },

  setupCalendars() {
    if (this.registerMarkdownCodeBlockProcessor) {
      this.registerMarkdownCodeBlockProcessor('rvt-calendar', (src, el, ctx) => this.renderCalendar(src, el, ctx));
      this.registerMarkdownCodeBlockProcessor('rvt-button', (src, el, ctx) => this.renderButton(src, el, ctx));
    }
    if (this.app.metadataCache && this.app.metadataCache.on) this.registerEvent(this.app.metadataCache.on('changed', () => this.redrawCalendars()));
    if (this.app.vault.on) for (const ev of ['create', 'delete', 'rename']) this.registerEvent(this.app.vault.on(ev, () => this.redrawCalendars()));
  },

  // /カレンダー・/ボタン：データベースを選んで差し込む
  async pickBaseFor(c, kind) {
    c.editor.replaceRange('', c.start, c.end);
    const pos = { line: c.start.line, ch: c.start.ch };
    const list = (this.app.vault.getFiles ? this.app.vault.getFiles() : []).filter((x) => x.extension === 'base').map((f) => ({ base: f.basename, view: '', file: f }));
    if (!list.length) return new Notice('データベース（.base）がまだありません');
    new BaseViewPicker(this.app, list, (it) => {
      const label = it.base.replace(/\s*(DB\s*)?テンプレ$/, '');
      const block = kind === 'calendar' ? `\`\`\`rvt-calendar\nbase: ${it.file.path}\ntitle: ${label}\n\`\`\`\n` : `\`\`\`rvt-button\nlabel: ＋ New ${label}\nbase: ${it.file.path}\n\`\`\`\n`;
      const prefix = c.editor.getLine(pos.line).slice(0, pos.ch).trim() ? '\n' : '';
      c.editor.replaceRange(prefix + block, pos);
    }).open();
  },

  // Notion から取り込んだページ（日記など）に、カレンダーと新規ボタンを付ける
  async addCalendarsAndButtons() {
    const f = this.app.workspace.getActiveFile && this.app.workspace.getActiveFile();
    if (!f || f.extension !== 'md') return new Notice('ページを開いてから実行してください');
    await this.notionFixFile(f).catch(() => null); // 先に Notion のページを整える（リンクドデータベースの文など）
    let changed = { cal: 0, btn: 0 };
    const app = this.app;
    const plugin = this;
    await this.app.vault.process(f, (data) => {
      const r = addCalendarsAndButtonsText(data, (ref) => {
        const base = plugin.resolveBase(ref, f.path);
        if (!base) return null;
        const rows = plugin.baseRows(base);
        return { path: base.path, name: base.basename, hasDate: !!detectDateProp(rows.map((x) => frontmatterOf(app, x))) };
      });
      changed = r.stats;
      return r.text;
    });
    new Notice(changed.cal || changed.btn ? `カレンダー ${changed.cal} 個・新規ボタン ${changed.btn} 個を付けました` : '付けられるデータベースが見つかりませんでした（![[○○.base]] の埋め込みか、[[○○.base]] へのリンクがあるページで使えます）', 8000);
  },
};

// テキストだけで行う部分（テストしやすいように分けておく）
//   ・日付のあるデータベースの埋め込み ![[X.base]] → カレンダー（表は「表で見る」リンクとして残す）
//   ・「N E W」の見出しの下 → ページ内のデータベースそれぞれの新規ボタン
function addCalendarsAndButtonsText(text, info) {
  const stats = { cal: 0, btn: 0 };
  if (/```rvt-(calendar|button)/.test(text)) return { text, stats }; // 2 回目は何もしない
  const lines = String(text).split('\n');
  const bases = [];
  const seen = new Set();
  const note = (ref) => {
    const b = info(ref);
    if (b && !seen.has(b.path)) {
      seen.add(b.path);
      bases.push(b);
    }
    return b;
  };
  for (const l of lines) for (const m of l.matchAll(/!?\[\[([^\]|#]+\.base)(?:[#|][^\]]*)?\]\]/g)) note(m[1]);
  const out = [];
  for (const line of lines) {
    const em = /^((?:>\s?)*)\s*!\[\[([^\]|#]+\.base)(?:[#|][^\]]*)?\]\]\s*$/.exec(line);
    if (em) {
      const b = info(em[2]);
      if (b && b.hasDate) {
        const p = em[1].replace(/\s*$/, ' ');
        const pre = em[1] ? p : '';
        const label = b.name.replace(/\s*(DB\s*)?テンプレ$/, '');
        out.push(`${pre}\`\`\`rvt-calendar`, `${pre}base: ${b.path}`, `${pre}title: ${label}`, `${pre}\`\`\``, `${pre}[[${b.path}|${label} を表で見る]]`);
        stats.cal++;
        continue;
      }
    }
    out.push(line);
    const nm = /^((?:>\s?)*)\s*(?:>\s*)?\*\*\s*N\s*E\s*W\s*!?\s*\*\*\s*$/.exec(line);
    if (nm && bases.length) {
      const q = /^((?:>\s?)*)/.exec(line)[1];
      // 「> > > **N E W !**」なら、その外側（> >）に置く
      const outer = q.replace(/>\s?$/, '').replace(/\s*$/, ' ');
      const pre = q.trim() ? outer : '';
      for (const b of bases) {
        const label = b.name.replace(/\s*(DB\s*)?テンプレ$/, '');
        out.push(pre.trimEnd(), `${pre}\`\`\`rvt-button`, `${pre}label: ＋ New ${label}`, `${pre}base: ${b.path}`, `${pre}\`\`\``);
        stats.btn++;
      }
    }
  }
  return { text: out.join('\n'), stats };
}

// ------------------------------------------------------------
// Notion の HTML 書き出し（zip）から取り込む
//   ・Obsidian にまだないページを作る（データベースの行はそのデータベースのフォルダに）
//   ・プロパティ（ステータス・期限・プロジェクトなど）の足りないものを入れる
//   ・文字の色・背景色、段組みの列の色（予定表の色の帯）を戻す
// ------------------------------------------------------------
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|#39);/gi, (all, e) => {
    const k = e.toLowerCase();
    if (k === 'amp') return '&';
    if (k === 'lt') return '<';
    if (k === 'gt') return '>';
    if (k === 'quot') return '"';
    if (k === 'apos' || k === '#39') return "'";
    if (k === 'nbsp') return ' ';
    const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(n) ? String.fromCodePoint(n) : all;
  });
}

// 小さな HTML 読み取り（Notion の書き出しは整った HTML なので、これで足りる）
function parseHtml(src) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)|</g;
  let m;
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1];
    if (m[0].startsWith('<!--')) continue;
    if (m[2] === undefined) {
      top.children.push({ tag: '#text', text: decodeEntities(m[5] != null ? m[5] : '<') });
      continue;
    }
    const tag = m[2].toLowerCase();
    if (m[1]) {
      for (let i = stack.length - 1; i > 0; i--)
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      continue;
    }
    const attrs = {};
    const ar = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    let a;
    while ((a = ar.exec(m[3] || ''))) attrs[a[1].toLowerCase()] = decodeEntities(a[2] != null ? a[2] : a[3] != null ? a[3] : a[4] != null ? a[4] : '');
    const node = { tag, attrs, children: [] };
    top.children.push(node);
    if (tag === 'style' || tag === 'script') {
      const end = src.toLowerCase().indexOf(`</${tag}`, re.lastIndex);
      re.lastIndex = end < 0 ? src.length : end;
      continue;
    }
    if (!VOID_TAGS.has(tag) && !m[4]) stack.push(node);
  }
  return root;
}

const hcls = (n, c) => !!(n && n.attrs && (' ' + (n.attrs.class || '') + ' ').includes(' ' + c + ' '));
const elems = (n) => (n.children || []).filter((c) => c.tag !== '#text');
function hfind(n, pred) {
  if (!n || n.tag === '#text') return null;
  for (const c of n.children || []) {
    if (c.tag === '#text') continue;
    if (pred(c)) return c;
    const r = hfind(c, pred);
    if (r) return r;
  }
  return null;
}
function hfindAll(n, pred, out = []) {
  for (const c of n.children || []) {
    if (c.tag === '#text') continue;
    if (pred(c)) out.push(c);
    else hfindAll(c, pred, out);
  }
  return out;
}
function htext(n) {
  if (!n) return '';
  if (n.tag === '#text') return n.text;
  if (n.tag === 'br') return '\n';
  return (n.children || []).map(htext).join('');
}

// Notion の色名 → 書式バーと同じ書き方
const NOTION_COLOR = { gray: 'gray', brown: 'orange', orange: 'orange', yellow: 'yellow', teal: 'green', green: 'green', blue: 'blue', purple: 'purple', pink: 'pink', red: 'red' };
function notionColorOf(cls) {
  const m = /(?:^|\s)(?:highlight|block-color|select-value-color)-(\w+?)(_background)?(?:\s|$)/.exec(cls || '');
  if (!m || m[1] === 'default') return null;
  return { name: m[1], key: NOTION_COLOR[m[1]] || 'gray', bg: !!m[2] };
}
function colorWrap(text, c) {
  const col = COLORS.find((x) => x.key === c.key) || COLORS[0];
  return c.bg ? `<mark style="background: ${col.bg}">${text}</mark>` : `<span style="color: ${col.css}">${text}</span>`;
}

const BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'div', 'aside', 'blockquote', 'hr', 'pre', 'figure', 'table', 'details', 'header', 'article', 'section', 'nav']);

class NotionHtmlConverter {
  constructor(ctx = {}) {
    this.ctx = ctx;
    this.colors = []; // 色の付いたところ（既にあるノートに色を戻すとき用）
    this.colBg = []; // 段組みごとの、列の背景色
    this.col = null;
  }

  link(a, label) {
    const href = a.attrs.href || '';
    const id = a.attrs['data-notion-page-id'] || (/([0-9a-f]{32})\.(?:html|csv)$/i.exec(decodeURIComponentSafe(href)) || [])[1] || '';
    if (/^(https?:|mailto:)/i.test(href) && !a.attrs['data-notion-page-id']) return !label || label === href ? href : `[${label}](${href})`;
    const name = this.ctx.link ? this.ctx.link(id, label, href) : null;
    const t = name || cleanName(label) || label;
    return t === label ? `[[${t}]]` : `[[${t}|${label}]]`;
  }

  inline(nodes) {
    let out = '';
    for (const n of nodes || []) out += this.inlineOne(n);
    return out;
  }

  inlineOne(n) {
    if (n.tag === '#text') return n.text;
    const kids = () => this.inline(n.children);
    const wrap = (mk) => {
      const s = kids();
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
      return m[2] ? `${m[1]}${mk}${m[2]}${mk}${m[3]}` : s;
    };
    switch (n.tag) {
      case 'br':
        return '\n';
      case 'strong':
      case 'b':
        return wrap('**');
      case 'em':
      case 'i':
        return wrap('*');
      case 'del':
      case 's':
        return wrap('~~');
      case 'code':
        return '`' + htext(n) + '`';
      case 'u':
        return `<u>${kids()}</u>`;
      case 'img':
        return '';
      case 'input':
        return '';
      case 'time':
        return htext(n).replace(/^@/, '');
      case 'a':
        return this.link(n, this.inline(n.children.filter((c) => !hcls(c, 'icon'))).trim());
      case 'style':
      case 'script':
        return '';
      default:
        break;
    }
    if (hcls(n, 'icon')) return '';
    if (hcls(n, 'notion-text-equation-token')) {
      const ann = hfind(n, (x) => x.tag === 'annotation');
      return ann ? `$${htext(ann).trim()}$` : '';
    }
    const c = n.tag === 'mark' || n.tag === 'span' ? notionColorOf(n.attrs.class) : null;
    if (c) {
      const s = kids();
      if (!s.trim()) return s;
      this.colors.push({ md: s, plain: plainOf(s), color: c });
      return colorWrap(s, c);
    }
    return kids();
  }

  // ブロックの並び → 行の配列
  blocks(nodes) {
    const out = [];
    let inl = [];
    let prevList = false;
    const flush = () => {
      const s = this.inline(inl);
      inl = [];
      if (s.trim()) prevList = false;
      if (s.trim()) out.push(...s.trim().split('\n'), '');
    };
    for (const n of nodes || []) {
      if (n.tag === '#text' || !BLOCK_TAGS.has(n.tag)) {
        inl.push(n);
        continue;
      }
      flush();
      const isList = n.tag === 'ul' || n.tag === 'ol';
      // Notion は箇条書き 1 つごとに別のリストなので、続くリストは 1 つにまとめる（間に空行を入れない）
      if (isList && prevList && out.length && out[out.length - 1] === '') out.pop();
      out.push(...this.block(n));
      prevList = isList;
    }
    flush();
    return out;
  }

  block(n) {
    const tag = n.tag;
    const c = notionColorOf(n.attrs.class);
    const colored = (s) => {
      if (!c || !s.trim()) return s;
      if (c.bg && this.col && this.col.has(n)) return s; // 列のすぐ下の文の背景色は、列の色（[!col|色]）にする
      this.colors.push({ md: s, plain: plainOf(s), color: c, block: true });
      return colorWrap(s, c);
    };
    if (tag === 'p') {
      const s = this.inline(n.children).replace(/^\n+|\n+$/g, '');
      return s.trim() ? [...colored(s).split('\n'), ''] : [''];
    }
    if (/^h[1-6]$/.test(tag)) {
      if (hcls(n, 'page-title') || hcls(n, 'collection-title')) return [];
      const lvl = Math.min(+tag[1], 6);
      const s = this.inline(n.children).replace(/\s*\n\s*/g, ' ').trim();
      return s ? ['#'.repeat(lvl) + ' ' + colored(s), ''] : [];
    }
    if (tag === 'hr') return ['---', ''];
    if (tag === 'pre') {
      const code = hfind(n, (x) => x.tag === 'code') || n;
      const lang = (/language-([\w+#-]+)/.exec((code.attrs && code.attrs.class) || '') || [])[1] || '';
      const body = htext(code).replace(/\n$/, '');
      return ['```' + (lang && lang !== 'Plain' ? lang.toLowerCase().replace(/\s+/g, '') : ''), ...body.split('\n'), '```', ''];
    }
    if (tag === 'ul' || tag === 'ol') return [...this.list(n), ''];
    if (tag === 'details') return [...this.toggle(n), ''];
    if (tag === 'blockquote') return [...quote(this.blocks(n.children)), ''];
    if (tag === 'aside' || hcls(n, 'callout')) {
      const icon = n.attrs['data-notion-callout-icon'] || '';
      const divs = elems(n);
      const content = divs.length > 1 ? divs[divs.length - 1] : n;
      const lines = trimBlank(this.blocks(content.children));
      const first = lines.length && lines[0].trim() && !/^(#|[-*+] |\d+\. |>|```|\|)/.test(lines[0]) ? lines.shift() : '';
      return [`> [!note] ${[icon, first].filter(Boolean).join(' ')}`.trimEnd(), ...quote(trimBlank(lines)), ''];
    }
    if (tag === 'figure') {
      const ann = hfind(n, (x) => x.tag === 'annotation');
      if (hcls(n, 'equation') && ann) return ['$$', htext(ann).trim(), '$$', ''];
      const img = hfind(n, (x) => x.tag === 'img' && !hcls(x, 'icon'));
      const cap = hfind(n, (x) => x.tag === 'figcaption');
      if (img) {
        const a = hfind(n, (x) => x.tag === 'a');
        const src = (a && a.attrs.href) || img.attrs.src || '';
        const emb = this.ctx.image ? this.ctx.image(src) : null;
        const lines = [emb || (/^https?:/.test(src) ? `![](${src})` : '')];
        if (cap && htext(cap).trim()) lines.push(this.inline(cap.children).trim());
        return [...lines.filter(Boolean), ''];
      }
      const a = hfind(n, (x) => x.tag === 'a');
      if (a) {
        const title = hfind(a, (x) => hcls(x, 'bookmark-title'));
        const label = (title ? htext(title) : this.inline(a.children.filter((x) => !hcls(x, 'icon')))).trim() || a.attrs.href;
        return [this.link(a, label), ''];
      }
      return this.blocks(n.children);
    }
    if (tag === 'table') {
      if (hcls(n, 'properties')) return [];
      if (hcls(n, 'collection-content')) return [];
      const rows = hfindAll(n, (x) => x.tag === 'tr').map((tr) => elems(tr).filter((x) => x.tag === 'td' || x.tag === 'th').map((td) => this.inline(td.children).replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim()));
      if (!rows.length) return [];
      const w = Math.max(...rows.map((r) => r.length));
      const line = (r) => '| ' + Array.from({ length: w }, (_, i) => r[i] || '').join(' | ') + ' |';
      return [line(rows[0]), '|' + ' --- |'.repeat(w), ...rows.slice(1).map(line), ''];
    }
    if (tag === 'div' && hcls(n, 'column-list')) return [...this.columns(n), ''];
    if (tag === 'div' && hcls(n, 'collection-content')) {
      const title = htext(hfind(n, (x) => hcls(x, 'collection-title')) || { tag: '#text', text: '' }).trim();
      const emb = this.ctx.database ? this.ctx.database(title, n.attrs.id || '') : null;
      if (emb) return [emb, ''];
      const links = hfindAll(n, (x) => x.tag === 'td' && hcls(x, 'cell-title')).map((td) => hfind(td, (x) => x.tag === 'a')).filter(Boolean);
      return [...(title ? [`**${title}**`, ''] : []), ...links.map((a) => '- ' + this.link(a, htext(a).trim())), ''];
    }
    return this.blocks(n.children);
  }

  list(n) {
    const out = [];
    let num = parseInt(n.attrs.start || '1', 10) || 1;
    const todo = hcls(n, 'to-do-list');
    const toggle = hcls(n, 'toggle');
    for (const li of elems(n).filter((x) => x.tag === 'li')) {
      if (toggle) {
        const d = hfind(li, (x) => x.tag === 'details');
        if (d) {
          out.push(...this.toggle(d));
          continue;
        }
      }
      const inl = [];
      const blk = [];
      let checked = false;
      for (const c of li.children) {
        if (c.tag === 'input') checked = hcls(c, 'checkbox-on') || 'checked' in c.attrs;
        else if (c.tag !== '#text' && BLOCK_TAGS.has(c.tag)) blk.push(c);
        else inl.push(c);
      }
      const head = this.inline(inl).trim().split('\n');
      const marker = todo ? `- [${checked ? 'x' : ' '}] ` : n.tag === 'ol' ? `${num++}. ` : '- ';
      out.push(marker + head[0], ...head.slice(1).map((l) => '  ' + l));
      const sub = trimBlank(this.blocks(blk)).filter((l, i, a) => l.trim() || (a[i + 1] && !/^\s*([-*+]|\d+\.)\s/.test(a[i + 1])));
      out.push(...sub.map((l) => (l.trim() ? '\t' + l : l)));
    }
    return out;
  }

  toggle(d) {
    const sum = elems(d).find((x) => x.tag === 'summary');
    const title = sum ? this.inline(sum.children).replace(/\s*\n\s*/g, ' ').trim() : '';
    const body = trimBlank(this.blocks(d.children.filter((x) => x !== sum)));
    return [`> [!note]${'open' in d.attrs ? '+' : '-'} ${title}`.trimEnd(), ...quote(body)];
  }

  columns(n) {
    const cols = elems(n).filter((x) => hcls(x, 'column'));
    const saved = this.col;
    const res = [];
    for (const c of cols) {
      // 列の色は、列のすぐ下の文（予定表の場所の帯など）の背景色だけで決める（引用の中の色などは数えない）
      const direct = elems(c).filter((x) => x.tag === 'p');
      this.col = new Set(direct.filter((x) => (notionColorOf(x.attrs.class) || {}).bg));
      const counts = {};
      for (const x of this.col) {
        const nm = notionColorOf(x.attrs.class).name;
        counts[nm] = (counts[nm] || 0) + 1;
      }
      const lines = trimBlank(this.blocks(c.children));
      const best = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || null;
      res.push({ lines, color: best });
    }
    this.col = saved;
    this.colBg.push(res.map((r) => r.color));
    const out = ['> [!columns]'];
    res.forEach((r, i) => {
      if (i) out.push('>');
      out.push(`> > [!col${r.color ? '|' + r.color : ''}]`);
      for (const l of r.lines) out.push(l.trim() ? '> > ' + l : '> >');
    });
    return out;
  }
}

function decodeURIComponentSafe(s) {
  try {
    return decodeURIComponent(s);
  } catch (e) {
    return s;
  }
}
function trimBlank(lines) {
  const a = [...lines];
  while (a.length && !a[0].trim()) a.shift();
  while (a.length && !a[a.length - 1].trim()) a.pop();
  // 空行の連続は 1 つに
  return a.filter((l, i) => l.trim() || (a[i - 1] && a[i - 1].trim()));
}
function quote(lines) {
  return lines.map((l) => (l.trim() ? '> ' + l : '>'));
}
function plainOf(md) {
  return String(md)
    .replace(/<[^>]+>/g, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/(\*\*|~~|\*|`)/g, '')
    .trim();
}

// プロパティの表（ページの頭）→ { 名前: 値 }
function notionProps(table, conv) {
  const props = {};
  if (!table) return props;
  for (const tr of hfindAll(table, (x) => x.tag === 'tr')) {
    const th = elems(tr).find((x) => x.tag === 'th');
    const td = elems(tr).find((x) => x.tag === 'td');
    if (!th || !td) continue;
    const name = htext(th).trim();
    const type = (/property-row-(\S+)/.exec(tr.attrs.class || '') || [])[1] || 'text';
    let v = null;
    if (type === 'relation' || type === 'file') {
      v = hfindAll(td, (x) => x.tag === 'a').map((a) => conv.link(a, conv.inline(a.children.filter((x) => !hcls(x, 'icon'))).trim()));
      if (!v.length) v = null;
    } else if (type === 'multi_select' || type === 'person' || type === 'people') {
      const parts = hfindAll(td, (x) => x.tag === 'span' && (hcls(x, 'selected-value') || hcls(x, 'user')))
        .map(htext)
        .map((s) => s.trim())
        .filter(Boolean);
      v = parts.length ? parts : htext(td).trim() ? [htext(td).trim()] : null;
    } else if (type === 'checkbox') {
      v = !!hfind(td, (x) => hcls(x, 'checkbox-on'));
    } else if (type === 'date' || type === 'created_time' || type === 'last_edited_time') {
      v = notionDate(htext(td));
    } else if (type === 'url') {
      const a = hfind(td, (x) => x.tag === 'a');
      v = (a && a.attrs.href) || htext(td).trim() || null;
    } else if (type === 'number') {
      const t = htext(td).trim().replace(/,/g, '');
      v = t === '' ? null : Number.isFinite(+t) ? +t : t;
    } else {
      v = htext(td).trim() || null;
    }
    if (v !== null && v !== '') props[name] = v;
  }
  return props;
}

// "2024/09/09" "2024年9月9日 10:00" "2024/09/09 → 2024/09/13" → "2024-09-09"（時刻があれば "2024-09-09T10:00"）
function notionDate(s) {
  const t = String(s || '').trim().replace(/^@/, '');
  const m = /(\d{4})[/.\-年](\d{1,2})[/.\-月](\d{1,2})日?(?:\s+(\d{1,2}):(\d{2}))?/.exec(t);
  if (!m) return t || null;
  const d = `${m[1]}-${pad2(+m[2])}-${pad2(+m[3])}`;
  return m[4] ? `${d}T${pad2(+m[4])}:${m[5]}` : d;
}

// HTML 1 ページを読む
function readNotionPage(html, ctx) {
  const doc = parseHtml(html);
  const art = hfind(doc, (x) => x.tag === 'article') || doc;
  const conv = new NotionHtmlConverter(ctx);
  const titleEl = hfind(art, (x) => hcls(x, 'page-title'));
  const title = titleEl ? htext(titleEl).trim() : htext(hfind(doc, (x) => x.tag === 'title')).trim();
  const id = String(art.attrs && art.attrs.id ? art.attrs.id : '').replace(/-/g, '').toLowerCase();
  const props = notionProps(hfind(art, (x) => x.tag === 'table' && hcls(x, 'properties')), conv);
  const bodyEl = hfind(art, (x) => hcls(x, 'page-body'));
  const body = bodyEl ? trimBlank(conv.blocks(bodyEl.children)).join('\n') : '';
  return { id, title, props, body, colors: conv.colors, colBg: conv.colBg };
}

// 既にあるノートに、色を戻す（本文はそのまま。文字が見つかったところだけ）
function applyNotionColors(text, colors, colBg) {
  let stats = { colors: 0, cols: 0 };
  const fm = /^---\n[\s\S]*?\n---\n?/.exec(text);
  const head = fm ? fm[0] : '';
  let body = text.slice(head.length);
  // 1) 文字の色・背景色
  let cursor = 0;
  const wrappedAt = (i) => /<(mark|span) style="[^"]*">$/.test(body.slice(Math.max(0, i - 80), i));
  for (const c of colors || []) {
    const cands = [c.md, c.plain].filter((s, i, a) => s && s.trim().length >= 2 && a.indexOf(s) === i && !s.includes('\n'));
    let done = false;
    for (const s of cands) {
      for (const from of [cursor, 0]) {
        let i = body.indexOf(s, from);
        while (i >= 0 && wrappedAt(i)) i = body.indexOf(s, i + s.length);
        if (i < 0) continue;
        const w = colorWrap(s, c.color);
        body = body.slice(0, i) + w + body.slice(i + s.length);
        cursor = i + w.length;
        stats.colors++;
        done = true;
        break;
      }
      if (done) break;
    }
  }
  // 2) 段組みの列の色：k 番目の段組みの列数が同じなら、[!col] → [!col|色]
  const lines = body.split('\n');
  const groups = [];
  let g = null;
  for (let i = 0; i < lines.length; i++) {
    if (/^> \[!columns\]/.test(lines[i])) groups.push((g = []));
    else if (g && /^> > \[!col[|\]]/.test(lines[i])) g.push(i);
    else if (g && !/^>/.test(lines[i])) g = null;
  }
  (colBg || []).forEach((cols, k) => {
    const grp = groups[k];
    if (!grp || grp.length !== cols.length) return;
    cols.forEach((color, j) => {
      if (!color) return;
      const i = grp[j];
      if (/^> > \[!col\]/.test(lines[i])) {
        lines[i] = lines[i].replace('[!col]', `[!col|${color}]`);
        stats.cols++;
      }
    });
  });
  return { text: head + lines.join('\n'), stats };
}

// zip を読む（Notion の書き出しは zip の中に zip が入っていることもある）
function readZip(buf) {
  const zlib = require('zlib');
  const b = Buffer.from(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--)
    if (b.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new Error('zip ファイルではないようです');
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  if (p === 0xffffffff || count === 0xffff) throw new Error('大きすぎる zip（ZIP64）には対応していません。Notion で書き出す範囲を小さくしてください');
  const out = [];
  const dec = new TextDecoder('utf-8');
  for (let n = 0; n < count; n++) {
    if (b.readUInt32LE(p) !== 0x02014b50) break;
    const method = b.readUInt16LE(p + 10);
    const csize = b.readUInt32LE(p + 20);
    const nlen = b.readUInt16LE(p + 28);
    const xlen = b.readUInt16LE(p + 30);
    const clen = b.readUInt16LE(p + 32);
    const off = b.readUInt32LE(p + 42);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nlen)).normalize('NFC');
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    const start = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28);
    const raw = b.subarray(start, start + csize);
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? zlib.inflateRawSync(raw) : null;
    if (!data) continue;
    if (/\.zip$/i.test(name)) {
      try {
        out.push(...readZip(data));
        continue;
      } catch (e) {
        /* 中の zip が読めなければそのまま */
      }
    }
    out.push({ name, data });
  }
  return out;
}

// zip の中のパス → 名前（Notion は「名前 + 32 桁の ID」）
function notionSplitName(seg) {
  const m = /^(.*?)\s+([0-9a-f]{32})(\.\w+)?$/i.exec(seg);
  return m ? { name: m[1], id: m[2].toLowerCase() } : { name: seg.replace(/\.\w+$/, ''), id: '' };
}

const NotionHtmlMixin = {
  async pickNotionZip() {
    if (!Platform.isDesktopApp) return new Notice('この取り込みはパソコン版の Obsidian で使ってください');
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.zip';
    input.addEventListener('change', async () => {
      const f = input.files && input.files[0];
      if (!f) return;
      const notice = new Notice('Notion の書き出しを読んでいます…', 0);
      try {
        const r = await this.importNotionZip(await f.arrayBuffer());
        notice.hide();
        new Notice(`Notion の書き出しから取り込みました\n・新しく作ったページ：${r.created} 件\n・プロパティを入れたページ：${r.props} 件\n・色を戻したページ：${r.colored} 件${r.skipped ? `\n・見つからず飛ばしたもの：${r.skipped} 件` : ''}`, 15000);
      } catch (e) {
        notice.hide();
        console.error(e);
        new Notice('取り込めませんでした：' + e.message, 10000);
      }
    });
    input.click();
  },

  async importNotionZip(buf) {
    const app = this.app;
    const vault = app.vault;
    const entries = readZip(buf);
    const byPath = new Map(entries.map((e) => [e.name, e]));
    const pages = entries.filter((e) => /\.html?$/i.test(e.name) && !/(^|\/)index\.html$/i.test(e.name));
    const dec = new TextDecoder('utf-8');
    const res = { created: 0, props: 0, colored: 0, skipped: 0, files: [] };

    // Obsidian 側：notion-id → ノート
    const md = vault.getMarkdownFiles();
    const byId = new Map();
    for (const f of md) {
      const id = String(frontmatterOf(app, f)['notion-id'] || '').replace(/-/g, '').toLowerCase();
      if (id) byId.set(id, f);
    }
    const bases = (vault.getFiles ? vault.getFiles() : []).filter((f) => f.extension === 'base');
    const root = '90_NotionImport';

    // 1 周目：それぞれのページを、どこのノートにするか決める
    const plan = [];
    const target = new Map(); // id → リンクに書く名前
    const taken = new Set(md.map((f) => f.path));
    for (const e of pages) {
      const segs = e.name.split('/');
      const file = notionSplitName(segs[segs.length - 1]);
      const dirs = segs.slice(0, -1).map((s) => notionSplitName(s).name);
      const html = dec.decode(e.data);
      const idm = /<article[^>]*\sid="([0-9a-f-]{32,36})"/i.exec(html);
      const id = idm ? idm[1].replace(/-/g, '').toLowerCase() : file.id;
      const tm = /<h1 class="page-title"[^>]*>([\s\S]*?)<\/h1>/.exec(html);
      const title = tm ? decodeEntities(tm[1].replace(/<[^>]+>/g, '')).trim() : file.name;
      // データベースの行？（同じ階層に「フォルダ名 ID.csv」がある、またはプロパティの表がある）
      const dbName = dirs.length ? dirs[dirs.length - 1] : '';
      const parentDir = segs.slice(0, -2).join('/');
      const isRow = !!dbName && (entries.some((x) => x.name.startsWith(parentDir ? parentDir + '/' : '') && x.name.slice(parentDir ? parentDir.length + 1 : 0).split('/').length === 1 && notionSplitName(x.name.split('/').pop()).name === dbName && /\.csv$/i.test(x.name)) || /<table class="properties"/.test(html));
      let base = null;
      if (isRow) {
        const cands = bases.filter((b) => b.basename === dbName || (b.parent && b.parent.path.split('/').pop() === dbName));
        const score = (b) => dirs.filter((d) => b.path.includes('/' + d + '/') || b.path.startsWith(d + '/')).length;
        base = cands.sort((a, b) => score(b) - score(a))[0] || null;
      }
      let existing = id ? byId.get(id) : null;
      if (!existing) {
        const nm = cleanName(title);
        const same = md.filter((f) => f.basename === nm && f.path.startsWith(root + '/'));
        existing = same.find((f) => f.parent && f.parent.path.split('/').pop() === (dbName || '')) || (same.length === 1 ? same[0] : null);
      }
      let path = existing ? existing.path : null;
      if (!path) {
        const folder = base && base.parent ? base.parent.path : normalizePath([root, ...dirs.filter((d) => d !== 'Private & Shared')].join('/'));
        const nm = cleanName(title) || '無題';
        path = normalizePath(`${folder}/${nm}.md`);
        for (let n = 1; taken.has(path) || vault.getAbstractFileByPath(path); n++) path = normalizePath(`${folder}/${nm} ${n}.md`);
        taken.add(path);
      }
      plan.push({ e, html, id, title, dirs, base, existing, path });
      if (id) target.set(id, path);
    }
    // リンクに書く名前：同じ名前のノートがほかにもあればパスで
    const nameCount = new Map();
    for (const p of [...taken]) {
      const b = p.split('/').pop().replace(/\.md$/, '');
      nameCount.set(b, (nameCount.get(b) || 0) + 1);
    }
    const linkText = (path) => {
      const b = path.split('/').pop().replace(/\.md$/, '');
      return nameCount.get(b) > 1 ? path.replace(/\.md$/, '') : b;
    };
    const baseByTitle = (t) => bases.find((b) => b.basename === t) || null;
    const baseText = new Map();
    for (const b of bases) baseText.set(b.path, String(await vault.cachedRead(b)));
    const dbOf = (b) => (b ? b.basename.replace(/\s*(DB\s*)?テンプレ$/, '') : '');

    // 2 周目：書き込む
    for (const p of plan) {
      const zipDir = p.e.name.split('/').slice(0, -1).join('/');
      const ctx = {
        link: (id, label) => {
          const t = id ? target.get(String(id).replace(/-/g, '').toLowerCase()) : null;
          if (t) return linkText(t);
          const f = id ? byId.get(String(id).replace(/-/g, '').toLowerCase()) : null;
          return f ? linkText(f.path) : null;
        },
        database: (title) => {
          const b = baseByTitle(title);
          if (!b) return null;
          // プロジェクトのページの中の「タスク」のように、このページにつながる行だけを出す（Notion の絞り込みビュー）
          const rel = p.base && p.base !== b ? dbOf(p.base) : '';
          if (rel && new RegExp('^\\s+' + rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':\\s*$', 'm').test(baseText.get(b.path) || '')) {
            const folder = b.parent && b.parent.path !== '/' ? b.parent.path : '';
            return ['```base', 'filters:', '  and:', ...(folder ? [`    - file.inFolder(${JSON.stringify(folder)})`] : []), `    - 'note[${JSON.stringify(rel)}].contains(this)'`, 'views:', '  - type: table', `    name: ${JSON.stringify(title)}`, '```'].join('\n');
          }
          return `![[${b.name}]]`;
        },
        image: p.existing
          ? () => null
          : (src) => {
              if (/^https?:/i.test(src)) return `![](${src})`;
              const rel = normalizePath([zipDir, decodeURIComponentSafe(src)].filter(Boolean).join('/'));
              const ent = byPath.get(rel) || byPath.get(rel.normalize('NFC'));
              if (!ent) return null;
              const name = rel.split('/').pop();
              p.images = p.images || [];
              p.images.push({ name, data: ent.data });
              return `![[${name}]]`;
            },
      };
      const page = readNotionPage(p.html, ctx);
      const link = p.base ? baseLinkFilter(baseText.get(p.base.path) || '') : null;
      if (link) page.props[link.prop] = `[[${link.target}]]`;
      if (p.existing) {
        // プロパティ：足りないものだけ入れる
        let added = 0;
        if (app.fileManager && app.fileManager.processFrontMatter) {
          await app.fileManager.processFrontMatter(p.existing, (fm) => {
            for (const [k, v] of Object.entries(page.props)) {
              const cur = fm[k];
              if (cur === undefined || cur === null || cur === '' || (Array.isArray(cur) && !cur.length)) {
                fm[k] = v;
                added++;
              }
            }
            if (!fm['notion-id'] && p.id) fm['notion-id'] = p.id;
          });
        }
        if (added) res.props++;
        // 色
        if (page.colors.length || page.colBg.some((c) => c.some(Boolean))) {
          let changed = false;
          await vault.process(p.existing, (text) => {
            const r = applyNotionColors(text, page.colors, page.colBg);
            changed = r.stats.colors + r.stats.cols > 0;
            return r.text;
          });
          if (changed) res.colored++;
        }
        continue;
      }
      // 新しく作る
      const folder = p.path.split('/').slice(0, -1).join('/');
      if (folder && !vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => {});
      let body = page.body;
      for (const img of p.images || []) {
        const dest = app.fileManager && app.fileManager.getAvailablePathForAttachment ? await app.fileManager.getAvailablePathForAttachment(img.name, p.path) : normalizePath(`${folder}/${img.name}`);
        const ab = img.data.buffer.slice(img.data.byteOffset, img.data.byteOffset + img.data.byteLength);
        await vault.createBinary(dest, ab);
        const destName = dest.split('/').pop();
        if (destName !== img.name) body = body.split(`![[${img.name}]]`).join(`![[${destName}]]`);
      }
      const fm = { 'notion-id': p.id, ...page.props };
      const created = await vault.create(p.path, yamlFrontmatter(fm) + body + '\n');
      res.files.push(created && created.path ? created.path : p.path);
      res.created++;
    }
    return res;
  },
};

function yamlScalar(v) {
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(s)) return s;
  return JSON.stringify(s);
}
function yamlKey(k) {
  return /^[\p{L}\p{N}_-][\p{L}\p{N}_ -]*$/u.test(k) && !/\s$/.test(k) ? k : JSON.stringify(k);
}
function yamlFrontmatter(obj) {
  const out = ['---'];
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined || v === '') continue;
    if (Array.isArray(v)) {
      out.push(`${yamlKey(k)}:`);
      for (const x of v) out.push(`  - ${yamlScalar(x)}`);
    } else out.push(`${yamlKey(k)}: ${yamlScalar(v)}`);
  }
  out.push('---', '');
  return out.length > 3 ? out.join('\n') : '';
}

// ------------------------------------------------------------
// 表の列の幅（Notion のように）
//   ・列の境目をドラッグ → 幅を変える
//   ・列の境目をダブルクリック → 中身に合わせた幅にする
//   幅はノートの本文には書かず、プラグインの設定（data.json）に「ノート × 表の見出し」で覚える
// ------------------------------------------------------------
const TW_EDGE = 6; // 境目とみなす幅（px）
const TW_MIN = 40;
const TW_FIT_MAX = 560;

function tableSignature(cells) {
  return cells.map((c) => String(c || '').replace(/\s+/g, ' ').trim()).join('␟');
}

// widths を表に当てる（列ごとの px。null の列は自動）
function applyTableWidths(table, widths) {
  const rows = Array.from(table.rows || []);
  if (!rows.length) return;
  const n = rows[0].cells.length;
  const ws = Array.from({ length: n }, (_, i) => (widths && widths[i] ? Math.max(TW_MIN, Math.round(widths[i])) : null));
  const any = ws.some(Boolean);
  table.classList.toggle('rvt-tw', any);
  if (!any) {
    table.style.removeProperty('width');
    table.style.removeProperty('table-layout');
    for (const r of rows) for (const c of Array.from(r.cells)) for (const k of ['width', 'min-width', 'max-width']) c.style.removeProperty(k);
    return;
  }
  // 決まっていない列は今の幅のまま固定する（固定レイアウトで全部の列の幅が要るため）
  const first = Array.from(rows[0].cells);
  const fixed = ws.map((w, i) => w || Math.max(TW_MIN, Math.round(first[i] ? first[i].getBoundingClientRect().width : 120)));
  table.style.tableLayout = 'fixed';
  table.style.width = fixed.reduce((a, b) => a + b, 0) + 'px';
  for (const r of rows) {
    Array.from(r.cells).forEach((c, i) => {
      const w = fixed[i];
      if (!w) return;
      c.style.width = c.style.minWidth = c.style.maxWidth = w + 'px';
    });
  }
}

const TableWidthMixin = {
  setupTableWidths() {
    if (!this.settings.tableWidths || typeof this.settings.tableWidths !== 'object') this.settings.tableWidths = {};
    else this.settings.tableWidths = JSON.parse(JSON.stringify(this.settings.tableWidths));
    const doc = document;
    if (!doc || !doc.addEventListener) return;
    this._tw = { drag: null };
    this.registerDomEvent(doc, 'mousemove', (e) => this.twMove(e), true);
    this.registerDomEvent(doc, 'mousedown', (e) => this.twDown(e), true);
    this.registerDomEvent(doc, 'dblclick', (e) => this.twDouble(e), true);
    this.registerDomEvent(doc, 'mouseup', (e) => this.twUp(e), true);
    // 表が描き直されたら（編集・スクロール・ページを開く）幅を当て直す
    if (typeof MutationObserver !== 'undefined' && doc.body) {
      const mo = new MutationObserver(() => this.twSchedule());
      mo.observe(doc.body, { childList: true, subtree: true });
      this.register(() => mo.disconnect());
    }
    this.registerEvent(this.app.workspace.on('layout-change', () => this.twSchedule()));
    this.registerEvent(this.app.workspace.on('file-open', () => this.twSchedule()));
    // ノートの名前を変えたら覚えた幅もついていく
    this.registerEvent(
      this.app.vault.on('rename', (f, old) => {
        const t = this.settings.tableWidths;
        if (t[old]) {
          t[f.path] = t[old];
          delete t[old];
          this.saveSettings();
        }
      })
    );
    this.registerEvent(
      this.app.vault.on('delete', (f) => {
        if (this.settings.tableWidths[f.path]) {
          delete this.settings.tableWidths[f.path];
          this.saveSettings();
        }
      })
    );
    this.addCommand({ id: 'table-widths-reset', name: 'このノートの表の列の幅を元に戻す', callback: () => this.twResetNote() });
  },

  twSchedule() {
    if (this._twQueued) return;
    this._twQueued = true;
    const run = () => {
      this._twQueued = false;
      if (this._tw && this._tw.drag) return;
      this.twApplyAll();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 16);
  },

  twTables() {
    return Array.from(document.querySelectorAll('.workspace-leaf-content table, .markdown-preview-view table, .markdown-rendered table')).filter((t) => t.rows && t.rows.length && !t.closest('.rvt-cal'));
  },

  twFileOf(table) {
    const leaves = this.app.workspace.getLeavesOfType ? this.app.workspace.getLeavesOfType('markdown') : [];
    for (const l of leaves) if (l.view && l.view.containerEl && l.view.containerEl.contains(table) && l.view.file) return l.view.file.path;
    const f = this.app.workspace.getActiveFile && this.app.workspace.getActiveFile();
    return f ? f.path : '';
  },

  twSig(table) {
    const r = table.rows[0];
    return tableSignature(Array.from(r.cells).map((c) => c.innerText || c.textContent || ''));
  },

  twApplyAll() {
    for (const t of this.twTables()) {
      const path = this.twFileOf(t);
      const ws = (this.settings.tableWidths[path] || {})[this.twSig(t)] || null;
      const key = ws ? ws.join(',') : '';
      if ((t.dataset.rvtTw || '') === key && (!key || t.style.tableLayout === 'fixed')) continue;
      t.dataset.rvtTw = key;
      applyTableWidths(t, ws);
    }
  },

  // 列の境目の上にいるか：[表, 列番号] を返す
  twEdgeAt(e) {
    const cell = e.target && e.target.closest ? e.target.closest('th, td') : null;
    if (!cell) return null;
    const table = cell.closest('table');
    if (!table || !this.twTables().includes(table)) return null;
    const rect = cell.getBoundingClientRect();
    if (e.clientX >= rect.right - TW_EDGE && e.clientX <= rect.right + 2) return { table, col: cell.cellIndex };
    if (e.clientX <= rect.left + TW_EDGE && cell.cellIndex > 0) return { table, col: cell.cellIndex - 1 };
    return null;
  },

  twMove(e) {
    const d = this._tw.drag;
    if (d) {
      const w = Math.max(TW_MIN, d.start + (e.clientX - d.x));
      d.widths[d.col] = w;
      applyTableWidths(d.table, d.widths);
      e.preventDefault();
      return;
    }
    const hit = this.twEdgeAt(e);
    const prev = this._tw.hover;
    if (prev && (!hit || prev !== hit.table)) prev.classList.remove('rvt-tw-hover');
    if (hit) hit.table.classList.add('rvt-tw-hover');
    this._tw.hover = hit ? hit.table : null;
  },

  twCurrentWidths(table) {
    return Array.from(table.rows[0].cells).map((c) => Math.round(c.getBoundingClientRect().width));
  },

  twDown(e) {
    if (e.button !== 0) return;
    const hit = this.twEdgeAt(e);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    const widths = this.twCurrentWidths(hit.table);
    this._tw.drag = { table: hit.table, col: hit.col, x: e.clientX, start: widths[hit.col], widths };
    document.body.classList.add('rvt-tw-dragging');
  },

  twUp() {
    const d = this._tw.drag;
    if (!d) return;
    this._tw.drag = null;
    document.body.classList.remove('rvt-tw-dragging');
    this.twSave(d.table, d.widths);
  },

  twDouble(e) {
    const hit = this.twEdgeAt(e);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    const widths = this.twCurrentWidths(hit.table);
    widths[hit.col] = this.twFit(hit.table, hit.col);
    applyTableWidths(hit.table, widths);
    this.twSave(hit.table, widths);
  },

  // 列の中身が折り返さずに収まる幅（長すぎるときは上限まで）
  twFit(table, col) {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;left:-99999px;top:0;visibility:hidden;white-space:nowrap;width:auto;';
    document.body.appendChild(probe);
    let w = TW_MIN;
    for (const r of Array.from(table.rows)) {
      const c = r.cells[col];
      if (!c) continue;
      const cs = getComputedStyle(c);
      probe.style.font = cs.font;
      probe.style.letterSpacing = cs.letterSpacing;
      probe.innerHTML = '';
      const src = c.querySelector('.table-cell-wrapper') || c;
      for (const n of Array.from(src.childNodes)) probe.appendChild(n.cloneNode(true));
      const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth || 0) + parseFloat(cs.borderRightWidth || 0);
      w = Math.max(w, Math.ceil(probe.getBoundingClientRect().width + pad + 2));
    }
    probe.remove();
    return Math.min(w, TW_FIT_MAX);
  },

  twSave(table, widths) {
    const path = this.twFileOf(table);
    if (!path) return;
    const sig = this.twSig(table);
    const t = this.settings.tableWidths;
    t[path] = t[path] || {};
    t[path][sig] = widths.map((w) => Math.round(w));
    table.dataset.rvtTw = t[path][sig].join(',');
    this.saveSettings();
    this.twSchedule(); // 同じノートを開いている別の画面にも
  },

  async twResetNote() {
    const f = this.app.workspace.getActiveFile && this.app.workspace.getActiveFile();
    if (!f) return new Notice('ノートを開いてから実行してください');
    delete this.settings.tableWidths[f.path];
    await this.saveSettings();
    for (const t of this.twTables()) if (this.twFileOf(t) === f.path) {
      t.dataset.rvtTw = '';
      applyTableWidths(t, null);
    }
    new Notice('このノートの表の幅を元に戻しました');
  },
};

const UrlMixin = {
  vaultName() {
    return this.app.vault.getName ? this.app.vault.getName() : '';
  },

  // URL の file（拡張子なし・パス）から、リンクを作る。無いノートでも [[パス]] にする
  linkFor(filePath, alias, sourcePath) {
    const clean = filePath.replace(/^\/+/, '');
    const v = this.app.vault;
    const file =
      v.getAbstractFileByPath(clean) ||
      v.getAbstractFileByPath(clean + '.md') ||
      (this.app.metadataCache.getFirstLinkpathDest ? this.app.metadataCache.getFirstLinkpathDest(clean, sourcePath || '') : null);
    const label = alias && alias.trim() && !/^obsidian:/.test(alias.trim()) ? alias.trim() : '';
    if (file && this.app.fileManager && this.app.fileManager.generateMarkdownLink) {
      return this.app.fileManager.generateMarkdownLink(file, sourcePath || '', undefined, label || undefined);
    }
    const target = clean.replace(/\.md$/, '');
    return label ? `[[${target}|${label}]]` : `[[${target}]]`;
  },

  convertText(text, sourcePath) {
    return convertObsidianUrls(text, this.vaultName(), (fp, alias) => this.linkFor(fp, alias, sourcePath));
  },

  onEditorPaste(evt, editor, view) {
    if (evt.defaultPrevented || !evt.clipboardData) return;
    let text = evt.clipboardData.getData('text/plain');
    if (!text) return;
    let changed = false;
    // 0a) <details> → 折りたたみ（中のコードブロックも表示される）
    if (this.settings.pasteDetails && /<details/i.test(text)) {
      const r = convertDetails(text);
      if (r.count) {
        text = r.text;
        changed = true;
      }
    }
    // 0) ```latex・\[ … \]・\( … \) → $$ … $$・$ … $
    if (this.settings.pasteLatex && /```|~~~|\\\[|\\\(/.test(text)) {
      const r = convertLatex(text);
      if (r.count) {
        text = r.text;
        changed = true;
      }
    }
    // 1) 「[x] …」の行 → チェックリスト（HTML があれば書式を残す）
    if (this.settings.pasteChecklist) {
      const items = checkItemsOf(text);
      if (items.length) {
        const html = evt.clipboardData.getData('text/html');
        let r = null;
        if (html && typeof obsidian.htmlToMarkdown === 'function') {
          try {
            r = checklistFromMarkdown(obsidian.htmlToMarkdown(html), items);
          } catch {
            r = null;
          }
        }
        if (!r) r = checklistFromPlain(text);
        text = r.text;
        changed = true;
      }
    }
    // 2) obsidian:// の URL → [[リンク]]
    if (this.settings.convertObsidianUrls && text.includes('obsidian://open?')) {
      const r = this.convertText(text, view && view.file ? view.file.path : '');
      if (r.count) {
        text = r.text;
        changed = true;
      }
    }
    if (!changed) return;
    evt.preventDefault();
    editor.replaceSelection(text);
  },

  notionContext(file, text) {
    text = String(text || '');
    if (!this._notionIds || this._notionIdsAt !== this.app.vault.getMarkdownFiles().length) {
      const map = new Map();
      for (const f of this.app.vault.getMarkdownFiles()) {
        const id = frontmatterOf(this.app, f)['notion-id'];
        if (id) map.set(String(id).replace(/-/g, '').toLowerCase(), f);
      }
      this._notionIds = map;
      this._notionIdsAt = this.app.vault.getMarkdownFiles().length;
    }
    const folder = file.parent && file.parent.path && file.parent.path !== '/' ? file.parent.path + '/' : '';
    const bases = (this.app.vault.getFiles ? this.app.vault.getFiles() : [])
      .filter((f) => f.extension === 'base' && folder && f.path.startsWith(folder))
      .map((f) => f.path)
      .sort((a, b) => a.localeCompare(b, 'ja'));
    return {
      pageLink: (id, alias) => {
        const f = this._notionIds.get(String(id).replace(/-/g, '').toLowerCase());
        if (!f) return null;
        return this.app.fileManager.generateMarkdownLink(f, file.path, undefined, alias || undefined);
      },
      bases,
    };
  },

  async notionFixFile(file) {
    let st = null;
    await this.app.vault.process(file, (data) => {
      const r = notionCleanup(data, this.notionContext(file, data));
      st = r.changed ? r.stats : null;
      return r.text;
    });
    // 段組みの中に埋め込んだデータベースは、Notion のように新しい 10 件だけを表示（「最近」のビュー）
    const text = String((await this.app.vault.cachedRead(file)) || '');
    const embeds = [...text.matchAll(/^((?:>\s?){2,}\s*)!\[\[([^\]#|]+\.base)\]\]\s*$/gm)];
    let recent = 0;
    const okPaths = new Set();
    for (const m of embeds) {
      const dest = this.app.metadataCache.getFirstLinkpathDest ? this.app.metadataCache.getFirstLinkpathDest(m[2], file.path) : null;
      if (!dest || !this.app.vault.read) continue;
      const r = addRecentView(await this.app.vault.read(dest));
      if (!r) continue;
      if (r.added) await this.app.vault.modify(dest, r.text);
      okPaths.add(dest.path);
      recent++;
    }
    if (recent) {
      await this.app.vault.process(file, (data) =>
        data.replace(/^((?:>\s?){2,}\s*)!\[\[([^\]#|]+\.base)\]\]\s*$/gm, (all, pre, name) => {
          const dest = this.app.metadataCache.getFirstLinkpathDest(name, file.path);
          return dest && okPaths.has(dest.path) ? `${pre}![[${name}#最近]]` : all;
        })
      );
      st = st || { columns: 0 };
      st.recent = recent;
    }
    return st;
  },

  openColumnsInReading(file) {
    if (!this.settings.columnsReading || !file || file.extension !== 'md') return;
    if (!hasColumnsLayout(frontmatterOf(this.app, file))) return;
    const leaf = this.app.workspace.getMostRecentLeaf ? this.app.workspace.getMostRecentLeaf() : null;
    const view = leaf && leaf.view;
    if (!view || !view.file || view.file.path !== file.path || !view.getMode || view.getMode() === 'preview') return;
    const vs = leaf.getViewState();
    leaf.setViewState({ ...vs, state: { ...(vs.state || {}), mode: 'preview' } });
  },

  async notionFixCurrentNote() {
    const f = this.app.workspace.getActiveFile && this.app.workspace.getActiveFile();
    if (!f || f.extension !== 'md') return new Notice('ノートを開いてから実行してください');
    const st = await this.notionFixFile(f);
    if (!st) return new Notice('直すところはありませんでした');
    const parts = [st.recent && `表を新しい 10 件に`, st.layout && `横幅・色`, st.details && `<details> ${st.details}`, st.columns && `段組み ${st.columns}`, st.marks && `書式 ${st.marks} 行`, st.links && `ページへのリンク ${st.links}`, st.linked && `リンクドデータベース ${st.linked}`, st.hr && `区切り線 ${st.hr}`, st.pages && `ページ一覧の空行 ${st.pages}`].filter(Boolean);
    new Notice(`整えました：${parts.join('・') || '細かな修正'}`, 8000);
  },

  // Notion から取り込んだデータベース（.base）の絞り込みが合っておらず 0 件になるものを、
  // 「そのデータベースのフォルダにあるノート」を表示する絞り込みに直す
  async fixImportedBases(root = '90_NotionImport/') {
    const out = [];
    const files = (this.app.vault.getFiles ? this.app.vault.getFiles() : []).filter((f) => f.extension === 'base' && f.path.startsWith(root));
    for (const b of files) {
      const text = String((await (this.app.vault.read ? this.app.vault.read(b) : this.app.vault.cachedRead(b))) || "");
      const m = /note\[(["'])([^"']+)\1\]\s*==\s*link\((["'])([^"']+)\3\)/.exec(text);
      if (!m) continue;
      const prop = m[2];
      const folder = b.parent && b.parent.path && b.parent.path !== '/' ? b.parent.path : '';
      if (!folder) continue;
      const rows = this.app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(folder + '/') && f.path !== `${folder}/${folder.split('/').pop()}.md`);
      if (!rows.length) continue;
      // 行のノートのプロパティが、このデータベースへのリンクになっているか（Bases と同じ考え方で確かめる）
      const hits = rows.filter((f) => {
        const v = frontmatterOf(this.app, f)[prop];
        return linkNames(v).some((name) => {
          const dest = this.app.metadataCache.getFirstLinkpathDest ? this.app.metadataCache.getFirstLinkpathDest(name.replace(/\|.*$/, ''), f.path) : null;
          return dest ? dest.path === b.path : false;
        });
      }).length;
      // 同じ名前の .base がほかにもあると、link("X.base") がそちらを指して 0 件になる（_bases/ のテンプレートなど）
      const allBases = (this.app.vault.getFiles ? this.app.vault.getFiles() : []).filter((f) => f.extension === 'base');
      const ambiguous = allBases.some((x) => x.path !== b.path && x.name === m[4].split('/').pop());
      if (hits > 0 && !ambiguous) continue;
      const q = folder.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const replaced = text.replace(m[0], `file.inFolder("${q}") && file.basename != "${q.split('/').pop()}"`);
      if (replaced === text) continue;
      await this.app.vault.modify(b, replaced);
      out.push({ path: b.path, rows: rows.length });
    }
    return out;
  },

  async fixImportedBasesCommand() {
    const r = await this.fixImportedBases();
    if (!r.length) return new Notice('0 件になっているデータベースは見つかりませんでした');
    new Notice(`${r.length} 個のデータベースを、フォルダの中のノートを表示するように直しました：\n` + r.map((x) => `・${x.path.split('/').pop()}（${x.rows} 件）`).join('\n'), 12000);
  },

  async notionFixFolder() {
    const hasImport = this.app.vault.getMarkdownFiles().some((f) => f.path.startsWith('90_NotionImport/'));
    const root = hasImport ? '90_NotionImport/' : '';
    const files = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (!f.path.startsWith(root)) continue;
      const text = String((await this.app.vault.cachedRead(f)) || '');
      if (notionCleanup(text, this.notionContext(f, text)).changed) files.push(f);
    }
    const where = root ? `「${root.replace(/\/$/, '')}」` : '保管庫全体';
    if (!files.length) {
      const fb = await this.fixImportedBases();
      return new Notice(fb.length ? `ノートは直すところがありませんでしたが、0 件だったデータベース ${fb.length} 個を直しました` : `${where}には直すところがありません`, 8000);
    }
    new ConfirmModal(this.app, `${where}の ${files.length} 個のノートを整えます（段組み・太字の崩れ・Notion のページへのリンク・リンクドデータベース・子ページ一覧の空行・<details>・続いた区切り線）。よろしいですか？`, async () => {
      const n = new Notice(`整えています… 0 / ${files.length}`, 0);
      let k = 0;
      for (const f of files) {
        await this.notionFixFile(f);
        k++;
        if (n.setMessage && k % 20 === 0) n.setMessage(`整えています… ${k} / ${files.length}`);
      }
      const fixedBases = await this.fixImportedBases();
      if (n.hide) n.hide();
      new Notice(`${files.length} 個のノートを整えました` + (fixedBases.length ? `。0 件だったデータベース ${fixedBases.length} 個も直しました` : ''), 8000);
    }).open();
  },

  async detailsCurrentNote() {
    const f = this.app.workspace.getActiveFile && this.app.workspace.getActiveFile();
    if (!f || f.extension !== 'md') return new Notice('ノートを開いてから実行してください');
    let n = 0;
    await this.app.vault.process(f, (data) => {
      const r = convertDetails(data);
      n = r.count;
      return r.text;
    });
    new Notice(n ? `${n} か所の <details> を折りたたみにしました` : '<details> はありません');
  },

  async detailsWholeVault() {
    const files = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const text = await this.app.vault.cachedRead(f);
      if (/<details/i.test(text) && convertDetails(text).count) files.push(f);
    }
    if (!files.length) return new Notice('変換できる <details> はありません');
    new ConfirmModal(this.app, `${files.length} 個のノートにある <details> を、Obsidian の折りたたみ（> [!note]-）に変えます。よろしいですか？（コードの中は変えません）`, async () => {
      let total = 0;
      for (const f of files) {
        await this.app.vault.process(f, (data) => {
          const r = convertDetails(data);
          total += r.count;
          return r.text;
        });
      }
      new Notice(`${files.length} 個のノートで、${total} か所を変えました`);
    }).open();
  },

  async latexCurrentNote() {
    const f = this.app.workspace.getActiveFile && this.app.workspace.getActiveFile();
    if (!f || f.extension !== 'md') return new Notice('ノートを開いてから実行してください');
    let n = 0;
    await this.app.vault.process(f, (data) => {
      const r = convertLatex(data);
      n = r.count;
      return r.text;
    });
    new Notice(n ? `${n} か所を数式（$$ … $$ / $ … $）にしました` : '変換できる LaTeX（```latex・\\[ \\]・\\( \\)）がありません');
  },

  // 開いているノートの「[x] …」「• [ ] …」などの行をチェックリストにする
  async checklistCurrentNote() {
    const f = this.app.workspace.getActiveFile && this.app.workspace.getActiveFile();
    if (!f || f.extension !== 'md') return new Notice('ノートを開いてから実行してください');
    let n = 0;
    await this.app.vault.process(f, (data) => {
      let fence = false;
      const out = data.split('\n').map((line) => {
        if (/^\s*(```|~~~)/.test(line)) fence = !fence;
        if (fence || /^\s*[-*+]\s+\[[ xX]\]\s/.test(line)) return line;
        const r = checklistFromPlain(line);
        n += r.count;
        return r.text;
      });
      return out.join('\n');
    });
    new Notice(n ? `${n} 行をチェックリストにしました` : '「[ ]」「[x]」で始まる行がありません');
  },

  async convertUrlsInFile(file) {
    let n = 0;
    await this.app.vault.process(file, (data) => {
      const r = this.convertText(data, file.path);
      n = r.count;
      return r.text;
    });
    return n;
  },

  async convertCurrentNote() {
    const f = this.app.workspace.getActiveFile && this.app.workspace.getActiveFile();
    if (!f || f.extension !== 'md') return new Notice('ノートを開いてから実行してください');
    const n = await this.convertUrlsInFile(f);
    new Notice(n ? `obsidian:// のリンク ${n} 個を [[リンク]] に変えました` : 'このノートには変換できる obsidian:// のリンクがありません');
  },

  async convertWholeVault() {
    const files = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const text = await this.app.vault.cachedRead(f);
      if (text.includes('obsidian://open?') && this.convertText(text, f.path).count) files.push(f);
    }
    if (!files.length) return new Notice('変換できる obsidian:// のリンクはありません');
    new ConfirmModal(this.app, `${files.length} 個のノートにある obsidian:// のリンクを [[リンク]] に変えます。よろしいですか？（コードの中は変えません）`, async () => {
      let total = 0;
      for (const f of files) total += await this.convertUrlsInFile(f);
      new Notice(`${files.length} 個のノートで、${total} 個のリンクを変えました`);
    }).open();
  },
};

class ConfirmModal extends Modal {
  constructor(app, message, onOk) {
    super(app);
    this.message = message;
    this.onOk = onOk;
  }
  onOpen() {
    const { contentEl } = this;
    contentEl.createEl('p', { text: this.message });
    const row = contentEl.createDiv({ cls: 'rvt-prompt-buttons' });
    row.createEl('button', { text: 'やめる' }).addEventListener('click', () => this.close());
    const ok = row.createEl('button', { text: '変える', cls: 'mod-cta' });
    ok.addEventListener('click', () => {
      this.close();
      this.onOk();
    });
  }
  onClose() {
    this.contentEl.empty();
  }
}

// ------------------------------------------------------------
// 文字を選ぶと出る書式バー（Notion のように）
//   文字色・背景色は Obsidian のテーマの色（--color-red など）を使うので、ダーク／ライトどちらでも読める
// ------------------------------------------------------------
const COLORS = [
  { key: 'default', label: 'デフォルト' },
  { key: 'gray', label: 'グレー', css: 'var(--text-muted)', bg: 'rgba(var(--mono-rgb-100), 0.12)' },
  { key: 'red', label: '赤', css: 'var(--color-red)', bg: 'rgba(var(--color-red-rgb), 0.25)' },
  { key: 'orange', label: 'オレンジ', css: 'var(--color-orange)', bg: 'rgba(var(--color-orange-rgb), 0.25)' },
  { key: 'yellow', label: '黄', css: 'var(--color-yellow)', bg: 'rgba(var(--color-yellow-rgb), 0.3)' },
  { key: 'green', label: '緑', css: 'var(--color-green)', bg: 'rgba(var(--color-green-rgb), 0.25)' },
  { key: 'blue', label: '青', css: 'var(--color-blue)', bg: 'rgba(var(--color-blue-rgb), 0.25)' },
  { key: 'purple', label: '紫', css: 'var(--color-purple)', bg: 'rgba(var(--color-purple-rgb), 0.25)' },
  { key: 'pink', label: 'ピンク', css: 'var(--color-pink)', bg: 'rgba(var(--color-pink-rgb), 0.25)' },
];
const MARKS = {
  bold: ['**', '**'],
  italic: ['*', '*'],
  underline: ['<u>', '</u>'],
  strike: ['~~', '~~'],
  highlight: ['==', '=='],
  code: ['`', '`'],
  math: ['$', '$'],
};
const COLOR_TAG = { color: { re: /<span style="color: [^"]*">/, close: '</span>' }, bg: { re: /<mark style="background: [^"]*">/, close: '</mark>' } };
const LINE_PREFIX = /^(\s*)((?:#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)*)/;

// 選択範囲を行ごとの区間に分ける（行頭の「- 」「# 」などは書式の外に置く・前後の空白も外す）
function segmentsOf(editor) {
  const sel = editor.listSelections()[0];
  if (!sel) return [];
  let [a, b] = [sel.anchor, sel.head];
  if (a.line > b.line || (a.line === b.line && a.ch > b.ch)) [a, b] = [b, a];
  const segs = [];
  for (let line = a.line; line <= b.line; line++) {
    const text = editor.getLine(line);
    let from = line === a.line ? a.ch : 0;
    let to = line === b.line ? Math.min(b.ch, text.length) : text.length;
    if (from === 0) from = Math.max(from, (LINE_PREFIX.exec(text) || ['', ''])[0].length);
    while (from < to && /\s/.test(text[from])) from++;
    while (to > from && /\s/.test(text[to - 1])) to--;
    if (to > from) segs.push({ line, from, to, text });
  }
  return segs;
}

// 1 区間に印（** など）を付け外しする。返り値：{ from, to, insert, selFrom, selTo }
function toggleMark(text, from, to, open, close) {
  const sel = text.slice(from, to);
  const isItalic = open === '*';
  const insideWrapped =
    sel.length >= open.length + close.length && sel.startsWith(open) && sel.endsWith(close) && (!isItalic || !/^\*\*(?!\*)/.test(sel) || /^\*\*\*/.test(sel));
  if (insideWrapped) {
    const inner = sel.slice(open.length, sel.length - close.length);
    return { from, to, insert: inner, selFrom: from, selTo: from + inner.length };
  }
  const before = text.slice(Math.max(0, from - open.length), from);
  const after = text.slice(to, to + close.length);
  const boldAround = isItalic && text[from - 2] === '*' && text[from - 3] !== '*';
  if (before === open && after === close && !boldAround) {
    const s = from - open.length;
    return { from: s, to: to + close.length, insert: sel, selFrom: s, selTo: s + sel.length };
  }
  return { from, to, insert: open + sel + close, selFrom: from + open.length, selTo: from + open.length + sel.length };
}

// 文字色・背景色：今付いている同じ種類の色を外してから、新しい色を付ける（default なら外すだけ）
function setColor(text, from, to, kind, openTag) {
  const { re, close } = COLOR_TAG[kind];
  let sel = text.slice(from, to);
  let s = from;
  let e = to;
  const wrapped = new RegExp('^' + re.source + '([\\s\\S]*)' + close.replace('/', '\\/') + '$').exec(sel);
  if (wrapped) {
    sel = wrapped[1];
  } else {
    const head = text.slice(0, from);
    const m = new RegExp(re.source + '$').exec(head);
    if (m && text.slice(to, to + close.length) === close) {
      s = from - m[0].length;
      e = to + close.length;
    }
  }
  const insert = openTag ? openTag + sel + close : sel;
  const selFrom = s + (openTag ? openTag.length : 0);
  return { from: s, to: e, insert, selFrom, selTo: selFrom + sel.length };
}

// 書式を外す（すぐ外側の印もいっしょに）
function clearMarks(text, from, to) {
  let s = from;
  let e = to;
  let grew = true;
  while (grew) {
    grew = false;
    for (const [o, c] of [...Object.values(MARKS), ['<span style="color: ', '</span>'], ['<mark style="background: ', '</mark>']]) {
      if (o.startsWith('<span') || o.startsWith('<mark')) {
        const m = new RegExp((o === '<span style="color: ' ? COLOR_TAG.color.re : COLOR_TAG.bg.re).source + '$').exec(text.slice(0, s));
        if (m && text.slice(e, e + c.length) === c) {
          s -= m[0].length;
          e += c.length;
          grew = true;
        }
      } else if (text.slice(s - o.length, s) === o && text.slice(e, e + c.length) === c) {
        s -= o.length;
        e += c.length;
        grew = true;
      }
    }
  }
  const inner = text
    .slice(s, e)
    .replace(/<\/?(?:span|mark|u)\b[^>]*>/g, '')
    .replace(/\*\*|~~|==|`/g, '')
    .replace(/(^|[^*])\*(?!\*)/g, '$1')
    .replace(/^\$([\s\S]*)\$$/, '$1');
  return { from: s, to: e, insert: inner, selFrom: s, selTo: s + inner.length };
}

// 選択範囲の各行に op を当て、選択を書式の内側に付け直す
function applyInline(editor, op) {
  const segs = segmentsOf(editor);
  if (!segs.length) return false;
  const results = [];
  for (let i = segs.length - 1; i >= 0; i--) {
    const sg = segs[i];
    const r = op(sg.text, sg.from, sg.to);
    editor.replaceRange(r.insert, { line: sg.line, ch: r.from }, { line: sg.line, ch: r.to });
    results.unshift({ line: sg.line, ...r });
  }
  const first = results[0];
  const last = results[results.length - 1];
  editor.setSelection({ line: first.line, ch: first.selFrom }, { line: last.line, ch: last.selTo });
  return true;
}

// 行の種類を変える（見出し・箇条書き・番号・チェック・引用・ふつうの文）
function turnLines(editor, kind) {
  const sel = editor.listSelections()[0];
  if (!sel) return;
  const l1 = Math.min(sel.anchor.line, sel.head.line);
  const l2 = Math.max(sel.anchor.line, sel.head.line);
  let n = 1;
  for (let line = l1; line <= l2; line++) {
    const text = editor.getLine(line);
    if (!text.trim() && l1 !== l2) continue;
    const m = LINE_PREFIX.exec(text);
    const indent = m[1];
    const body = text.slice(m[0].length);
    const prefix = { text: '', h1: '# ', h2: '## ', h3: '### ', bullet: '- ', number: `${n++}. `, todo: '- [ ] ', quote: '> ' }[kind];
    const lead = kind.startsWith('h') ? '' : indent;
    editor.replaceRange(lead + prefix + body, { line, ch: 0 }, { line, ch: text.length });
  }
  editor.setSelection({ line: l1, ch: 0 }, { line: l2, ch: editor.getLine(l2).length });
}

const TURN_ITEMS = [
  ['text', 'テキスト'],
  ['h1', '見出し 1'],
  ['h2', '見出し 2'],
  ['h3', '見出し 3'],
  ['bullet', '箇条書き'],
  ['number', '番号付きリスト'],
  ['todo', 'チェックリスト'],
  ['quote', '引用'],
];

class SelectionToolbar {
  constructor(plugin) {
    this.plugin = plugin;
    this.el = null;
    this.timer = null;
  }

  build() {
    const el = document.body.createDiv({ cls: 'rvt-sel-toolbar' });
    el.style.display = 'none';
    const stop = (e) => e.preventDefault(); // ボタンを押しても選択が消えないように
    el.addEventListener('mousedown', stop);
    const btn = (parent, label, title, onClick, cls = '') => {
      const b = parent.createEl('button', { text: label, cls: 'rvt-sel-btn ' + cls, attr: { 'aria-label': title, title } });
      b.addEventListener('click', (e) => {
        e.preventDefault();
        onClick(b);
      });
      return b;
    };
    btn(el, 'テキスト ▾', 'ブロックの種類を変える', (b) => this.togglePop('turn', b), 'rvt-sel-wide');
    el.createDiv({ cls: 'rvt-sel-sep' });
    btn(el, 'A', '文字色・背景色', (b) => this.togglePop('color', b), 'rvt-sel-color');
    btn(el, 'B', '太字（⌘B）', () => this.run('bold'), 'rvt-b');
    btn(el, 'I', '斜体（⌘I）', () => this.run('italic'), 'rvt-i');
    btn(el, 'U', '下線', () => this.run('underline'), 'rvt-u');
    btn(el, 'S', '取り消し線', () => this.run('strike'), 'rvt-s');
    btn(el, '▮', 'ハイライト（==）', () => this.run('highlight'), 'rvt-hl');
    el.createDiv({ cls: 'rvt-sel-sep' });
    btn(el, '</>', 'インラインコード', () => this.run('code'));
    btn(el, '√x', '数式', () => this.run('math'));
    btn(el, '🔗', 'リンク', () => this.link());
    btn(el, 'Tx', '書式を解除', () => this.run('clear'));

    const pop = el.createDiv({ cls: 'rvt-sel-pop' });
    pop.style.display = 'none';
    this.pop = pop;
    this.el = el;
  }

  togglePop(kind, anchor) {
    const pop = this.pop;
    if (pop.style.display !== 'none' && pop.dataset.kind === kind) {
      pop.style.display = 'none';
      return;
    }
    pop.empty();
    pop.dataset.kind = kind;
    const item = (parent, html, title, onClick) => {
      const b = parent.createEl('button', { cls: 'rvt-sel-item', attr: { title } });
      b.innerHTML = html;
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', (e) => {
        e.preventDefault();
        pop.style.display = 'none';
        onClick();
      });
    };
    if (kind === 'turn') {
      for (const [k, label] of TURN_ITEMS) item(pop, label, label, () => this.turn(k));
    } else {
      pop.createDiv({ cls: 'rvt-sel-pop-title', text: '文字色' });
      const row1 = pop.createDiv({ cls: 'rvt-sel-swatches' });
      for (const c of COLORS) item(row1, `<span class="rvt-sw" style="color:${c.css || 'var(--text-normal)'}">A</span>`, `文字色：${c.label}`, () => this.color('color', c));
      pop.createDiv({ cls: 'rvt-sel-pop-title', text: '背景色' });
      const row2 = pop.createDiv({ cls: 'rvt-sel-swatches' });
      for (const c of COLORS) item(row2, `<span class="rvt-sw" style="background:${c.bg || 'transparent'}">A</span>`, `背景色：${c.label}`, () => this.color('bg', c));
    }
    pop.style.display = '';
    pop.style.left = `${anchor.offsetLeft}px`;
  }

  editor() {
    const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || (view.getMode && view.getMode() !== 'source')) return null;
    return view.editor;
  }

  run(kind) {
    const ed = this.editor();
    if (!ed) return;
    if (kind === 'clear') applyInline(ed, clearMarks);
    else applyInline(ed, (t, f, to) => toggleMark(t, f, to, MARKS[kind][0], MARKS[kind][1]));
    this.update();
  }

  color(kind, c) {
    const ed = this.editor();
    if (!ed) return;
    const tag = c.key === 'default' ? null : kind === 'color' ? `<span style="color: ${c.css}">` : `<mark style="background: ${c.bg}">`;
    applyInline(ed, (t, f, to) => setColor(t, f, to, kind, tag));
    this.update();
  }

  turn(kind) {
    const ed = this.editor();
    if (!ed) return;
    turnLines(ed, kind);
    this.hide();
  }

  link() {
    const ed = this.editor();
    if (!ed) return;
    const segs = segmentsOf(ed);
    if (segs.length !== 1) return new Notice('リンクは 1 行の中で選んでください');
    const sg = segs[0];
    const label = sg.text.slice(sg.from, sg.to);
    this.hide();
    new TextPrompt(this.plugin.app, 'リンク先（URL かノート名）', 'https://… または ノート名', (target) => {
      const t = String(target || '').trim();
      if (!t) return;
      const link = /^[a-z][a-z0-9+.-]*:/i.test(t) ? `[${label}](${t.replace(/ /g, '%20')})` : t === label ? `[[${t}]]` : `[[${t}|${label}]]`;
      ed.replaceRange(link, { line: sg.line, ch: sg.from }, { line: sg.line, ch: sg.to });
      ed.focus && ed.focus();
    }).open();
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.update(), 30);
  }

  update() {
    if (!this.plugin.settings.selectionToolbar || (Platform.isMobile && !this.plugin.settings.selectionToolbarMobile)) return this.hide();
    const ed = this.editor();
    if (!ed || !ed.somethingSelected()) return this.hide();
    const ds = window.getSelection && window.getSelection();
    let rect = ds && ds.rangeCount ? ds.getRangeAt(0).getBoundingClientRect() : null;
    if (!rect || (!rect.width && !rect.height)) {
      const cm = ed.cm;
      const c = cm && cm.coordsAtPos ? cm.coordsAtPos(cm.state.selection.main.from) : null;
      if (!c) return this.hide();
      rect = { left: c.left, right: c.left + 1, top: c.top, bottom: c.bottom, width: 1, height: c.bottom - c.top };
    }
    if (!this.el) this.build();
    const el = this.el;
    el.style.display = '';
    const w = el.offsetWidth || 420;
    const h = el.offsetHeight || 36;
    let top = rect.top - h - 8;
    if (top < 40) top = rect.bottom + 8;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, rect.left + (rect.width || 0) / 2 - w / 2));
    el.style.top = `${Math.round(top)}px`;
    el.style.left = `${Math.round(left)}px`;
  }

  hide() {
    if (this.el) {
      this.el.style.display = 'none';
      if (this.pop) this.pop.style.display = 'none';
    }
  }

  destroy() {
    clearTimeout(this.timer);
    if (this.el) this.el.remove();
    this.el = null;
  }
}

// ------------------------------------------------------------
// プラグイン本体
// ------------------------------------------------------------
class ResearchVaultTools extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    this.items = buildItems(this);
    this.registerEditorSuggest(new SlashSuggest(this.app, this));
    this.toc = new FloatingToc(this);
    const refresh = () => this.toc.refreshAll();
    this.app.workspace.onLayoutReady(refresh);
    this.registerEvent(this.app.workspace.on('active-leaf-change', refresh));
    this.registerEvent(this.app.workspace.on('layout-change', refresh));
    this.registerEvent(this.app.workspace.on('file-open', refresh));
    this.registerEvent(this.app.metadataCache.on('changed', () => refresh()));
    this.addSettingTab(new SettingsTab(this.app, this));
    this.registerEvent(this.app.workspace.on('editor-paste', (evt, editor, view) => this.onEditorPaste(evt, editor, view)));
    // フォルダのページ（Notion のようにフォルダ名で開く）
    this.setupFolderNotes();
    // カレンダー表示と「新規」ボタン
    this.setupCalendars();
    // 表の列の幅（ドラッグ・ダブルクリック）
    this.setupTableWidths();
    // 段組みのページは読みモードで開く（編集モードでは、カーソルのある段組み全体が記号のままの表示になるため）
    this.registerEvent(this.app.workspace.on('file-open', (f) => this.openColumnsInReading(f)));
    this.addCommand({ id: 'notion-import-html', name: 'Notion の HTML 書き出し（zip）から取り込む（足りないページ・プロパティ・色）', callback: () => this.pickNotionZip() });
    this.addCommand({ id: 'add-calendars-buttons', name: 'このページのデータベースをカレンダーにし、新規ボタンを付ける（Notion のように）', callback: () => this.addCalendarsAndButtons() });
    this.addCommand({ id: 'add-subpage', name: 'このページの下にページを追加（Notion のように）', callback: () => {
      const f = this.app.workspace.getActiveFile && this.app.workspace.getActiveFile();
      if (!f || f.extension !== 'md') return new Notice('ノートを開いてから実行してください');
      this.addSubpage(f);
    } });
    // 文字を選ぶと出る書式バー
    this.selBar = new SelectionToolbar(this);
    this.registerDomEvent(document, 'mouseup', (e) => {
      if (this.selBar.el && this.selBar.el.contains(e.target)) return;
      this.selBar.schedule();
    });
    this.registerDomEvent(document, 'keyup', (e) => {
      if (e.key === 'Escape') return this.selBar.hide();
      if (e.shiftKey || e.key === 'Shift' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a')) this.selBar.schedule();
      else this.selBar.hide();
    });
    this.registerDomEvent(document, 'scroll', () => this.selBar.hide(), { capture: true, passive: true });
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.selBar.hide()));
    this.addCommand({ id: 'notion-fix-note', name: 'Notion から取り込んだこのページを整える（段組み・太字・リンク）', callback: () => this.notionFixCurrentNote() });
    this.addCommand({ id: 'notion-fix-bases', name: 'Notion から取り込んだデータベースが 0 件のときに直す', callback: () => this.fixImportedBasesCommand() });
    this.addCommand({ id: 'notion-fix-folder', name: 'Notion から取り込んだページをすべて整える（90_NotionImport 全体）', callback: () => this.notionFixFolder() });
    this.addCommand({ id: 'details-note', name: 'このノートの <details> を折りたたみにする（中のコードを表示）', callback: () => this.detailsCurrentNote() });
    this.addCommand({ id: 'details-vault', name: '保管庫全体の <details> を折りたたみにする', callback: () => this.detailsWholeVault() });
    this.addCommand({ id: 'latex-note', name: 'このノートの LaTeX（```latex・\\[ \\]）を数式として表示する', callback: () => this.latexCurrentNote() });
    this.addCommand({ id: 'checklist-note', name: 'このノートの「[ ]」「[x]」の行をチェックリストにする', callback: () => this.checklistCurrentNote() });
    this.addCommand({ id: 'convert-urls-note', name: 'このノートの obsidian:// リンクを [[リンク]] に変える', callback: () => this.convertCurrentNote() });
    this.addCommand({ id: 'convert-urls-vault', name: '保管庫全体の obsidian:// リンクを [[リンク]] に変える', callback: () => this.convertWholeVault() });
    this.addCommand({ id: 'new-project', name: '研究テーマを作る', callback: () => this.newProject() });
    this.addCommand({ id: 'add-record', name: '研究記録を追加', callback: () => this.addRecord() });
    this.addCommand({ id: 'assign-note', name: 'このノートを研究テーマに入れる', callback: () => this.assignNote() });
    this.addCommand({ id: 'assign-folder', name: 'このフォルダのノートをまとめて研究テーマに入れる', callback: () => this.assignFolder() });
    if (!Platform.isMobile) {
      this.addCommand({ id: 'pull-ai-logs', name: 'サーバーから AI ログを取得（VPN 接続中）', callback: () => this.pullAiLogs() });
      this.addCommand({ id: 'digest-status', name: '研究テーマの現在地を更新（AI）', callback: () => this.runDigest('status') });
      this.addCommand({ id: 'digest-weekly', name: '週報を作る（AI）', callback: () => this.runDigest('weekly') });
      this.addCommand({ id: 'digest-map', name: '研究マップを更新（AI）', callback: () => this.runDigest('map') });
    }
    this.warnCoreSlash();
  }

  onunload() {
    if (this.toc) this.toc.destroy();
    if (this._fnStyle) this._fnStyle.remove();
    if (this.selBar) this.selBar.destroy();
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.toc.refreshAll();
  }

  // 標準の「スラッシュコマンド」もオンだとメニューが 2 つ出るので知らせる
  warnCoreSlash() {
    try {
      const p = this.app.internalPlugins && this.app.internalPlugins.getPluginById && this.app.internalPlugins.getPluginById('slash-command');
      if (p && p.enabled && this.settings.slashMenu) {
        new Notice('ResearchVault Tools：標準の「スラッシュコマンド」もオンになっています。メニューが重なるので、設定 → コアプラグインでオフにしてください。', 10000);
      }
    } catch {
      /* 内部の仕組みが変わっていても動作には影響しない */
    }
  }

  // --- 「/」メニューから呼ばれる操作 ---
  runTemplate(c) {
    c.editor.replaceRange('', c.start, c.end);
    const ok = this.app.commands && this.app.commands.executeCommandById && this.app.commands.executeCommandById('insert-template');
    if (!ok) new Notice('テンプレートを使うには、設定 → コアプラグイン →「テンプレート」をオンにしてください');
  }

  newPage(c) {
    c.editor.replaceRange('', c.start, c.end);
    const pos = { line: c.start.line, ch: c.start.ch }; // 「/…」を消した場所に入れる
    new TextPrompt(this.app, '新しいページの名前', '例: 条件Aの考察', async (name) => {
      const clean = cleanName(name);
      if (!clean) return;
      const folder = c.file && c.file.parent ? c.file.parent.path : '';
      let path = normalizePath(`${folder && folder !== '/' ? folder + '/' : ''}${clean}.md`);
      for (let n = 1; this.app.vault.getAbstractFileByPath(path); n++) path = normalizePath(`${folder && folder !== '/' ? folder + '/' : ''}${clean} ${n}.md`);
      const file = await this.app.vault.create(path, '');
      const link = this.app.fileManager.generateMarkdownLink(file, c.file ? c.file.path : '');
      c.editor.replaceRange(link, pos);
      c.editor.setCursor({ line: pos.line, ch: pos.ch + link.length });
      new Notice(`「${clean}」を作りました`);
    }).open();
  }

  async pickBase(c) {
    c.editor.replaceRange('', c.start, c.end);
    const pos = { line: c.start.line, ch: c.start.ch }; // 「/…」を消した場所に入れる
    const list = [];
    for (const f of this.app.vault.getFiles().filter((x) => x.extension === 'base')) {
      try {
        const names = viewNamesOf(await this.app.vault.cachedRead(f));
        for (const v of names.length ? names : ['']) list.push({ base: f.basename, view: v, file: f });
      } catch {
        /* 読めないものは飛ばす */
      }
    }
    if (!list.length) return new Notice('データベース（.base）がまだありません');
    new BaseViewPicker(this.app, list, (it) => {
      const text = `![[${it.base}.base${it.view ? '#' + it.view : ''}]]\n`;
      const prefix = c.editor.getLine(pos.line).slice(0, pos.ch).trim() ? '\n' : '';
      c.editor.replaceRange(prefix + text, pos);
      c.editor.setCursor({ line: pos.line + (prefix ? 2 : 1), ch: 0 });
    }).open();
  }

  attachFile(c) {
    c.editor.replaceRange('', c.start, c.end);
    const pos = { line: c.start.line, ch: c.start.ch }; // 「/…」を消した場所に入れる
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.addEventListener('change', async () => {
      const links = [];
      for (const f of Array.from(input.files || [])) {
        if (f.size > 500 * 1024 * 1024) {
          new Notice(`${f.name} は大きすぎます（500MB まで）`);
          continue;
        }
        const name = cleanName(f.name) || 'file';
        const dest = await this.app.fileManager.getAvailablePathForAttachment(name, c.file ? c.file.path : '');
        const file = await this.app.vault.createBinary(dest, await f.arrayBuffer());
        links.push('!' + this.app.fileManager.generateMarkdownLink(file, c.file ? c.file.path : ''));
      }
      if (links.length) c.editor.replaceRange(links.join('\n') + '\n', pos);
    });
    input.click();
  }
}

Object.assign(ResearchVaultTools.prototype, ResearchMixin, UrlMixin, FolderNoteMixin, CalendarMixin, NotionHtmlMixin, TableWidthMixin);

class SettingsTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  display() {
    const { containerEl } = this;
    containerEl.empty();
    const p = this.plugin;
    new Setting(containerEl).setName('「/」メニュー').setDesc('空の行やスペースのあとで「/」を打つと、見出し・表・コールアウトなどを選べるメニューを出す').addToggle((t) =>
      t.setValue(p.settings.slashMenu).onChange(async (v) => {
        p.settings.slashMenu = v;
        await p.saveSettings();
      })
    );
    new Setting(containerEl).setName('右側の目次').setDesc('見出しの一覧を右端に出す。マウスを乗せる（スマホはタップ）と開き、クリックで移動').addToggle((t) =>
      t.setValue(p.settings.toc).onChange(async (v) => {
        p.settings.toc = v;
        await p.saveSettings();
      })
    );
    new Setting(containerEl).setName('目次を出す見出しの数').setDesc('この数以上の見出しがあるときだけ目次を出す').addSlider((sl) =>
      sl
        .setLimits(1, 10, 1)
        .setValue(p.settings.tocMinHeadings)
        .setDynamicTooltip()
        .onChange(async (v) => {
          p.settings.tocMinHeadings = v;
          await p.saveSettings();
        })
    );
    new Setting(containerEl).setName('スマホでは目次を出さない').setDesc('画面が狭いときに本文と重なる場合はオン').addToggle((t) =>
      t.setValue(p.settings.tocHideOnMobile).onChange(async (v) => {
        p.settings.tocHideOnMobile = v;
        await p.saveSettings();
      })
    );
    new Setting(containerEl).setName('フォルダ名をクリックしたら、そのフォルダのページを開く').setDesc('Notion のように。フォルダの中の同じ名前のノート（例: 月・週間予定/月・週間予定.md）をページとして開き、一覧からは隠します。▸ では開閉だけ').addToggle((t) =>
      t.setValue(p.settings.folderNotes).onChange(async (v) => {
        p.settings.folderNotes = v;
        await p.saveSettings();
        p.refreshFolderNoteCss();
      })
    );
    new Setting(containerEl).setName('文字を選んだときに書式のバーを出す').setDesc('文字色・背景色・太字・斜体・下線・取り消し線・コード・数式・リンク・書式の解除・ブロックの変換').addToggle((t) =>
      t.setValue(p.settings.selectionToolbar).onChange(async (v) => {
        p.settings.selectionToolbar = v;
        await p.saveSettings();
      })
    );
    new Setting(containerEl).setName('スマホでも書式のバーを出す').setDesc('スマホ標準の選択メニューと重なることがあるので、既定はオフ').addToggle((t) =>
      t.setValue(p.settings.selectionToolbarMobile).onChange(async (v) => {
        p.settings.selectionToolbarMobile = v;
        await p.saveSettings();
      })
    );
    new Setting(containerEl).setName('段組みのページは読みモードで開く').setDesc('Notion から取り込んだ段組みのページ（日記・予定表など）を、開いたときに読みモードで表示します。編集するときは ⌘E で切り替えます').addToggle((t) =>
      t.setValue(p.settings.columnsReading).onChange(async (v) => {
        p.settings.columnsReading = v;
        await p.saveSettings();
      })
    );
    new Setting(containerEl).setName('貼り付けた <details> を折りたたみにする').setDesc('HTML の折りたたみの中は Markdown が表示されないため、Obsidian の折りたたみ（> [!note]-）に変えます').addToggle((t) =>
      t.setValue(p.settings.pasteDetails).onChange(async (v) => {
        p.settings.pasteDetails = v;
        await p.saveSettings();
      })
    );
    new Setting(containerEl).setName('貼り付けた LaTeX を数式として表示する').setDesc('```latex のブロックや \\[ … \\]・\\( … \\) を $$ … $$・$ … $ に変えます').addToggle((t) =>
      t.setValue(p.settings.pasteLatex).onChange(async (v) => {
        p.settings.pasteLatex = v;
        await p.saveSettings();
      })
    );
    new Setting(containerEl).setName('貼り付けた「[ ]」「[x]」の行をチェックリストにする').setDesc('ほかのアプリでコピーしたチェックリストが、Obsidian のチェックボックスになります').addToggle((t) =>
      t.setValue(p.settings.pasteChecklist).onChange(async (v) => {
        p.settings.pasteChecklist = v;
        await p.saveSettings();
      })
    );
    new Setting(containerEl).setName('貼り付けた obsidian:// のリンクを [[リンク]] に変える').setDesc('「Obsidian URL をコピー」で取った URL を貼ると、ノートへのリンクになります（名前を変えても追従）').addToggle((t) =>
      t.setValue(p.settings.convertObsidianUrls).onChange(async (v) => {
        p.settings.convertObsidianUrls = v;
        await p.saveSettings();
      })
    );
    if (containerEl.createEl) containerEl.createEl('h3', { text: '研究テーマ・週報' });
    new Setting(containerEl).setName('研究記録を作るフォルダ').addText((t) =>
      t.setValue(p.settings.recordFolder).onChange(async (v) => {
        p.settings.recordFolder = v.trim() || '10_Research/Records';
        await p.saveSettings();
      })
    );
    new Setting(containerEl).setName('mdlog の場所（Mac）').setDesc('空欄なら、保管庫の隣の md_reader/tools/mdlog.py を使う').addText((t) =>
      t.setPlaceholder('/Users/…/md_reader/tools/mdlog.py').setValue(p.settings.mdlogPath).onChange(async (v) => {
        p.settings.mdlogPath = v.trim();
        await p.saveSettings();
      })
    );
    new Setting(containerEl).setName('Python（Mac）').setDesc('ふつうは python3 のまま').addText((t) =>
      t.setValue(p.settings.pythonPath).onChange(async (v) => {
        p.settings.pythonPath = v.trim() || 'python3';
        await p.saveSettings();
      })
    );
  }
}

module.exports = ResearchVaultTools;
// テスト用
module.exports._test = { buildItems, filterItems, insertBlock, insertInline, viewNamesOf, insideFence, SlashSuggest, FloatingToc, linkNames, PROJECT_TEMPLATE, RECORD_TEMPLATE, convertObsidianUrls, convertLatex, convertDetails, notionCleanup, addRecentView, baseLabel, fixInlineMarks, folderNotePath, isFolderNote, folderNoteCss, cssString, parseBlockArgs, dateKeyOf, monthCells, detectDateProp, baseLinkFilter, fillName, addCalendarsAndButtonsText, hasColumnsLayout, tableSignature, applyTableWidths, parseHtml, readNotionPage, applyNotionColors, readZip, notionDate, notionSplitName, yamlFrontmatter, checkItemsOf, checklistFromPlain, checklistFromMarkdown, toggleMark, setColor, clearMarks, applyInline, turnLines, segmentsOf, SelectionToolbar };
