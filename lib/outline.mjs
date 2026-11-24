// 見出しの一覧を作る（目次用）。コードブロック・frontmatter・HTML コメントの中は無視する
export function extractHeadings(text) {
  const lines = String(text ?? '').split('\n');
  const out = [];
  let i = 0;
  // frontmatter
  if (lines[0] !== undefined && /^---\s*$/.test(lines[0])) {
    for (let j = 1; j < lines.length && j < 500; j++) {
      if (/^---\s*$/.test(lines[j])) {
        i = j + 1;
        break;
      }
    }
  }
  let fence = null;
  let comment = false;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (comment) {
      if (line.includes('-->')) comment = false;
      continue;
    }
    const f = /^\s{0,3}(```+|~~~+)/.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      continue;
    }
    if (/^\s*<!--/.test(line) && !line.includes('-->')) {
      comment = true;
      continue;
    }
    const m = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) {
      const title = m[2]
        .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
        .replace(/\[\[([^\]]+)\]\]/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[*_`~=]/g, '')
        .trim();
      if (title) out.push({ level: m[1].length, title, line: i + 1 });
    }
  }
  return out;
}
