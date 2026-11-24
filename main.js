// Electron メインプロセス：ウィンドウ・メニュー・ファイル入出力・保管庫（フォルダ）の管理
const { app, BrowserWindow, Menu, dialog, ipcMain, shell, session, nativeTheme } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

// 画面（レンダラー）はすべてサンドボックスで動かす
app.enableSandbox();

// 保管庫まわりの処理は lib/*.mjs（ESM）にあるので起動時に読み込む
let V = null; // lib/vault.mjs
let L = null; // lib/links.mjs
let T = null; // lib/template.mjs
let Y = null; // lib/yaml.mjs
let S = null; // lib/security.mjs
let P = null; // lib/settings.mjs
let prefs = null; // アプリの設定（検査済み）
const DOCS_DIR = path.join(__dirname, 'docs', 'このアプリについて');
const DOCS_FOLDER = 'このアプリについて';
const HOME = os.homedir();
const INDEX_URL = pathToFileURL(path.join(__dirname, 'index.html')).href;

// アプリ自身の画面から来た IPC だけ受け付ける
const decodeUrl = (u) => {
  try {
    return decodeURI(String(u).split('#')[0].split('?')[0]).normalize('NFC');
  } catch {
    return '';
  }
};
const INDEX_URL_DECODED = decodeUrl(INDEX_URL);
function trusted(e) {
  const url = e && e.senderFrame ? e.senderFrame.url : '';
  return !!url && decodeUrl(url) === INDEX_URL_DECODED;
}

// 保管庫の外のファイルは、ユーザーが開いた・保存先に選んだものだけ書き込める
const knownExternal = new Set();

const pendingFiles = [];
let quitting = false;
app.on('before-quit', () => {
  quitting = true;
});
const windowPaths = new Map(); // ウィンドウ id → そのウィンドウのタブで開いているファイル

// ------------------------------------------------------------
// 設定（最後に開いた保管庫など）
// ------------------------------------------------------------
const settingsPath = () => path.join(app.getPath('userData'), 'mdnote-settings.json');
function loadSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
  } catch {
    return {};
  }
}
function saveSettings(s) {
  try {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 2));
  } catch {
    /* 保存できなくても動作は続ける */
  }
}

// ------------------------------------------------------------
// 保管庫
// ------------------------------------------------------------
let vault = null; // { root, index, watcher, lastWritten: Map, config }

function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

function readJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}

// Obsidian の設定（.obsidian/*.json）を読む。無ければ既定値
function readConfig(root) {
  const o = (f) => readJson(path.join(root, '.obsidian', f), {});
  const appCfg = o('app.json');
  const daily = o('daily-notes.json');
  const tpl = o('templates.json');
  const bookmarks = o('bookmarks.json');
  const strip = (s) => String(s || '').replace(/^\/+|\/+$/g, '');
  return {
    attachmentFolderPath: appCfg.attachmentFolderPath ?? '_attachments',
    newFileFolder: appCfg.newFileLocation === 'folder' ? strip(appCfg.newFileFolderPath) : appCfg.newFileLocation === 'current' ? null : '',
    daily: {
      folder: strip(daily.folder),
      format: daily.format || 'YYYY-MM-DD',
      template: strip(daily.template),
    },
    templates: {
      folder: strip(tpl.folder) || '_templates',
      dateFormat: tpl.dateFormat || 'YYYY-MM-DD',
      timeFormat: tpl.timeFormat || 'HH:mm',
    },
    bookmarks: (bookmarks.items || [])
      .filter((b) => b && b.type === 'file' && b.path)
      .map((b) => ({ path: b.path, title: b.title || null })),
  };
}

function vaultInfo() {
  if (!vault) return null;
  return { ...vault.index.snapshot(), config: vault.config };
}

let indexTimer = null;
function scheduleIndexBroadcast() {
  clearTimeout(indexTimer);
  indexTimer = setTimeout(() => broadcast('vault:index', vaultInfo()), 200);
}

let rescanTimer = null;
function scheduleRescan() {
  clearTimeout(rescanTimer);
  rescanTimer = setTimeout(() => {
    if (!vault) return;
    vault.index.scan();
    scheduleIndexBroadcast();
  }, 400);
}

// 外部（Syncthing・Finder・Obsidian など）での変更を拾う
const fsTimers = new Map();
function onFsEvent(filename) {
  if (!vault) return;
  if (!filename) return scheduleRescan();
  const rel = String(filename).split(path.sep).join('/').normalize('NFC');
  if (rel.split('/').some((part) => V.isHiddenPart(part))) {
    if (rel.startsWith('.obsidian/')) {
      vault.config = readConfig(vault.root);
      scheduleIndexBroadcast();
    }
    return;
  }
  clearTimeout(fsTimers.get(rel));
  fsTimers.set(
    rel,
    setTimeout(() => {
      fsTimers.delete(rel);
      handleFsChange(rel);
    }, 150)
  );
}

function handleFsChange(rel) {
  if (!vault) return;
  let stat = null;
  try {
    stat = fs.statSync(V.safeAbs(vault.root, rel));
  } catch {
    stat = null;
  }
  if (stat && stat.isDirectory()) return scheduleRescan();
  if (!stat) {
    // 消えた（または名前が変わった）
    if (vault.index.entries.has(rel)) {
      vault.index.updateFile(rel);
      broadcast('vault:file-deleted', { path: rel });
      scheduleIndexBroadcast();
    } else {
      // フォルダごと消えた可能性
      const prefix = rel + '/';
      if ([...vault.index.entries.keys()].some((p) => p.startsWith(prefix))) scheduleRescan();
    }
    return;
  }
  const isMd = /\.md$/i.test(rel);
  let content = null;
  if (isMd) {
    try {
      content = fs.readFileSync(V.safeAbs(vault.root, rel), 'utf8');
    } catch {
      return;
    }
  }
  vault.index.updateFile(rel);
  scheduleIndexBroadcast();
  // 自分で書いた内容と同じなら画面には通知しない
  if (isMd && vault.lastWritten.get(rel) !== content) {
    vault.lastWritten.delete(rel);
    broadcast('vault:file-changed', { path: rel, content });
  } else if (!isMd) {
    broadcast('vault:file-changed', { path: rel, content: null });
  }
}

function closeVault() {
  if (!vault) return;
  try {
    vault.watcher && vault.watcher.close();
  } catch {
    /* 無視 */
  }
  vault = null;
}

function openVault(root) {
  root = path.resolve(root);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`フォルダが見つかりません: ${root}`);
  try {
    root = fs.realpathSync(root);
  } catch {
    /* そのまま */
  }
  const problem = S.vaultRootProblem(root, HOME);
  if (problem) throw new Error(problem);
  closeVault();
  const index = new V.VaultIndex(root);
  index.scan();
  vault = { root, index, lastWritten: new Map(), config: readConfig(root), watcher: null };
  try {
    vault.watcher = fs.watch(root, { recursive: true }, (_e, filename) => onFsEvent(filename));
    vault.watcher.on('error', () => {
      /* フォルダが消えたなど。次に開き直すまで監視は止まる */
    });
  } catch {
    vault.watcher = null; // 監視できない環境でも手動の再読み込みで使える
  }
  const s = loadSettings();
  s.lastVault = root;
  s.recentVaults = [root, ...(s.recentVaults || []).filter((p) => p !== root)].slice(0, 8);
  saveSettings(s);
  app.addRecentDocument(root);
  buildMenu();
  warnIfCloud(root, s);
  if (prefs && prefs.installHelpDocs) {
    try {
      installHelpDocs(false);
    } catch {
      /* 説明書が置けなくても保管庫は使える */
    }
  }
  return vaultInfo();
}

// 同梱の説明書を保管庫の「このアプリについて」フォルダへ置く。
// 自分で書き換えたファイルは上書きしない（force のときは上書き）。同じ版なら何もしない
function installHelpDocs(force) {
  const v = requireVault();
  if (!fs.existsSync(DOCS_DIR)) return { written: [], skipped: [] };
  const version = app.getVersion();
  const written = [];
  const skipped = [];
  for (const name of fs.readdirSync(DOCS_DIR).filter((n) => n.endsWith('.md')).sort()) {
    const rel = `${DOCS_FOLDER}/${name}`;
    const src = fs.readFileSync(path.join(DOCS_DIR, name), 'utf8').replace(/\{\{version\}\}/g, version);
    const abs = V.safeAbs(v.root, rel);
    if (fs.existsSync(abs) && !force) {
      const cur = fs.readFileSync(abs, 'utf8');
      const m = /^mdnote_doc_version:\s*"?([^"\n]+)"?/m.exec(cur);
      if (!m) {
        skipped.push(rel); // 印がない＝自分で作った or 書き換えたファイル
        continue;
      }
      if (m[1] === version || cur === src) continue;
    }
    writeVaultFile(rel, src);
    written.push(rel);
  }
  return { written, skipped };
}

// 保管庫がクラウド同期フォルダの中なら一度だけ知らせる（ノートが意図せず外部に保存される）
function warnIfCloud(root, s) {
  const cloud = S.cloudSyncName(root, HOME) || (S.ICLOUD_DESKTOP_DOCS(root, HOME) ? 'iCloud（「デスクトップと書類」を同期している場合）' : null);
  if (!cloud) return;
  s.cloudWarned = s.cloudWarned || {};
  if (s.cloudWarned[root]) return;
  s.cloudWarned[root] = true;
  saveSettings(s);
  setTimeout(() => {
    dialog.showMessageBox({
      type: 'warning',
      message: `この保管庫は ${cloud} に保存される場所にあります`,
      detail:
        'ノートがクラウドにも送られます。家の中だけで同期したい場合は、保管庫をホームフォルダ直下（例: ~/ResearchVault）などクラウド同期の外に移してください。',
      buttons: ['OK'],
    });
  }, 500);
}

function requireVault() {
  if (!vault) throw new Error('保管庫が開かれていません');
  return vault;
}

function writeVaultFile(rel, content) {
  const v = requireVault();
  const abs = V.safeAbs(v.root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  v.lastWritten.set(rel, content);
  fs.writeFileSync(abs, content, 'utf8');
  v.index.updateFile(rel);
  scheduleIndexBroadcast();
}

function attachmentFolderFor(fromRel) {
  const cfg = requireVault().config.attachmentFolderPath;
  const noteDir = fromRel && fromRel.includes('/') ? fromRel.slice(0, fromRel.lastIndexOf('/')) : '';
  if (cfg === '/' || cfg === '') return '';
  if (cfg === './' || cfg === '.') return noteDir;
  if (cfg.startsWith('./')) return [noteDir, cfg.slice(2)].filter(Boolean).join('/');
  return cfg.replace(/^\/+|\/+$/g, '');
}

function templateList() {
  const v = requireVault();
  const folder = v.config.templates.folder;
  return [...v.index.entries.values()]
    .filter((e) => e.ext === 'md' && (e.folder === folder || e.folder.startsWith(folder + '/')))
    .map((e) => ({ name: e.basename, path: e.path, type: e.props && e.props.type ? String(e.props.type) : null }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ja'));
}

function renderTemplate(tplRel, title, date = new Date()) {
  const v = requireVault();
  const text = fs.readFileSync(V.safeAbs(v.root, tplRel), 'utf8');
  return T.applyTemplate(text, { title, date, dateFormat: v.config.templates.dateFormat, timeFormat: v.config.templates.timeFormat });
}

function findTemplate(nameOrPath) {
  if (!nameOrPath) return null;
  const list = templateList();
  return (
    list.find((t) => t.path === nameOrPath || t.path === nameOrPath + '.md') ||
    list.find((t) => t.name === nameOrPath) ||
    null
  );
}

// ------------------------------------------------------------
// ウィンドウ
// ------------------------------------------------------------
// Finder から .md をダブルクリック／ドックにドロップしたとき（起動前にも届く）
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (app.isReady()) openFile(filePath);
  else pendingFiles.push(filePath);
});

function createWindow(initialFiles = []) {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 560,
    minHeight: 360,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 13 },
    backgroundColor: '#1e1e1e',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      webviewTag: false,
    },
  });
  const id = win.id;

  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.on('devtools-opened', () => {
    if (app.isPackaged && !(prefs && prefs.allowDevTools)) win.webContents.closeDevTools();
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.once('did-finish-load', () => initialFiles.forEach((p) => sendFile(win, p)));

  // リンクはブラウザで開く（アプリ内で遷移させない）
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url, win);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) {
      e.preventDefault();
      openExternalUrl(url, win);
    }
  });

  // 閉じる前に画面側へ知らせ、自動保存を済ませてもらう（未保存の単体ファイルがあれば確認）。
  // 画面側が閉じてよいと判断したら close-window が届く。キャンセルされた場合に備えて 4 秒で受付を戻す
  win.on('close', (e) => {
    if (win.forceClose || win.webContents.isCrashed()) return;
    e.preventDefault();
    if (win.closeRequested) return;
    win.closeRequested = true;
    win.webContents.send('menu', 'request-close');
    setTimeout(() => {
      if (!win.isDestroyed()) {
        win.closeRequested = false;
        quitting = false; // 終了がキャンセルされた
      }
    }, 4000);
  });
  win.on('closed', () => {
    windowPaths.delete(id);
    if (quitting && BrowserWindow.getAllWindows().length === 0) app.quit();
  });
  win.on('enter-full-screen', () => win.webContents.send('fullscreen', true));
  win.on('leave-full-screen', () => win.webContents.send('fullscreen', false));

  return win;
}

function vaultRelOf(absPath) {
  if (!vault) return null;
  const r = path.relative(vault.root, absPath);
  if (!r || r.startsWith('..') || path.isAbsolute(r)) return null;
  return r.split(path.sep).join('/').normalize('NFC');
}

function sendFile(win, filePath) {
  const rel = vaultRelOf(filePath);
  if (rel) {
    win.webContents.send('vault:open', { path: rel });
    return;
  }
  let content;
  try {
    if (!/\.(md|markdown|txt)$/i.test(filePath)) throw new Error('Markdown（.md）とテキスト（.txt）以外は開けません');
    if (S.isSensitivePath(fs.realpathSync(filePath), HOME)) throw new Error('秘密情報やシステムのファイルが置かれる場所のファイルは開けません');
    if (fs.statSync(filePath).size > S.MAX_READ_BYTES) throw new Error('ファイルが大きすぎます');
    content = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    dialog.showErrorBox('ファイルを開けませんでした', String(err.message || err));
    return;
  }
  knownExternal.add(path.resolve(filePath));
  app.addRecentDocument(filePath);
  win.webContents.send('file-opened', { path: filePath, content });
}

// ファイルを開く：どこかのタブで開いていればそこへ、なければ（指定または前面の）ウィンドウの新しいタブで
function openFile(filePath, preferredWin) {
  filePath = path.resolve(filePath);
  try {
    if (fs.statSync(filePath).isDirectory()) {
      openVaultAndNotify(filePath);
      return;
    }
  } catch {
    /* 下でエラー表示 */
  }
  for (const w of BrowserWindow.getAllWindows()) {
    if ((windowPaths.get(w.id) || []).includes(filePath)) {
      w.show();
      w.focus();
      w.webContents.send('focus-path', filePath);
      return;
    }
  }
  const target = preferredWin || BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  if (!target) {
    createWindow([filePath]);
    return;
  }
  if (target.webContents.isLoading()) target.webContents.once('did-finish-load', () => sendFile(target, filePath));
  else sendFile(target, filePath);
  target.show();
  target.focus();
}

async function showOpenDialog() {
  const res = await dialog.showOpenDialog({
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Markdown', extensions: ['md', 'markdown', 'txt'] },
      { name: 'すべてのファイル', extensions: ['*'] },
    ],
  });
  if (!res.canceled) res.filePaths.forEach((p) => openFile(p));
}

function openVaultAndNotify(root) {
  try {
    const info = openVault(root);
    broadcast('vault:opened', info);
    if (!BrowserWindow.getAllWindows().length) createWindow();
  } catch (err) {
    dialog.showErrorBox('保管庫を開けませんでした', String(err.message || err));
  }
}

async function showVaultDialog() {
  const res = await dialog.showOpenDialog({
    title: '保管庫にするフォルダを選択',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || !res.filePaths[0]) return null;
  openVaultAndNotify(res.filePaths[0]);
  return vaultInfo();
}

// 前面のウィンドウにコマンドを送る（ウィンドウが無ければ必要に応じて作る）
function sendToFocused(cmd, createIfNone = false) {
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  if (win) win.webContents.send('menu', cmd);
  else if (createIfNone) {
    const w = createWindow();
    w.webContents.once('did-finish-load', () => w.webContents.send('menu', cmd));
  }
}

function buildMenu() {
  const recent = (loadSettings().recentVaults || []).filter((p) => fs.existsSync(p));
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about', label: 'MDNote について' },
        { type: 'separator' },
        { label: '設定…', accelerator: 'CmdOrCtrl+,', click: () => sendToFocused('open-settings', true) },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'ファイル',
      submenu: [
        { label: '新規ノート', accelerator: 'CmdOrCtrl+N', click: () => sendToFocused('new-note', true) },
        { label: '新規タブ', accelerator: 'CmdOrCtrl+T', click: () => sendToFocused('new-tab', true) },
        { label: '新規ウィンドウ', accelerator: 'Shift+CmdOrCtrl+N', click: () => createWindow() },
        { type: 'separator' },
        { label: 'ノートを検索して開く…', accelerator: 'CmdOrCtrl+P', click: () => sendToFocused('quick-open', true) },
        { label: '今日の日記', accelerator: 'Alt+CmdOrCtrl+D', click: () => sendToFocused('daily-note', true) },
        { label: 'Home を開く', accelerator: 'Shift+CmdOrCtrl+H', click: () => sendToFocused('open-home', true) },
        { type: 'separator' },
        { label: '保管庫を開く…', accelerator: 'Shift+CmdOrCtrl+O', click: showVaultDialog },
        {
          label: '最近の保管庫',
          enabled: recent.length > 0,
          submenu: recent.length ? recent.map((p) => ({ label: p, click: () => openVaultAndNotify(p) })) : [{ label: 'なし', enabled: false }],
        },
        { label: 'ファイルを開く…', accelerator: 'CmdOrCtrl+O', click: showOpenDialog },
        { role: 'recentDocuments', submenu: [{ role: 'clearRecentDocuments' }] },
        { label: '閉じたタブを開き直す', accelerator: 'Shift+CmdOrCtrl+T', click: () => sendToFocused('reopen-tab') },
        { type: 'separator' },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => sendToFocused('save') },
        { label: '別名で保存…', accelerator: 'Shift+CmdOrCtrl+S', click: () => sendToFocused('save-as') },
        { label: 'Finder で表示', click: () => sendToFocused('reveal') },
        { type: 'separator' },
        { label: 'タブを閉じる', accelerator: 'CmdOrCtrl+W', click: () => sendToFocused('close-tab') },
        {
          label: 'ウィンドウを閉じる',
          accelerator: 'Shift+CmdOrCtrl+W',
          click: () => {
            const w = BrowserWindow.getFocusedWindow();
            if (w) w.close();
          },
        },
      ],
    },
    {
      label: '編集',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'selectAll' },
        { type: 'separator' },
        { label: 'テンプレートを挿入…', accelerator: 'Alt+CmdOrCtrl+T', click: () => sendToFocused('insert-template') },
        { label: '保管庫を全文検索', accelerator: 'Shift+CmdOrCtrl+F', click: () => sendToFocused('vault-search', true) },
      ],
    },
    {
      label: '表示',
      submenu: [
        { label: '閲覧モード切り替え', accelerator: 'CmdOrCtrl+E', click: () => sendToFocused('toggle-reading') },
        { label: 'サイドバー', accelerator: 'CmdOrCtrl+\\', click: () => sendToFocused('toggle-sidebar') },
        { label: 'プロパティ欄', accelerator: 'Alt+CmdOrCtrl+P', click: () => sendToFocused('toggle-props') },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        // 開発者ツールは設定で許可したとき（または開発中）だけ
        ...(prefs && (prefs.allowDevTools || !app.isPackaged) ? [{ role: 'toggleDevTools' }] : []),
      ],
    },
    {
      label: 'ヘルプ',
      submenu: [
        { label: '説明書（このアプリについて）を開く', click: () => sendToFocused('open-help', true) },
        { label: 'セキュリティ診断…', click: () => sendToFocused('open-settings:security', true) },
      ],
    },
    {
      role: 'windowMenu',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { label: '次のタブ', accelerator: 'Shift+CmdOrCtrl+]', click: () => sendToFocused('next-tab') },
        { label: '前のタブ', accelerator: 'Shift+CmdOrCtrl+[', click: () => sendToFocused('prev-tab') },
        { type: 'separator' },
        { role: 'front' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ------------------------------------------------------------
// レンダラーとのやりとり（単体ファイル：保管庫の外の .md 用）
// ------------------------------------------------------------
ipcMain.handle('save', async (e, content, filePath, saveAs) => {
  if (!trusted(e) || typeof content !== 'string') return null;
  const win = BrowserWindow.fromWebContents(e.sender);
  let target = filePath;
  // 画面側から渡されたパスには、開いた・選んだことのあるファイルでなければ書かない
  if (target && !knownExternal.has(path.resolve(target))) target = null;
  if (!target || saveAs) {
    const res = await dialog.showSaveDialog(win, {
      defaultPath: target || (vault ? path.join(vault.root, '無題.md') : '無題.md'),
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
    });
    if (res.canceled || !res.filePath) return null;
    target = res.filePath;
  }
  const rel0 = vaultRelOf(target);
  if (rel0 && S.hasHiddenSegment(rel0)) {
    dialog.showErrorBox('保存できませんでした', '保管庫の隠しフォルダには保存できません');
    return null;
  }
  knownExternal.add(path.resolve(target));
  try {
    await fs.promises.writeFile(target, content, 'utf8');
  } catch (err) {
    dialog.showErrorBox('保存できませんでした', String(err.message || err));
    return null;
  }
  app.addRecentDocument(target);
  const rel = vaultRelOf(target);
  if (rel) {
    vault.lastWritten.set(rel, content);
    vault.index.updateFile(rel);
    scheduleIndexBroadcast();
  }
  return { path: target, rel };
});

ipcMain.handle('confirm-close-tab', async (e, name) => {
  if (!trusted(e)) return 2;
  const win = BrowserWindow.fromWebContents(e.sender);
  const res = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['保存', '保存しない', 'キャンセル'],
    defaultId: 0,
    cancelId: 2,
    message: `「${name}」の変更を保存しますか？`,
  });
  return res.response;
});

ipcMain.handle('confirm', async (e, opts) => {
  if (!trusted(e) || !opts || typeof opts !== 'object') return -1;
  const win = BrowserWindow.fromWebContents(e.sender);
  const res = await dialog.showMessageBox(win, {
    type: opts.type || 'question',
    buttons: opts.buttons || ['OK', 'キャンセル'],
    defaultId: 0,
    cancelId: (opts.buttons || ['OK', 'キャンセル']).length - 1,
    message: opts.message || '',
    detail: opts.detail || undefined,
  });
  return res.response;
});

ipcMain.on('report-tabs', (e, info) => {
  if (!trusted(e) || !info) return;
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win) return;
  const abs = (p) => (p && vault && !path.isAbsolute(p) ? path.join(vault.root, p) : p);
  windowPaths.set(win.id, (info.paths || []).map(abs));
  win.setDocumentEdited(!!info.dirty);
  win.setRepresentedFilename(abs(info.activePath) || '');
  win.setTitle(info.title || 'MDNote');
});

// 画面側から「このファイルを開いて」と頼まれるのは、ドロップされた .md と閉じたタブの再オープンだけ
ipcMain.on('open-path', (e, p) => {
  if (!trusted(e) || typeof p !== 'string' || !path.isAbsolute(p) || !/\.(md|markdown|txt)$/i.test(p)) return;
  openFile(p, BrowserWindow.fromWebContents(e.sender));
});
ipcMain.on('open-file-dialog', (e) => trusted(e) && showOpenDialog());

ipcMain.on('close-window', (e) => {
  if (!trusted(e)) return;
  const win = BrowserWindow.fromWebContents(e.sender);
  if (win) {
    win.forceClose = true;
    win.close();
  }
});

// ------------------------------------------------------------
// 保管庫の IPC（パスはすべて保管庫からの相対パス、区切りは /）
// ------------------------------------------------------------
function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!trusted(e)) return { ok: false, error: '許可されていない呼び出しです' };
    try {
      return { ok: true, value: await fn(e, ...args) };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });
}

handle('vault:get', () => vaultInfo());
handle('vault:choose', () => showVaultDialog());

handle('vault:read', (_e, rel) => {
  const abs = V.safeAbs(requireVault().root, rel);
  if (fs.statSync(abs).size > S.MAX_READ_BYTES) throw new Error('ファイルが大きすぎます（20MB まで）');
  return fs.readFileSync(abs, 'utf8');
});

handle('vault:write', (_e, rel, content) => {
  if (typeof content !== 'string') throw new Error('不正な内容です');
  if (!/\.(md|base|canvas|txt)$/i.test(rel)) throw new Error('この種類のファイルは書き換えられません');
  writeVaultFile(rel, content);
  return true;
});

handle('vault:exists', (_e, rel) => fs.existsSync(V.safeAbs(requireVault().root, rel)));

// 新しいノートを作る。opts: { folder, name, template, props, content, open }
handle('vault:create-note', (_e, opts = {}) => {
  const v = requireVault();
  let folder = opts.folder;
  if (folder === undefined || folder === null) folder = v.config.newFileFolder || '';
  folder = String(folder).replace(/^\/+|\/+$/g, '');
  const name = V.sanitizeName(opts.name || '無題');
  const rel = opts.exact ? `${folder ? folder + '/' : ''}${name}.md` : V.uniquePath(v.root, folder, name);
  if (opts.exact && fs.existsSync(V.safeAbs(v.root, rel))) return rel;
  let content = opts.content ?? '';
  const tpl = findTemplate(opts.template);
  if (tpl) content = renderTemplate(tpl.path, V.sanitizeName(rel.split('/').pop().replace(/\.md$/, '')));
  if (opts.props && Object.keys(opts.props).length) content = Y.setProperties(content, opts.props);
  writeVaultFile(rel, content);
  return rel;
});

handle('vault:mkdir', (_e, rel) => {
  const v = requireVault();
  fs.mkdirSync(V.safeAbs(v.root, rel), { recursive: true });
  v.index.dirs.add(rel);
  scheduleIndexBroadcast();
  return rel;
});

// 名前の変更・移動。ノート名が変わったら、他のノートの [[旧名]] も書き換える
handle('vault:rename', (_e, fromRel, toRel) => {
  const v = requireVault();
  const fromAbs = V.safeAbs(v.root, fromRel);
  const toAbs = V.safeAbs(v.root, toRel);
  if (fromAbs === toAbs) return { path: toRel, updated: [] };
  if (fs.existsSync(toAbs) && fromAbs.toLowerCase() !== toAbs.toLowerCase()) throw new Error(`「${toRel}」はすでにあります`);
  const isDir = fs.statSync(fromAbs).isDirectory();
  const oldName = L.stem(fromRel);
  const newName = L.stem(toRel);
  const linkers = !isDir && /\.md$/i.test(fromRel) && oldName !== newName ? v.index.backlinks(fromRel) : [];
  // 同名ノートが他にあると [[旧名]] が別のノートを指している可能性があるので書き換えない
  const sameName = [...v.index.entries.values()].filter((e) => e.basename === oldName && e.ext === 'md').length > 1;
  fs.mkdirSync(path.dirname(toAbs), { recursive: true });
  fs.renameSync(fromAbs, toAbs);
  const updated = [];
  if (!sameName) {
    for (const rel of linkers) {
      const src = rel === fromRel ? toRel : rel;
      let text;
      try {
        text = fs.readFileSync(V.safeAbs(v.root, src), 'utf8');
      } catch {
        continue;
      }
      const next = L.rewriteWikiLinks(text, oldName, newName);
      if (next !== null) {
        writeVaultFile(src, next);
        updated.push({ path: src, content: next });
      }
    }
  }
  v.index.scan();
  scheduleIndexBroadcast();
  return { path: toRel, updated, isDir };
});

// Obsidian と同じく保管庫内の .trash に移す（完全には消さない）
handle('vault:trash', (_e, rel) => {
  const v = requireVault();
  const abs = V.safeAbs(v.root, rel);
  const trashDir = path.join(v.root, '.trash');
  fs.mkdirSync(trashDir, { recursive: true });
  const base = path.basename(abs);
  let dest = path.join(trashDir, base);
  for (let n = 1; fs.existsSync(dest); n++) {
    const ext = path.extname(base);
    dest = path.join(trashDir, `${path.basename(base, ext)} ${n}${ext}`);
  }
  fs.renameSync(abs, dest);
  v.index.scan();
  scheduleIndexBroadcast();
  return true;
});

handle('vault:search', (_e, q) => requireVault().index.search(q));

handle('vault:templates', () => templateList());

handle('vault:template-text', (_e, nameOrPath, title) => {
  const tpl = findTemplate(nameOrPath);
  if (!tpl) throw new Error('テンプレートが見つかりません');
  return renderTemplate(tpl.path, title || '');
});

// 今日（または指定日）の日記を開く／作る
handle('vault:daily', (_e, iso) => {
  const v = requireVault();
  const d = iso ? new Date(iso) : new Date();
  const name = T.formatMoment(d, v.config.daily.format);
  const folder = v.config.daily.folder;
  const rel = `${folder ? folder + '/' : ''}${name}.md`;
  if (fs.existsSync(V.safeAbs(v.root, rel))) return rel;
  let content = '';
  const tpl = findTemplate(v.config.daily.template);
  if (tpl) content = renderTemplate(tpl.path, name.split('/').pop(), d);
  writeVaultFile(rel, content);
  return rel;
});

// 貼り付けた画像などを添付フォルダに保存して、その相対パスを返す
handle('vault:save-attachment', (_e, { name, data, fromPath } = {}) => {
  const v = requireVault();
  if (!(data instanceof Uint8Array) || data.byteLength > S.MAX_IMPORT_BYTES) throw new Error('画像を保存できません');
  const folder = attachmentFolderFor(fromPath);
  const ext = path.extname(String(name || '')) || '.png';
  if (!/^\.(png|jpe?g|gif|webp|bmp|heic|avif|tiff?)$/i.test(ext)) throw new Error('画像以外は貼り付けられません');
  const base = V.sanitizeName(path.basename(name, ext));
  const rel = V.uniquePath(v.root, folder, base, ext.toLowerCase());
  const abs = V.safeAbs(v.root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, Buffer.from(data));
  v.index.updateFile(rel);
  scheduleIndexBroadcast();
  return rel;
});

// Finder からドロップしたファイルを添付フォルダにコピー
handle('vault:import-file', (_e, absPath, fromPath) => importExternalFile(absPath, fromPath));

// 「/画像・ファイルを添付…」：Mac のファイルを選ばせて添付フォルダに取り込む
handle('vault:pick-attachment', async (e, fromPath) => {
  requireVault();
  const win = BrowserWindow.fromWebContents(e.sender);
  const res = await dialog.showOpenDialog(win, { title: '添付するファイルを選択', properties: ['openFile', 'multiSelections'] });
  if (res.canceled) return [];
  const out = [];
  for (const p of res.filePaths) out.push(importExternalFile(p, fromPath));
  return out;
});

function importExternalFile(absPath, fromPath) {
  const v = requireVault();
  if (typeof absPath !== 'string' || !path.isAbsolute(absPath)) throw new Error('不正なパスです');
  const real = fs.realpathSync(absPath);
  const st = fs.statSync(real);
  if (!st.isFile()) throw new Error('フォルダは取り込めません');
  // 秘密鍵などが保管庫に入ってスマホへ同期されるのを防ぐ
  if (S.isSensitivePath(real, HOME)) throw new Error('秘密情報やシステムのファイルが置かれる場所のファイルは取り込めません');
  if (path.basename(real).startsWith('.')) throw new Error('隠しファイルは取り込めません');
  if (st.size > S.MAX_IMPORT_BYTES) throw new Error('ファイルが大きすぎます（500MB まで）');
  const already = vaultRelOf(real);
  if (already) return already;
  const folder = attachmentFolderFor(fromPath);
  const ext = path.extname(absPath);
  const rel = V.uniquePath(v.root, folder, V.sanitizeName(path.basename(absPath, ext)), ext.toLowerCase());
  const abs = V.safeAbs(v.root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.copyFileSync(real, abs);
  v.index.updateFile(rel);
  scheduleIndexBroadcast();
  return rel;
}

handle('vault:reveal', (_e, rel) => {
  const v = requireVault();
  shell.showItemInFolder(rel ? V.safeAbs(v.root, rel) : v.root);
  return true;
});

// 既定のアプリで開くのは文書・画像・音声などだけ。アプリ・スクリプトなど実行されうるものは Finder で場所を示すだけにする
handle('vault:open-external', async (_e, rel) => {
  const abs = V.safeAbs(requireVault().root, rel);
  const ext = path.extname(abs).slice(1);
  if (!S.isOpenableExt(ext) || fs.statSync(abs).isDirectory()) {
    shell.showItemInFolder(abs);
    throw new Error(`安全のため .${ext || '(拡張子なし)'} のファイルは直接開きません。Finder で場所を表示しました`);
  }
  const err = await shell.openPath(abs);
  if (err) throw new Error(err);
  return true;
});

// ------------------------------------------------------------
// 設定
// ------------------------------------------------------------
function applyPrefs() {
  nativeTheme.themeSource = prefs.theme;
  buildMenu();
}

handle('settings:get', () => ({
  app: prefs,
  schema: P.APP_SETTINGS,
  vault: vault ? { root: vault.root, name: path.basename(vault.root), config: vault.config, raw: readRawConfig(vault.root) } : null,
  about: {
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: `${process.platform} ${os.release()}`,
    userData: app.getPath('userData'),
    packaged: app.isPackaged,
  },
}));

handle('settings:set', (_e, key, value) => {
  const v = P.validate(key, value);
  if (v === null) throw new Error('この値は設定できません');
  prefs[key] = v;
  const s = loadSettings();
  s.prefs = prefs;
  saveSettings(s);
  if (key === 'theme' || key === 'allowDevTools') applyPrefs();
  broadcast('settings:changed', prefs);
  return prefs;
});

handle('settings:reset', () => {
  prefs = P.defaults();
  const s = loadSettings();
  s.prefs = prefs;
  saveSettings(s);
  applyPrefs();
  broadcast('settings:changed', prefs);
  return prefs;
});

handle('settings:open-userdata', () => {
  shell.openPath(app.getPath('userData'));
  return true;
});

// Obsidian の設定ファイルの中身（保管庫の設定画面で現在値を出すため）
function readRawConfig(root) {
  const o = (f) => readJson(path.join(root, '.obsidian', f), {});
  return { app: o('app.json'), templates: o('templates.json'), daily: o('daily-notes.json') };
}

// 保管庫の設定（.obsidian/*.json）を書き換える。他のキーはそのまま残す
handle('vault:set-config', (_e, key, value) => {
  const v = requireVault();
  const def = P.VAULT_SETTINGS[key];
  const val = P.validateVaultSetting(key, value);
  if (!def || val === null) throw new Error('この値は設定できません（保管庫の中のフォルダ名を指定してください）');
  const dir = path.join(v.root, '.obsidian');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, def.file);
  const json = readJson(file, {});
  if (key === 'newFileFolder') {
    json.newFileLocation = val === '' ? 'root' : 'folder';
    json.newFileFolderPath = val;
  } else if (key === 'attachmentFolderPath') {
    json.attachmentFolderPath = val;
  } else {
    json[def.key] = val;
  }
  fs.writeFileSync(file, JSON.stringify(json, null, 2));
  v.config = readConfig(v.root);
  scheduleIndexBroadcast();
  return v.config;
});

handle('help:install', (_e, force) => {
  const res = installHelpDocs(!!force);
  vault.index.scan();
  scheduleIndexBroadcast();
  return res;
});

handle('help:first', () => {
  if (!vault) return null;
  const names = fs.existsSync(DOCS_DIR) ? fs.readdirSync(DOCS_DIR).filter((n) => n.endsWith('.md')).sort() : [];
  if (!names.length) return null;
  const rel = `${DOCS_FOLDER}/${names[0]}`;
  if (!fs.existsSync(V.safeAbs(vault.root, rel))) installHelpDocs(false);
  return rel;
});

// ------------------------------------------------------------
// セキュリティ診断（読み取りだけ。設定は変えない）
// ------------------------------------------------------------
const run = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 4000 }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || '') + String(stderr || '') }));
  });

function syncthingConfigPath() {
  const cands = [
    path.join(HOME, 'Library', 'Application Support', 'Syncthing', 'config.xml'),
    path.join(HOME, '.local', 'state', 'syncthing', 'config.xml'),
    path.join(HOME, '.config', 'syncthing', 'config.xml'),
  ];
  return cands.find((p) => fs.existsSync(p)) || null;
}

const xmlBool = (xml, tag) => {
  const m = new RegExp(`<${tag}>\\s*(true|false)\\s*</${tag}>`).exec(xml);
  return m ? m[1] === 'true' : null;
};

handle('security:check', async () => {
  const items = [];
  const add = (group, label, status, detail, fix = '') => items.push({ group, label, status, detail, fix });
  const mac = process.platform === 'darwin';

  // Mac
  if (mac) {
    const fv = await run('/usr/bin/fdesetup', ['status']);
    if (/FileVault is On/i.test(fv.out)) add('Mac', 'FileVault（ディスク暗号化）', 'ok', 'オン');
    else if (/FileVault is Off/i.test(fv.out)) add('Mac', 'FileVault（ディスク暗号化）', 'warn', 'オフ：Mac を盗まれるとディスクから読まれます', 'システム設定 → プライバシーとセキュリティ → FileVault をオン');
    else add('Mac', 'FileVault（ディスク暗号化）', 'unknown', '確認できませんでした', 'システム設定 → プライバシーとセキュリティ → FileVault');
    const fw = await run('/usr/libexec/ApplicationFirewall/socketfilterfw', ['--getglobalstate']);
    if (/enabled/i.test(fw.out)) add('Mac', 'ファイアウォール', 'ok', 'オン');
    else if (/disabled/i.test(fw.out)) add('Mac', 'ファイアウォール', 'warn', 'オフ', 'システム設定 → ネットワーク → ファイアウォール をオン');
    else add('Mac', 'ファイアウォール', 'unknown', '確認できませんでした');
    add('Mac', '画面ロック・Time Machine の暗号化', 'manual', 'アプリからは確認できません', 'ロック画面 →「パスワードを要求」を「すぐに」、Time Machine は「バックアップを暗号化」');
  }

  // 保管庫
  if (vault) {
    const cloud = S.cloudSyncName(vault.root, HOME) || (S.ICLOUD_DESKTOP_DOCS(vault.root, HOME) ? 'iCloud（デスクトップと書類）' : null);
    if (cloud) add('保管庫', '保管庫の場所', 'warn', `${cloud} の中にあります：ノートがクラウドにも送られる可能性があります`, 'ホームフォルダ直下などに移動');
    else add('保管庫', '保管庫の場所', 'ok', vault.root.replace(HOME, '~'));
    const plugins = readJson(path.join(vault.root, '.obsidian', 'community-plugins.json'), []);
    if (Array.isArray(plugins) && plugins.length) {
      add('保管庫', 'Obsidian のコミュニティプラグイン', plugins.length > 5 ? 'warn' : 'info', `${plugins.length} 個（${plugins.slice(0, 6).join(', ')}${plugins.length > 6 ? ' …' : ''}）`, '使っていないものは削除。プラグインは通信やファイルの読み書きができます');
    } else add('保管庫', 'Obsidian のコミュニティプラグイン', 'ok', 'なし');
    const coreSync = readJson(path.join(vault.root, '.obsidian', 'core-plugins.json'), {});
    if (coreSync && (coreSync.sync === true || coreSync.publish === true)) add('保管庫', 'Obsidian Sync / Publish', 'warn', 'クラウド機能が有効です', 'Obsidian の設定 → コアプラグインでオフ');
  }

  // Syncthing（この Mac の設定ファイルを読むだけ。パスワードなどは画面に出さない）
  const cfgPath = syncthingConfigPath();
  if (!cfgPath) {
    add('Syncthing', 'Syncthing の設定', 'unknown', 'この Mac に Syncthing の設定ファイルが見つかりません', '未導入なら「設定方法」を参照');
  } else {
    let xml = '';
    try {
      xml = fs.readFileSync(cfgPath, 'utf8');
    } catch {
      xml = '';
    }
    const gui = /<gui\b[\s\S]*?<\/gui>/.exec(xml);
    const guiXml = gui ? gui[0] : '';
    const addr = (/<address>([^<]*)<\/address>/.exec(guiXml) || [])[1] || '';
    const hasUser = /<user>[^<]+<\/user>/.test(guiXml);
    const hasPass = /<password>[^<]+<\/password>/.test(guiXml);
    if (/^(127\.0\.0\.1|localhost|\[::1\])(:|$)/.test(addr)) add('Syncthing', '管理画面の待ち受け', 'ok', addr);
    else add('Syncthing', '管理画面の待ち受け', 'warn', `${addr || '不明'}：他の機器から管理画面に届く可能性があります`, '設定 → GUI → 待ち受けアドレスを 127.0.0.1:8384 に');
    if (hasUser && hasPass) add('Syncthing', '管理画面のパスワード', 'ok', '設定済み');
    else add('Syncthing', '管理画面のパスワード', 'warn', '未設定', '設定 → GUI → GUI 認証ユーザー・パスワードを設定');
    const ga = xmlBool(xml, 'globalAnnounceEnabled');
    const relay = xmlBool(xml, 'relaysEnabled');
    const nat = xmlBool(xml, 'natEnabled');
    const lanOnly = ga === false && relay === false && nat === false;
    add('Syncthing', '家の LAN だけで同期', lanOnly ? 'ok' : 'warn', lanOnly ? 'グローバル探索・中継・NAT 越えはすべてオフ' : `グローバル探索 ${ga ? 'オン' : 'オフ'}・中継 ${relay ? 'オン' : 'オフ'}・NAT 越え ${nat ? 'オン' : 'オフ'}`, lanOnly ? '' : '設定 → 接続 で 3 つともオフ');
    // フォルダ内の <device id=…>（共有先の参照）を除き、name 付きの端末定義だけ数える
    const devices = [...xml.matchAll(/<device\b([^>]*)>([\s\S]*?)<\/device>/g)].filter((d) => /\bname="/.test(d[1]));
    const autoAccept = devices.filter((d) => /autoAcceptFolders="true"/.test(d[1]) || /<autoAcceptFolders>true</.test(d[2]));
    const introducer = devices.filter((d) => /introducer="true"/.test(d[1]));
    add('Syncthing', 'つながっている端末', devices.length > 3 ? 'warn' : 'info', `${devices.length} 台（この Mac を含む）`, devices.length > 3 ? '知らない端末がないか管理画面で確認' : '');
    if (autoAccept.length || introducer.length) add('Syncthing', '自動承認・紹介者', 'warn', `自動承認 ${autoAccept.length} 台・紹介者 ${introducer.length} 台`, '各デバイスの「共有」タブで自動承諾・紹介者をオフ');
    else add('Syncthing', '自動承認・紹介者', 'ok', 'なし');
    if (vault) {
      const folders = [...xml.matchAll(/<folder\b([^>]*)>([\s\S]*?)<\/folder>/g)];
      const mine = folders.find((f) => {
        const p = (/path="([^"]*)"/.exec(f[1]) || [])[1] || '';
        return path.resolve(p.replace(/^~/, HOME)) === vault.root;
      });
      if (!mine) add('Syncthing', '保管庫の同期', 'info', 'この保管庫は Syncthing で共有されていません');
      else {
        const ver = (/<versioning\b[^>]*type="([^"]*)"/.exec(mine[2]) || [])[1] || '';
        add('Syncthing', 'バージョン管理（誤削除の保険）', ver ? 'ok' : 'warn', ver ? `${ver}` : 'なし', ver ? '' : 'フォルダの編集 → ファイルのバージョン管理 →「段階的」');
      }
    }
  }

  // 移行の残り
  const dl = path.join(HOME, 'Downloads');
  try {
    const zips = fs.readdirSync(dl).filter((n) => /\.zip$/i.test(n) && /(^Export-|notion)/i.test(n));
    if (zips.length) add('移行の後始末', 'Notion の書き出し ZIP', 'warn', `ダウンロードに ${zips.length} 個：${zips.slice(0, 3).join(', ')}`, '確認後に削除するか、暗号化ディスクイメージへ');
    else add('移行の後始末', 'Notion の書き出し ZIP', 'ok', 'ダウンロードフォルダには見当たりません');
  } catch {
    add('移行の後始末', 'Notion の書き出し ZIP', 'unknown', 'ダウンロードフォルダを確認できませんでした');
  }
  add('移行の後始末', 'Notion の連携トークン', 'manual', 'アプリからは確認できません', 'notion.so/profile/integrations で削除');

  // このアプリ
  add('MDNote', '外部リンクを開く前に確認', prefs.confirmExternalLinks ? 'ok' : 'info', prefs.confirmExternalLinks ? 'オン' : 'オフ');
  add('MDNote', '開発者ツール', prefs.allowDevTools ? 'info' : 'ok', prefs.allowDevTools ? '許可（調査が終わったらオフに）' : '無効');
  add('MDNote', 'HTML の無害化・外部通信の遮断・実行ファイルを開かない', 'ok', '常に有効（オフにはできません）');
  return items;
});

handle('vault:rescan', () => {
  requireVault().index.scan();
  return vaultInfo();
});

// ------------------------------------------------------------
// すべての画面に共通の制限：別ページへの移動・新しいウィンドウ・webview を禁止
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (ev) => ev.preventDefault());
  contents.on('will-navigate', (ev, url) => {
    if (url !== contents.getURL()) ev.preventDefault();
  });
  contents.on('will-redirect', (ev) => ev.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: 'deny' };
  });
});

// 外部リンク（http/https のみ）をブラウザで開く。設定に応じて開く前に URL を確認する（なりすましリンク対策）
async function openExternalUrl(url, win) {
  if (!/^https?:\/\//i.test(String(url))) return;
  let shown = url;
  try {
    const u = new URL(url);
    shown = u.href;
    if (prefs && prefs.confirmExternalLinks) {
      const res = await dialog.showMessageBox(win || BrowserWindow.getFocusedWindow() || undefined, {
        type: 'question',
        message: 'ブラウザで次のページを開きますか？',
        detail: `${u.hostname}\n\n${shown.length > 300 ? shown.slice(0, 300) + '…' : shown}`,
        buttons: ['開く', 'キャンセル'],
        defaultId: 1,
        cancelId: 1,
      });
      if (res.response !== 0) return;
    }
  } catch {
    return;
  }
  shell.openExternal(shown);
}

app.whenReady().then(async () => {
  [V, L, T, Y, S, P] = await Promise.all([
    import('./lib/vault.mjs'),
    import('./lib/links.mjs'),
    import('./lib/template.mjs'),
    import('./lib/yaml.mjs'),
    import('./lib/security.mjs'),
    import('./lib/settings.mjs'),
  ]);
  prefs = P.sanitizeSettings(loadSettings().prefs);
  nativeTheme.themeSource = prefs.theme;

  // カメラ・マイク・位置情報・通知などの権限要求はすべて断る
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  // 画面からのネットワーク通信は file:// 以外すべて止める（ノート経由の情報送信・追跡を防ぐ）
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    const u = details.url;
    cb({ cancel: !(u.startsWith('file://') || u.startsWith('devtools://') || u.startsWith('data:')) });
  });

  const s = loadSettings();
  if (s.lastVault && fs.existsSync(s.lastVault)) {
    try {
      openVault(s.lastVault);
    } catch {
      /* 開けなければ空の状態で起動 */
    }
  }
  buildMenu();

  // 開発時： npm start -- path/to/file.md または フォルダ
  if (!app.isPackaged) {
    for (const a of process.argv.slice(2)) {
      const p = path.resolve(a);
      if (/\.(md|markdown|txt)$/i.test(a)) pendingFiles.push(p);
      else if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
        try {
          openVault(p);
        } catch {
          /* 無視 */
        }
      }
    }
  }
  createWindow(pendingFiles.splice(0));

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// mac の流儀に合わせ、ウィンドウを全部閉じてもアプリは終了しない
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => closeVault());
