// Obsidian の「Bases」（.base ファイル）を読み、表・ボード用のデータを作る。
// Obsidian と同じ .base を Mac（このアプリ）とスマホ（Obsidian）の両方で使えるように、
// よく使う範囲の書式と式に対応する。対応していない式は「条件なし」として扱い、警告に出す。
import { parseYaml } from './yaml.mjs';

// ------------------------------------------------------------
// 字句解析
// ------------------------------------------------------------
const PUNCT = ['==', '!=', '<=', '>=', '&&', '||', '(', ')', ',', '.', '[', ']', '!', '<', '>', '+', '-', '*', '/', '%'];

function tokenize(src) {
  const toks = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) {
          const n = src[j + 1];
          s += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          j += 2;
        } else s += src[j++];
      }
      if (j >= src.length) throw new Error('文字列が閉じていません');
      toks.push({ t: 'str', v: s });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c)) {
      const m = /^\d+(\.\d+)?/.exec(src.slice(i));
      toks.push({ t: 'num', v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    const p = PUNCT.find((x) => src.startsWith(x, i));
    if (p) {
      toks.push({ t: 'p', v: p });
      i += p.length;
      continue;
    }
    // 識別子（日本語のプロパティ名も可）
    let j = i;
    while (j < src.length && !/\s/.test(src[j]) && !PUNCT.some((x) => src.startsWith(x, j)) && src[j] !== '"' && src[j] !== "'") j++;
    if (j === i) throw new Error(`読めない文字: ${c}`);
    toks.push({ t: 'id', v: src.slice(i, j) });
    i = j;
  }
  return toks;
}

// ------------------------------------------------------------
// 構文解析（優先順位つき）
// ------------------------------------------------------------
const BIN = [['||'], ['&&'], ['==', '!='], ['<', '<=', '>', '>='], ['+', '-'], ['*', '/', '%']];

export function parseExpr(src) {
  const toks = tokenize(String(src));
  let k = 0;
  const peek = () => toks[k];
  const isP = (v) => toks[k] && toks[k].t === 'p' && toks[k].v === v;
  const expect = (v) => {
    if (!isP(v)) throw new Error(`「${v}」が必要です`);
    k++;
  };

  function binary(level) {
    if (level >= BIN.length) return unary();
    let left = binary(level + 1);
    while (toks[k] && toks[k].t === 'p' && BIN[level].includes(toks[k].v)) {
      const op = toks[k++].v;
      left = { k: 'bin', op, a: left, b: binary(level + 1) };
    }
    return left;
  }
  function unary() {
    if (isP('!')) {
      k++;
      return { k: 'not', a: unary() };
    }
    if (isP('-')) {
      k++;
      return { k: 'neg', a: unary() };
    }
    return postfix(primary());
  }
  function args() {
    const out = [];
    expect('(');
    if (!isP(')')) {
      out.push(binary(0));
      while (isP(',')) {
        k++;
        out.push(binary(0));
      }
    }
    expect(')');
    return out;
  }
  function postfix(node) {
    for (;;) {
      if (isP('.')) {
        k++;
        const t = toks[k++];
        if (!t || t.t !== 'id') throw new Error('「.」の後に名前が必要です');
        if (isP('(')) node = { k: 'call', obj: node, name: t.v, args: args() };
        else node = { k: 'member', obj: node, name: t.v };
      } else if (isP('[')) {
        k++;
        const idx = binary(0);
        expect(']');
        node = { k: 'index', obj: node, idx };
      } else return node;
    }
  }
  function primary() {
    const t = peek();
    if (!t) throw new Error('式が途中で終わっています');
    k++;
    if (t.t === 'num' || t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'p' && t.v === '(') {
      const e = binary(0);
      expect(')');
      return e;
    }
    if (t.t === 'p' && t.v === '[') {
      const items = [];
      if (!isP(']')) {
        items.push(binary(0));
        while (isP(',')) {
          k++;
          items.push(binary(0));
        }
      }
      expect(']');
      return { k: 'list', items };
    }
    if (t.t === 'id') {
      if (t.v === 'true') return { k: 'lit', v: true };
      if (t.v === 'false') return { k: 'lit', v: false };
      if (t.v === 'null') return { k: 'lit', v: null };
      if (isP('(')) return { k: 'fn', name: t.v, args: args() };
      return { k: 'id', name: t.v };
    }
    throw new Error(`予期しない「${t.v}」`);
  }

  const ast = binary(0);
  if (k < toks.length) throw new Error(`余分な「${toks[k].v}」`);
  return ast;
}

// ------------------------------------------------------------
// 値の扱い
// ------------------------------------------------------------
class FileRef {
  constructor(file) {
    this.file = file;
  }
}
const NS = (kind) => ({ __ns: kind });

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/;

export function toDate(v) {
  if (v instanceof Date) return v;
  if (typeof v === 'string') {
    const m = DATE_RE.exec(v.trim());
    if (m) return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  }
  return null;
}

const DUR_UNITS = {
  y: 'y', year: 'y', years: 'y',
  M: 'M', month: 'M', months: 'M',
  w: 'w', week: 'w', weeks: 'w',
  d: 'd', day: 'd', days: 'd',
  h: 'h', hour: 'h', hours: 'h',
  m: 'm', minute: 'm', minutes: 'm',
  s: 's', second: 's', seconds: 's',
};
function parseDuration(s) {
  if (typeof s !== 'string') return null;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*([a-zA-Z]+)\s*$/.exec(s);
  if (!m) return null;
  const unit = DUR_UNITS[m[2]] || DUR_UNITS[m[2].toLowerCase()];
  return unit ? { n: Number(m[1]), unit } : null;
}
function addDuration(d, dur, sign) {
  const r = new Date(d.getTime());
  const n = dur.n * sign;
  switch (dur.unit) {
    case 'y': r.setFullYear(r.getFullYear() + n); break;
    case 'M': r.setMonth(r.getMonth() + n); break;
    case 'w': r.setDate(r.getDate() + 7 * n); break;
    case 'd': r.setDate(r.getDate() + n); break;
    case 'h': r.setTime(r.getTime() + n * 3600e3); break;
    case 'm': r.setTime(r.getTime() + n * 60e3); break;
    case 's': r.setTime(r.getTime() + n * 1e3); break;
  }
  return r;
}

const isEmpty = (v) =>
  v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0) || (typeof v === 'number' && Number.isNaN(v));

export function truthy(v) {
  if (isEmpty(v) || v === false || v === 0) return false;
  return true;
}

const linkName = (s) => {
  const m = /^\[\[([^\]|#]+)/.exec(String(s).trim());
  return (m ? m[1] : String(s)).trim().toLowerCase();
};

function sameFile(a, b, ctx) {
  const pa = a instanceof FileRef ? a.file.path : ctx.resolve(linkName(a));
  const pb = b instanceof FileRef ? b.file.path : ctx.resolve(linkName(b));
  return !!pa && pa === pb;
}

function equals(a, b, ctx) {
  if (a instanceof FileRef || b instanceof FileRef) return sameFile(a, b, ctx);
  if (isEmpty(a) && isEmpty(b)) return true;
  if (isEmpty(a) || isEmpty(b)) return false;
  if (Array.isArray(a) && !Array.isArray(b)) return a.some((x) => equals(x, b, ctx));
  if (Array.isArray(b) && !Array.isArray(a)) return b.some((x) => equals(a, x, ctx));
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equals(x, b[i], ctx));
  if (a instanceof Date || b instanceof Date) {
    const da = toDate(a);
    const db = toDate(b);
    return !!da && !!db && da.getTime() === db.getTime();
  }
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  if (typeof a === 'boolean' || typeof b === 'boolean') return String(a) === String(b);
  const sa = String(a);
  const sb = String(b);
  if (sa.startsWith('[[') || sb.startsWith('[[')) return linkName(sa) === linkName(sb);
  return sa === sb;
}

// 並べ替え・大小比較用。比較できなければ null
export function compare(a, b) {
  if (isEmpty(a) || isEmpty(b)) return null;
  if (a instanceof Date || b instanceof Date) {
    const da = toDate(a);
    const db = toDate(b);
    if (!da || !db) return null;
    return da - db;
  }
  const na = typeof a === 'number' ? a : typeof a === 'string' && /^-?\d+(\.\d+)?$/.test(a) ? Number(a) : null;
  const nb = typeof b === 'number' ? b : typeof b === 'string' && /^-?\d+(\.\d+)?$/.test(b) ? Number(b) : null;
  if (na !== null && nb !== null) return na - nb;
  const da = typeof a === 'string' ? toDate(a) : null;
  const db = typeof b === 'string' ? toDate(b) : null;
  if (da && db) return da - db;
  return String(a).localeCompare(String(b), 'ja');
}

// ------------------------------------------------------------
// 評価
// ------------------------------------------------------------
function fileField(file, name, ctx) {
  switch (name) {
    case 'name': return file.name;
    case 'basename': return file.basename;
    case 'path': return file.path;
    case 'folder': return file.folder;
    case 'ext': return file.ext;
    case 'size': return file.size;
    case 'mtime': return new Date(file.mtime);
    case 'ctime': return new Date(file.ctime);
    case 'tags': return file.tags || [];
    case 'links': return (file.links || []).map((p) => `[[${ctx.nameOf(p)}]]`);
    case 'backlinks': return (ctx.backlinks(file.path) || []).map((p) => `[[${ctx.nameOf(p)}]]`);
    case 'embeds': return (file.embeds || []).map((p) => `[[${ctx.nameOf(p)}]]`);
    case 'properties': return file.props || {};
    case 'file': return new FileRef(file);
    default: throw new Error(`file.${name} には対応していません`);
  }
}

function fileMethod(file, name, args, ctx) {
  switch (name) {
    case 'inFolder': {
      const f = String(args[0] ?? '').replace(/^\/+|\/+$/g, '');
      return f === '' || file.folder === f || file.path.startsWith(f + '/');
    }
    case 'hasTag': {
      const tags = (file.tags || []).map((t) => String(t).replace(/^#/, '').toLowerCase());
      return args.some((a) => {
        const want = String(a).replace(/^#/, '').toLowerCase();
        return tags.some((t) => t === want || t.startsWith(want + '/'));
      });
    }
    case 'hasLink': {
      const target = args[0];
      const p = target instanceof FileRef ? target.file.path : ctx.resolve(linkName(target));
      return !!p && (file.links || []).includes(p);
    }
    case 'hasProperty':
      return Object.prototype.hasOwnProperty.call(file.props || {}, String(args[0]));
    case 'asLink':
      return `[[${file.basename}]]`;
    default:
      throw new Error(`file.${name}() には対応していません`);
  }
}

function pad(n) {
  return String(n).padStart(2, '0');
}
export function formatDate(d, withTime = false) {
  const s = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (!withTime || (d.getHours() === 0 && d.getMinutes() === 0)) return s;
  return `${s} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function valueMethod(v, name, args) {
  if (v instanceof FileRef) return fileMethod(v.file, name, args, null);
  switch (name) {
    case 'isEmpty': return isEmpty(v);
    case 'toString': return v instanceof Date ? formatDate(v, true) : String(v ?? '');
    case 'contains':
      if (Array.isArray(v)) return v.some((x) => String(x) === String(args[0]));
      return String(v ?? '').includes(String(args[0]));
    case 'containsAny': return Array.isArray(v) ? args.some((a) => v.map(String).includes(String(a))) : args.some((a) => String(v ?? '').includes(String(a)));
    case 'containsAll': return Array.isArray(v) ? args.every((a) => v.map(String).includes(String(a))) : args.every((a) => String(v ?? '').includes(String(a)));
    case 'startsWith': return String(v ?? '').startsWith(String(args[0]));
    case 'endsWith': return String(v ?? '').endsWith(String(args[0]));
    case 'lower': return String(v ?? '').toLowerCase();
    case 'upper': return String(v ?? '').toUpperCase();
    case 'trim': return String(v ?? '').trim();
    case 'replace': return String(v ?? '').split(String(args[0])).join(String(args[1] ?? ''));
    case 'join': return Array.isArray(v) ? v.join(args.length ? String(args[0]) : ', ') : String(v ?? '');
    case 'round': {
      const n = Number(v);
      const d = Number(args[0] || 0);
      return Math.round(n * 10 ** d) / 10 ** d;
    }
    case 'toFixed': return Number(v).toFixed(Number(args[0] || 0));
    case 'abs': return Math.abs(Number(v));
    case 'floor': return Math.floor(Number(v));
    case 'ceil': return Math.ceil(Number(v));
    case 'format': {
      const d = toDate(v);
      if (!d) return '';
      const f = String(args[0] || 'YYYY-MM-DD');
      return f
        .replace(/YYYY/g, d.getFullYear())
        .replace(/MM/g, pad(d.getMonth() + 1))
        .replace(/DD/g, pad(d.getDate()))
        .replace(/HH/g, pad(d.getHours()))
        .replace(/mm/g, pad(d.getMinutes()));
    }
    case 'date': {
      const d = toDate(v);
      return d ? new Date(d.getFullYear(), d.getMonth(), d.getDate()) : null;
    }
    default:
      throw new Error(`.${name}() には対応していません`);
  }
}

function valueMember(v, name) {
  if (v instanceof FileRef) return null;
  if (name === 'length') return Array.isArray(v) || typeof v === 'string' ? v.length : 0;
  const d = v instanceof Date ? v : null;
  if (d) {
    if (name === 'year') return d.getFullYear();
    if (name === 'month') return d.getMonth() + 1;
    if (name === 'day') return d.getDate();
    if (name === 'hour') return d.getHours();
    if (name === 'minute') return d.getMinutes();
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) return v[name] ?? null;
  throw new Error(`.${name} には対応していません`);
}

function evalNode(n, file, ctx) {
  switch (n.k) {
    case 'lit': return n.v;
    case 'list': return n.items.map((x) => evalNode(x, file, ctx));
    case 'id':
      if (n.name === 'note') return NS('note');
      if (n.name === 'file') return NS('file');
      if (n.name === 'formula') return NS('formula');
      if (n.name === 'this') return NS('this');
      return (file.props || {})[n.name] ?? null;
    case 'member': {
      const obj = evalNode(n.obj, file, ctx);
      if (obj && obj.__ns === 'note') return (file.props || {})[n.name] ?? null;
      if (obj && obj.__ns === 'file') return fileField(file, n.name, ctx);
      if (obj && obj.__ns === 'formula') return ctx.formula(file, n.name);
      if (obj && obj.__ns === 'this') {
        const tf = ctx.thisFile;
        if (!tf) return null;
        if (n.name === 'file') return new FileRef(tf);
        return (tf.props || {})[n.name] ?? null;
      }
      if (obj instanceof FileRef) return fileField(obj.file, n.name, ctx);
      return valueMember(obj, n.name);
    }
    case 'index': {
      const obj = evalNode(n.obj, file, ctx);
      const idx = evalNode(n.idx, file, ctx);
      if (obj && obj.__ns === 'note') return (file.props || {})[idx] ?? null;
      if (Array.isArray(obj)) return obj[Number(idx)] ?? null;
      if (obj && typeof obj === 'object') return obj[idx] ?? null;
      return null;
    }
    case 'call': {
      const obj = evalNode(n.obj, file, ctx);
      const args = n.args.map((a) => evalNode(a, file, ctx));
      if (obj && obj.__ns === 'file') return fileMethod(file, n.name, args, ctx);
      if (obj instanceof FileRef) return fileMethod(obj.file, n.name, args, ctx);
      if (obj && obj.__ns) throw new Error(`${obj.__ns}.${n.name}() には対応していません`);
      return valueMethod(obj, n.name, args);
    }
    case 'fn': {
      if (n.name === 'if') {
        const c = evalNode(n.args[0], file, ctx);
        return truthy(c) ? evalNode(n.args[1], file, ctx) : n.args[2] ? evalNode(n.args[2], file, ctx) : null;
      }
      const args = n.args.map((a) => evalNode(a, file, ctx));
      switch (n.name) {
        case 'today': {
          const d = ctx.now();
          return new Date(d.getFullYear(), d.getMonth(), d.getDate());
        }
        case 'now': return ctx.now();
        case 'date': return toDate(args[0]);
        case 'number': return Number(args[0]);
        case 'list': return Array.isArray(args[0]) ? args[0] : isEmpty(args[0]) ? [] : [args[0]];
        case 'link': return `[[${linkName(args[0])}]]`;
        case 'min': return Math.min(...args.map(Number));
        case 'max': return Math.max(...args.map(Number));
        default: throw new Error(`${n.name}() には対応していません`);
      }
    }
    case 'not': return !truthy(evalNode(n.a, file, ctx));
    case 'neg': return -Number(evalNode(n.a, file, ctx));
    case 'bin': {
      if (n.op === '&&') return truthy(evalNode(n.a, file, ctx)) && truthy(evalNode(n.b, file, ctx));
      if (n.op === '||') return truthy(evalNode(n.a, file, ctx)) || truthy(evalNode(n.b, file, ctx));
      const a = evalNode(n.a, file, ctx);
      const b = evalNode(n.b, file, ctx);
      switch (n.op) {
        case '==': return equals(a, b, ctx);
        case '!=': return !equals(a, b, ctx);
        case '<': case '<=': case '>': case '>=': {
          const c = compare(a, b);
          if (c === null) return false;
          return n.op === '<' ? c < 0 : n.op === '<=' ? c <= 0 : n.op === '>' ? c > 0 : c >= 0;
        }
        case '+': case '-': {
          const sign = n.op === '+' ? 1 : -1;
          const da = a instanceof Date ? a : null;
          if (da) {
            const dur = parseDuration(b);
            if (dur) return addDuration(da, dur, sign);
            const db = toDate(b);
            if (db && sign === -1) return da - db; // ミリ秒
            if (typeof b === 'number') return new Date(da.getTime() + sign * b);
            return null;
          }
          if (n.op === '+' && (typeof a === 'string' || typeof b === 'string')) return String(a ?? '') + String(b ?? '');
          return Number(a) + sign * Number(b);
        }
        case '*': return Number(a) * Number(b);
        case '/': return Number(a) / Number(b);
        case '%': return Number(a) % Number(b);
      }
    }
  }
  throw new Error('評価できない式です');
}

// ------------------------------------------------------------
// .base の読み込みとビューの実行
// ------------------------------------------------------------
export function parseBase(text) {
  const def = parseYaml(text) || {};
  if (!Array.isArray(def.views) || !def.views.length) def.views = [{ type: 'table', name: '表' }];
  def.views = def.views.map((v, i) => ({ ...v, type: v.type || 'table', name: v.name != null ? String(v.name) : `ビュー${i + 1}` }));
  return def;
}

export const normId = (id) => {
  id = String(id);
  if (id.startsWith('note.') || id.startsWith('file.') || id.startsWith('formula.')) return id;
  return 'note.' + id;
};

export function labelFor(def, id) {
  const props = def.properties || {};
  const short = id.startsWith('note.') ? id.slice(5) : id;
  const p = props[id] || props[short];
  if (p && p.displayName) return String(p.displayName);
  if (id === 'file.name' || id === 'file.basename') return '名前';
  if (id.startsWith('formula.')) return id.slice(8);
  return short;
}

// filters 構造（文字列 / {and} / {or} / {not}）を評価
function evalFilter(f, file, ctx, errors, compiled) {
  if (f === null || f === undefined) return true;
  if (typeof f === 'string') {
    let ast = compiled.get(f);
    if (ast === undefined) {
      try {
        ast = parseExpr(f);
      } catch (e) {
        ast = null;
        errors.add(`条件「${f}」を読めません: ${e.message}`);
      }
      compiled.set(f, ast);
    }
    if (!ast) return true;
    try {
      return truthy(evalNode(ast, file, ctx));
    } catch (e) {
      errors.add(`条件「${f}」: ${e.message}（この条件は無視しています）`);
      return true;
    }
  }
  if (Array.isArray(f)) return f.every((x) => evalFilter(x, file, ctx, errors, compiled));
  if (typeof f === 'object') {
    if (f.and) return f.and.every((x) => evalFilter(x, file, ctx, errors, compiled));
    if (f.or) return f.or.some((x) => evalFilter(x, file, ctx, errors, compiled));
    if (f.not) return !f.not.some((x) => evalFilter(x, file, ctx, errors, compiled));
  }
  return true;
}

// files: 索引の配列（各要素 { path, name, basename, folder, ext, mtime, ctime, size, props, tags, links }）
// opts: { thisPath, resolve(name)->path, backlinks(path)->[paths], now() }
export function runView(def, viewName, files, opts = {}) {
  const errors = new Set();
  const view = def.views.find((v) => v.name === viewName) || def.views[0];
  const byPath = new Map(files.map((f) => [f.path, f]));
  const formulaAst = new Map();
  for (const [name, src] of Object.entries(def.formulas || {})) {
    try {
      formulaAst.set(name, parseExpr(src));
    } catch (e) {
      errors.add(`数式「${name}」を読めません: ${e.message}`);
    }
  }
  const nameOf = (p) => {
    const f = byPath.get(p);
    return f ? f.basename : p.split('/').pop().replace(/\.md$/i, '');
  };
  const ctx = {
    thisFile: opts.thisPath ? byPath.get(opts.thisPath) || null : null,
    now: opts.now || (() => new Date()),
    resolve: opts.resolve || (() => null),
    backlinks: opts.backlinks || (() => []),
    nameOf,
    formula(file, name) {
      const ast = formulaAst.get(name);
      if (!ast) return null;
      file.__fcache = file.__fcache || {};
      if (name in file.__fcache) return file.__fcache[name];
      file.__fcache[name] = null; // 循環参照よけ
      let v;
      try {
        v = evalNode(ast, file, ctx);
      } catch (e) {
        errors.add(`数式「${name}」: ${e.message}`);
        v = null;
      }
      file.__fcache[name] = v;
      return v;
    },
  };
  const getValue = (file, id) => {
    id = normId(id);
    try {
      if (id.startsWith('note.')) return (file.props || {})[id.slice(5)] ?? null;
      if (id.startsWith('formula.')) return ctx.formula(file, id.slice(8));
      return fileField(file, id.slice(5), ctx);
    } catch {
      return null;
    }
  };

  const compiled = new Map();
  // 数式のキャッシュは実行ごとに作り直す
  const pool = files.filter((f) => f.ext === 'md').map((f) => ({ ...f, __fcache: undefined }));
  let rows = pool.filter((f) => evalFilter(def.filters, f, ctx, errors, compiled) && evalFilter(view.filters, f, ctx, errors, compiled));

  // 並べ替え
  const sorts = (Array.isArray(view.sort) ? view.sort : [])
    .map((s) => (typeof s === 'string' ? { property: s, direction: 'ASC' } : s))
    .filter((s) => s && (s.property || s.column));
  if (sorts.length) {
    rows.sort((a, b) => {
      for (const s of sorts) {
        const id = s.property || s.column;
        const va = getValue(a, id);
        const vb = getValue(b, id);
        const ea = isEmpty(va);
        const eb = isEmpty(vb);
        if (ea && eb) continue;
        if (ea) return 1; // 空は常に後ろ
        if (eb) return -1;
        const c = compare(va, vb) ?? 0;
        if (c !== 0) return String(s.direction || 'ASC').toUpperCase() === 'DESC' ? -c : c;
      }
      return a.basename.localeCompare(b.basename, 'ja');
    });
  } else {
    rows.sort((a, b) => a.basename.localeCompare(b.basename, 'ja'));
  }
  if (view.limit) rows = rows.slice(0, Number(view.limit));

  // 列
  let order = Array.isArray(view.order) && view.order.length ? view.order.map(normId) : null;
  if (!order) {
    const keys = new Set();
    rows.slice(0, 50).forEach((r) => Object.keys(r.props || {}).forEach((k) => keys.add('note.' + k)));
    order = ['file.name', ...[...keys].filter((k) => k !== 'note.type').slice(0, 6)];
  }
  const columns = order.map((id) => ({ id, label: labelFor(def, id) }));

  const toRow = (f) => {
    const values = {};
    for (const c of columns) values[c.id] = getValue(f, c.id);
    return { path: f.path, basename: f.basename, folder: f.folder, props: f.props || {}, values };
  };

  // グループ
  let groups = null;
  const gb = view.groupBy;
  const groupProp = gb ? normId(typeof gb === 'string' ? gb : gb.property) : null;
  if (groupProp) {
    const map = new Map();
    for (const f of rows) {
      const v = getValue(f, groupProp);
      const key = isEmpty(v) ? null : Array.isArray(v) ? v.join(', ') : v instanceof Date ? formatDate(v) : String(v);
      const k = key === null ? '\u0000null' : key;
      if (!map.has(k)) map.set(k, { key, rows: [] });
      map.get(k).rows.push(toRow(f));
    }
    const orderList = Array.isArray(view.groupOrder) ? view.groupOrder.map((x) => (x === null ? '\u0000null' : String(x))) : null;
    if (orderList && view.type === 'kanban') {
      // ボードは空の列も出す
      for (const k of orderList) if (!map.has(k)) map.set(k, { key: k === '\u0000null' ? null : k, rows: [] });
    }
    const dir = gb && typeof gb === 'object' && String(gb.direction || 'ASC').toUpperCase() === 'DESC' ? -1 : 1;
    groups = [...map.entries()]
      .sort(([ka, a], [kb, b]) => {
        if (orderList) {
          const ia = orderList.indexOf(ka);
          const ib = orderList.indexOf(kb);
          if (ia >= 0 || ib >= 0) return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
        }
        if (a.key === null) return 1;
        if (b.key === null) return -1;
        return dir * (compare(a.key, b.key) ?? 0);
      })
      .map(([, g]) => g);
  }

  return {
    view,
    viewNames: def.views.map((v) => v.name),
    type: view.type,
    columns,
    groupProp,
    rows: groups ? null : rows.map(toRow),
    groups,
    count: rows.length,
    errors: [...errors],
  };
}

// 「type == "task"」のような条件から、新規作成時に設定すべき値を拾う
export function defaultsFromFilters(def, view) {
  const out = {};
  const walk = (f) => {
    if (!f) return;
    if (typeof f === 'string') {
      const m = /^\s*(?:note\.)?([^\s=!<>()."']+)\s*==\s*["']([^"']*)["']\s*$/.exec(f);
      if (m) out[m[1]] = m[2];
      return;
    }
    if (Array.isArray(f)) return f.forEach(walk);
    if (f.and) f.and.forEach(walk);
  };
  walk(def.filters);
  if (view) walk(view.filters);
  return out;
}

export function folderFromFilters(def) {
  let folder = null;
  const walk = (f) => {
    if (!f || folder) return;
    if (typeof f === 'string') {
      const m = /^\s*file\.inFolder\(\s*["']([^"']+)["']\s*\)\s*$/.exec(f);
      if (m) folder = m[1];
      return;
    }
    if (Array.isArray(f)) return f.forEach(walk);
    if (f.and) f.and.forEach(walk);
  };
  walk(def.filters);
  return folder;
}
