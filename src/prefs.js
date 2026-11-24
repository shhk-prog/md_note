// 画面側で使うアプリの設定と、見た目への反映
import { defaults } from '../lib/settings.mjs';

export const prefs = defaults();
const listeners = new Set();

export function onPrefs(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setPrefs(p) {
  if (!p) return;
  Object.assign(prefs, p);
  applyAppearance();
  for (const fn of [...listeners]) {
    try {
      fn(prefs);
    } catch (e) {
      console.error(e);
    }
  }
}

// [ダーク用, ライト用]
export const ACCENTS = {
  purple: ['#a88bfa', '#7c5cdb', '紫'],
  blue: ['#60a5fa', '#2563eb', '青'],
  green: ['#4ade80', '#16a34a', '緑'],
  orange: ['#fb923c', '#ea580c', 'オレンジ'],
  pink: ['#f472b6', '#db2777', 'ピンク'],
  gray: ['#a3a3a3', '#525252', 'グレー'],
};

function applyAppearance() {
  const root = document.documentElement;
  const [dark, light] = ACCENTS[prefs.accent] || ACCENTS.purple;
  root.style.setProperty('--accent-dark', dark);
  root.style.setProperty('--accent-light', light);
  root.style.setProperty('--editor-font-size', prefs.fontSize + 'px');
  const b = document.body;
  b.classList.toggle('font-serif', prefs.fontFamily === 'serif');
  b.classList.toggle('font-mono', prefs.fontFamily === 'mono');
  b.classList.toggle('readable', !!prefs.readableWidth);
  b.classList.toggle('no-handles', !prefs.showBlockHandles);
}
