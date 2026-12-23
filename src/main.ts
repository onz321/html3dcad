import { initScene, render, frameScene, setIdleCursor, updateContentBounds } from './scene';
import { initTransform, refresh as refreshTransform } from './transform';
import { setupSelection } from './selection';
import { initUI, refreshToolbar, refreshList, refreshProperties } from './ui';
import { store } from './store';
import { scheduleSave, loadInitial, flushSave } from './persist';
import { updateDimensionOverlay } from './dimension';
import { updateEdgeOverlay, updateFaceOverlay } from './edgegap';
import { ensureOcct } from './occt';

initScene(document.getElementById('viewport') as HTMLCanvasElement);
initTransform();
setupSelection();
initUI();

// ---- wiring ----
function refreshContentBounds(): void {
  updateContentBounds(
    store.items.filter((item) => item.visible !== false).map((item) => item.object),
  );
}

store.on('items-changed', () => {
  refreshContentBounds();
  refreshList();
  refreshProperties();
});
store.on('selection-changed', () => {
  refreshList();
  refreshProperties();
  refreshTransform();
});
store.on('mode-changed', () => {
  refreshToolbar();
  refreshTransform();
});
store.on('pipe-state', () => {
  refreshToolbar();
  setIdleCursor(store.pipeActive ? 'crosshair' : 'grab');
});
store.on('live', () => refreshProperties());
store.on('data-changed', () => {
  refreshContentBounds();
  scheduleSave();
});

// ---- OCCT processing indicator / error reporting ----
const busyEl = document.getElementById('busy-indicator') as HTMLDivElement;
let busyCount = 0;
let busyTimer: number | null = null;
let busyText = '';
store.on('busy', (payload) => {
  const text = typeof payload === 'string' ? payload : null;
  if (text) {
    busyCount += 1;
    busyText = text;
    if (!busyEl.hidden) {
      busyEl.textContent = text;
    } else if (busyTimer === null) {
      busyTimer = window.setTimeout(() => {
        busyTimer = null;
        if (busyCount > 0 && busyEl) {
          busyEl.textContent = busyText;
          busyEl.hidden = false;
        }
      }, 180);
    }
  } else {
    busyCount = Math.max(0, busyCount - 1);
    if (busyCount === 0 && busyEl) {
      if (busyTimer !== null) {
        clearTimeout(busyTimer);
        busyTimer = null;
      }
      busyEl.hidden = true;
    }
  }
});
store.on('operation-error', (payload) => {
  alert(payload instanceof Error ? payload.message : String(payload));
});

// ---- keyboard ----
window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) store.redo();
    else store.undo();
    return;
  }
  if (mod && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    store.redo();
    return;
  }
  if (mod) return;

  switch (e.key) {
    case 'w':
    case 'W':
      store.setMode('translate');
      break;
    case 'e':
    case 'E':
      store.setMode('rotate');
      break;
    case 'r':
    case 'R':
      store.setMode('scale');
      break;
    case 'Delete':
    case 'Backspace':
      if (store.pipeActive) store.removeLastPendingPoint();
      else store.removeSelected();
      break;
    case 'Enter':
      if (store.pipeActive) store.finishPipe();
      break;
    case 'Escape':
      if (store.pipeActive) store.cancelPipe();
      else store.clearSelection();
      break;
    default:
      break;
  }
});

window.addEventListener('beforeunload', () => flushSave());

// ---- restore autosave ----
if (loadInitial()) {
  frameScene(store.items.map((i) => i.object));
}

// 全ソリッドの形状カーネルはOCCT。起動直後にバックグラウンドで読み込みを開始する。
window.setTimeout(() => {
  ensureOcct().catch((err) => console.warn('OCCT preload failed', err));
}, 150);

// ---- render loop ----
function loop(): void {
  requestAnimationFrame(loop);
  // 移動・回転・数値入力の途中でも、内容の外接球（クリップ面・影・床）を毎フレーム追従させる
  refreshContentBounds();
  render();
  updateDimensionOverlay();
  updateEdgeOverlay();
  updateFaceOverlay();
}
loop();
