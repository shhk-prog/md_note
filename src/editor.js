// エディタの設定（CodeMirror 6）：見た目・ライブプレビュー・スラッシュコマンド
import { EditorView, keymap, drawSelection, placeholder, Decoration, ViewPlugin, WidgetType } from '@codemirror/view';
import { EditorState, EditorSelection } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { syntaxHighlighting, HighlightStyle, syntaxTree } from '@codemirror/language';
import { autocompletion, startCompletion } from '@codemirror/autocomplete';
import { search, searchKeymap } from '@codemirror/search';
import { tags as t } from '@lezer/highlight';
import { blockHandles, blockKeymap } from './blocks.js';
import { parseWikiTarget } from '../lib/links.mjs';

// ------------------------------------------------------------
// 保管庫とのつなぎ（renderer.js が setEditorContext で渡す）
//   getPath() / resolve(target, kind) / openLink(target, opts) / noteNames()
//   renderEmbed(dom, target, sub, source, onResize) / saveImage(file)
//   pickTemplate() / templateNames() / insertTemplate(name) / baseViews()
//   createPage() / pickBaseView() / pickAttachment()
// ------------------------------------------------------------
let ctx = {};
export function setEditorContext(c) {
  ctx = { ...ctx, ...c };
}

// frontmatter（先頭の --- ～ ---）の終わりの位置。無ければ 0
const fmCache = new WeakMap();
export function frontmatterEnd(state) {
  const doc = state.doc;
  if (fmCache.has(doc)) return fmCache.get(doc);
  let end = 0;
  if (doc.lines > 1 && /^---\s*$/.test(doc.line(1).text)) {
    for (let i = 2; i <= Math.min(doc.lines, 500); i++) {
      if (/^---\s*$/.test(doc.line(i).text)) {
        end = doc.line(i).to;
        break;
      }
    }
  }
  fmCache.set(doc, end);
  return end;
}

// ------------------------------------------------------------
// 見た目（Markdown のハイライト）
// ------------------------------------------------------------
const mdHighlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.85em', fontWeight: '700', lineHeight: '1.3' },
  { tag: t.heading2, fontSize: '1.55em', fontWeight: '700', lineHeight: '1.3' },
  { tag: t.heading3, fontSize: '1.3em', fontWeight: '650' },
  { tag: t.heading4, fontSize: '1.15em', fontWeight: '650' },
  { tag: [t.heading5, t.heading6], fontSize: '1.05em', fontWeight: '650' },
  { tag: t.strong, fontWeight: '700', color: 'var(--text-strong)' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through', color: 'var(--muted)' },
  { tag: t.link, color: 'var(--accent)', textDecoration: 'underline' },
  { tag: t.url, color: 'var(--muted)' },
  { tag: t.monospace, fontFamily: 'var(--mono)', class: 'cm-inline-code' },
  { tag: t.quote, color: 'var(--muted)' },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: 'var(--faint)' },
  // コードブロック内の言語ハイライト
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: 'var(--code-keyword)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--code-string)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--faint)', fontStyle: 'italic' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--code-number)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--code-func)' },
  { tag: [t.typeName, t.className, t.tagName], color: 'var(--code-type)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--code-prop)' },
]);

// ------------------------------------------------------------
// ライブプレビュー：カーソルのない行では記号を隠して整形表示
// ------------------------------------------------------------
class BulletWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-bullet';
    s.textContent = '•';
    return s;
  }
}

class HrWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-hr';
    return s;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(checked, pos) {
    super();
    this.checked = checked;
    this.pos = pos;
  }
  eq(other) { return other.checked === this.checked && other.pos === this.pos; }
  toDOM(view) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-task';
    box.checked = this.checked;
    box.addEventListener('mousedown', (e) => {
      e.preventDefault();
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? ' ' : 'x' } });
    });
    return box;
  }
}

// ![[...]] の埋め込み（画像・データベース・ノート）
class EmbedWidget extends WidgetType {
  constructor(target, sub, source) {
    super();
    this.target = target;
    this.sub = sub;
    this.source = source;
  }
  eq(o) {
    return o.target === this.target && o.sub === this.sub && o.source === this.source;
  }
  toDOM(view) {
    const d = document.createElement('div');
    d.className = 'cm-embed';
    d._cleanup = ctx.renderEmbed ? ctx.renderEmbed(d, this.target, this.sub, this.source, () => view.requestMeasure()) : null;
    return d;
  }
  destroy(dom) {
    if (typeof dom._cleanup === 'function') dom._cleanup();
  }
  ignoreEvent() {
    return true; // 中の表やボードを操作できるように
  }
  get estimatedHeight() {
    return 160;
  }
}

const hideMark = Decoration.replace({});
const fmLine = Decoration.line({ class: 'cm-frontmatter' });
const WIKI_RE = /(!?)\[\[([^\[\]\n]+?)\]\]/g;

function wikiDecorations(view, activeLines, fmEnd, decos) {
  const { state } = view;
  const seen = new Set();
  const source = ctx.getPath ? ctx.getPath() : '';
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = state.doc.lineAt(pos);
      pos = line.to + 1;
      if (seen.has(line.number) || line.to <= fmEnd || !line.text.includes('[[')) continue;
      seen.add(line.number);
      const active = activeLines.has(line.number);
      for (const m of line.text.matchAll(WIKI_RE)) {
        const start = line.from + m.index;
        const end = start + m[0].length;
        if (insideCode(state, start + 1)) continue;
        const embed = m[1] === '!';
        const { target, sub, alias } = parseWikiTarget(m[2]);
        const attrs = { 'data-target': target, 'data-sub': sub || '' };
        if (active) {
          decos.push(Decoration.mark({ class: 'cm-wikilink cm-wikilink-active', attributes: attrs }).range(start, end));
          continue;
        }
        if (embed && ctx.renderEmbed && line.text.trim() === m[0]) {
          decos.push(Decoration.replace({ widget: new EmbedWidget(target, sub, source) }).range(start, end));
          continue;
        }
        const resolved = ctx.resolve ? ctx.resolve(target) : true;
        const cls = 'cm-wikilink' + (resolved ? '' : ' cm-wikilink-unresolved');
        const open = start + (embed ? 3 : 2);
        const close = end - 2;
        if (alias) {
          const bar = start + (embed ? 3 : 2) + m[2].indexOf('|');
          decos.push(hideMark.range(start, bar + 1));
          if (bar + 1 < close) decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(bar + 1, close));
        } else {
          decos.push(hideMark.range(start, open));
          if (open < close) decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(open, close));
        }
        decos.push(hideMark.range(close, end));
      }
    }
  }
}

// カーソル位置にあるリンク（[[...]] または [..](..)）
function linkAt(state, pos) {
  const line = state.doc.lineAt(pos);
  const off = pos - line.from;
  for (const m of line.text.matchAll(WIKI_RE)) {
    if (off >= m.index && off <= m.index + m[0].length) {
      const t = parseWikiTarget(m[2]);
      return { kind: 'wiki', target: t.target, sub: t.sub };
    }
  }
  for (const m of line.text.matchAll(/!?\[[^\]\n]*\]\(([^)\s]+)\)/g)) {
    if (off >= m.index && off <= m.index + m[0].length) {
      const href = m[1];
      if (/^https?:/i.test(href)) return { kind: 'url', target: href };
      const h = href.indexOf('#');
      let target = h >= 0 ? href.slice(0, h) : href;
      try {
        target = decodeURIComponent(target);
      } catch {
        /* そのまま */
      }
      return { kind: 'md', target, sub: h >= 0 ? href.slice(h + 1) : null };
    }
  }
  return null;
}

const linkHandlers = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (e.button !== 0) return false;
    const link = e.target && e.target.closest ? e.target.closest('.cm-wikilink') : null;
    if (link && ctx.openLink && (e.metaKey || !link.classList.contains('cm-wikilink-active'))) {
      e.preventDefault();
      ctx.openLink(link.dataset.target, { sub: link.dataset.sub || null, newTab: e.metaKey });
      return true;
    }
    if (e.metaKey && ctx.openLink) {
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      const hit = pos == null ? null : linkAt(view.state, pos);
      if (hit) {
        e.preventDefault();
        if (hit.kind === 'url') window.open(hit.target);
        else ctx.openLink(hit.target, { sub: hit.sub, kind: hit.kind, newTab: true });
        return true;
      }
    }
    return false;
  },
  // 画像を貼り付けたら添付フォルダに保存して ![[...]] を入れる
  paste(e, view) {
    const files = [...((e.clipboardData && e.clipboardData.files) || [])].filter((f) => /^image\//.test(f.type));
    if (!files.length || !ctx.saveImage) return false;
    e.preventDefault();
    (async () => {
      for (const f of files) {
        const link = await ctx.saveImage(f);
        if (link) view.dispatch(view.state.replaceSelection(link + '\n'));
      }
    })();
    return true;
  },
});
const codeLine = Decoration.line({ class: 'cm-codeblock' });
const quoteLine = Decoration.line({ class: 'cm-quote-line' });

function buildDecorations(view) {
  const { state } = view;
  const decos = [];
  const activeLines = new Set();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let i = a; i <= b; i++) activeLines.add(i);
  }
  const isActive = (pos) => activeLines.has(state.doc.lineAt(pos).number);
  const withSpace = (to) => (state.doc.sliceString(to, to + 1) === ' ' ? to + 1 : to);
  const tree = syntaxTree(state);
  const fmEnd = frontmatterEnd(state);
  if (fmEnd > 0) {
    const last = state.doc.lineAt(fmEnd).number;
    for (let i = 1; i <= last; i++) decos.push(fmLine.range(state.doc.line(i).from));
  }

  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter: (node) => {
        const name = node.name;
        if (fmEnd > 0 && node.from < fmEnd && node.to <= fmEnd + 1 && name !== 'Document') return false;
        if (name === 'FencedCode' || name === 'Blockquote') {
          const deco = name === 'FencedCode' ? codeLine : quoteLine;
          const start = Math.max(node.from, from);
          const end = Math.min(node.to, to);
          let line = state.doc.lineAt(start);
          for (;;) {
            decos.push(deco.range(line.from));
            if (line.to >= end || line.number >= state.doc.lines) break;
            line = state.doc.line(line.number + 1);
          }
          return name === 'FencedCode' ? false : undefined;
        }
        if (isActive(node.from)) return;

        switch (name) {
          case 'HeaderMark': {
            const parent = node.node.parent;
            if (parent && parent.name.startsWith('SetextHeading')) return;
            decos.push(hideMark.range(node.from, withSpace(node.to)));
            break;
          }
          case 'EmphasisMark':
          case 'StrikethroughMark':
            decos.push(hideMark.range(node.from, node.to));
            break;
          case 'CodeMark':
            if (node.node.parent && node.node.parent.name === 'InlineCode') {
              decos.push(hideMark.range(node.from, node.to));
            }
            break;
          case 'QuoteMark':
            decos.push(hideMark.range(node.from, withSpace(node.to)));
            break;
          case 'ListMark': {
            const next = node.node.nextSibling;
            const list = node.node.parent && node.node.parent.parent;
            if (next && next.name === 'Task') {
              decos.push(hideMark.range(node.from, withSpace(node.to)));
            } else if (list && list.name === 'BulletList') {
              decos.push(Decoration.replace({ widget: new BulletWidget() }).range(node.from, node.to));
            }
            break;
          }
          case 'TaskMarker': {
            const checked = /x/i.test(state.doc.sliceString(node.from, node.to));
            decos.push(Decoration.replace({ widget: new CheckboxWidget(checked, node.from) }).range(node.from, node.to));
            break;
          }
          case 'HorizontalRule':
            decos.push(Decoration.replace({ widget: new HrWidget() }).range(node.from, node.to));
            break;
        }
      },
    });
  }
  wikiDecorations(view, activeLines, fmEnd, decos);
  return Decoration.set(decos, true);
}

const livePreview = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = buildDecorations(view);
    }
    update(u) {
      if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged ||
          syntaxTree(u.startState) !== syntaxTree(u.state)) {
        this.decorations = buildDecorations(u.view);
      }
    }
  },
  { decorations: (v) => v.decorations }
);

// ------------------------------------------------------------
// スラッシュコマンド（Notion 風）
// ------------------------------------------------------------
function insertBlock(view, from, to, text, sel = [text.length, text.length]) {
  const line = view.state.doc.lineAt(from);
  const before = view.state.doc.sliceString(line.from, from);
  let insert = text;
  let offset = 0;
  if (before.trim() !== '') {
    insert = '\n' + text;
    offset = 1;
  }
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.single(from + offset + sel[0], from + offset + sel[1]),
    scrollIntoView: true,
  });
}

function insertInline(view, from, to, text, sel = [text.length, text.length]) {
  view.dispatch({
    changes: { from, to, insert: text },
    selection: EditorSelection.single(from + sel[0], from + sel[1]),
  });
}

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const TABLE = '| 列1 | 列2 | 列3 |\n| --- | --- | --- |\n|  |  |  |\n';

// 「/」メニューの項目。sec は表示する分類（Notion の Suggested / Basic blocks のようなもの）
const SEC = {
  suggest: { name: 'おすすめ', rank: 0 },
  basic: { name: '基本ブロック', rank: 1 },
  callout: { name: 'コールアウト', rank: 2 },
  media: { name: 'コード・数式・メディア', rank: 3 },
  vault: { name: 'ページ・データベース', rank: 4 },
  inline: { name: '文字・日付', rank: 5 },
};
const callout = (type, label, keys) => ({
  sec: 'callout', icon: { note: '✎', tip: '💡', warning: '⚠', important: '❗', question: '?', todo: '☐', success: '✓', danger: '⛔' }[type] || '!',
  label, hint: `> [!${type}]`, keys: [type, 'callout', 'こーるあうと', 'コールアウト', ...keys],
  run: (v, f, t) => insertBlock(v, f, t, `> [!${type}] ${label}\n> `),
});
const SLASH_ITEMS = [
  // おすすめ（何も打っていないときに一番上に出る）
  { sec: 'suggest', only: 'empty', icon: '📄', label: 'テンプレートから…', hint: '⌥⌘T', keys: [], run: (v, f, t) => { v.dispatch({ changes: { from: f, to: t } }); if (ctx.pickTemplate) ctx.pickTemplate(); } },
  { sec: 'suggest', only: 'empty', icon: '＋', label: '新しいページ', hint: 'ページを作ってリンク', keys: [], run: (v, f, t) => newPage(v, f, t) },
  { sec: 'suggest', only: 'empty', icon: '▦', label: 'データベースを埋め込む…', hint: '表・ボード', keys: [], run: (v, f, t) => pickBase(v, f, t) },
  { sec: 'suggest', only: 'empty', icon: '{}', label: 'コード', hint: '```', keys: [], run: (v, f, t) => insertBlock(v, f, t, '```\n\n```', [3, 3]) },
  { sec: 'suggest', only: 'empty', icon: '—', label: '区切り線', hint: '---', keys: [], run: (v, f, t) => insertBlock(v, f, t, '---\n') },
  // 基本ブロック
  { sec: 'basic', icon: 'T', label: 'テキスト', hint: '', keys: ['text', 'p', 'tekisuto', 'てきすと', 'テキスト', '本文'], run: (v, f, t) => insertBlock(v, f, t, '') },
  { sec: 'basic', icon: 'H1', label: '見出し1', hint: '#', keys: ['h1', 'heading1', 'midashi1', 'みだし1', '見出し1'], run: (v, f, t) => insertBlock(v, f, t, '# ') },
  { sec: 'basic', icon: 'H2', label: '見出し2', hint: '##', keys: ['h2', 'heading2', 'midashi2', 'みだし2', '見出し2'], run: (v, f, t) => insertBlock(v, f, t, '## ') },
  { sec: 'basic', icon: 'H3', label: '見出し3', hint: '###', keys: ['h3', 'heading3', 'midashi3', 'みだし3', '見出し3'], run: (v, f, t) => insertBlock(v, f, t, '### ') },
  { sec: 'basic', icon: 'H4', label: '見出し4', hint: '####', keys: ['h4', 'heading4', 'midashi4', 'みだし4', '見出し4'], run: (v, f, t) => insertBlock(v, f, t, '#### ') },
  { sec: 'basic', icon: '•', label: '箇条書きリスト', hint: '-', keys: ['bullet', 'list', 'ul', 'kajo', 'かじょう', '箇条書き', 'リスト'], run: (v, f, t) => insertBlock(v, f, t, '- ') },
  { sec: 'basic', icon: '1.', label: '番号付きリスト', hint: '1.', keys: ['number', 'ol', 'numbered', 'bango', 'ばんごう', '番号', 'リスト'], run: (v, f, t) => insertBlock(v, f, t, '1. ') },
  { sec: 'basic', icon: '☑', label: 'チェックリスト', hint: '- [ ]', keys: ['todo', 'task', 'check', 'tasuku', 'ちぇっく', 'チェック', 'タスク'], run: (v, f, t) => insertBlock(v, f, t, '- [ ] ') },
  { sec: 'basic', icon: '▸', label: 'トグル', hint: '開閉できるブロック', keys: ['toggle', 'details', 'toguru', 'とぐる', 'トグル', '折りたたみ'], run: (v, f, t) => insertBlock(v, f, t, '<details>\n<summary>タイトル</summary>\n\n中身\n\n</details>\n', [19, 23]) },
  { sec: 'basic', icon: '❝', label: '引用', hint: '>', keys: ['quote', 'blockquote', 'inyo', 'いんよう', '引用'], run: (v, f, t) => insertBlock(v, f, t, '> ') },
  { sec: 'basic', icon: '—', label: '区切り線', hint: '---', keys: ['hr', 'divider', 'line', 'kugiri', 'くぎり', '区切り', '線'], run: (v, f, t) => insertBlock(v, f, t, '---\n') },
  { sec: 'basic', icon: '▤', label: '表', hint: '3列の表', keys: ['table', 'hyo', 'ひょう', '表', 'テーブル'], run: (v, f, t) => insertBlock(v, f, t, TABLE, [2, 4]) },
  // コールアウト
  callout('note', 'メモ', ['memo', 'めも', 'メモ']),
  callout('tip', 'ヒント', ['hint', 'ひんと', 'ヒント']),
  callout('important', '重要', ['juyo', 'じゅうよう', '重要']),
  callout('warning', '注意', ['caution', 'chui', 'ちゅうい', '注意']),
  callout('question', '疑問', ['q', 'gimon', 'ぎもん', '疑問', '質問']),
  callout('todo', 'やること', ['yarukoto', 'やること']),
  // コード・数式・メディア
  { sec: 'media', icon: '{}', label: 'コードブロック', hint: '```', keys: ['code', 'codeblock', 'kodo', 'こーど', 'コード'], run: (v, f, t) => insertBlock(v, f, t, '```\n\n```', [3, 3]) },
  { sec: 'media', icon: 'Py', label: 'コード（Python）', hint: '```python', keys: ['python', 'py', 'paison', 'ぱいそん', 'パイソン'], run: (v, f, t) => insertBlock(v, f, t, '```python\n\n```', [10, 10]) },
  { sec: 'media', icon: '$', label: '数式ブロック', hint: '$$', keys: ['math', 'latex', 'tex', 'equation', 'sushiki', 'すうしき', '数式'], run: (v, f, t) => insertBlock(v, f, t, '$$\n\n$$\n', [3, 3]) },
  { sec: 'media', icon: '🖼', label: '画像・ファイルを添付…', hint: 'Mac から選ぶ', keys: ['image', 'img', 'file', 'pdf', 'gazo', 'がぞう', '画像', 'ファイル', '添付'], run: (v, f, t) => attachFile(v, f, t) },
  // ページ・データベース
  { sec: 'vault', icon: '[[', label: 'ノートへのリンク', hint: '[[', keys: ['wiki', 'note', 'link', 'noto', 'のーと', 'ノート', 'リンク'], run: (v, f, t) => { insertInline(v, f, t, '[[]]', [2, 2]); startCompletion(v); } },
  { sec: 'vault', icon: '＋', label: '新しいページ', hint: 'ページを作ってリンク', keys: ['page', 'subpage', 'peji', 'ぺーじ', 'ページ', '子ページ'], run: (v, f, t) => newPage(v, f, t) },
  { sec: 'vault', icon: '▦', label: 'データベースを埋め込む…', hint: '表・ボード', keys: ['db', 'database', 'base', 'でーたべーす', 'データベース', 'ボード', 'board'], run: (v, f, t) => pickBase(v, f, t) },
  { sec: 'vault', icon: '📄', label: 'テンプレートから…', hint: '⌥⌘T', keys: ['template', 'tenpure', 'てんぷれ', 'テンプレート', 'ひながた', '雛形'], run: (v, f, t) => { v.dispatch({ changes: { from: f, to: t } }); if (ctx.pickTemplate) ctx.pickTemplate(); } },
  // 文字・日付
  { sec: 'inline', icon: 'B', label: '太字', hint: '**', keys: ['bold', 'strong', 'futoji', 'ふとじ', '太字'], run: (v, f, t) => insertInline(v, f, t, '****', [2, 2]) },
  { sec: 'inline', icon: '==', label: 'ハイライト', hint: '==', keys: ['highlight', 'mark', 'maaka', 'まーかー', 'ハイライト', 'マーカー'], run: (v, f, t) => insertInline(v, f, t, '====', [2, 2]) },
  { sec: 'inline', icon: '🔗', label: 'Web リンク', hint: '[テキスト](URL)', keys: ['link', 'url', 'rinku', 'りんく', 'リンク'], run: (v, f, t) => insertInline(v, f, t, '[](https://)', [1, 1]) },
  { sec: 'inline', icon: '$', label: 'インライン数式', hint: '$x$', keys: ['math', 'inline', 'sushiki', 'すうしき', '数式'], run: (v, f, t) => insertInline(v, f, t, '$$', [1, 1]) },
  { sec: 'inline', icon: '📅', label: '今日の日付', hint: today(), keys: ['date', 'today', 'hiduke', 'kyou', 'きょう', 'ひづけ', '日付', '今日'], run: (v, f, t) => insertInline(v, f, t, today()) },
  { sec: 'inline', icon: '🕒', label: '現在の日時', hint: 'YYYY-MM-DD HH:mm', keys: ['now', 'time', 'jikoku', 'じこく', '時刻', '時間', '日時'], run: (v, f, t) => insertInline(v, f, t, nowStamp()) },
];

function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${today()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 「/新しいページ」：名前を聞いてノートを作り、[[リンク]] を入れる
async function newPage(view, from, to) {
  view.dispatch({ changes: { from, to } });
  if (!ctx.createPage) return;
  const link = await ctx.createPage();
  if (link) view.dispatch(view.state.replaceSelection(link));
}

// 「/データベースを埋め込む…」：一覧から選んで ![[x.base#ビュー]] を入れる
async function pickBase(view, from, to) {
  view.dispatch({ changes: { from, to } });
  if (!ctx.pickBaseView) return;
  const text = await ctx.pickBaseView();
  if (!text) return;
  const pos = view.state.selection.main.head;
  insertBlock(view, pos, pos, text + '\n');
}

// 「/画像・ファイルを添付…」：Mac のファイルを選んで添付フォルダに取り込む
async function attachFile(view, from, to) {
  view.dispatch({ changes: { from, to } });
  if (!ctx.pickAttachment) return;
  const links = await ctx.pickAttachment();
  if (links && links.length) view.dispatch(view.state.replaceSelection(links.join('\n') + '\n'));
}

function insideCode(state, pos) {
  for (let n = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (n.name === 'FencedCode' || n.name === 'CodeBlock' || n.name === 'InlineCode') return true;
  }
  return false;
}

// 保管庫の中身から作る項目（テンプレート・データベースの埋め込み）。何か打ったときだけ出す
function dynamicSlashItems(query) {
  if (!query) return [];
  const out = [];
  for (const name of ctx.templateNames ? ctx.templateNames() : []) {
    out.push({
      sec: 'vault',
      only: 'query',
      icon: '📄',
      label: `テンプレート: ${name}`,
      hint: '',
      keys: [name, 'template', 'テンプレート', 'てんぷれ'],
      run: (v, f, t) => {
        v.dispatch({ changes: { from: f, to: t } });
        if (ctx.insertTemplate) ctx.insertTemplate(name);
      },
    });
  }
  for (const b of ctx.baseViews ? ctx.baseViews() : []) {
    out.push({
      sec: 'vault',
      only: 'query',
      icon: '▦',
      label: `データベース: ${b.base} / ${b.view}`,
      hint: '',
      keys: [b.base, b.view, 'db', 'database', 'でーたべーす', 'データベース', '表', 'ボード', 'board', 'table'],
      run: (v, f, t) => insertBlock(v, f, t, `![[${b.base}.base#${b.view}]]\n`),
    });
  }
  return out;
}

// [[ と打つとノート名の候補を出す
function wikiCompletions(context) {
  if (!ctx.noteNames) return null;
  const line = context.state.doc.lineAt(context.pos);
  const before = line.text.slice(0, context.pos - line.from);
  const m = /\[\[([^\[\]|#\n]*)$/.exec(before);
  if (!m || insideCode(context.state, context.pos)) return null;
  const from = context.pos - m[1].length;
  const hasClose = context.state.sliceDoc(context.pos, context.pos + 2) === ']]';
  return {
    from,
    validFor: /^[^\[\]|#\n]*$/,
    options: ctx.noteNames().map((n) => ({
      label: n.name,
      detail: n.detail,
      icon: n.icon || '',
      apply: (view, _c, f, t) => {
        const ins = n.insert + (hasClose ? '' : ']]');
        view.dispatch({ changes: { from: f, to: t, insert: ins }, selection: { anchor: f + ins.length + (hasClose ? 2 : 0) } });
      },
    })),
  };
}

function slashCompletions(context) {
  const line = context.state.doc.lineAt(context.pos);
  const before = line.text.slice(0, context.pos - line.from);
  const m = /(?:^|\s)\/([^\s/]*)$/.exec(before);
  if (!m || insideCode(context.state, context.pos)) return null;
  const query = m[1].toLowerCase();
  const from = context.pos - m[1].length - 1;
  // ラベル・キーワードに加え、Markdown 記法そのもの（#, ##, -, > など）でも絞り込める
  const syntaxOf = (it) => (it.hint || '').split(' ')[0];
  const all = [...SLASH_ITEMS, ...dynamicSlashItems(query)];
  const items = all.filter((it) => {
    if (!query) return it.only !== 'query';
    if (it.only === 'empty') return false;
    return (
      it.label.toLowerCase().includes(query) ||
      (it.hint || '').toLowerCase().includes(query) ||
      it.keys.some((k) => k.toLowerCase().includes(query))
    );
  });
  if (!items.length) return null;
  // 記法がぴったり一致したもの（"##" など）を先頭に
  const exact = query ? items.filter((it) => syntaxOf(it) === query) : [];
  const ordered = [...exact, ...items.filter((it) => !exact.includes(it))];
  return {
    from,
    filter: false,
    options: ordered.map((it, i) => ({
      label: it.label,
      detail: it.hint,
      icon: it.icon,
      section: exact.includes(it) ? { name: '一致', rank: -1 } : SEC[it.sec] || SEC.basic,
      boost: -Math.min(i, 99), // 並び順を保つ
      apply: (view, _c, f, to) => it.run(view, f, to),
    })),
  };
}

// ⌘B / ⌘I で選択範囲を囲む
function wrapWith(marker) {
  return (view) => {
    view.dispatch(
      view.state.changeByRange((range) => {
        const text = view.state.sliceDoc(range.from, range.to);
        const insert = marker + text + marker;
        return {
          changes: { from: range.from, to: range.to, insert },
          range: range.empty
            ? EditorSelection.cursor(range.from + marker.length)
            : EditorSelection.range(range.from + marker.length, range.to + marker.length),
        };
      })
    );
    return true;
  };
}

export function createState(doc, onUpdate) {
  return EditorState.create({
    doc,
    extensions: [
      history(),
      drawSelection(),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off' }),
      markdown({ base: markdownLanguage, codeLanguages: languages }),
      syntaxHighlighting(mdHighlight),
      livePreview,
      autocompletion({
        override: [slashCompletions, wikiCompletions],
        icons: false,
        maxRenderedOptions: 80,
        addToOptions: [
          {
            position: 20,
            render: (c) => {
              const s = document.createElement('span');
              s.className = 'slash-icon';
              s.textContent = c.icon || '';
              return s;
            },
          },
        ],
      }),
      search({ top: true }),
      blockHandles,
      linkHandlers,
      keymap.of([
        ...blockKeymap,
        { key: 'Mod-b', run: wrapWith('**') },
        { key: 'Mod-i', run: wrapWith('*') },
        ...searchKeymap,
        ...historyKeymap,
        ...defaultKeymap,
        indentWithTab,
      ]),
      placeholder('「/」で見出し・表・テンプレート、「[[」でほかのノートへのリンク'),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && onUpdate) onUpdate(u);
      }),
    ],
  });
}

