#!/usr/bin/env node
// AI ツール・実験記録との連携をまとめて設定する
//   node tools/setup-ai.mjs [--vault /path/to/ResearchVault] [--yes]
//
// することごとに「設定しますか？ [y/N]」と聞きます。他のアプリの設定ファイルを書き換える前には
// 必ず「〜.bak-日時」というバックアップを作り、読めない（壊れた）設定ファイルには触りません。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { findVault } from '../mcp/server.mjs';

const HOME = os.homedir();
const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(APP, 'mcp', 'server.mjs');
const MDLOG = path.join(APP, 'tools', 'mdlog.py');
const NODE = process.execPath; // GUI アプリから起動されても見つかるよう絶対パスで書く
const argv = process.argv.slice(2);
const YES = argv.includes('--yes');
const vaultArg = argv.includes('--vault') ? argv[argv.indexOf('--vault') + 1] : null;

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = async (q) => {
  if (YES) return true;
  const a = (await rl.question(`${q} [y/N] `)).trim().toLowerCase();
  return a === 'y' || a === 'yes';
};
const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const say = (s = '') => console.log(s);

function readJson(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) return {};
  return JSON.parse(text); // 壊れていれば例外 → 呼び出し側で手動の案内に切り替える
}

function writeJsonWithBackup(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak-${stamp()}`);
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

async function mergeConfig(label, file, mutate, manual) {
  say(`\n■ ${label}`);
  say(`  設定ファイル: ${file}`);
  let data;
  try {
    data = readJson(file);
  } catch {
    say('  ⚠ このファイルは JSON として読めないので変更しません。次の内容を手で追加してください：');
    say(manual);
    return;
  }
  if (!(await ask('  設定しますか？'))) {
    say('  スキップしました。手で設定する場合は次の内容を追加します：');
    say(manual);
    return;
  }
  mutate(data);
  writeJsonWithBackup(file, data);
  say('  ✓ 設定しました（元のファイルは .bak-日時 に保存）');
}

const indent = (obj) => JSON.stringify(obj, null, 2).split('\n').map((l) => '    ' + l).join('\n');

async function main() {
  say('MDNote — AI ツール・実験記録との連携の設定');
  say('================================================');
  const vault = findVault(vaultArg);
  if (!vault) {
    say('保管庫が見つかりません。--vault /path/to/ResearchVault を付けて実行してください。');
    process.exit(1);
  }
  say(`保管庫: ${vault}`);
  say(`MDNote: ${APP}`);

  // 1) 保管庫の場所を記録（mdlog と MCP サーバーが使う）
  const cfgFile = path.join(HOME, '.config', 'mdnote', 'config.json');
  say(`\n■ 記録先の保管庫を ${cfgFile} に保存`);
  if (await ask('  保存しますか？')) {
    const cur = (() => {
      try {
        return readJson(cfgFile);
      } catch {
        return {};
      }
    })();
    cur.vault = vault;
    writeJsonWithBackup(cfgFile, cur);
    say('  ✓ 保存しました');
  }

  // 2) mdlog コマンド
  const bin = path.join(HOME, '.local', 'bin');
  const wrapper = path.join(bin, 'mdlog');
  say(`\n■ ターミナルで mdlog と打てるようにする（${wrapper}）`);
  if (await ask('  作成しますか？')) {
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(wrapper, `#!/bin/sh\n# MDNote の実験・会話記録ツール\nexec python3 "${MDLOG}" "$@"\n`, { mode: 0o755 });
    say('  ✓ 作成しました');
    if (!(process.env.PATH || '').split(':').includes(bin)) {
      const rc = path.join(HOME, '.zshrc');
      say(`  ${bin} が PATH に入っていません。`);
      const already = fs.existsSync(rc) && fs.readFileSync(rc, 'utf8').includes('.local/bin');
      if (already) say(`  ${rc} にはすでに設定があります（新しいターミナルで有効）`);
      else if (await ask(`  ${rc} に追記しますか？`)) {
        fs.appendFileSync(rc, `\n# MDNote（mdlog）\nexport PATH="$HOME/.local/bin:$PATH"\n`);
        say('  ✓ 追記しました（新しいターミナルから有効）');
      }
    }
  }

  // 3) MCP サーバーの設定（Antigravity / VS Code / Claude Code）
  say('\n■ AI エージェントに渡す権限');
  say('  既定は「書き込みだけ」：実験ログ・会話ログ・タスク・メモを新しく作る／追記する');
  say('  「読み取りも許可」にすると、エージェントがノートを検索・閲覧できます（ノートの内容がその AI の会社に送られます）');
  const allowRead = YES ? false : await ask('  読み取りも許可しますか？（分からなければ N）');
  const args = [SERVER, '--vault', vault, ...(allowRead ? ['--allow-read'] : [])];
  const stdioEntry = { command: NODE, args };

  // Antigravity（2.0 / IDE / CLI で共通の設定。古い場所があればそちらにも）
  const agyFiles = [path.join(HOME, '.gemini', 'config', 'mcp_config.json')];
  const legacy = path.join(HOME, '.gemini', 'antigravity', 'mcp_config.json');
  if (fs.existsSync(legacy)) agyFiles.push(legacy);
  for (const f of agyFiles) {
    await mergeConfig('Antigravity', f, (d) => {
      d.mcpServers = d.mcpServers || {};
      d.mcpServers.mdnote = stdioEntry;
    }, indent({ mcpServers: { mdnote: stdioEntry } }));
  }

  // VS Code（ユーザー設定の mcp.json。すべてのワークスペースで使える）
  const vsFile = path.join(HOME, 'Library', 'Application Support', 'Code', 'User', 'mcp.json');
  await mergeConfig('VS Code（GitHub Copilot のエージェントなど）', vsFile, (d) => {
    d.servers = d.servers || {};
    d.servers.mdnote = { type: 'stdio', ...stdioEntry };
  }, indent({ servers: { mdnote: { type: 'stdio', ...stdioEntry } } }));

  // Claude Code：MCP はコマンドで追加、会話の自動記録はフックで
  say('\n■ Claude Code（使っている場合）');
  say('  MCP サーバーの追加は、ターミナルで次を実行します：');
  say(`    claude mcp add --scope user mdnote -- "${NODE}" ${args.map((a) => `"${a}"`).join(' ')}`);
  const ccFile = path.join(HOME, '.claude', 'settings.json');
  const hookCmd = `python3 "${MDLOG}" hook claude-code`;
  await mergeConfig('Claude Code の会話を自動で保管庫に記録（応答のたびに更新）', ccFile, (d) => {
    d.hooks = d.hooks || {};
    for (const ev of ['Stop', 'SessionEnd']) {
      d.hooks[ev] = d.hooks[ev] || [];
      const exists = JSON.stringify(d.hooks[ev]).includes('mdlog.py');
      if (!exists) d.hooks[ev].push({ hooks: [{ type: 'command', command: hookCmd, timeout: 30 }] });
    }
  }, indent({ hooks: { Stop: [{ hooks: [{ type: 'command', command: hookCmd, timeout: 30 }] }] } }));

  say('\n■ 仕上げ');
  say('  ・Antigravity：設定 → Customizations → Installed MCP Servers で「Refresh」');
  say('  ・VS Code：コマンドパレット →「MCP: List Servers」で mdnote を開始');
  say(`  ・エージェントへの指示の例は ${path.join(APP, 'tools', 'AGENT_RULES.md')} にあります（プロジェクトのルールに貼る）`);
  say('  ・確認：エージェントに「mdnote の log_experiment でテスト記録を 1 件作って」と頼む');
  say('\n記録しないプロジェクトには、そのフォルダに .mdlog-ignore という空ファイルを置いてください。');
  rl.close();
}

main().catch((e) => {
  console.error(e);
  rl.close();
  process.exit(1);
});
