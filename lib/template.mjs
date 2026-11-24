// テンプレートと日付（Obsidian の「テンプレート」「デイリーノート」と同じ書き方）
import { splitFrontmatter, setProperties } from './yaml.mjs';

const pad = (n, w = 2) => String(n).padStart(w, '0');
const WEEK_JA = ['日', '月', '火', '水', '木', '金', '土'];
const WEEK_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// moment.js 形式のよく使うトークンだけ対応
export function formatMoment(d, fmt) {
  const map = {
    YYYY: () => String(d.getFullYear()),
    YY: () => String(d.getFullYear()).slice(-2),
    MM: () => pad(d.getMonth() + 1),
    M: () => String(d.getMonth() + 1),
    DD: () => pad(d.getDate()),
    D: () => String(d.getDate()),
    dddd: () => WEEK_EN[d.getDay()],
    ddd: () => WEEK_EN[d.getDay()].slice(0, 3),
    dd: () => WEEK_JA[d.getDay()],
    HH: () => pad(d.getHours()),
    H: () => String(d.getHours()),
    mm: () => pad(d.getMinutes()),
    ss: () => pad(d.getSeconds()),
  };
  // [ ] で囲んだ部分はそのまま
  return String(fmt).replace(/\[([^\]]*)\]|YYYY|YY|MM|M|DD|D|dddd|ddd|dd|HH|H|mm|ss/g, (m, lit) =>
    lit !== undefined ? lit : map[m] ? map[m]() : m
  );
}

// {{date}} {{date:YYYY-MM-DD}} {{time}} {{title}} を埋める
export function applyTemplate(tpl, { title = '', date = new Date(), dateFormat = 'YYYY-MM-DD', timeFormat = 'HH:mm' } = {}) {
  return String(tpl).replace(/\{\{\s*(date|time|title)\s*(?::([^}]*))?\}\}/gi, (m, key, fmt) => {
    key = key.toLowerCase();
    if (key === 'title') return title;
    if (key === 'date') return formatMoment(date, fmt ? fmt.trim() : dateFormat);
    return formatMoment(date, fmt ? fmt.trim() : timeFormat);
  });
}

// 既存のノートにテンプレートを差し込む：
//   frontmatter は「無いキーだけ足す」、本文は指定位置（無ければ末尾）に入れる
export function mergeTemplate(noteText, tplText, insertAt = null) {
  const tpl = splitFrontmatter(tplText);
  let text = String(noteText ?? '');
  if (text.trim() === '') return { text: tplText, cursor: tplText.length };
  const before = splitFrontmatter(text);
  if (tpl.has) text = setProperties(text, tpl.data, { onlyMissing: true });
  const after = splitFrontmatter(text);
  const shift = after.end - before.end;
  let pos = insertAt === null ? text.length : Math.max(after.end, insertAt + shift);
  const body = tpl.has ? tpl.body : tplText;
  const prefix = pos > after.end && text[pos - 1] !== '\n' ? '\n' : '';
  return { text: text.slice(0, pos) + prefix + body + text.slice(pos), cursor: pos + prefix.length + body.length };
}
