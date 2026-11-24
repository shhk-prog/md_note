// アプリの設定項目の定義（既定値と、受け付ける値）。メインプロセス・画面・テストで共通
// 保存先：~/Library/Application Support/MDNote/mdnote-settings.json（この Mac だけの設定）

export const APP_SETTINGS = {
  // 外観
  theme: { default: 'system', options: ['system', 'light', 'dark'] },
  accent: { default: 'purple', options: ['purple', 'blue', 'green', 'orange', 'pink', 'gray'] },
  fontSize: { default: 16, min: 12, max: 22 },
  fontFamily: { default: 'sans', options: ['sans', 'serif', 'mono'] },
  readableWidth: { default: false, type: 'boolean' },
  // エディタ
  autosave: { default: true, type: 'boolean' },
  autosaveDelay: { default: 700, min: 300, max: 5000 },
  showBlockHandles: { default: true, type: 'boolean' },
  showOutline: { default: true, type: 'boolean' },
  focusTitleOnCreate: { default: true, type: 'boolean' },
  // 起動・表示
  startup: { default: 'restore', options: ['restore', 'home', 'daily'] },
  showAttachments: { default: true, type: 'boolean' },
  installHelpDocs: { default: true, type: 'boolean' },
  // セキュリティ
  confirmExternalLinks: { default: true, type: 'boolean' },
  allowDevTools: { default: false, type: 'boolean' },
};

export function defaults() {
  return Object.fromEntries(Object.entries(APP_SETTINGS).map(([k, s]) => [k, s.default]));
}

// 値を確かめる。受け付けられなければ null
export function validate(key, value) {
  const s = APP_SETTINGS[key];
  if (!s) return null;
  if (s.options) return s.options.includes(value) ? value : null;
  if (s.type === 'boolean') return typeof value === 'boolean' ? value : null;
  if (typeof s.min === 'number') {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return Math.round(Math.min(s.max, Math.max(s.min, n)));
  }
  return null;
}

// 保存されていた値をまとめて検査（壊れた値・知らないキーは既定値に戻す）
export function sanitizeSettings(obj) {
  const out = defaults();
  if (obj && typeof obj === 'object') {
    for (const k of Object.keys(APP_SETTINGS)) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) {
        const v = validate(k, obj[k]);
        if (v !== null) out[k] = v;
      }
    }
  }
  return out;
}

// 保管庫ごとの設定（Obsidian と共通の .obsidian/*.json に書く。スマホの Obsidian にも同期される）
export const VAULT_SETTINGS = {
  newFileFolder: { file: 'app.json', kind: 'folder' },
  attachmentFolderPath: { file: 'app.json', kind: 'attachment' },
  'templates.folder': { file: 'templates.json', key: 'folder', kind: 'folder' },
  'templates.dateFormat': { file: 'templates.json', key: 'dateFormat', kind: 'format' },
  'templates.timeFormat': { file: 'templates.json', key: 'timeFormat', kind: 'format' },
  'daily.folder': { file: 'daily-notes.json', key: 'folder', kind: 'folder' },
  'daily.format': { file: 'daily-notes.json', key: 'format', kind: 'format' },
  'daily.template': { file: 'daily-notes.json', key: 'template', kind: 'file' },
};

// 保管庫内の相対パスとして安全か（.. や隠しフォルダ、絶対パスは不可）
export function validVaultPath(v, { allowEmpty = true } = {}) {
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (s === '') return allowEmpty ? '' : null;
  if (s.length > 200 || /[\0:*?"<>|]/.test(s)) return null;
  if (s.split('/').some((p) => p === '' || p === '.' || p === '..' || p.startsWith('.'))) return null;
  return s;
}

export function validateVaultSetting(key, value) {
  const def = VAULT_SETTINGS[key];
  if (!def) return null;
  if (def.kind === 'folder' || def.kind === 'file') return validVaultPath(value);
  if (def.kind === 'attachment') {
    // "/"（保管庫の一番上）、"./"（ノートと同じ場所）、"./sub"、または保管庫内のフォルダ
    if (value === '/' || value === './') return value;
    if (typeof value === 'string' && value.startsWith('./')) {
      const sub = validVaultPath(value.slice(2), { allowEmpty: false });
      return sub === null ? null : './' + sub;
    }
    return validVaultPath(value, { allowEmpty: false });
  }
  if (def.kind === 'format') {
    if (typeof value !== 'string') return null;
    const s = value.trim();
    if (!s || s.length > 60 || /[\0\\:*?"<>|]/.test(s.replace(/\[[^\]]*\]/g, ''))) return null;
    return s;
  }
  return null;
}
