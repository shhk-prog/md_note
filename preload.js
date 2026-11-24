// レンダラーに安全に公開する API
const { contextBridge, ipcRenderer, webUtils } = require('electron');

// 保管庫の API は { ok, value | error } を返すので、失敗したら例外にする
const call = async (channel, ...args) => {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res || !res.ok) throw new Error((res && res.error) || '失敗しました');
  return res.value;
};
const on = (channel) => (cb) => ipcRenderer.on(channel, (_e, data) => cb(data));

contextBridge.exposeInMainWorld('api', {
  // 単体ファイル（従来どおり）
  onFileOpened: on('file-opened'),
  onFocusPath: on('focus-path'),
  onFullscreen: on('fullscreen'),
  onMenu: on('menu'),
  save: (content, filePath, saveAs) => ipcRenderer.invoke('save', content, filePath, saveAs),
  confirmCloseTab: (name) => ipcRenderer.invoke('confirm-close-tab', name),
  confirm: (opts) => ipcRenderer.invoke('confirm', opts),
  reportTabs: (info) => ipcRenderer.send('report-tabs', info),
  openPath: (p) => ipcRenderer.send('open-path', p),
  pathForFile: (file) => webUtils.getPathForFile(file),
  closeWindow: () => ipcRenderer.send('close-window'),
  openFileDialog: () => ipcRenderer.send('open-file-dialog'),

  // 設定・説明書・セキュリティ診断
  settings: {
    get: () => call('settings:get'),
    set: (key, value) => call('settings:set', key, value),
    reset: () => call('settings:reset'),
    setVault: (key, value) => call('vault:set-config', key, value),
    openUserData: () => call('settings:open-userdata'),
    securityCheck: () => call('security:check'),
    installHelp: (force) => call('help:install', force),
    firstHelp: () => call('help:first'),
    onChanged: on('settings:changed'),
  },

  // 保管庫
  vault: {
    get: () => call('vault:get'),
    choose: () => call('vault:choose'),
    read: (rel) => call('vault:read', rel),
    write: (rel, content) => call('vault:write', rel, content),
    exists: (rel) => call('vault:exists', rel),
    createNote: (opts) => call('vault:create-note', opts),
    mkdir: (rel) => call('vault:mkdir', rel),
    rename: (from, to) => call('vault:rename', from, to),
    trash: (rel) => call('vault:trash', rel),
    search: (q) => call('vault:search', q),
    templates: () => call('vault:templates'),
    templateText: (name, title) => call('vault:template-text', name, title),
    daily: (iso) => call('vault:daily', iso),
    saveAttachment: (info) => call('vault:save-attachment', info),
    importFile: (abs, fromPath) => call('vault:import-file', abs, fromPath),
    pickAttachment: (fromPath) => call('vault:pick-attachment', fromPath),
    reveal: (rel) => call('vault:reveal', rel),
    openExternal: (rel) => call('vault:open-external', rel),
    rescan: () => call('vault:rescan'),
    onOpened: on('vault:opened'),
    onIndex: on('vault:index'),
    onFileChanged: on('vault:file-changed'),
    onFileDeleted: on('vault:file-deleted'),
    onOpen: on('vault:open'),
  },
});
