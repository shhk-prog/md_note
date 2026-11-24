#!/usr/bin/env node
// MDNote の MCP サーバー（VS Code・Antigravity・Claude Code などの AI エージェントから保管庫に記録する）
//
//   ・エディタが「子プロセス」として起動し、標準入出力でやりとりする（stdio）。ネットワークのポートは開かない
//   ・既定では「書き込み」だけ：実験ログ・AI との対話ログ・タスク・メモを新しく作る／追記する
//     ノートを読むツール（検索・読み取り）は --allow-read を付けたときだけ有効（ノートの内容が AI に送られるため）
//   ・削除や上書きはしない。書く内容の API キー・パスワードは伏せ字にする
//
// 使い方（設定ファイルの例は tools/README-AI連携.md）:
//   node /path/to/md_reader/mcp/server.mjs --vault /path/to/ResearchVault [--allow-read]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { splitFrontmatter, setProperty } from '../lib/yaml.mjs';
import { safeAbs, uniquePath, VaultIndex } from '../lib/vault.mjs';
import { vaultRootProblem } from '../lib/security.mjs';
import { experimentNote, aiLogNote, redact, ymd, hm, slug, linkify, frontmatter, EXPERIMENT_FOLDER, AILOG_FOLDER } from '../lib/notes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8')).version;
const MAX_WRITE = 1024 * 1024; // 1 回に書く上限

// ------------------------------------------------------------
// 引数・保管庫の場所
// ------------------------------------------------------------
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const ALLOW_READ = flag('--allow-read');

export function findVault(explicit) {
  const cands = [];
  if (explicit) cands.push(explicit);
  if (process.env.MDNOTE_VAULT) cands.push(process.env.MDNOTE_VAULT);
  const home = os.homedir();
  const cfg = path.join(home, '.config', 'mdnote', 'config.json');
  try {
    const c = JSON.parse(fs.readFileSync(cfg, 'utf8'));
    if (c.vault) cands.push(c.vault);
  } catch {
    /* なし */
  }
  for (const app of ['MDNote', 'mdnote']) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(home, 'Library', 'Application Support', app, 'mdnote-settings.json'), 'utf8'));
      if (s.lastVault) cands.push(s.lastVault);
    } catch {
      /* なし */
    }
  }
  for (const c of cands) {
    const p = path.resolve(c.replace(/^~(?=$|\/)/, home));
    if (fs.existsSync(p) && fs.statSync(p).isDirectory() && !vaultRootProblem(p, home)) return fs.realpathSync(p);
  }
  return null;
}

const VAULT = findVault(opt('--vault'));
const log = (...a) => process.stderr.write('[mdnote-mcp] ' + a.join(' ') + '\n');

// ------------------------------------------------------------
// 書き込みの共通処理
// ------------------------------------------------------------
function needVault() {
  if (!VAULT) throw new Error('保管庫が見つかりません。--vault /path/to/ResearchVault を指定してください');
  return VAULT;
}

function writeNew(folder, title, content) {
  const root = needVault();
  if (content.length > MAX_WRITE) throw new Error('内容が大きすぎます（1MB まで）');
  const rel = uniquePath(root, folder, slug(title));
  const abs = safeAbs(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, { encoding: 'utf8', flag: 'wx' }); // 既存ファイルは決して上書きしない
  return rel;
}

function checkNotePath(rel) {
  if (typeof rel !== 'string' || !/\.md$/i.test(rel)) throw new Error('.md のノートを指定してください');
  const abs = safeAbs(needVault(), rel);
  if (!fs.existsSync(abs)) throw new Error(`ノートが見つかりません: ${rel}`);
  return abs;
}

function appendText(rel, text, heading) {
  const abs = checkNotePath(rel);
  const add = redact(String(text || '')).trim();
  if (!add) throw new Error('追記する内容が空です');
  if (add.length > MAX_WRITE) throw new Error('内容が大きすぎます');
  const cur = fs.readFileSync(abs, 'utf8');
  const block = `${heading ? `\n### ${heading}（${ymd()} ${hm()}）\n` : `\n`}${add}\n`;
  fs.writeFileSync(abs, cur.replace(/\s*$/, '\n') + block, 'utf8');
}

const dateStr = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
const strArr = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, 50) : []);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// ------------------------------------------------------------
// ツール
// ------------------------------------------------------------
const TOOLS = [
  {
    name: 'log_experiment',
    description:
      '実験（学習・評価・解析・シミュレーションなど）の記録を、研究ノートの保管庫に新しい「実験ログ」ノートとして保存します。実験を実行した後、または結果をまとめたときに呼んでください。パラメータ・指標・実行したコマンド・結果の要約を残せます。保存先のパスを返すので、後で update_experiment で追記できます。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '短い題名（例: "lr=1e-3 で ResNet18 を学習"）' },
        project: { type: 'string', description: 'プロジェクト名（保管庫のプロジェクトノート名。例: "卒論"）' },
        purpose: { type: 'string', description: '目的・仮説' },
        params: { type: 'object', description: '条件・ハイパーパラメータ（キーと値）' },
        metrics: { type: 'object', description: '結果の指標（例: {"val_acc": 0.91, "loss": 0.23}）' },
        command: { type: 'string', description: '実行したコマンド' },
        cwd: { type: 'string', description: '実行した場所' },
        git_commit: { type: 'string' },
        git_branch: { type: 'string' },
        status: { type: 'string', enum: ['planned', 'running', 'done', 'failed'], description: '既定は done' },
        result: { type: 'string', description: '結果の要約（Markdown 可）' },
        notes: { type: 'string', description: '考察' },
        next: { type: 'string', description: '次にやること' },
        data_path: { type: 'string', description: 'データ・出力の保存場所' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['title'],
    },
    run(a) {
      const content = experimentNote({
        title: String(a.title),
        project: a.project,
        purpose: a.purpose,
        hypothesis: a.purpose,
        params: obj(a.params),
        metrics: obj(a.metrics),
        command: a.command,
        cwd: a.cwd,
        git: a.git_commit ? { commit: String(a.git_commit), branch: a.git_branch ? String(a.git_branch) : '' } : null,
        status: ['planned', 'running', 'done', 'failed'].includes(a.status) ? a.status : 'done',
        result: a.result,
        notes: a.notes,
        next: a.next,
        data_path: a.data_path,
        tags: strArr(a.tags),
        source: 'mcp',
      });
      const rel = writeNew(EXPERIMENT_FOLDER, `${ymd()}_${a.title}`, content);
      return `実験ログを保存しました: ${rel}`;
    },
  },
  {
    name: 'update_experiment',
    description: 'log_experiment で作った実験ログに、状態（running→done など）・指標・追記を反映します。既存の内容は消しません。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'log_experiment が返したパス' },
        status: { type: 'string', enum: ['planned', 'running', 'done', 'failed'] },
        metrics: { type: 'object', description: '追加の指標' },
        append: { type: 'string', description: '「結果」の後ろに追記する文章（Markdown）' },
      },
      required: ['path'],
    },
    run(a) {
      const abs = checkNotePath(a.path);
      let text = fs.readFileSync(abs, 'utf8');
      if (splitFrontmatter(text).data.type !== 'experiment') throw new Error('実験ログのノートではありません');
      if (['planned', 'running', 'done', 'failed'].includes(a.status)) text = setProperty(text, 'status', a.status);
      fs.writeFileSync(abs, text, 'utf8');
      const m = Object.entries(obj(a.metrics));
      const lines = [];
      if (m.length) lines.push('| 指標 | 値 |', '| --- | --- |', ...m.map(([k, v]) => `| ${k} | ${typeof v === 'object' ? JSON.stringify(v) : v} |`));
      if (a.append) lines.push('', String(a.append));
      if (lines.length) appendText(a.path, lines.join('\n'), '追記');
      return `更新しました: ${a.path}`;
    },
  },
  {
    name: 'save_ai_log',
    description:
      'AI との対話（この会話）の記録を、保管庫の「AI ログ」に新しいノートとして保存します。ユーザーが「会話を保存して」「ノートに残して」と頼んだとき、または作業の区切りで呼んでください。summary には要点、decisions には決めたこと、todos には次にやることを入れ、conversation には重要なやりとり（コードや結論を含む）を Markdown でまとめてください。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        tool: { type: 'string', description: '使っている AI ツール名（例: antigravity, vscode-copilot, claude-code, chatgpt）' },
        project: { type: 'string' },
        summary: { type: 'string', description: '要約（3〜10 行）' },
        decisions: { type: 'array', items: { type: 'string' } },
        todos: { type: 'array', items: { type: 'string' } },
        conversation: { type: 'string', description: 'やりとりの記録（Markdown）' },
        model: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['title', 'summary'],
    },
    run(a) {
      const content = aiLogNote({
        title: String(a.title),
        tool: a.tool ? String(a.tool) : 'agent',
        project: a.project,
        summary: a.summary,
        decisions: strArr(a.decisions),
        todos: strArr(a.todos),
        conversation: a.conversation,
        model: a.model,
        tags: strArr(a.tags),
      });
      const rel = writeNew(AILOG_FOLDER, `${ymd()}_${a.tool || 'agent'}_${a.title}`, content);
      return `AI ログを保存しました: ${rel}`;
    },
  },
  {
    name: 'add_task',
    description: '保管庫にタスクを追加します（タスクボードに表示されます）。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        due: { type: 'string', description: '期限 YYYY-MM-DD' },
        priority: { type: 'string', enum: ['high', 'mid', 'low'] },
        project: { type: 'string' },
        detail: { type: 'string' },
      },
      required: ['title'],
    },
    run(a) {
      const content =
        frontmatter({
          type: 'task',
          status: 'todo',
          priority: ['high', 'mid', 'low'].includes(a.priority) ? a.priority : 'mid',
          due: dateStr(a.due) || '',
          scheduled: '',
          project: linkify(a.project) || '',
          tags: ['from-ai'],
          created: ymd(),
        }) + `\n## 内容\n${redact(a.detail || '')}\n`;
      const rel = writeNew('20_Tasks', String(a.title), content);
      return `タスクを追加しました: ${rel}`;
    },
  },
  {
    name: 'add_note',
    description: '保管庫の Inbox（00_Inbox）に新しいメモを作ります。既存のノートは上書きしません。',
    inputSchema: {
      type: 'object',
      properties: { title: { type: 'string' }, content: { type: 'string', description: 'Markdown' }, tags: { type: 'array', items: { type: 'string' } } },
      required: ['title', 'content'],
    },
    run(a) {
      const content = frontmatter({ tags: ['from-ai', ...strArr(a.tags)], created: ymd() }) + `\n${redact(a.content)}\n`;
      const rel = writeNew('00_Inbox', String(a.title), content);
      return `メモを作成しました: ${rel}`;
    },
  },
  {
    name: 'append_to_daily',
    description: '今日の日記ノート（30_Daily）の末尾に追記します（研究ログ・作業メモなど）。日記が無ければ作ります。',
    inputSchema: { type: 'object', properties: { text: { type: 'string' }, heading: { type: 'string', description: '見出し（例: "AI との作業"）' } }, required: ['text'] },
    run(a) {
      const root = needVault();
      const rel = `30_Daily/${ymd()}.md`;
      const abs = safeAbs(root, rel);
      if (!fs.existsSync(abs)) {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, frontmatter({ type: 'daily', date: ymd(), tags: ['diary'] }) + '\n## 研究ログ\n', { flag: 'wx' });
      }
      appendText(rel, a.text, a.heading || 'AI からの記録');
      return `今日の日記に追記しました: ${rel}`;
    },
  },
];

// 読み取り系（--allow-read のときだけ）
const READ_TOOLS = [
  {
    name: 'search_notes',
    description: '保管庫のノートを全文検索します（空白区切りで AND）。',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] },
    run(a) {
      const idx = new VaultIndex(needVault());
      idx.scan();
      const res = idx.search(String(a.query), Math.min(Number(a.limit) || 10, 30));
      if (!res.length) return '見つかりませんでした';
      return res.map((r) => `- ${r.path}\n${r.hits.map((h) => `  - L${h.line}: ${redact(h.text)}`).join('\n')}`).join('\n');
    },
  },
  {
    name: 'read_note',
    description: '保管庫のノートを 1 つ読みます（.md のみ・最大 100KB）。',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    run(a) {
      const abs = checkNotePath(a.path);
      const text = fs.readFileSync(abs, 'utf8');
      return redact(text.length > 100_000 ? text.slice(0, 100_000) + '\n…（省略）' : text);
    },
  },
  {
    name: 'list_recent_experiments',
    description: '最近の実験ログ（題名・状態・日付・パス）を一覧します。',
    inputSchema: { type: 'object', properties: { limit: { type: 'number' } } },
    run(a) {
      const idx = new VaultIndex(needVault());
      idx.scan();
      const list = [...idx.entries.values()]
        .filter((e) => e.props && e.props.type === 'experiment')
        .sort((x, y) => String(y.props.date || '').localeCompare(String(x.props.date || '')) || y.mtime - x.mtime)
        .slice(0, Math.min(Number(a.limit) || 20, 100));
      return list.map((e) => `- ${e.props.date || ''} [${e.props.status || ''}] ${e.basename}（${e.path}）`).join('\n') || 'まだありません';
    },
  },
];

const ACTIVE_TOOLS = ALLOW_READ ? [...TOOLS, ...READ_TOOLS] : TOOLS;

// ------------------------------------------------------------
// MCP（JSON-RPC 2.0 を 1 行ずつ）
// ------------------------------------------------------------
const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

export function handleMessage(msg) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    if (msg && msg.id !== undefined) fail(msg.id, -32600, 'Invalid Request');
    return;
  }
  const { id, method, params = {} } = msg;
  if (id === undefined) return; // 通知（notifications/initialized など）は返事をしない
  try {
    switch (method) {
      case 'initialize':
        return reply(id, {
          protocolVersion: SUPPORTED.includes(params.protocolVersion) ? params.protocolVersion : SUPPORTED[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'mdnote', version: VERSION },
          instructions:
            'MDNote の研究ノート保管庫に記録するためのツールです。実験を行ったら log_experiment、会話の区切りやユーザーに頼まれたときは save_ai_log で記録してください。' +
            (ALLOW_READ ? '' : '（ノートを読むツールは無効です）'),
        });
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        return reply(id, { tools: ACTIVE_TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case 'tools/call': {
        const tool = ACTIVE_TOOLS.find((t) => t.name === params.name);
        if (!tool) return fail(id, -32602, `不明なツール: ${params.name}`);
        try {
          const text = tool.run(params.arguments || {});
          return reply(id, { content: [{ type: 'text', text }] });
        } catch (e) {
          return reply(id, { content: [{ type: 'text', text: `エラー: ${e.message}` }], isError: true });
        }
      }
      case 'resources/list':
        return reply(id, { resources: [] });
      case 'prompts/list':
        return reply(id, { prompts: [] });
      default:
        return fail(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    return fail(id, -32603, e.message);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (flag('--check')) {
    console.log(VAULT ? `保管庫: ${VAULT}` : '保管庫が見つかりません（--vault で指定してください）');
    console.log(`読み取りツール: ${ALLOW_READ ? '有効' : '無効'}`);
    process.exit(VAULT ? 0 : 1);
  }
  log(`起動しました（保管庫: ${VAULT || '未設定'}、読み取り: ${ALLOW_READ ? '有効' : '無効'}）`);
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return fail(null, -32700, 'Parse error');
    }
    if (Array.isArray(msg)) msg.forEach(handleMessage);
    else handleMessage(msg);
  });
  rl.on('close', () => process.exit(0));
}
