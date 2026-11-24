// 小さな YAML パーサ（frontmatter と .base ファイルで使う範囲だけ）と、
// frontmatter を「行単位で」書き換える関数。
// 依存パッケージなしで、メインプロセス・画面側・Node のテストの全部から使う。

// ------------------------------------------------------------
// スカラー値
// ------------------------------------------------------------
function stripComment(s) {
  // クォートの外にある「 #」以降をコメントとして除く
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '\\' && q === '"') i++;
      else if (c === q) q = null;
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s\[{,:]/.test(s[i - 1])) q = c;
    } else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) {
      return s.slice(0, i).trimEnd();
    }
  }
  return s;
}

function parseQuoted(s) {
  if (s[0] === '"') {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1).replace(/\\"/g, '"');
    }
  }
  return s.slice(1, -1).replace(/''/g, "'");
}

// フロー形式のリスト [a, "b", 'c']（入れ子は 1 段まで）
function splitFlow(inner) {
  const out = [];
  let depth = 0;
  let q = null;
  let cur = '';
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (q) {
      cur += c;
      if (c === '\\' && q === '"') cur += inner[++i] || '';
      else if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'") q = c;
    if (c === '[' || c === '{') depth++;
    if (c === ']' || c === '}') depth--;
    if (c === ',' && depth === 0) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  if (cur.trim() !== '') out.push(cur);
  return out.map((x) => x.trim());
}

export function parseScalar(raw) {
  const s = stripComment(String(raw)).trim();
  if (s === '' || s === '~' || s === 'null' || s === 'Null' || s === 'NULL') return null;
  if ((s[0] === '"' && s.endsWith('"') && s.length > 1) || (s[0] === "'" && s.endsWith("'") && s.length > 1)) {
    return parseQuoted(s);
  }
  // [[リンク]] はリストではなく文字列として扱う（Obsidian でクォート忘れがよくあるため）
  if (s.startsWith('[[') && s.endsWith(']]') && !s.slice(2, -2).includes('[[')) return s;
  if (s[0] === '[' && s.endsWith(']')) return splitFlow(s.slice(1, -1)).map(parseScalar);
  if (s[0] === '{' && s.endsWith('}')) {
    const obj = {};
    for (const part of splitFlow(s.slice(1, -1))) {
      const m = /^("[^"]*"|'[^']*'|[^:]+):\s*(.*)$/.exec(part);
      if (m) obj[String(parseScalar(m[1]))] = parseScalar(m[2]);
    }
    return obj;
  }
  if (s === 'true' || s === 'True') return true;
  if (s === 'false' || s === 'False') return false;
  if (/^[-+]?\d+(\.\d+)?$/.test(s) && !/^0\d/.test(s)) return Number(s);
  return s;
}

// ------------------------------------------------------------
// ブロック構造（インデントで入れ子）
// ------------------------------------------------------------
const indentOf = (line) => line.length - line.trimStart().length;
const isBlank = (line) => line.trim() === '' || /^\s*#/.test(line);

// 「キー: 値」を分ける（キーはクォート可。値の中の ': ' は気にしない）
function splitKey(text) {
  let m = /^"((?:[^"\\]|\\.)*)"\s*:(?:\s+|$)(.*)$/.exec(text);
  if (m) return [JSON.parse('"' + m[1] + '"'), m[2]];
  m = /^'((?:[^']|'')*)'\s*:(?:\s+|$)(.*)$/.exec(text);
  if (m) return [m[1].replace(/''/g, "'"), m[2]];
  m = /^([^\s"'\-?:][^:]*?|-[^\s][^:]*?)\s*:(?:\s+|$)(.*)$/.exec(text);
  if (m) return [m[1], m[2]];
  return null;
}

export function parseYaml(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').replace(/\t/g, '  ').split('\n');
  let i = 0;

  function skipBlank() {
    while (i < lines.length && isBlank(lines[i])) i++;
  }

  // | や > のブロック文字列
  function blockScalar(style, parentIndent) {
    const buf = [];
    let ind = null;
    while (i < lines.length) {
      const line = lines[i];
      if (line.trim() === '') {
        buf.push('');
        i++;
        continue;
      }
      const d = indentOf(line);
      if (d <= parentIndent) break;
      if (ind === null) ind = d;
      buf.push(line.slice(Math.min(ind, d)));
      i++;
    }
    while (buf.length && buf[buf.length - 1] === '') buf.pop();
    return style.startsWith('>') ? buf.join(' ').replace(/ {2,}/g, ' ') : buf.join('\n');
  }

  function valueAfter(rest, indent) {
    const r = stripComment(rest).trim();
    if (r === '|' || r === '|-' || r === '>' || r === '>-' || r === '|+' || r === '>+') {
      return blockScalar(r, indent);
    }
    if (r === '') {
      skipBlank();
      if (i >= lines.length) return null;
      const d = indentOf(lines[i]);
      const t = lines[i].trimStart();
      // 「key:」の下にインデント無しで「- 」が続く書き方も許す
      if (d > indent || (d === indent && (t.startsWith('- ') || t === '-'))) return parseNode(d);
      return null;
    }
    return parseScalar(r);
  }

  function parseNode(indent) {
    skipBlank();
    if (i >= lines.length) return null;
    const t = lines[i].trimStart();
    return t.startsWith('- ') || t === '-' ? parseList(indent) : parseMap(indent);
  }

  function parseList(indent) {
    const arr = [];
    for (;;) {
      skipBlank();
      if (i >= lines.length) break;
      const line = lines[i];
      const d = indentOf(line);
      const t = line.trimStart();
      if (d !== indent || !(t.startsWith('- ') || t === '-')) break;
      const rest = t === '-' ? '' : t.slice(2);
      const itemIndent = d + 2;
      i++;
      if (rest.trim() === '') {
        skipBlank();
        if (i < lines.length && indentOf(lines[i]) > d) arr.push(parseNode(indentOf(lines[i])));
        else arr.push(null);
        continue;
      }
      const kv = rest.trimStart().startsWith('- ') ? null : splitKey(rest.trim());
      if (kv && !/^["'\[{]/.test(rest.trim())) {
        // 「- key: value」から始まるマップ
        const obj = {};
        obj[kv[0]] = valueAfter(kv[1], itemIndent);
        skipBlank();
        if (i < lines.length && indentOf(lines[i]) === itemIndent && !lines[i].trimStart().startsWith('- ')) {
          Object.assign(obj, parseMap(itemIndent));
        }
        arr.push(obj);
      } else {
        arr.push(parseScalar(rest));
      }
    }
    return arr;
  }

  function parseMap(indent) {
    const obj = {};
    for (;;) {
      skipBlank();
      if (i >= lines.length) break;
      const line = lines[i];
      const d = indentOf(line);
      if (d < indent) break;
      if (d > indent) {
        i++; // 想定外のインデントは読み飛ばす
        continue;
      }
      const t = line.trimStart();
      if (t.startsWith('- ')) break;
      const kv = splitKey(t);
      i++;
      if (!kv) continue;
      obj[kv[0]] = valueAfter(kv[1], indent);
    }
    return obj;
  }

  skipBlank();
  if (i >= lines.length) return {};
  const root = parseNode(indentOf(lines[i]));
  return root ?? {};
}

// ------------------------------------------------------------
// frontmatter
// ------------------------------------------------------------
const FM_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n?^---[ \t]*(?:\r?\n|$)/m;

// { data, body, start, end } … end は frontmatter 直後の位置（無ければ 0）
export function splitFrontmatter(text) {
  text = String(text ?? '');
  if (!text.startsWith('---')) return { data: {}, raw: '', body: text, end: 0, has: false };
  const m = FM_RE.exec(text);
  if (!m || m.index !== 0) return { data: {}, raw: '', body: text, end: 0, has: false };
  let data = {};
  let error = null;
  try {
    const parsed = parseYaml(m[1]);
    data = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    error = String(e && e.message ? e.message : e);
  }
  return { data, raw: m[1], body: text.slice(m[0].length), end: m[0].length, has: true, error };
}

// YAML として安全な書き方にする
export function formatScalar(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  const s = String(v);
  if (
    /^[\s\-?:,\[\]{}#&*!|>'"%@`]/.test(s) ||
    /:\s|\s#|:$/.test(s) ||
    /^(true|false|null|yes|no|on|off|~)$/i.test(s) ||
    /^[-+]?\d+(\.\d+)?$/.test(s) && /^0\d/.test(s) ||
    s !== s.trim() ||
    s.includes('\n')
  ) {
    return JSON.stringify(s);
  }
  return s;
}

function formatEntry(key, value) {
  const k = /^[^\s"'#\-?:{}\[\],&*!|>%@`][^:#]*$/.test(key) && !/\s$/.test(key) ? key : JSON.stringify(key);
  if (Array.isArray(value)) {
    if (!value.length) return [`${k}: []`];
    return [`${k}:`, ...value.map((x) => `  - ${formatScalar(x)}`)];
  }
  const s = formatScalar(value);
  return [s === '' ? `${k}:` : `${k}: ${s}`];
}

// トップレベルのキーの行範囲を探す（[開始行, 終了行の次]）
function findKeyLines(fmLines, key) {
  for (let i = 0; i < fmLines.length; i++) {
    const line = fmLines[i];
    if (/^\s/.test(line) || line.trim() === '' || line.startsWith('#')) continue;
    const kv = splitKey(line.trim());
    if (!kv || kv[0] !== key) continue;
    let j = i + 1;
    while (j < fmLines.length && (/^\s/.test(fmLines[j]) || fmLines[j].trim() === '' || /^-(\s|$)/.test(fmLines[j]))) {
      if (fmLines[j].trim() === '' && (j + 1 >= fmLines.length || !/^\s|^-(\s|$)/.test(fmLines[j + 1]))) break;
      j++;
    }
    return [i, j];
  }
  return null;
}

// frontmatter のキーを書き換える（value === undefined で削除）。他の行はそのまま残す
export function setProperty(text, key, value) {
  text = String(text ?? '');
  const fm = splitFrontmatter(text);
  if (!fm.has) {
    if (value === undefined) return text;
    return '---\n' + formatEntry(key, value).join('\n') + '\n---\n' + text;
  }
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = fm.raw.split(/\r?\n/);
  if (lines.length === 1 && lines[0] === '') lines.length = 0;
  const range = findKeyLines(lines, key);
  const entry = value === undefined ? [] : formatEntry(key, value);
  if (range) lines.splice(range[0], range[1] - range[0], ...entry);
  else if (value !== undefined) lines.push(...entry);
  return '---' + nl + lines.join(nl) + (lines.length ? nl : '') + '---' + nl + fm.body;
}

// 複数のキーをまとめて設定（無いものだけ追加する場合は onlyMissing）
export function setProperties(text, obj, { onlyMissing = false } = {}) {
  const existing = splitFrontmatter(text).data;
  for (const [k, v] of Object.entries(obj)) {
    if (onlyMissing && Object.prototype.hasOwnProperty.call(existing, k)) continue;
    text = setProperty(text, k, v);
  }
  return text;
}

export function renameProperty(text, oldKey, newKey) {
  const fm = splitFrontmatter(text);
  if (!fm.has || !(oldKey in fm.data) || oldKey === newKey) return text;
  const lines = fm.raw.split(/\r?\n/);
  const range = findKeyLines(lines, oldKey);
  if (!range) return text;
  const first = lines[range[0]];
  const colon = first.indexOf(':', first.indexOf(oldKey) + oldKey.length - 1);
  const k = formatEntry(newKey, '')[0].replace(/:$/, '');
  lines[range[0]] = k + first.slice(colon);
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  return '---' + nl + lines.join(nl) + nl + '---' + nl + fm.body;
}
