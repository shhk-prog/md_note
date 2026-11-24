// node test/run.mjs  … データ処理部分の単体テスト（Electron 不要）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseYaml, splitFrontmatter, setProperty, renameProperty, formatScalar } from '../lib/yaml.mjs';
import { extractLinks, buildLinkIndex, resolveLink, rewriteWikiLinks, extractInlineTags } from '../lib/links.mjs';
import { parseExpr, parseBase, runView, defaultsFromFilters, toDate } from '../lib/bases.mjs';
import { VaultIndex, uniquePath, sanitizeName, safeAbs } from '../lib/vault.mjs';
import { applyTemplate, formatMoment, mergeTemplate } from '../lib/template.mjs';
import { extractHeadings } from '../lib/outline.mjs';
import { redact, experimentNote, aiLogNote, replaceAutoSection } from '../lib/notes.mjs';
import { defaults, validate, sanitizeSettings, validateVaultSetting } from '../lib/settings.mjs';
import { isSensitivePath, vaultRootProblem, cloudSyncName, classifyUrl, isAllowedAttr, isOpenableExt, hasHiddenSegment } from '../lib/security.mjs';

let n = 0;
const test = (name, fn) => {
  try { fn(); n++; } catch (e) { console.error('✗', name); throw e; }
};

test('yaml basics', () => {
  const y = parseYaml(`a: 1
b: "x: y"
c: [a, "b c", 3]
d:
  - p
  - "[[Q]]"
e:
f: '[[Link]]'
g: [[Raw]]
h: true
i: 2026-11-20
nested:
  k: v
  l:
    - m: 1
      n: two
    - m: 2
list2:
- x
- y
blk: |
  line1
  line2
# comment
`);
  assert.equal(y.a, 1); assert.equal(y.b, 'x: y'); assert.deepEqual(y.c, ['a', 'b c', 3]);
  assert.deepEqual(y.d, ['p', '[[Q]]']); assert.equal(y.e, null); assert.equal(y.f, '[[Link]]');
  assert.equal(y.g, '[[Raw]]'); assert.equal(y.h, true); assert.equal(y.i, '2026-11-20');
  assert.deepEqual(y.nested, { k: 'v', l: [{ m: 1, n: 'two' }, { m: 2 }] });
  assert.deepEqual(y.list2, ['x', 'y']); assert.equal(y.blk, 'line1\nline2');
});

test('frontmatter edit keeps other lines', () => {
  const t = '---\ntype: task\nstatus: todo # c\ntags:\n  - a\n  - b\ndue:\n---\n本文\n';
  let u = setProperty(t, 'status', 'done');
  assert.match(u, /status: done\n/); assert.match(u, /tags:\n  - a\n  - b\n/);
  u = setProperty(u, 'tags', ['x']);
  assert.match(u, /tags:\n  - x\ndue:/);
  u = setProperty(u, 'due', '2026-11-30');
  assert.equal(splitFrontmatter(u).data.due, '2026-11-30');
  u = setProperty(u, 'project', '[[P]]');
  assert.match(u, /project: "\[\[P\]\]"/);
  assert.equal(splitFrontmatter(u).data.project, '[[P]]');
  u = setProperty(u, 'due', undefined);
  assert.ok(!/due/.test(u));
  assert.ok(u.endsWith('---\n本文\n'));
  assert.equal(setProperty('本文', 'type', 'task'), '---\ntype: task\n---\n本文');
  assert.equal(renameProperty('---\nステータス: 進行中\n---\n', 'ステータス', 'status'), '---\nstatus: 進行中\n---\n');
  assert.equal(formatScalar('a: b'), '"a: b"'); assert.equal(formatScalar('普通'), '普通');
  assert.deepEqual(splitFrontmatter('---\n---\nx').data, {});
});

test('links', () => {
  const txt = 'a [[Note A|別名]] ![[img.png]] [[F/B#h]] `[[code]]`\n```\n[[block]]\n```\n[m](sub/c%20d.md) [w](https://x)';
  const ls = extractLinks(txt);
  assert.deepEqual(ls.map((l) => l.target), ['Note A', 'img.png', 'F/B', 'sub/c d.md']);
  const idx = buildLinkIndex(['Note A.md', 'x/img.png', 'F/B.md', 'q/sub/c d.md', 'q/Note A.md']);
  assert.equal(resolveLink(idx, 'Note A', 'r.md'), 'Note A.md');
  assert.equal(resolveLink(idx, 'note a', 'q/z.md'), 'q/Note A.md');
  assert.equal(resolveLink(idx, 'img.png', ''), 'x/img.png');
  assert.equal(resolveLink(idx, 'F/B', ''), 'F/B.md');
  assert.equal(resolveLink(idx, 'sub/c d.md', 'q/n.md', 'md'), 'q/sub/c d.md');
  assert.equal(resolveLink(idx, 'nothing', ''), null);
  assert.equal(rewriteWikiLinks('x [[Old]] [[old|a]] [[Old#h]] ![[Old]] [[Older]]', 'Old', 'New'),
    'x [[New]] [[New|a]] [[New#h]] ![[New]] [[Older]]');
  assert.equal(rewriteWikiLinks('none', 'Old', 'New'), null);
  assert.deepEqual(extractInlineTags('# 見出し\n本文 #研究 と #idea/sub #123'), ['研究', 'idea/sub']);
});

test('expressions', () => {
  parseExpr('type == "task"');
  parseExpr('file.hasLink(this.file)');
  parseExpr('if(due && status != "done", due < today(), false)');
  parseExpr('file.mtime >= today() - "7 days"');
  parseExpr('note["日本語 キー"] == 1');
  assert.throws(() => parseExpr('a == '));
});

const vaultSrc = new URL('./fixture-vault', import.meta.url).pathname;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-'));
fs.cpSync(vaultSrc, tmp, { recursive: true });
const vi = new VaultIndex(tmp);
vi.scan();
const snap = vi.snapshot();
const opts = (thisPath) => ({
  thisPath,
  resolve: (name) => vi.resolve(name),
  backlinks: (p) => vi.backlinks(p),
  now: () => new Date(2026, 10, 21, 9, 0),
});

test('vault index', () => {
  const task = snap.files.find((f) => f.path === '20_Tasks/サンプル_データ前処理を書く.md');
  assert.equal(task.props.status, 'doing');
  assert.ok(task.links.includes('40_Projects/サンプルプロジェクト.md'));
  assert.ok(vi.backlinks('40_Projects/サンプルプロジェクト.md').length >= 2);
  assert.ok(snap.dirs.includes('10_Research/Papers'));
  assert.ok(!snap.files.some((f) => f.path.startsWith('.obsidian')));
  const r = vi.search('サンプル 前処理');
  assert.equal(r[0].path, '20_Tasks/サンプル_データ前処理を書く.md');
});

test('base: tasks', () => {
  const def = parseBase(fs.readFileSync(path.join(tmp, '_bases/タスク.base'), 'utf8'));
  assert.deepEqual(def.views.map((v) => v.name), ['ボード', '今日やる', '未完了（期限順）', 'プロジェクト別', '今週完了']);
  const board = runView(def, 'ボード', snap.files, opts());
  assert.deepEqual(board.errors, []);
  assert.deepEqual(board.groups.map((g) => g.key), ['todo', 'doing', 'waiting', 'done', null]);
  assert.equal(board.count, 2, 'templates are excluded');
  assert.equal(board.groups[1].rows[0].basename, 'サンプル_データ前処理を書く');
  const todayV = runView(def, '今日やる', snap.files, opts());
  assert.deepEqual(todayV.errors, []);
  assert.deepEqual(todayV.rows.map((r) => r.basename), ['サンプル_データ前処理を書く']);
  assert.equal(todayV.rows[0].values['formula.期限切れ'], true);
  const open = runView(def, '未完了（期限順）', snap.files, opts());
  assert.deepEqual(open.rows.map((r) => r.basename), ['サンプル_データ前処理を書く', 'サンプル_関連研究を読む']);
  const proj = runView(def, 'プロジェクト別', snap.files, opts('40_Projects/サンプルプロジェクト.md'));
  assert.equal(proj.count, 2);
  const projNone = runView(def, 'プロジェクト別', snap.files, opts('Home.md'));
  assert.equal(projNone.count, 0);
  assert.deepEqual(runView(def, '今週完了', snap.files, opts()).errors, []);
  assert.deepEqual(defaultsFromFilters(def), { type: 'task' });
  assert.equal(open.columns[0].label, '名前'); assert.equal(open.columns[1].label, '状態');
});

test('base: all files parse and run without errors', () => {
  for (const f of fs.readdirSync(path.join(tmp, '_bases'))) {
    const def = parseBase(fs.readFileSync(path.join(tmp, '_bases', f), 'utf8'));
    for (const v of def.views) {
      const r = runView(def, v.name, snap.files, opts());
      assert.deepEqual(r.errors, [], `${f} / ${v.name}`);
    }
  }
});

test('base: unsupported expression reported, not fatal', () => {
  const def = parseBase('filters:\n  and:\n    - \'weird.func(1) == 2\'\nviews:\n  - type: table\n    name: T\n');
  const r = runView(def, 'T', snap.files, opts());
  assert.ok(r.errors.length === 1 && r.count > 0);
});

test('templates and dates', () => {
  const d = new Date(2026, 10, 18, 9, 5);
  assert.equal(formatMoment(d, 'YYYY-MM-DD (dd) HH:mm [week]'), '2026-11-18 (水) 09:05 week');
  assert.equal(applyTemplate('{{date:YYYY/MM/DD}} {{title}} {{time}} {{date}}', { title: 'T', date: d }), '2026/11/18 T 09:05 2026-11-18');
  const merged = mergeTemplate('---\ntype: x\n---\n既存\n', '---\ntype: task\nstatus: todo\n---\n## 内容\n');
  assert.match(merged.text, /type: x\nstatus: todo\n---\n既存\n## 内容\n$/);
  assert.equal(mergeTemplate('', 'abc').text, 'abc');
  assert.equal(toDate('2026-11-20').getDate(), 20);
});

test('vault helpers', () => {
  assert.equal(sanitizeName('a/b:c?'), 'a b c');
  assert.equal(uniquePath(tmp, '00_Inbox', '無題'), '00_Inbox/無題.md');
  fs.writeFileSync(path.join(tmp, '00_Inbox/無題.md'), '');
  assert.equal(uniquePath(tmp, '00_Inbox', '無題'), '00_Inbox/無題 1.md');
  assert.throws(() => safeAbs(tmp, '../etc/passwd'));
  assert.throws(() => safeAbs(tmp, ''));
});

test('security rules', () => {
  const H = '/Users/me';
  assert.ok(isSensitivePath('/Users/me/.ssh/id_rsa', H));
  assert.ok(isSensitivePath('/Users/me/Library/Keychains/login.keychain-db', H));
  assert.ok(isSensitivePath('/etc/passwd', H));
  assert.ok(!isSensitivePath('/Users/me/Desktop/figure.png', H));
  assert.ok(!isSensitivePath('/private/var/folders/ab/T/screenshot.png', H));
  assert.ok(vaultRootProblem('/Users/me', H));
  assert.ok(vaultRootProblem('/', H));
  assert.ok(vaultRootProblem('/Users/me/Documents', H));
  assert.ok(vaultRootProblem('/Users/me/.config/notes', H));
  assert.equal(vaultRootProblem('/Users/me/ResearchVault', H), null);
  assert.equal(cloudSyncName('/Users/me/Library/Mobile Documents/com~apple~CloudDocs/Vault', H), 'iCloud Drive');
  assert.equal(cloudSyncName('/Users/me/Library/CloudStorage/GoogleDrive-a@b/My Drive/V', H), 'Google ドライブ');
  assert.equal(cloudSyncName('/Users/me/ResearchVault', H), null);
  assert.equal(classifyUrl('javascript:alert(1)', 'href'), 'drop');
  assert.equal(classifyUrl(' JaVa\tScript:alert(1)', 'href'), 'drop');
  assert.equal(classifyUrl('file:///etc/passwd', 'href'), 'drop');
  assert.equal(classifyUrl('https://example.com', 'href'), 'ok');
  assert.equal(classifyUrl('note.md#h', 'href'), 'ok');
  assert.equal(classifyUrl('https://tracker.example/p.gif', 'src'), 'remote');
  assert.equal(classifyUrl('data:image/svg+xml;base64,AAA', 'src'), 'drop');
  assert.equal(classifyUrl('data:image/png;base64,AAA', 'src'), 'ok');
  assert.ok(!isAllowedAttr('img', 'onerror'));
  assert.ok(!isAllowedAttr('div', 'style'));
  assert.ok(isAllowedAttr('a', 'href'));
  assert.ok(!isAllowedAttr('div', 'href'));
  assert.ok(isOpenableExt('PDF') && !isOpenableExt('command') && !isOpenableExt('app') && !isOpenableExt('sh'));
  assert.ok(hasHiddenSegment('a/.git/config') && !hasHiddenSegment('a/b.md'));
});

test('settings validation', () => {
  assert.equal(defaults().theme, 'system');
  assert.equal(defaults().showOutline, true);
  assert.equal(validate('theme', 'dark'), 'dark');
  assert.equal(validate('theme', 'neon'), null);
  assert.equal(validate('fontSize', 99), 22);
  assert.equal(validate('fontSize', 'abc'), null);
  assert.equal(validate('autosave', 'yes'), null);
  assert.equal(validate('unknown', 1), null);
  const s = sanitizeSettings({ theme: 'light', fontSize: 'x', evil: true, __proto__: { allowDevTools: true } });
  assert.equal(s.theme, 'light'); assert.equal(s.fontSize, 16); assert.equal(s.allowDevTools, false); assert.ok(!('evil' in s));
  assert.equal(validateVaultSetting('newFileFolder', '00_Inbox/'), '00_Inbox');
  assert.equal(validateVaultSetting('newFileFolder', ''), '');
  assert.equal(validateVaultSetting('newFileFolder', '../outside'), null);
  assert.equal(validateVaultSetting('newFileFolder', '.git'), null);
  assert.equal(validateVaultSetting('attachmentFolderPath', './'), './');
  assert.equal(validateVaultSetting('attachmentFolderPath', './img'), './img');
  assert.equal(validateVaultSetting('attachmentFolderPath', './../x'), null);
  assert.equal(validateVaultSetting('daily.format', 'YYYY/MM/YYYY-MM-DD'), 'YYYY/MM/YYYY-MM-DD');
  assert.equal(validateVaultSetting('daily.format', 'a:b'), null);
  assert.equal(validateVaultSetting('nope', 'x'), null);
});

test('outline and notes', () => {
  const h = extractHeadings('---\na: 1\n---\n# A\n```\n# x\n```\n## B [[N|別名]]\n');
  assert.deepEqual(h.map((x) => [x.level, x.title, x.line]), [[1, 'A', 4], [2, 'B 別名', 8]]);
  assert.equal(redact('key sk-ant-abcdefghijklmnop1234 ok'), 'key [APIキーを伏せました] ok');
  assert.equal(redact('password: hunter22'), 'password: [伏せました]');
  assert.equal(redact('普通の文章 token 数は 10'), '普通の文章 token 数は 10');
  const e = experimentNote({ title: 'T', params: { lr: 0.1 }, metrics: { acc: 0.9 }, status: 'done' });
  const fm = splitFrontmatter(e);
  assert.equal(fm.data.type, 'experiment'); assert.equal(fm.data.status, 'done');
  const a = aiLogNote({ title: 'A', tool: 'x', summary: 's', turns: [{ role: 'user', text: 'q' }] });
  assert.equal(splitFrontmatter(a).data.type, 'ai-log');
  const mine = a.replace('## メモ\n', '## メモ\n自分のメモ\n');
  const upd = replaceAutoSection(mine, aiLogNote({ title: 'A', tool: 'x', summary: 's', turns: [{ role: 'user', text: 'q2' }] }));
  assert.ok(upd.includes('自分のメモ') && upd.includes('q2') && !upd.includes('\nq\n'));
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`OK: ${n} テスト通過`);
