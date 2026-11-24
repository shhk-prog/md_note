// セキュリティ上の判定（メインプロセス・画面側・テストで共通）
//   ・アプリで開いてよい／取り込んでよいファイルか
//   ・HTML に残してよいタグ・属性・URL か

// ------------------------------------------------------------
// ファイル
// ------------------------------------------------------------

// 秘密情報が置かれる場所（ホームからの相対）。ここのファイルは取り込み・表示しない
export const SENSITIVE_HOME_DIRS = [
  '.ssh', '.gnupg', '.aws', '.azure', '.config/gcloud', '.kube', '.docker', '.netrc', '.npmrc', '.pypirc',
  '.git-credentials', '.password-store', 'Library/Keychains', 'Library/Cookies', 'Library/Application Support/Google/Chrome',
  'Library/Application Support/Firefox', 'Library/Safari', 'Library/Messages', 'Library/Mail',
  'Library/Application Support/MobileSync', 'Library/Group Containers',
];

const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '').normalize('NFC');

function relToHome(abs, home) {
  const a = norm(abs);
  const h = norm(home);
  if (!h || !(a === h || a.startsWith(h + '/'))) return null;
  return a === h ? '' : a.slice(h.length + 1);
}

// 秘密情報の場所・隠しフォルダ・システム領域なら true
export function isSensitivePath(abs, home) {
  const a = norm(abs);
  // システム領域（ただし一時フォルダ＝スクリーンショットのサムネイルなどのドラッグ元は許可）
  if (/^\/(private\/)?var\/folders\//.test(a)) return false;
  if (/^\/(etc|private|System|Library|usr|bin|sbin|var|dev)(\/|$)/.test(a)) return true;
  const rel = relToHome(a, home);
  if (rel === null) return false;
  if (rel.split('/').some((s) => s.startsWith('.'))) return true; // ~/.xxx 以下はすべて
  const lower = rel.toLowerCase();
  return SENSITIVE_HOME_DIRS.some((d) => lower === d.toLowerCase() || lower.startsWith(d.toLowerCase() + '/'));
}

// 保管庫にしてよいフォルダか（広すぎる場所・システム領域は不可）
export function vaultRootProblem(abs, home) {
  const a = norm(abs);
  if (a === '' || a === '/' || /^[A-Za-z]:$/.test(a)) return 'ディスク全体は保管庫にできません';
  if (norm(home) === a) return 'ホームフォルダ全体は保管庫にできません。ノート用のフォルダを選んでください';
  const rel = relToHome(a, home);
  if (rel !== null && ['Desktop', 'Documents', 'Downloads', 'Library', 'Pictures', 'Movies', 'Music'].includes(rel)) {
    return `「${rel}」全体は保管庫にできません。中にノート用のフォルダを作って選んでください`;
  }
  if (isSensitivePath(a, home)) return 'このフォルダは秘密情報やシステムのファイルが置かれる場所なので保管庫にできません';
  return null;
}

// クラウド同期フォルダの中か（ノートが意図せずクラウドに上がる）
export function cloudSyncName(abs, home) {
  const rel = relToHome(abs, home);
  if (rel === null) return null;
  const checks = [
    [/^Library\/Mobile Documents(\/|$)/, 'iCloud Drive'],
    [/^Library\/CloudStorage\/GoogleDrive/i, 'Google ドライブ'],
    [/^Library\/CloudStorage\/OneDrive/i, 'OneDrive'],
    [/^Library\/CloudStorage\/Dropbox/i, 'Dropbox'],
    [/^Library\/CloudStorage\//, 'クラウドストレージ'],
    [/^Dropbox(\/|$)/i, 'Dropbox'],
    [/^(Google Drive|GoogleDrive)(\/|$)/i, 'Google ドライブ'],
    [/^OneDrive/i, 'OneDrive'],
    [/^Box(\/| Sync)/i, 'Box'],
  ];
  for (const [re, name] of checks) if (re.test(rel)) return name;
  return null;
}

// 「デスクトップ」「書類」は iCloud の「デスクトップと書類」をオンにしているとクラウドに上がる
export const ICLOUD_DESKTOP_DOCS = (abs, home) => {
  const rel = relToHome(abs, home);
  return rel !== null && /^(Desktop|Documents)(\/|$)/.test(rel);
};

// クリックで既定のアプリに開かせてよい拡張子（実行ファイル・スクリプトは開かない）
export const OPENABLE_EXT = new Set([
  'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'tif', 'tiff', 'heic', 'avif',
  'txt', 'md', 'csv', 'tsv', 'json', 'yaml', 'yml', 'bib', 'tex', 'log',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'key', 'pages', 'numbers', 'rtf', 'odt', 'ods', 'odp',
  'mp3', 'm4a', 'wav', 'aac', 'flac', 'mp4', 'mov', 'm4v', 'webm',
  'canvas', 'excalidraw',
]);
export const isOpenableExt = (ext) => OPENABLE_EXT.has(String(ext || '').toLowerCase());

// 保管庫内パスに隠し要素（.git .obsidian .ssh など）が含まれるか
export const hasHiddenSegment = (rel) => String(rel).split('/').some((s) => s.startsWith('.'));

export const MAX_READ_BYTES = 20 * 1024 * 1024; // 画面に読み込む上限
export const MAX_IMPORT_BYTES = 500 * 1024 * 1024; // 取り込む添付の上限

// ------------------------------------------------------------
// HTML（ノートに書かれた生の HTML を表示するときの許可リスト）
// ------------------------------------------------------------
export const ALLOWED_TAGS = new Set([
  'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'code', 'col', 'colgroup', 'dd', 'del', 'details', 'div', 'dl', 'dt',
  'em', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'input', 'ins', 'kbd', 'li',
  'mark', 'ol', 'p', 'pre', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody',
  'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul', 'var',
]);
// 中身ごと消すタグ（文字だけ残すと意味が変わる・危険なもの）
export const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'link', 'meta', 'base', 'form',
  'textarea', 'select', 'button', 'svg', 'math', 'template', 'noscript', 'audio', 'video', 'source', 'track',
  'canvas', 'portal', 'title', 'head',
]);
const GLOBAL_ATTRS = new Set(['class', 'title', 'lang', 'dir', 'data-target', 'data-sub', 'aria-label']);
const TAG_ATTRS = {
  a: new Set(['href']),
  img: new Set(['src', 'alt', 'width', 'height']),
  input: new Set(['type', 'checked', 'disabled']),
  ol: new Set(['start', 'type']),
  td: new Set(['colspan', 'rowspan', 'align']),
  th: new Set(['colspan', 'rowspan', 'align', 'scope']),
  col: new Set(['span']),
  colgroup: new Set(['span']),
  details: new Set(['open']),
};
export function isAllowedAttr(tag, name) {
  name = name.toLowerCase();
  if (name.startsWith('on')) return false;
  return GLOBAL_ATTRS.has(name) || (TAG_ATTRS[tag] ? TAG_ATTRS[tag].has(name) : false);
}

// URL の判定。kind: 'href' | 'src'
//   href: http(s)・mailto・ページ内(#)・相対パス のみ
//   src : 相対パス・file:（アプリが保管庫内に書き換えたもの）・data:image（SVG 以外）
//         http(s) は 'remote' を返す（表示前に確認する）
export function classifyUrl(url, kind) {
  const u = String(url ?? '').trim().replace(/[\u0000-\u001F\u007F\s]+/g, '');
  if (u === '') return 'drop';
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(u);
  if (!m) return 'ok'; // 相対パス・#見出し
  const scheme = m[1].toLowerCase();
  if (kind === 'href') return scheme === 'http' || scheme === 'https' || scheme === 'mailto' ? 'ok' : 'drop';
  if (scheme === 'http' || scheme === 'https') return 'remote';
  if (scheme === 'file') return 'ok';
  if (scheme === 'data') return /^data:image\/(png|gif|jpe?g|webp|avif|bmp);/i.test(u) ? 'ok' : 'drop';
  return 'drop';
}
