// ノートの HTML を表示する前に無害化する（許可リスト方式）
//   ・<script> <iframe> <form> <svg> などは中身ごと削除
//   ・onclick などのイベント属性、style 属性、許可していない属性は削除
//   ・javascript: / file: / data:（画像以外）のリンクは削除
//   ・外部（http/https）の画像は読み込まず、リンクに置き換える（開いたことが相手に伝わる「追跡画像」対策）
import { ALLOWED_TAGS, DROP_WITH_CONTENT, isAllowedAttr, classifyUrl } from '../lib/security.mjs';

export function sanitizeInto(container, html) {
  // DOMParser で作った文書は画面に属さないので、画像の読み込みやスクリプトの実行は起きない
  const doc = new DOMParser().parseFromString(`<!DOCTYPE html><body>${html}</body>`, 'text/html');
  clean(doc.body);
  container.replaceChildren(...[...doc.body.childNodes].map((n) => document.importNode(n, true)));
}

function clean(root) {
  // 子から順に処理（削除しながら走査するので配列にしておく）
  const walker = root.ownerDocument.createTreeWalker(root, 1 /* ELEMENT */);
  const elements = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) elements.push(n);
  for (const el of elements) {
    if (!el.isConnected && el !== root) continue;
    const tag = el.tagName.toLowerCase();
    if (DROP_WITH_CONTENT.has(tag)) {
      el.remove();
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) {
      el.replaceWith(...el.childNodes); // タグだけ外して文字は残す
      continue;
    }
    for (const attr of [...el.attributes]) {
      if (!isAllowedAttr(tag, attr.name)) el.removeAttribute(attr.name);
    }
    if (tag === 'input' && el.getAttribute('type') !== 'checkbox') {
      el.remove();
      continue;
    }
    if (tag === 'input') el.setAttribute('disabled', '');
    if (tag === 'a' && el.hasAttribute('href')) {
      if (classifyUrl(el.getAttribute('href'), 'href') !== 'ok') el.removeAttribute('href');
      el.setAttribute('rel', 'noopener noreferrer');
    }
    if (tag === 'img') {
      const kind = classifyUrl(el.getAttribute('src'), 'src');
      if (kind === 'remote') {
        const a = el.ownerDocument.createElement('a');
        a.setAttribute('href', el.getAttribute('src'));
        a.setAttribute('class', 'remote-image');
        a.setAttribute('title', '外部の画像は自動では読み込みません（クリックでブラウザで開く）');
        a.textContent = `🖼 外部画像${el.getAttribute('alt') ? '：' + el.getAttribute('alt') : ''}`;
        el.replaceWith(a);
      } else if (kind !== 'ok') {
        el.remove();
      }
    }
  }
}
