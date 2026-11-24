// node test/mcp-test.mjs … MCP サーバーを子プロセスで起動し、エディタと同じ手順でやりとりする
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-'));
const vault = path.join(tmp, 'Vault');
fs.cpSync(path.join(here, 'fixture-vault'), vault, { recursive: true });

function start(extra = []) {
  const p = spawn(process.execPath, [path.join(here, '..', 'mcp', 'server.mjs'), '--vault', vault, ...extra], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const waiters = new Map();
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const msg = JSON.parse(line);
      waiters.get(msg.id)?.(msg);
    }
  });
  let n = 0;
  const rpc = (method, params) =>
    new Promise((res) => {
      const id = ++n;
      waiters.set(id, res);
      p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  const notify = (method) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  return { p, rpc, notify };
}

const call = async (s, name, args) => (await s.rpc('tools/call', { name, arguments: args })).result;

const s = start();
const init = await s.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
assert.equal(init.result.protocolVersion, '2025-06-18');
assert.equal(init.result.serverInfo.name, 'mdnote');
s.notify('notifications/initialized');
const tools = (await s.rpc('tools/list', {})).result.tools.map((t) => t.name);
assert.deepEqual(tools, ['log_experiment', 'update_experiment', 'save_ai_log', 'add_task', 'add_note', 'append_to_daily']);
assert.ok(!tools.includes('read_note'), 'read tools are off by default');

// 実験ログ
let r = await call(s, 'log_experiment', {
  title: 'lr=1e-3 で学習', project: '卒論', purpose: '学習率の影響を見る',
  params: { lr: 0.001, epochs: 10 }, metrics: { val_acc: 0.91 }, command: 'python train.py --lr 1e-3 --api_key=sk-' + 'abcdefghijklmnopqrstuvwxyz123456',
  status: 'running', result: '途中経過は良好',
});
assert.ok(!r.isError, r.content[0].text);
const expRel = r.content[0].text.split(': ')[1];
assert.match(expRel, /^10_Research\/Experiments\/\d{4}-\d{2}-\d{2}_lr=1e-3 で学習\.md$/);
let text = fs.readFileSync(path.join(vault, expRel), 'utf8');
assert.match(text, /^---\ntype: experiment\nstatus: running\n/);
assert.match(text, /project: "\[\[卒論\]\]"/);
assert.match(text, /\| lr \| 0\.001 \|/);
assert.ok(!text.includes('sk-abcdefghijkl'), 'API key redacted');
assert.match(text, /伏せました/);
r = await call(s, 'update_experiment', { path: expRel, status: 'done', metrics: { test_acc: 0.9 }, append: '最終的に収束した' });
assert.ok(!r.isError, r.content[0].text);
text = fs.readFileSync(path.join(vault, expRel), 'utf8');
assert.match(text, /status: done/);
assert.match(text, /\| test_acc \| 0\.9 \|/);
assert.match(text, /最終的に収束した/);
// 同じ題名でも上書きしない
r = await call(s, 'log_experiment', { title: 'lr=1e-3 で学習' });
assert.match(r.content[0].text, / 1\.md$/);

// AI ログ・タスク・メモ・日記
r = await call(s, 'save_ai_log', { title: '前処理の相談', tool: 'antigravity', project: '卒論', summary: '正規化を追加', decisions: ['z-score を使う'], todos: ['再学習'], conversation: '**Q** どうする？\n**A** z-score' });
assert.ok(!r.isError);
const aiRel = r.content[0].text.split(': ')[1];
text = fs.readFileSync(path.join(vault, aiRel), 'utf8');
assert.match(text, /type: ai-log\ntool: antigravity/);
assert.match(text, /- \[ \] 再学習/);
r = await call(s, 'add_task', { title: '再学習する', due: '2026-11-25', priority: 'high', project: '卒論' });
assert.ok(fs.readFileSync(path.join(vault, '20_Tasks/再学習する.md'), 'utf8').includes('status: todo'));
r = await call(s, 'add_note', { title: 'メモ', content: 'hello' });
assert.ok(fs.existsSync(path.join(vault, '00_Inbox/メモ.md')));
r = await call(s, 'append_to_daily', { text: '今日は学習を回した' });
assert.match(r.content[0].text, /30_Daily\/\d{4}-\d{2}-\d{2}\.md/);

// 安全性：保管庫の外・隠しファイル・.md 以外・実験ログ以外への update は拒否
for (const bad of ['../../etc/passwd.md', '.obsidian/app.json', 'Home.md']) {
  r = await call(s, 'update_experiment', { path: bad, status: 'done' });
  assert.equal(r.isError, true, bad);
}
r = await call(s, 'read_note', { path: 'Home.md' });
assert.equal((await s.rpc('tools/call', { name: 'read_note', arguments: { path: 'Home.md' } })).error.code, -32602);
assert.equal((await s.rpc('unknown/method', {})).error.code, -32601);
s.p.kill();

// --allow-read のときだけ読める
const s2 = start(['--allow-read']);
await s2.rpc('initialize', { protocolVersion: '2024-11-05' });
r = await call(s2, 'read_note', { path: 'Home.md' });
assert.match(r.content[0].text, /# Home/);
r = await call(s2, 'search_notes', { query: '前処理' });
assert.match(r.content[0].text, /20_Tasks/);
r = await call(s2, 'list_recent_experiments', {});
assert.match(r.content[0].text, /running|done/);
r = await call(s2, 'read_note', { path: '../outside.md' });
assert.equal(r.isError, true);
s2.p.kill();

fs.rmSync(tmp, { recursive: true, force: true });
console.log('OK: MCP サーバー');
