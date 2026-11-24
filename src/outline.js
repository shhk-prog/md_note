// 右側の目次（Notion と同じく、普段は細い線だけ。マウスを乗せると見出しの一覧が開き、クリックでその場所へ）
import { EditorView } from '@codemirror/view';
import { extractHeadings } from '../lib/outline.mjs';
import { el } from './ui.js';

let ctx = null; // { view, isReading(), previewEl, enabled() }
let headings = [];
let activeIndex = -1;
let timer = null;
const box = () => document.getElementById('outline');
// 埋め込んだノートの見出しは数えない（閲覧モードの直下の見出しだけ）
const HSEL = ':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6';

export function initOutline(c) {
  ctx = c;
  const b = box();
  b.addEventListener('mouseenter', () => b.classList.add('open'));
  b.addEventListener('mouseleave', () => b.classList.remove('open'));
  ctx.view.scrollDOM.addEventListener('scroll', () => requestAnimationFrame(updateActive), { passive: true });
  ctx.previewEl.addEventListener('scroll', () => requestAnimationFrame(updateActive), { passive: true });
}

// 本文が変わったら呼ぶ（入力中は少し待ってからまとめて更新）
export function refreshOutline(text, { immediate = false } = {}) {
  clearTimeout(timer);
  const run = () => {
    headings = text === null ? [] : extractHeadings(text);
    render();
  };
  if (immediate) run();
  else timer = setTimeout(run, 250);
}

function render() {
  const b = box();
  if (!b || !ctx) return;
  const show = ctx.enabled() && headings.length >= 2;
  b.hidden = !show;
  if (!show) return;
  const min = Math.min(...headings.map((h) => h.level));
  const bars = el('div', { class: 'ol-bars' });
  const list = el('div', { class: 'ol-list' });
  headings.forEach((h, i) => {
    const depth = h.level - min;
    bars.append(el('div', { class: 'ol-bar', style: { width: Math.max(8, 20 - depth * 4) + 'px' } }));
    list.append(
      el('button', {
        class: 'ol-item',
        style: { paddingLeft: 10 + depth * 12 + 'px' },
        title: h.title,
        text: h.title,
        onclick: () => jump(i),
      })
    );
  });
  b.replaceChildren(bars, list);
  activeIndex = -1;
  updateActive();
}

function jump(i) {
  const h = headings[i];
  if (!h) return;
  if (ctx.isReading()) {
    const els = ctx.previewEl.querySelectorAll(HSEL);
    // 閲覧モードでは frontmatter を除いて表示しているので、出てくる順番で対応づける
    const target = els[i];
    if (target) target.scrollIntoView({ block: 'start', behavior: 'smooth' });
    return;
  }
  const view = ctx.view;
  const line = view.state.doc.line(Math.min(h.line, view.state.doc.lines));
  view.dispatch({ selection: { anchor: line.to }, effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 24 }) });
  view.focus();
}

// いま読んでいる見出しを強調する
function updateActive() {
  if (!ctx) return;
  const b = box();
  if (!b || b.hidden || !headings.length) return;
  let idx = -1;
  if (ctx.isReading()) {
    const els = [...ctx.previewEl.querySelectorAll(HSEL)];
    const top = ctx.previewEl.getBoundingClientRect().top + 40;
    els.forEach((e, i) => {
      if (e.getBoundingClientRect().top <= top) idx = i;
    });
  } else {
    const view = ctx.view;
    const topPos = view.lineBlockAtHeight(view.scrollDOM.getBoundingClientRect().top + 40 - view.documentTop).from;
    const topLine = view.state.doc.lineAt(Math.min(topPos, view.state.doc.length)).number;
    headings.forEach((h, i) => {
      if (h.line <= topLine) idx = i;
    });
  }
  if (idx === -1 && headings.length) idx = 0;
  if (idx === activeIndex) return;
  activeIndex = idx;
  b.querySelectorAll('.ol-bar').forEach((x, i) => x.classList.toggle('active', i === idx));
  b.querySelectorAll('.ol-item').forEach((x, i) => x.classList.toggle('active', i === idx));
}
