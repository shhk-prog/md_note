// 設定画面（左に項目の一覧と検索、右に設定。Notion などの一般的な設定画面と同じ形）
import { store, hasVault } from './store.js';
import { prefs, setPrefs, ACCENTS } from './prefs.js';
import { el } from './ui.js';

let app = null; // renderer.js から：toast / openFile / chooseVault / openHelp / rescan
export function setSettingsContext(ctx) {
  app = ctx;
}

const api = () => window.api.settings;

// ------------------------------------------------------------
// 項目の定義
// ------------------------------------------------------------
const NAV = [
  { group: 'アプリ', items: [['general', '一般', '⚙'], ['appearance', '外観', '◐'], ['editor', 'エディタ', '✎']] },
  { group: '保管庫', items: [['vault', '保管庫', '▤'], ['templates', 'テンプレートと日記', '📄']] },
  { group: 'セキュリティ', items: [['security', 'セキュリティとプライバシー', '🔒'], ['check', 'セキュリティ診断', '🩺']] },
  { group: 'ヘルプ', items: [['shortcuts', 'ショートカット', '⌘'], ['about', 'このアプリについて', 'ⓘ']] },
];

const TITLES = {
  general: ['一般', '起動時の動きとサイドバーの表示'],
  appearance: ['外観', 'MDNote の見た目（この Mac だけの設定）'],
  editor: ['エディタ', '書き心地と保存のしかた'],
  vault: ['保管庫', 'ノートを置くフォルダと、新しいファイルの保存先（スマホの Obsidian と共通の設定）'],
  templates: ['テンプレートと日記', 'テンプレートの場所・日付の書式・日記のつくり方（Obsidian と共通の設定）'],
  security: ['セキュリティとプライバシー', '情報を外に出さないための設定'],
  check: ['セキュリティ診断', 'この Mac・Syncthing・保管庫の設定を確認します（読み取るだけで、何も変更しません）'],
  shortcuts: ['ショートカット', 'キーボード操作の一覧'],
  about: ['このアプリについて', 'バージョン・説明書・設定の初期化'],
};

const opt = (pairs) => pairs.map(([value, label]) => ({ value, label }));

// type: select | toggle | number | vault | info | buttons | custom
function rows(state) {
  const c = state.vault ? state.vault.config : null;
  const folders = store.info ? store.info.dirs : [];
  const list = [
    // 一般
    { s: 'general', g: '起動', label: '起動時に開くもの', desc: '保管庫を開いたとき、最初に表示するもの', type: 'select', key: 'startup', options: opt([['restore', '前回開いていたタブ'], ['home', 'Home'], ['daily', '今日の日記']]) },
    { s: 'general', g: 'サイドバー', label: '添付ファイルを表示', desc: '画像・PDF をファイルの一覧に表示する', type: 'toggle', key: 'showAttachments' },
    { s: 'general', g: '説明書', label: '説明書フォルダを保管庫に置く', desc: `保管庫を開いたとき「このアプリについて」フォルダを作成・更新します（スマホの Obsidian でも読めます）`, type: 'toggle', key: 'installHelpDocs' },
    {
      s: 'general', g: '説明書', label: '説明書を開く', desc: '概要・設定・設定方法・セキュリティ対策などをまとめたノート', type: 'buttons',
      buttons: [{ label: '開く', run: () => (close(), app.openHelp()) }],
    },
    // 外観
    { s: 'appearance', g: '表示', label: 'テーマ', desc: 'ライト・ダークの切り替え', type: 'select', key: 'theme', options: opt([['system', 'システム設定に合わせる'], ['light', 'ライト'], ['dark', 'ダーク']]) },
    { s: 'appearance', g: '表示', label: 'アクセントカラー', desc: 'リンク・ボタン・選択範囲の色', type: 'custom', render: accentPicker },
    { s: 'appearance', g: '文字', label: '文字の大きさ', desc: 'エディタと閲覧モードの本文', type: 'number', key: 'fontSize', min: 12, max: 22, step: 1, unit: 'px' },
    { s: 'appearance', g: '文字', label: '書体', desc: '本文の書体', type: 'select', key: 'fontFamily', options: opt([['sans', 'ゴシック（標準）'], ['serif', '明朝'], ['mono', '等幅']]) },
    { s: 'appearance', g: '文字', label: '読みやすい幅で表示', desc: '本文の幅を約 40 文字に抑えて中央に寄せる', type: 'toggle', key: 'readableWidth' },
    // エディタ
    { s: 'editor', g: '保存', label: '自動保存', desc: '保管庫のノートを打つそばから保存する。オフにすると ⌘S で保存', type: 'toggle', key: 'autosave' },
    { s: 'editor', g: '保存', label: '自動保存までの時間', desc: '入力が止まってから保存するまで', type: 'number', key: 'autosaveDelay', min: 300, max: 5000, step: 100, unit: 'ミリ秒' },
    { s: 'editor', g: '表示', label: '右側に目次を表示', desc: '見出しが 2 つ以上あるとき、右端に目次を出す。マウスを乗せると一覧が開き、クリックでその見出しへ移動', type: 'toggle', key: 'showOutline' },
    { s: 'editor', g: '操作', label: 'ブロックハンドル（⋮⋮）を表示', desc: '行の左に出るハンドルで、ブロックの移動・変換をする', type: 'toggle', key: 'showBlockHandles' },
    { s: 'editor', g: '操作', label: '新規ノートでタイトルを選択', desc: '⌘N で作ったとき、すぐ名前を入力できるようにする', type: 'toggle', key: 'focusTitleOnCreate' },
    // 保管庫
    {
      s: 'vault', g: '場所', label: '開いている保管庫', desc: state.vault ? state.vault.root : 'まだ開いていません', type: 'buttons',
      buttons: [
        { label: '別の保管庫を開く…', run: () => (close(), app.chooseVault()) },
        ...(state.vault
          ? [
              { label: 'Finder で表示', run: () => window.api.vault.reveal('') },
              { label: '再読み込み', run: async () => (await app.rescan(), app.toast('保管庫を読み込み直しました')) },
            ]
          : []),
      ],
    },
    ...(c
      ? [
          { s: 'vault', g: '新しいファイル', label: '新規ノートの保存先', desc: '⌘N で作るノートを置くフォルダ（空欄は保管庫の一番上）', type: 'vault', vkey: 'newFileFolder', value: c.newFileFolder ?? '', list: folders },
          { s: 'vault', g: '新しいファイル', label: '添付ファイルの保存先', desc: '貼り付けた画像やドロップしたファイルを置く場所。「./」はノートと同じフォルダ、「/」は一番上', type: 'vault', vkey: 'attachmentFolderPath', value: c.attachmentFolderPath, list: ['/', './', ...folders] },
          { s: 'templates', g: 'テンプレート', label: 'テンプレートのフォルダ', desc: '⌥⌘T や「/テンプレート」で選べるノートを置くフォルダ', type: 'vault', vkey: 'templates.folder', value: c.templates.folder, list: folders },
          { s: 'templates', g: 'テンプレート', label: '日付の書式', desc: '{{date}} に入る形。YYYY=年 MM=月 DD=日 dd=曜日', type: 'vault', vkey: 'templates.dateFormat', value: c.templates.dateFormat, list: ['YYYY-MM-DD', 'YYYY/MM/DD', 'YYYY年M月D日', 'YYYY-MM-DD (dd)'] },
          { s: 'templates', g: 'テンプレート', label: '時刻の書式', desc: '{{time}} に入る形。HH=時 mm=分', type: 'vault', vkey: 'templates.timeFormat', value: c.templates.timeFormat, list: ['HH:mm', 'HH:mm:ss', 'H時m分'] },
          { s: 'templates', g: '日記', label: '日記のフォルダ', desc: '⌥⌘D で作る日記を置くフォルダ', type: 'vault', vkey: 'daily.folder', value: c.daily.folder, list: folders },
          { s: 'templates', g: '日記', label: '日記のファイル名', desc: '日付の書式。「YYYY/MM/YYYY-MM-DD」のように / で月ごとのフォルダにもできます', type: 'vault', vkey: 'daily.format', value: c.daily.format, list: ['YYYY-MM-DD', 'YYYY/MM/YYYY-MM-DD', 'YYYY-MM-DD (dd)'] },
          { s: 'templates', g: '日記', label: '日記のテンプレート', desc: '新しい日記に使うノート（拡張子なし）', type: 'vault', vkey: 'daily.template', value: c.daily.template, list: store.files.filter((f) => f.ext === 'md' && f.folder.startsWith(c.templates.folder)).map((f) => f.path.replace(/\.md$/, '')) },
        ]
      : [{ s: 'vault', g: '新しいファイル', label: '保管庫を開くと設定できます', desc: '', type: 'info' }]),
    // セキュリティ
    { s: 'security', g: 'リンク', label: '外部リンクを開く前に確認', desc: 'ブラウザで開く前に行き先の URL を表示する（なりすましリンク対策）', type: 'toggle', key: 'confirmExternalLinks' },
    { s: 'security', g: '開発', label: '開発者ツールを許可', desc: 'エラー調査のときだけオンに。オンの間は「表示」メニューから開けます', type: 'toggle', key: 'allowDevTools', warn: true },
    { s: 'security', g: '常に有効な保護（オフにはできません）', label: 'ノートの HTML を無害化', desc: 'スクリプトやイベント属性、javascript: のリンクを取り除いてから表示', type: 'info', badge: '有効' },
    { s: 'security', g: '常に有効な保護（オフにはできません）', label: '外部への通信を遮断', desc: '外部の画像（追跡画像）を読み込まず、画面からのインターネット通信をすべて止める', type: 'info', badge: '有効' },
    { s: 'security', g: '常に有効な保護（オフにはできません）', label: '実行ファイルを開かない', desc: 'リンクから開けるのは PDF・画像・文書・音声などだけ。アプリやスクリプトは Finder で場所を示すだけ', type: 'info', badge: '有効' },
    { s: 'security', g: '常に有効な保護（オフにはできません）', label: '保管庫の外・秘密の場所に触れない', desc: '保管庫の外を指すパスやリンク、~/.ssh などからの取り込みを拒否', type: 'info', badge: '有効' },
    { s: 'security', g: '常に有効な保護（オフにはできません）', label: 'アプリの分離', desc: 'サンドボックス・権限要求の拒否・別ページへの移動禁止', type: 'info', badge: '有効' },
    { s: 'security', g: '詳しく', label: 'セキュリティ対策の説明', desc: '考えられる脅威と対策、Mac・Android・Syncthing の設定チェックリスト', type: 'buttons', buttons: [{ label: '説明書を開く', run: () => (close(), app.openHelp('03')) }] },
    // 診断・ショートカット・このアプリについて は custom
    { s: 'check', g: '', label: '', desc: '', type: 'custom', render: securityCheck, search: 'セキュリティ 診断 FileVault ファイアウォール Syncthing パスワード 暗号化 Notion' },
    { s: 'shortcuts', g: '', label: '', desc: '', type: 'custom', render: shortcuts, search: SHORTCUTS.map((x) => x.join(' ')).join(' ') },
    { s: 'about', g: '', label: '', desc: '', type: 'custom', render: about, search: 'バージョン 説明書 初期化 リセット 設定ファイル' },
  ];
  return list;
}

const SHORTCUTS = [
  ['設定を開く', '⌘,'], ['新規ノート', '⌘N'], ['ノートを検索して開く', '⌘P'], ['今日の日記', '⌥⌘D'], ['Home を開く', '⇧⌘H'],
  ['保管庫を全文検索', '⇧⌘F'], ['テンプレートを挿入', '⌥⌘T'], ['サイドバー', '⌘\\'], ['プロパティ欄', '⌥⌘P'],
  ['閲覧モード切り替え', '⌘E'], ['保存', '⌘S'], ['タブを閉じる', '⌘W'], ['閉じたタブを開き直す', '⇧⌘T'],
  ['n 番目のタブ', '⌘1〜⌘9'], ['太字 / 斜体', '⌘B / ⌘I'], ['ブロックを複製', '⌘D'], ['ブロックを上下に移動', '⌥↑ / ⌥↓'],
  ['ノート内を検索・置換', '⌘F'], ['リンクを開く（編集中の行）', '⌘クリック'], ['スラッシュメニュー', '/'], ['ノートへのリンク', '[['],
  ['保管庫を開く', '⇧⌘O'],
];

// ------------------------------------------------------------
// 画面
// ------------------------------------------------------------
let overlay = null;
let state = null;
let current = 'general';

export function close() {
  if (overlay) {
    overlay.remove();
    overlay = null;
  }
}

export async function openSettings(section = null) {
  close();
  try {
    state = await api().get();
  } catch (e) {
    app.toast('設定を読めませんでした: ' + e.message);
    return;
  }
  setPrefs(state.app);
  if (section) current = section;
  const search = el('input', { class: 'set-search', placeholder: '🔍 設定を検索', spellcheck: 'false' });
  const nav = el('nav', { class: 'set-nav' }, search);
  for (const g of NAV) {
    nav.append(el('div', { class: 'set-nav-group', text: g.group }));
    for (const [id, label, icon] of g.items) {
      nav.append(
        el('button', { class: 'set-nav-item' + (id === current ? ' active' : ''), dataset: { id }, onclick: () => show(id) }, el('span', { class: 'set-nav-icon', text: icon }), el('span', { text: label }))
      );
    }
  }
  const content = el('section', { class: 'set-content' });
  const closeBtn = el('button', { class: 'set-close', title: '閉じる (Esc)', text: '✕', onclick: close });
  overlay = el('div', { class: 'overlay set-overlay', onmousedown: (e) => e.target === overlay && close() }, el('div', { class: 'set-window', role: 'dialog', 'aria-label': '設定' }, nav, content, closeBtn));
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (search.value) {
        search.value = '';
        show(current);
      } else close();
    }
  });
  search.addEventListener('input', () => (search.value.trim() ? showSearch(search.value.trim()) : show(current)));
  document.body.append(overlay);
  show(current);
  search.focus();
}

function show(id) {
  current = id;
  if (!overlay) return;
  overlay.querySelectorAll('.set-nav-item').forEach((b) => b.classList.toggle('active', b.dataset.id === id));
  const content = overlay.querySelector('.set-content');
  const [title, sub] = TITLES[id];
  content.replaceChildren(el('h1', { class: 'set-title', text: title }), el('p', { class: 'set-sub', text: sub }));
  renderRows(content, rows(state).filter((r) => r.s === id));
  content.scrollTop = 0;
}

function showSearch(q) {
  const content = overlay.querySelector('.set-content');
  overlay.querySelectorAll('.set-nav-item').forEach((b) => b.classList.remove('active'));
  const words = q.toLowerCase().split(/\s+/);
  const hit = rows(state).filter((r) => {
    const text = [r.label, r.desc, r.g, TITLES[r.s][0], r.search || ''].join(' ').toLowerCase();
    return words.every((w) => text.includes(w));
  });
  content.replaceChildren(el('h1', { class: 'set-title', text: '検索結果' }), el('p', { class: 'set-sub', text: `「${q}」 ${hit.length} 件` }));
  // 見出し（グループ）の代わりに、どの画面の項目かを出す
  renderRows(content, hit.map((r) => ({ ...r, g: TITLES[r.s][0] + (r.g ? ' › ' + r.g : '') })));
}

function renderRows(content, list) {
  let lastGroup = null;
  for (const r of list) {
    if (r.g !== lastGroup) {
      if (r.g) content.append(el('h2', { class: 'set-group', text: r.g }));
      lastGroup = r.g;
    }
    if (r.type === 'custom' && !r.label) {
      const box = el('div', { class: 'set-custom' });
      content.append(box);
      r.render(box);
      continue;
    }
    const left = el('div', { class: 'set-row-text' }, el('div', { class: 'set-label', text: r.label }), r.desc ? el('div', { class: 'set-desc', text: r.desc }) : null);
    const right = el('div', { class: 'set-control' });
    right.append(control(r));
    content.append(el('div', { class: 'set-row' + (r.type === 'buttons' ? ' set-row-wrap' : '') }, left, right));
  }
  if (!list.length) content.append(el('p', { class: 'set-desc', text: '該当する設定はありません' }));
}

async function setApp(key, value) {
  try {
    const p = await api().set(key, value);
    state.app = p;
    setPrefs(p);
  } catch (e) {
    app.toast(e.message);
  }
}

function control(r) {
  switch (r.type) {
    case 'select': {
      const s = el('select', { class: 'set-select' });
      for (const o of r.options) {
        const op = el('option', { value: o.value, text: o.label });
        if (prefs[r.key] === o.value) op.selected = true;
        s.append(op);
      }
      s.addEventListener('change', () => setApp(r.key, s.value));
      return s;
    }
    case 'toggle': {
      const t = el('button', { class: 'set-toggle' + (prefs[r.key] ? ' on' : ''), role: 'switch', 'aria-checked': String(!!prefs[r.key]), title: r.label });
      t.addEventListener('click', async () => {
        const next = !prefs[r.key];
        if (next && r.warn) {
          const ok = await window.api.confirm({ type: 'warning', message: `「${r.label}」をオンにしますか？`, detail: '開発者ツールでは画面の中身やノートの内容を直接見たり操作したりできます。調査が終わったらオフに戻してください。', buttons: ['オンにする', 'キャンセル'] });
          if (ok !== 0) return;
        }
        await setApp(r.key, next);
        t.classList.toggle('on', !!prefs[r.key]);
        t.setAttribute('aria-checked', String(!!prefs[r.key]));
      });
      return t;
    }
    case 'number': {
      const wrap = el('div', { class: 'set-number' });
      const range = el('input', { type: 'range', min: r.min, max: r.max, step: r.step, value: prefs[r.key] });
      const val = el('span', { class: 'set-number-val', text: `${prefs[r.key]} ${r.unit}` });
      range.addEventListener('input', () => (val.textContent = `${range.value} ${r.unit}`));
      range.addEventListener('change', () => setApp(r.key, Number(range.value)));
      wrap.append(range, val);
      return wrap;
    }
    case 'vault': {
      const id = 'dl-' + r.vkey.replace(/\W/g, '_');
      const input = el('input', { class: 'set-input', value: r.value ?? '', list: id, spellcheck: 'false', placeholder: '（一番上）' });
      const dl = el('datalist', { id });
      [...new Set(r.list || [])].slice(0, 200).forEach((x) => dl.append(el('option', { value: x })));
      const status = el('span', { class: 'set-saved' });
      const save = async () => {
        if (input.value === (r.value ?? '')) return;
        try {
          const cfg = await api().setVault(r.vkey, input.value);
          state.vault.config = cfg;
          r.value = input.value;
          status.textContent = '✓ 保存しました';
          setTimeout(() => (status.textContent = ''), 2000);
        } catch (e) {
          status.textContent = '';
          app.toast(e.message);
          input.value = r.value ?? '';
        }
      };
      input.addEventListener('change', save);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) input.blur();
      });
      return el('div', { class: 'set-vault' }, input, dl, status);
    }
    case 'buttons': {
      const wrap = el('div', { class: 'set-buttons' });
      for (const b of r.buttons) wrap.append(el('button', { class: 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : ''), text: b.label, onclick: b.run }));
      return wrap;
    }
    case 'info':
      return r.badge ? el('span', { class: 'set-badge', text: '✓ ' + r.badge }) : el('span');
    case 'custom': {
      const box = el('div');
      r.render(box);
      return box;
    }
  }
  return el('span');
}

// ------------------------------------------------------------
// 個別の画面
// ------------------------------------------------------------
function accentPicker(box) {
  box.className = 'set-swatches';
  for (const [key, [dark, light, label]] of Object.entries(ACCENTS)) {
    const b = el('button', { class: 'set-swatch' + (prefs.accent === key ? ' active' : ''), title: label, 'aria-label': label, style: { background: `linear-gradient(135deg, ${dark} 50%, ${light} 50%)` } });
    b.addEventListener('click', async () => {
      await setApp('accent', key);
      box.querySelectorAll('.set-swatch').forEach((x) => x.classList.toggle('active', x === b));
    });
    box.append(b);
  }
}

const STATUS = { ok: ['✓', '問題なし'], warn: ['⚠', '要確認'], unknown: ['?', '不明'], info: ['ℹ', '情報'], manual: ['✋', '手動で確認'] };

async function securityCheck(box) {
  const btn = el('button', { class: 'btn primary', text: 'もう一度診断する' });
  const summary = el('div', { class: 'chk-summary', text: '診断中…' });
  const list = el('div', { class: 'chk-list' });
  box.append(el('div', { class: 'chk-head' }, summary, btn), list);
  const runCheck = async () => {
    summary.textContent = '診断中…';
    list.replaceChildren();
    let items;
    try {
      items = await api().securityCheck();
    } catch (e) {
      summary.textContent = '診断できませんでした: ' + e.message;
      return;
    }
    const warn = items.filter((i) => i.status === 'warn').length;
    const manual = items.filter((i) => i.status === 'manual' || i.status === 'unknown').length;
    summary.className = 'chk-summary ' + (warn ? 'warn' : 'ok');
    summary.textContent = warn ? `⚠ 確認が必要な項目が ${warn} 件あります（手動で確認する項目 ${manual} 件）` : `✓ 問題は見つかりませんでした（手動で確認する項目 ${manual} 件）`;
    let g = null;
    for (const it of items) {
      if (it.group !== g) {
        g = it.group;
        list.append(el('h2', { class: 'set-group', text: g }));
      }
      const [icon, word] = STATUS[it.status] || STATUS.info;
      list.append(
        el(
          'div',
          { class: 'chk-row chk-' + it.status },
          el('span', { class: 'chk-icon', title: word, text: icon }),
          el('div', { class: 'set-row-text' }, el('div', { class: 'set-label', text: it.label }), el('div', { class: 'set-desc', text: it.detail }), it.fix ? el('div', { class: 'chk-fix', text: '→ ' + it.fix }) : null)
        )
      );
    }
  };
  btn.addEventListener('click', runCheck);
  runCheck();
}

function shortcuts(box) {
  const t = el('table', { class: 'set-keys' });
  for (const [label, key] of SHORTCUTS) t.append(el('tr', {}, el('td', { text: label }), el('td', {}, el('kbd', { text: key }))));
  box.append(t);
}

function about(box) {
  const a = state.about;
  const info = el('table', { class: 'set-keys' });
  const rowsInfo = [
    ['バージョン', a.version],
    ['Electron', a.electron],
    ['Chromium', a.chrome],
    ['Node.js', a.node],
    ['OS', a.platform],
    ['保管庫', state.vault ? state.vault.root : '（未選択）'],
    ['設定の保存先', a.userData],
  ];
  for (const [k, v] of rowsInfo) info.append(el('tr', {}, el('td', { text: k }), el('td', { text: v })));
  box.append(el('div', { class: 'about-hero' }, el('div', { class: 'about-name', text: 'MDNote' }), el('div', { class: 'set-desc', text: 'Obsidian 互換の保管庫を Notion 風に扱う、自分用の研究ノートアプリ' })), info);

  box.append(el('h2', { class: 'set-group', text: '説明書' }));
  box.append(
    el('div', { class: 'set-row' }, el('div', { class: 'set-row-text' }, el('div', { class: 'set-label', text: '「このアプリについて」フォルダ' }), el('div', { class: 'set-desc', text: '概要・設定一覧・設定方法・セキュリティ対策・使い方・困ったとき' })), el('div', { class: 'set-buttons' },
      el('button', { class: 'btn', text: '開く', onclick: () => (close(), app.openHelp()) }),
      el('button', {
        class: 'btn',
        text: '保管庫に追加・更新',
        disabled: !hasVault(),
        onclick: async () => {
          try {
            const r = await api().installHelp(false);
            app.toast(r.written.length ? `${r.written.length} 件の説明書を追加・更新しました` + (r.skipped.length ? `（自分で編集した ${r.skipped.length} 件はそのまま）` : '') : '説明書は最新です');
          } catch (e) {
            app.toast(e.message);
          }
        },
      }),
      el('button', {
        class: 'btn',
        text: '元に戻す（上書き）',
        disabled: !hasVault(),
        onclick: async () => {
          const ok = await window.api.confirm({ type: 'warning', message: '説明書を初期状態に戻しますか？', detail: '「このアプリについて」フォルダのノートを、同梱の内容で上書きします。', buttons: ['上書きする', 'キャンセル'] });
          if (ok !== 0) return;
          const r = await api().installHelp(true);
          app.toast(`${r.written.length} 件を上書きしました`);
        },
      })
    ))
  );

  box.append(el('h2', { class: 'set-group', text: '設定' }));
  box.append(
    el('div', { class: 'set-row' }, el('div', { class: 'set-row-text' }, el('div', { class: 'set-label', text: '設定ファイルの場所を開く' }), el('div', { class: 'set-desc', text: 'この Mac だけの設定（外観・エディタなど）の保存先' })), el('div', { class: 'set-buttons' }, el('button', { class: 'btn', text: 'Finder で開く', onclick: () => api().openUserData() })))
  );
  box.append(
    el('div', { class: 'set-row' }, el('div', { class: 'set-row-text' }, el('div', { class: 'set-label', text: '設定を初期状態に戻す' }), el('div', { class: 'set-desc', text: 'この Mac だけの設定を戻します。保管庫の設定とノートはそのままです' })), el('div', { class: 'set-buttons' },
      el('button', {
        class: 'btn danger',
        text: '初期状態に戻す',
        onclick: async () => {
          const ok = await window.api.confirm({ type: 'warning', message: '設定を初期状態に戻しますか？', buttons: ['戻す', 'キャンセル'] });
          if (ok !== 0) return;
          const p = await api().reset();
          state.app = p;
          setPrefs(p);
          app.toast('設定を初期状態に戻しました');
          show('about');
        },
      })
    ))
  );
}
