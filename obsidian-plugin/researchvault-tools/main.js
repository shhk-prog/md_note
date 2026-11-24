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

const DEFAULTS = { slashMenu: true, toc: true, tocMinHeadings: 2, tocHideOnMobile: false, mdlogPath: '', pythonPath: 'python3', recordFolder: '10_Research/Records', pullCommandPath: '' };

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
      return new Notice('取得ボタンがまだありません。ターミナルで一度だけ\nmdlog schedule --manual --host user@gpu-server --project myproj\nを実行してください', 15000);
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

Object.assign(ResearchVaultTools.prototype, ResearchMixin);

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
module.exports._test = { buildItems, filterItems, insertBlock, insertInline, viewNamesOf, insideFence, SlashSuggest, FloatingToc, linkNames, PROJECT_TEMPLATE, RECORD_TEMPLATE };
