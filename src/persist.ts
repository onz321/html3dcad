import { store } from './store';
import { frameScene } from './scene';

const KEY = 'html3dcad.scene.v1';
const statusEl = () => document.getElementById('save-status');

let timer: number | null = null;

function setStatus(text: string): void {
  const el = statusEl();
  if (el) el.textContent = text;
}

function timeStr(): string {
  return new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function saveNow(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(store.serialize()));
    setStatus(`保存済み ${timeStr()}`);
  } catch (err) {
    console.warn('autosave failed', err);
    setStatus('保存に失敗しました');
  }
}

export function scheduleSave(): void {
  setStatus('保存中…');
  if (timer !== null) clearTimeout(timer);
  timer = window.setTimeout(saveNow, 1500);
}

export function flushSave(): void {
  if (timer !== null) clearTimeout(timer);
  saveNow();
}

export function loadInitial(): boolean {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return false;
    const data = JSON.parse(raw);
    store.restore(data);
    setStatus('復元しました');
    return true;
  } catch (err) {
    console.warn('failed to restore autosave', err);
    setStatus('復元に失敗しました');
    return false;
  }
}

export function saveJSON(): void {
  const json = JSON.stringify(store.serialize(), null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `cad-${dateStamp()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function loadJSONFile(file: File): void {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(String(reader.result));
      store.restore(data);
      store.markDataChanged();
      frameScene(store.items.map((i) => i.object));
      setStatus('読み込みました');
    } catch (err) {
      console.warn('failed to load JSON', err);
      setStatus('読込に失敗しました');
    }
  };
  reader.onerror = () => setStatus('読込に失敗しました');
  reader.readAsText(file);
}

export function newProject(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  store.clearAll();
  store.emit('items-changed');
  store.emit('selection-changed');
  setStatus('新規作成しました');
}

function dateStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
