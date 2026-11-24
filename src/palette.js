// 検索して選ぶ小さなウィンドウ（ノートを開く ⌘P・テンプレートを選ぶ など）
import { el, fuzzyScore } from './ui.js';

// opts: { placeholder, items(query) -> [{ label, detail, icon, value }], onPick(item, event), onCreate(query, event), createLabel(query) }
export function openPicker(opts) {
  document.querySelector('.picker-overlay')?.remove();
  const input = el('input', { class: 'picker-input', placeholder: opts.placeholder || '', spellcheck: 'false' });
  const listEl = el('div', { class: 'picker-list' });
  const hint = el('div', { class: 'picker-hint', text: opts.hint || '↑↓ で選択 · Enter で開く · Esc で閉じる' });
  const overlay = el('div', { class: 'overlay picker-overlay' }, el('div', { class: 'picker' }, input, listEl, hint));
  let items = [];
  let sel = 0;
  let returnFocus = document.activeElement;

  const close = () => {
    overlay.remove();
    if (returnFocus && returnFocus.focus) returnFocus.focus();
  };

  async function refresh() {
    const q = input.value;
    items = await opts.items(q);
    if (opts.onCreate && q.trim() && !items.some((it) => it.label === q.trim())) {
      items.push({ create: true, label: opts.createLabel ? opts.createLabel(q.trim()) : `「${q.trim()}」を新規作成`, icon: '＋' });
    }
    sel = Math.min(sel, Math.max(0, items.length - 1));
    draw();
  }

  function draw() {
    listEl.replaceChildren();
    items.forEach((it, i) => {
      const row = el(
        'div',
        { class: 'picker-item' + (i === sel ? ' selected' : '') + (it.create ? ' create' : '') },
        el('span', { class: 'picker-icon', text: it.icon || '' }),
        el('span', { class: 'picker-label', text: it.label }),
        it.detail ? el('span', { class: 'picker-detail', text: it.detail }) : null
      );
      row.addEventListener('mousemove', () => {
        if (sel !== i) {
          sel = i;
          draw();
        }
      });
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        pick(i, e);
      });
      listEl.append(row);
    });
    if (!items.length) listEl.append(el('div', { class: 'picker-empty', text: '見つかりません' }));
    listEl.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }

  function pick(i, e) {
    const it = items[i];
    if (!it) return;
    returnFocus = null;
    overlay.remove();
    if (it.create) opts.onCreate(input.value.trim(), e);
    else opts.onPick(it, e);
  }

  input.addEventListener('input', () => {
    sel = 0;
    refresh();
  });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
      e.preventDefault();
      sel = Math.min(items.length - 1, sel + 1);
      draw();
    } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
      e.preventDefault();
      sel = Math.max(0, sel - 1);
      draw();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey && opts.onCreate && input.value.trim()) {
        returnFocus = null;
        overlay.remove();
        opts.onCreate(input.value.trim(), e);
      } else pick(sel, e);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close();
  });
  document.body.append(overlay);
  input.focus();
  refresh();
}

// 配列を「あいまい一致」で絞り込む
export function fuzzyFilter(list, query, keyFn, limit = 60) {
  if (!query.trim()) return list.slice(0, limit);
  return list
    .map((x) => {
      const keys = [].concat(keyFn(x));
      const s = Math.max(
        ...keys.map((k, i) => {
          const sc = fuzzyScore(query, k);
          return sc < 0 ? -Infinity : sc - i * 50;
        })
      );
      return [s, x];
    })
    .filter(([s]) => s > -Infinity)
    .sort((a, b) => b[0] - a[0])
    .slice(0, limit)
    .map(([, x]) => x);
}
