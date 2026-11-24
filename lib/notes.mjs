// 実験ログ・AI との対話ログのノートを組み立てる（MCP サーバーとテストで使う。tools/mdlog.py も同じ形式で書く）
import { formatScalar } from './yaml.mjs';

export const EXPERIMENT_FOLDER = '10_Research/Experiments';
export const AILOG_FOLDER = '10_Research/AI-Logs';
export const AUTO_START = '<!-- mdlog:auto:start（ここから下は自動で書き換わります） -->';
export const AUTO_END = '<!-- mdlog:auto:end -->';

// ------------------------------------------------------------
// 秘密情報を伏せる（API キー・トークン・パスワード・秘密鍵）
// ------------------------------------------------------------
const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[秘密鍵を伏せました]'],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_\-]{16,}/g, '[APIキーを伏せました]'],
  [/\bAIza[0-9A-Za-z_\-]{30,}/g, '[APIキーを伏せました]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g, '[トークンを伏せました]'],
  [/\bxox[abpors]-[A-Za-z0-9-]{10,}/g, '[トークンを伏せました]'],
  [/\bntn_[A-Za-z0-9]{20,}|\bsecret_[A-Za-z0-9]{30,}/g, '[トークンを伏せました]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[AWSキーを伏せました]'],
  [/\bhf_[A-Za-z0-9]{30,}/g, '[トークンを伏せました]'],
  [/\b(?:wandb|WANDB)_?(?:API_?KEY)?[=:]\s*[0-9a-f]{40}\b/g, 'WANDB_API_KEY=[伏せました]'],
  [/\b(Bearer)\s+[A-Za-z0-9._\-]{20,}/g, '$1 [伏せました]'],
  [/((?:api[_-]?key|token|secret|password|passwd|pwd)["']?\s*[:=]\s*["']?)[^\s"',;]{6,}/gi, '$1[伏せました]'],
];
export function redact(text) {
  let s = String(text ?? '');
  for (const [re, rep] of SECRET_PATTERNS) s = s.replace(re, rep);
  return s;
}

// ------------------------------------------------------------
// 小物
// ------------------------------------------------------------
const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const hm = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function frontmatter(obj) {
  const lines = ['---'];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      if (!v.length) lines.push(`${k}: []`);
      else {
        lines.push(`${k}:`);
        for (const x of v) lines.push(`  - ${formatScalar(x)}`);
      }
    } else {
      const s = formatScalar(v);
      lines.push(s === '' ? `${k}:` : `${k}: ${s}`);
    }
  }
  lines.push('---', '');
  return lines.join('\n');
}

const cell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
export function table(rows, head) {
  if (!rows.length) return '';
  return [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n') + '\n';
}

export const linkify = (name) => {
  if (!name) return null;
  const s = String(name).trim();
  return /^\[\[.*\]\]$/.test(s) ? s : `[[${s}]]`;
};

const fence = (text, lang = '') => {
  const t = String(text ?? '');
  let f = '```';
  while (t.includes(f)) f += '`';
  return `${f}${lang}\n${t}\n${f}`;
};

// ------------------------------------------------------------
// 実験ログ
// ------------------------------------------------------------
// e: { title, project, hypothesis, purpose, params{}, metrics{}, command, cwd, git{commit,branch,dirty},
//      status, result, notes, next, data_path, duration, exit_code, tags[], source, artifacts[] }
export function experimentNote(e, now = new Date()) {
  const params = Object.entries(e.params || {});
  const metrics = Object.entries(e.metrics || {});
  const fm = frontmatter({
    type: 'experiment',
    status: e.status || 'done',
    date: e.date || ymd(now),
    project: linkify(e.project) || '',
    hypothesis: redact(e.hypothesis || ''),
    data_path: e.data_path || '',
    command: e.command ? redact(e.command) : undefined,
    git_commit: e.git && e.git.commit ? e.git.commit : undefined,
    git_branch: e.git && e.git.branch ? e.git.branch : undefined,
    git_dirty: e.git && typeof e.git.dirty === 'boolean' ? e.git.dirty : undefined,
    duration: e.duration || undefined,
    exit_code: typeof e.exit_code === 'number' ? e.exit_code : undefined,
    source: e.source || 'mcp',
    tags: ['auto-log', ...(e.tags || [])],
  });
  const body = [
    `# ${e.title || '実験'}`,
    '',
    '## 目的・仮説',
    redact(e.purpose || e.hypothesis || ''),
    '',
    '## 条件・設定',
    params.length ? table(params.map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : v]), ['項目', '値']) : '',
    AUTO_START,
    '## 実行',
    e.command ? fence(redact(e.command), 'bash') : '',
    e.cwd ? `- 場所: \`${e.cwd}\`` : '',
    e.git && e.git.commit ? `- git: \`${e.git.branch || ''}@${e.git.commit}\`${e.git.dirty ? '（未コミットの変更あり）' : ''}` : '',
    '',
    '## 結果',
    metrics.length ? table(metrics.map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : v]), ['指標', '値']) : '',
    redact(e.result || ''),
    '',
    ...(e.artifacts && e.artifacts.length ? ['## 生成物', ...e.artifacts.map((a) => (/\.(png|jpe?g|gif|webp|svg)$/i.test(a) ? `![[${a}]]` : `- [[${a}]]`)), ''] : []),
    AUTO_END,
    '',
    '## 考察',
    redact(e.notes || ''),
    '',
    '## 次の実験',
    e.next ? redact(e.next) : '- [ ] ',
    '',
  ];
  return fm + body.filter((x, i, a) => !(x === '' && a[i - 1] === '')).join('\n');
}

// ------------------------------------------------------------
// AI との対話ログ
// ------------------------------------------------------------
// l: { title, tool, project, summary, conversation (Markdown) | turns[{role, text, time}], session_id, model, tags[], decisions[], todos[] }
export function aiLogNote(l, now = new Date()) {
  const fm = frontmatter({
    type: 'ai-log',
    tool: l.tool || 'unknown',
    date: l.date || ymd(now),
    project: linkify(l.project) || '',
    model: l.model || undefined,
    session_id: l.session_id || undefined,
    source_id: l.source_id || undefined,
    tags: ['ai-log', ...(l.tags || [])],
  });
  const parts = [`# ${l.title || 'AI との対話'}`, ''];
  parts.push('## 要約', redact(l.summary || ''), '');
  if (l.decisions && l.decisions.length) parts.push('## 決めたこと', ...l.decisions.map((d) => `- ${redact(d)}`), '');
  if (l.todos && l.todos.length) parts.push('## 次にやること', ...l.todos.map((d) => `- [ ] ${redact(d)}`), '');
  parts.push('## メモ', '', AUTO_START, '## やりとり', '');
  if (l.turns && l.turns.length) parts.push(renderTurns(l.turns));
  else if (l.conversation) parts.push(redact(l.conversation));
  parts.push('', AUTO_END, '');
  return fm + parts.join('\n');
}

export function renderTurns(turns, { maxChars = 6000 } = {}) {
  const out = [];
  for (const t of turns) {
    const who = t.role === 'user' ? '👤 自分' : t.role === 'assistant' ? '🤖 AI' : t.role === 'tool' ? '🔧 ツール' : t.role;
    let text = redact(t.text || '');
    if (text.length > maxChars) text = text.slice(0, maxChars) + `\n\n…（${text.length - maxChars} 文字省略）`;
    if (t.role === 'tool') {
      out.push(`<details><summary>${who}${t.name ? `：${escapeHtml(t.name)}` : ''}</summary>`, '', fence(text), '', '</details>', '');
    } else {
      out.push(`### ${who}${t.time ? `（${t.time}）` : ''}`, '', text, '');
    }
  }
  return out.join('\n');
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// 自動で書き換える範囲だけ差し替える（自分で書いた要約・考察は残す）
export function replaceAutoSection(existing, fresh) {
  const a = existing.indexOf(AUTO_START);
  const b = existing.indexOf(AUTO_END);
  const fa = fresh.indexOf(AUTO_START);
  const fb = fresh.indexOf(AUTO_END);
  if (a < 0 || b < a || fa < 0 || fb < fa) return fresh;
  return existing.slice(0, a) + fresh.slice(fa, fb) + existing.slice(b);
}

// ファイル名に使える短い名前
export function slug(s, max = 60) {
  return (
    String(s || '')
      .replace(/[\\/:*?"<>|#^\[\]\n\r\t]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max)
      .trim() || '無題'
  );
}
