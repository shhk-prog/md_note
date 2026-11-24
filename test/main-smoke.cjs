// node test/main-smoke.cjs … Electron を偽物に差し替えて、メインプロセスの保管庫処理を動かす
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdnote-'));
const userData = path.join(tmp, 'userData');
const vaultDir = path.join(tmp, 'Vault');
fs.cpSync(process.argv[2] || path.join(__dirname, 'fixture-vault'), vaultDir, { recursive: true });
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, 'mdnote-settings.json'), JSON.stringify({ lastVault: vaultDir }));

const handlers = new Map();
let opened = 0;
const sent = [];
let readyResolve;
const ready = new Promise((r) => (readyResolve = r));
const fakeWin = {
  id: 1,
  webContents: { send: (ch, data) => sent.push([ch, data]), once() {}, on() {}, isLoading: () => false, isCrashed: () => false, setWindowOpenHandler() {}, getURL: () => '' },
  isDestroyed: () => false, once() {}, on() {}, loadFile() {}, show() {}, focus() {},
};
const electron = {
  nativeTheme: { themeSource: 'system' },
  app: {
    name: 'MDNote',
    getVersion: () => '0.6.0',
    enableSandbox() {},
    whenReady: () => ready, on() {}, getPath: () => userData, addRecentDocument() {}, isPackaged: true, quit() {},
  },
  BrowserWindow: Object.assign(function () { return fakeWin; }, { getAllWindows: () => [fakeWin], getFocusedWindow: () => fakeWin, fromWebContents: () => fakeWin }),
  Menu: { buildFromTemplate: (t) => t, setApplicationMenu() {} },
  dialog: { showErrorBox: (a, b) => { throw new Error(a + b); }, showMessageBox: async () => ({ response: 0 }), showMessageBoxSync: () => 0 },
  ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on: () => {} },
  shell: { openExternal() {}, showItemInFolder() {}, openPath: async () => { opened++; return ''; } },
  session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {} } } },
};
const orig = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return electron;
  return orig.call(this, req, ...rest);
};

const { pathToFileURL } = require('url');
const TRUSTED = { sender: {}, senderFrame: { url: pathToFileURL(path.join(__dirname, '..', 'index.html')).href } };
const call = async (ch, ...args) => {
  const res = await handlers.get(ch)(TRUSTED, ...args);
  if (!res.ok) throw new Error(`${ch}: ${res.error}`);
  return res.value;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  require('../main.js');
  readyResolve();
  await wait(300);
  const info = await call('vault:get');
  assert.equal(info.root, vaultDir);
  assert.ok(info.files.length > 10);
  assert.equal(info.config.daily.folder, '30_Daily');
  assert.equal(info.config.newFileFolder, '00_Inbox');
  assert.equal(info.config.bookmarks[0].path, 'Home.md');

  // テンプレートからタスクを作る
  const tpls = await call('vault:templates');
  const taskTpl = tpls.find((t) => t.type === 'task');
  assert.ok(taskTpl, 'task template found');
  const rel = await call('vault:create-note', { folder: '20_Tasks', name: '新しいタスク', template: taskTpl.path, props: { status: 'doing' } });
  assert.equal(rel, '20_Tasks/新しいタスク.md');
  const text = fs.readFileSync(path.join(vaultDir, rel), 'utf8');
  assert.match(text, /^---\ntype: task\nstatus: doing\n/);
  assert.match(text, /created: \d{4}-\d{2}-\d{2}/);
  assert.ok(!text.includes('{{'));

  // 同名は「 1」付きになる
  assert.equal(await call('vault:create-note', { folder: '20_Tasks', name: '新しいタスク' }), '20_Tasks/新しいタスク 1.md');

  // 日記
  const daily = await call('vault:daily');
  assert.match(daily, /^30_Daily\/\d{4}-\d{2}-\d{2}\.md$/);
  assert.match(fs.readFileSync(path.join(vaultDir, daily), 'utf8'), /type: daily/);
  assert.equal(await call('vault:daily'), daily, 'same day returns existing');

  // 名前の変更でリンクが書き換わる
  const res = await call('vault:rename', '40_Projects/サンプルプロジェクト.md', '40_Projects/卒論.md');
  assert.equal(res.updated.length, 3); // タスク 2 件＋文献メモ 1 件
  const t2 = fs.readFileSync(path.join(vaultDir, '20_Tasks/サンプル_データ前処理を書く.md'), 'utf8');
  assert.match(t2, /project: "\[\[卒論\]\]"/);
  const info2 = await call('vault:get');
  assert.ok(info2.files.find((f) => f.path === '40_Projects/卒論.md'));

  // 検索・添付・削除
  const sr = await call('vault:search', '前処理');
  assert.equal(sr[0].path, '20_Tasks/サンプル_データ前処理を書く.md');
  const att = await call('vault:save-attachment', { name: 'Pasted image.png', data: new Uint8Array([137, 80, 78, 71]), fromPath: '10_Research/Notes/x.md' });
  assert.equal(att, '_attachments/Pasted image.png');
  await call('vault:trash', '20_Tasks/新しいタスク 1.md');
  assert.ok(fs.existsSync(path.join(vaultDir, '.trash/新しいタスク 1.md')));

  // ---- セキュリティ ----
  // 保管庫の外・隠しフォルダは読めない
  await assert.rejects(call('vault:read', '../userData/mdnote-settings.json'));
  await assert.rejects(call('vault:read', '.obsidian/app.json'), /隠し/);
  await assert.rejects(call('vault:write', '.git/hooks.md', 'x'), /隠し/);
  // 保管庫の外を指すシンボリックリンクはたどらない
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'SECRET');
  fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(vaultDir, '00_Inbox', 'link.md'));
  await assert.rejects(call('vault:read', '00_Inbox/link.md'), /外/);
  fs.symlinkSync(tmp, path.join(vaultDir, 'outside'));
  await assert.rejects(call('vault:write', 'outside/evil.md', 'x'), /外/);
  // .md / .base 以外は書き換えられない
  await assert.rejects(call('vault:write', '00_Inbox/run.command', 'rm -rf ~'), /種類/);
  // 実行ファイルなどは既定のアプリで開かない
  fs.writeFileSync(path.join(vaultDir, '00_Inbox', 'evil.command'), '#!/bin/sh\n');
  opened = 0;
  await assert.rejects(call('vault:open-external', '00_Inbox/evil.command'), /直接開きません/);
  assert.equal(opened, 0);
  await call('vault:open-external', '_attachments/Pasted image.png');
  assert.equal(opened, 1);
  // 画像以外は「貼り付け」で保存できない
  await assert.rejects(call('vault:save-attachment', { name: 'x.app', data: new Uint8Array([1]) }), /画像以外/);
  // 秘密の場所・隠しファイルは取り込めない
  fs.mkdirSync(path.join(os.homedir(), '.ssh-test-mdnote'), { recursive: true });
  const fakeKey = path.join(os.homedir(), '.ssh-test-mdnote', 'id_rsa');
  fs.writeFileSync(fakeKey, 'KEY');
  await assert.rejects(call('vault:import-file', fakeKey, '00_Inbox/x.md'), /秘密/);
  fs.rmSync(path.dirname(fakeKey), { recursive: true, force: true });
  const okFile = path.join(tmp, 'figure.png');
  fs.writeFileSync(okFile, 'PNG');
  assert.equal(await call('vault:import-file', okFile, '00_Inbox/x.md'), '_attachments/figure.png');
  // アプリの画面以外からの呼び出しは拒否
  const denied = await handlers.get('vault:read')({ sender: {}, senderFrame: { url: 'https://evil.example/' } }, 'Home.md');
  assert.equal(denied.ok, false);

  // 外部（Syncthing など）での変更が画面に通知される
  sent.length = 0;
  const target = path.join(vaultDir, '20_Tasks/サンプル_関連研究を読む.md');
  fs.writeFileSync(target, fs.readFileSync(target, 'utf8').replace('status: todo', 'status: done'));
  await wait(800);
  const changed = sent.find(([ch, d]) => ch === 'vault:file-changed' && d.path === '20_Tasks/サンプル_関連研究を読む.md');
  if (process.platform === 'linux' || process.platform === 'darwin') assert.ok(changed, 'file-changed broadcast');
  const idx = sent.filter(([ch]) => ch === 'vault:index').pop();
  assert.equal(idx[1].files.find((f) => f.path === '20_Tasks/サンプル_関連研究を読む.md').props.status, 'done');

  // 自分で書いたときは通知しない
  sent.length = 0;
  await call('vault:write', '00_Inbox/メモ.md', 'hello');
  await wait(600);
  assert.ok(!sent.some(([ch, d]) => ch === 'vault:file-changed' && d.path === '00_Inbox/メモ.md'));

  // ---- 設定 ----
  const st = await call('settings:get');
  assert.equal(st.app.theme, 'system');
  assert.equal(st.about.version, '0.6.0');
  assert.equal((await call('settings:set', 'theme', 'dark')).theme, 'dark');
  assert.equal(electron.nativeTheme.themeSource, 'dark');
  await assert.rejects(call('settings:set', 'theme', 'neon'));
  await assert.rejects(call('settings:set', 'evil', 1));
  const saved = JSON.parse(fs.readFileSync(path.join(userData, 'mdnote-settings.json'), 'utf8'));
  assert.equal(saved.prefs.theme, 'dark');
  assert.equal(saved.lastVault, vaultDir, 'other settings kept');
  assert.equal((await call('settings:reset')).theme, 'system');
  // 保管庫の設定（.obsidian/*.json）：他のキーは残す
  const cfg = await call('vault:set-config', 'newFileFolder', '10_Research/Notes');
  assert.equal(cfg.newFileFolder, '10_Research/Notes');
  const appJson = JSON.parse(fs.readFileSync(path.join(vaultDir, '.obsidian/app.json'), 'utf8'));
  assert.equal(appJson.newFileFolderPath, '10_Research/Notes');
  assert.equal(appJson.attachmentFolderPath, '_attachments');
  await call('vault:set-config', 'daily.format', 'YYYY/MM/YYYY-MM-DD');
  assert.match(await call('vault:daily'), /^30_Daily\/\d{4}\/\d{2}\/\d{4}-\d{2}-\d{2}\.md$/);
  await assert.rejects(call('vault:set-config', 'templates.folder', '../../etc'));
  await assert.rejects(call('vault:set-config', 'newFileFolder', '.git'));
  await assert.rejects(call('vault:set-config', 'unknown', 'x'));

  // ---- 説明書フォルダ ----
  // 起動時（保管庫を開いたとき）に置かれている
  assert.equal(fs.readdirSync(path.join(vaultDir, 'このアプリについて')).filter((n) => n.endsWith('.md')).length, 9);
  const h1 = await call('help:install', false);
  assert.equal(h1.written.length, 0, 'already installed at startup');
  const doc0 = fs.readFileSync(path.join(vaultDir, 'このアプリについて/00_概要.md'), 'utf8');
  assert.match(doc0, /mdnote_doc_version: "0\.6\.0"/);
  assert.ok(!doc0.includes('{{version}}'));
  fs.rmSync(path.join(vaultDir, 'このアプリについて/04_使い方とショートカット.md'));
  assert.deepEqual((await call('help:install', false)).written, ['このアプリについて/04_使い方とショートカット.md'], 'missing file restored');
  // 自分で書き換えた（印を消した）ファイルは上書きしない
  fs.writeFileSync(path.join(vaultDir, 'このアプリについて/05_困ったとき.md'), '# 自分のメモ\n');
  const h2 = await call('help:install', false);
  assert.deepEqual(h2.skipped, ['このアプリについて/05_困ったとき.md']);
  assert.equal(fs.readFileSync(path.join(vaultDir, 'このアプリについて/05_困ったとき.md'), 'utf8'), '# 自分のメモ\n');
  await call('help:install', true);
  assert.match(fs.readFileSync(path.join(vaultDir, 'このアプリについて/05_困ったとき.md'), 'utf8'), /困ったとき/);
  assert.equal(await call('help:first'), 'このアプリについて/00_概要.md');

  // ---- セキュリティ診断（落ちずに結果が返る） ----
  const items = await call('security:check');
  assert.ok(items.length >= 5);
  assert.ok(items.every((i) => ['ok', 'warn', 'unknown', 'info', 'manual'].includes(i.status) && i.label && i.group));
  assert.ok(items.some((i) => i.label === '保管庫の場所' && i.status === 'ok'));

  // Syncthing の設定ファイルの読み取り（本物の設定が無い環境でだけ、見本を置いて確かめる）
  const stCands = [
    path.join(os.homedir(), 'Library', 'Application Support', 'Syncthing', 'config.xml'),
    path.join(os.homedir(), '.local', 'state', 'syncthing', 'config.xml'),
    path.join(os.homedir(), '.config', 'syncthing', 'config.xml'),
  ];
  if (!stCands.some((p) => fs.existsSync(p))) {
    const stPath = stCands[2];
    fs.mkdirSync(path.dirname(stPath), { recursive: true });
    const xml = (versioning, gui, ga) => `<configuration version="37">
  <folder id="researchvault" label="ResearchVault" path="${vaultDir}" type="sendreceive">
    <device id="AAA" introducedBy=""><encryptionPassword></encryptionPassword></device>
    <device id="BBB" introducedBy=""></device>
    ${versioning}
  </folder>
  <device id="AAA" name="mac" compression="metadata" introducer="false"><address>dynamic</address><autoAcceptFolders>false</autoAcceptFolders></device>
  <device id="BBB" name="phone" compression="metadata" introducer="false"><address>dynamic</address><autoAcceptFolders>false</autoAcceptFolders></device>
  <gui enabled="true" tls="false">${gui}<apikey>k</apikey></gui>
  <options><globalAnnounceEnabled>${ga}</globalAnnounceEnabled><relaysEnabled>false</relaysEnabled><natEnabled>false</natEnabled></options>
</configuration>`;
    const find = (items, label) => items.find((i) => i.label === label);
    fs.writeFileSync(stPath, xml('<versioning type="staggered"><param key="maxAge" val="1"></param></versioning>', '<address>127.0.0.1:8384</address><user>me</user><password>$2a$10$x</password>', 'false'));
    let r = await call('security:check');
    assert.equal(find(r, '管理画面の待ち受け').status, 'ok');
    assert.equal(find(r, '管理画面のパスワード').status, 'ok');
    assert.equal(find(r, '家の LAN だけで同期').status, 'ok');
    assert.equal(find(r, '自動承認・紹介者').status, 'ok');
    assert.equal(find(r, 'つながっている端末').detail, '2 台（この Mac を含む）');
    assert.equal(find(r, 'バージョン管理（誤削除の保険）').status, 'ok');
    assert.ok(!JSON.stringify(r).includes('$2a$'), 'password hash never returned');
    fs.writeFileSync(stPath, xml('<versioning></versioning>', '<address>0.0.0.0:8384</address>', 'true'));
    r = await call('security:check');
    assert.equal(find(r, '管理画面の待ち受け').status, 'warn');
    assert.equal(find(r, '管理画面のパスワード').status, 'warn');
    assert.equal(find(r, '家の LAN だけで同期').status, 'warn');
    assert.equal(find(r, 'バージョン管理（誤削除の保険）').status, 'warn');
    fs.rmSync(path.dirname(stPath), { recursive: true, force: true });
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('OK: メインプロセスの保管庫処理');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
