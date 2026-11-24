// ビルドした .app に署名（ローカル用のアドホック署名）して /Applications にコピーする
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const releaseDir = path.join(__dirname, '..', 'release');

function findApp(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const p = path.join(dir, entry.name);
    if (entry.name.endsWith('.app')) return p;
    const found = findApp(p);
    if (found) return found;
  }
  return null;
}

const appPath = fs.existsSync(releaseDir) ? findApp(releaseDir) : null;
if (!appPath) {
  console.error('release/ に .app が見つかりません。先に npm run dist を実行してください。');
  process.exit(1);
}

const dest = path.join('/Applications', path.basename(appPath));
console.log(`署名中: ${appPath}`);
execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });

console.log(`コピー中: ${dest}`);
fs.rmSync(dest, { recursive: true, force: true });
execFileSync('ditto', [appPath, dest], { stdio: 'inherit' });

// .md の関連付けを macOS に認識させる
try {
  execFileSync(
    '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
    ['-f', dest]
  );
} catch {
  /* 失敗しても動作には影響しない */
}

console.log('完了しました。Launchpad または /Applications から MDNote を起動できます。');
