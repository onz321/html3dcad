import { store, type TransformMode, type PipePlane, type Item, type GapAxis } from './store';
import { PRIMITIVE_TYPES, PRIMITIVE_LABELS, PRIMITIVE_PARAMS } from './primitives';
import * as THREE from 'three';
import { exportPNG, frameScene, homeView, zoomFit, is2DView, getVisibleGapAxes } from './scene';
import { saveJSON, loadJSONFile, newProject } from './persist';
import { parseDxf, extractContours } from './dxf';
import { parseRouteText, formatRouteText } from './route';
import { setGapAnnotation } from './dimension';
import { MIN_DIMENSION } from './defaults';
import { MIN_OPACITY } from './appearance';
import {
  setEdgeItems, setEdgePicking, isEdgePicking, hasEdgeSelection, isEdgeOverlayActive, getEdgeGapInfo,
  clearEdges, setEdgeChangeCallback, getSelectedEdgeA, getSelectedEdgeB,
  setFacePicking, isFacePicking, clearFaceSelection, getSelectedFace,
} from './edgegap';
import {
  isOcctReady, occtBoolean, occtFillet, occtChamfer, occtExportStep, occtCandidateItems, type OcctBooleanOp,
} from './occt';

type El<T extends keyof HTMLElementTagNameMap = 'div'> = HTMLElementTagNameMap[T];

const PROP_KEYS = new Set(['value', 'checked', 'disabled', 'selected', 'type', 'step', 'min', 'max', 'placeholder', 'title', 'readOnly', 'multiple']);

function el<T extends keyof HTMLElementTagNameMap>(
  tag: T,
  props: Record<string, unknown> = {},
  children: (Node | string)[] = [],
): El<T> {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v as string;
    else if (k === 'text') node.textContent = v as string;
    else if (k === 'on' && typeof v === 'object' && v !== null) {
      for (const [ev, fn] of Object.entries(v as Record<string, unknown>)) {
        node.addEventListener(ev, fn as EventListener);
      }
    } else if (PROP_KEYS.has(k)) {
      (node as unknown as Record<string, unknown>)[k] = v;
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const c of children) node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return node;
}

const toolbar = () => document.getElementById('toolbar')!;
const listRoot = () => document.getElementById('object-list')!;
const propsRoot = () => document.getElementById('properties')!;
const hint = () => document.querySelector('.hint') as HTMLElement | null;

let pipeButton: HTMLButtonElement;
let pipeControls: HTMLDivElement;
let pipeOffsetInput: HTMLInputElement;
let routeInput: HTMLTextAreaElement;
let routeError: HTMLDivElement;
let routeDirty = false;
let gapOtherId: string | null = null;
let gapAxis: GapAxis = 'x';
let gapOpen = false;
let gapMoveWhich: 'selected' | 'other' = 'selected';
const modeButtons = new Map<TransformMode, HTMLButtonElement>();
const planeButtons = new Map<PipePlane, HTMLButtonElement>();
let fileInput: HTMLInputElement;
let dxfInput: HTMLInputElement;
let occtPartnerId: string | null = null;
let occtMessage = '';
let occtMessageIsError = false;
let occtBusy = false;
let occtAmountText = '0.2';

const round = (n: number) => Math.round(n * 1000) / 1000;
const deg = (rad: number) => Math.round((rad * 180) / Math.PI * 10) / 10;
const rad = (degV: number) => (degV * Math.PI) / 180;

type RoutePointsResult = { points: THREE.Vector3[] } | { error: string };

function routePointsFromText(text: string): RoutePointsResult {
  const parsed = parseRouteText(text);
  if (parsed.error) return { error: parsed.error };
  return { points: parsed.points.map(([x, y, z]) => new THREE.Vector3(x, y, z)) };
}

function setRouteMessage(target: HTMLElement, text: string, ok = false): void {
  target.classList.toggle('ok', ok);
  target.textContent = text;
}

/** 数値入力を「1フォーカス = 1 undo」にまとめ、blur で保存通知、Enter で確定する。 */
function bindNumberInput(inp: HTMLInputElement, apply: (value: number) => void, validate?: (value: number) => boolean): void {
  let dirty = false;
  inp.addEventListener('focus', () => { dirty = false; });
  inp.addEventListener('input', () => {
    const v = parseFloat(inp.value);
    if (Number.isNaN(v) || (validate && !validate(v))) return;
    if (!dirty) {
      store.beginUndo();
      dirty = true;
    }
    apply(v);
  });
  inp.addEventListener('blur', () => {
    if (dirty) {
      store.markDataChanged();
      dirty = false;
    }
  });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
}

export function initUI(): void {
  // ---- toolbar ----
  const createRow = el('div', { class: 'row' });

  for (const type of PRIMITIVE_TYPES) {
    createRow.append(
      el('button', {
        class: 'tool-btn',
        text: PRIMITIVE_LABELS[type],
        on: { click: () => store.addPrimitive(type) },
      }),
    );
  }

  pipeButton = el('button', { class: 'tool-btn', text: 'パイプ', on: { click: togglePipe } });
  createRow.append(pipeButton);

  pipeControls = el('div', { class: 'pipe-controls', style: 'display:none' });
  const planeSeg = el('div', { class: 'seg' });
  const planes: [PipePlane, string][] = [
    ['xz', '地面'],
    ['xy', '正面'],
    ['yz', '側面'],
  ];
  for (const [plane, label] of planes) {
    const b = el('button', { text: label, on: { click: () => store.setPipePlane(plane) } });
    planeButtons.set(plane, b);
    planeSeg.append(b);
  }
  pipeControls.append(el('span', { class: 'muted', text: '配置面 ' }), planeSeg);

  const offsetRow = el('div', { class: 'row', style: 'margin-top:6px; align-items:center; gap:6px' });
  pipeOffsetInput = el('input', { type: 'number', step: '0.1', value: '0', style: 'width:72px' });
  pipeOffsetInput.addEventListener('input', () => {
    const v = parseFloat(pipeOffsetInput.value);
    if (Number.isFinite(v)) store.setPipeOffset(v);
  });
  offsetRow.append(el('span', { class: 'muted', text: '面オフセット' }), pipeOffsetInput);
  pipeControls.append(offsetRow);

  // ルート座標入力（配置中のハーネスの制御点列を数値で指定）
  const routeDetails = el('details', { class: 'route-details' });
  routeDetails.append(el('summary', { text: 'ルート座標で指定' }));
  routeDetails.append(el('div', { class: 'muted', text: '1行に X, Y, Z（例: 0, 2, 0）。空行・#コメント可。' }));
  routeInput = el('textarea', {
    class: 'route-input',
    rows: 4,
    spellcheck: 'false',
    placeholder: '0, 0, 0\n2, 2, 0\n2, 2, 3',
  });
  routeInput.addEventListener('input', () => { routeDirty = true; });
  routeError = el('div', { class: 'route-error' });
  const syncRouteText = (force = false): void => {
    if (force || !routeDirty) {
      routeInput.value = formatRouteText(store.pendingPoints);
      routeDirty = false;
    }
  };
  const applyRouteCoordinates = (): void => {
    const result = routePointsFromText(routeInput.value);
    if ('error' in result) {
      setRouteMessage(routeError, result.error);
      return;
    }
    if (!store.setPendingRoute(result.points)) {
      setRouteMessage(routeError, 'ルートを適用できませんでした');
      return;
    }
    routeDirty = false;
    routeInput.value = formatRouteText(store.pendingPoints);
    setRouteMessage(routeError, `${result.points.length}点のルートを適用しました（Enterで確定）`, true);
  };
  routeDetails.append(
    routeInput,
    routeError,
    el('div', { class: 'route-actions' }, [
      el('button', { class: 'tool-btn', text: '座標を適用', on: { click: applyRouteCoordinates } }),
      el('button', {
        class: 'tool-btn',
        text: '現在のルートを表示',
        on: {
          click: () => {
            syncRouteText(true);
            setRouteMessage(routeError, '');
          },
        },
      }),
    ]),
  );
  routeDetails.addEventListener('toggle', () => {
    if (routeDetails.open) {
      syncRouteText(true);
      setRouteMessage(routeError, '');
    }
  });
  pipeControls.append(routeDetails);

  pipeControls.append(
    el('div', { class: 'row', style: 'margin-top:6px' }, [
      el('button', { class: 'tool-btn', text: '完了 (Enter)', on: { click: () => store.finishPipe() } }),
      el('button', { class: 'tool-btn', text: 'キャンセル (Esc)', on: { click: () => store.cancelPipe() } }),
    ]),
  );

  const modeSeg = el('div', { class: 'seg' });
  const modes: [TransformMode, string][] = [
    ['translate', '移動 (W)'],
    ['rotate', '回転 (E)'],
    ['scale', '拡大 (R)'],
  ];
  for (const [mode, label] of modes) {
    const b = el('button', { text: label, on: { click: () => store.setMode(mode) } });
    modeButtons.set(mode, b);
    modeSeg.append(b);
  }

  const fileRow = el('div', { class: 'row', style: 'margin-top:8px' });
  fileRow.append(
    el('button', { class: 'tool-btn', text: '保存(JSON)', on: { click: () => saveJSON() } }),
    el('button', { class: 'tool-btn', text: '読込(JSON)', on: { click: () => fileInput.click() } }),
    el('button', { class: 'tool-btn', text: '読込(DXF)', on: { click: () => dxfInput.click() } }),
    el('button', { class: 'tool-btn', text: '新規作成', on: { click: () => { if (confirm('すべてのオブジェクトを削除して新規作成しますか？')) newProject(); } } }),
    el('button', { class: 'tool-btn', text: 'PNG書出し', on: { click: () => exportPNG() } }),
  );

  toolbar().append(createRow, pipeControls, el('div', { class: 'row', style: 'margin-top:6px' }, [modeSeg]), fileRow);

  fileInput = document.getElementById('file-input') as HTMLInputElement;
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) loadJSONFile(f);
    fileInput.value = '';
  });

  dxfInput = document.getElementById('dxf-input') as HTMLInputElement;
  dxfInput.addEventListener('change', () => {
    const f = dxfInput.files?.[0];
    if (f) importDxfFile(f);
    dxfInput.value = '';
  });

  refreshToolbar();
  refreshList();
  refreshProperties();

  document.getElementById('btn-home')!.addEventListener('click', () => homeView());
  document.getElementById('btn-fit')!.addEventListener('click', () => zoomFit(store.items.map((i) => i.object)));
  window.addEventListener('cad-view-mode', () => refreshProperties());
  setEdgeChangeCallback((axis) => {
    if (axis) gapAxis = axis;
    refreshProperties();
  });
}

function togglePipe(): void {
  if (store.pipeActive) {
    // 2点以上あればツールバーの「パイプ」再押下でも確定する（誤操作で破棄しない）
    if (store.pendingPoints.length >= 2) store.finishPipe();
    else store.cancelPipe();
  } else {
    store.startPipe();
  }
}

async function importDxfFile(file: File): Promise<void> {
  const text = await file.text();
  const dxf = parseDxf(text);
  if (!dxf) {
    alert('DXF の解析に失敗しました');
    return;
  }
  const contours = extractContours(dxf);
  if (contours.length === 0) {
    alert('押し出し可能な閉じた輪郭が見つかりませんでした（CIRCLE / 閉じたポリラインに対応）');
    return;
  }
  const depthStr = prompt(`押し出し深さ (mm) — ${contours.length} 個の輪郭`, '5');
  const parsed = parseFloat(depthStr ?? '5');
  const depth = Number.isFinite(parsed) && parsed > 0 ? parsed : 5;
  let added = 0;
  for (const contour of contours) {
    if (store.addExtruded(contour, depth)) added += 1;
  }
  if (added > 0) {
    frameScene(store.items.map((i) => i.object));
  } else {
    alert('押し出しに失敗しました');
  }
}

export function refreshToolbar(): void {
  pipeButton.classList.toggle('active', store.pipeActive);
  pipeControls.style.display = store.pipeActive ? '' : 'none';
  for (const [mode, btn] of modeButtons) btn.classList.toggle('active', store.mode === mode);
  for (const [plane, btn] of planeButtons) btn.classList.toggle('active', store.pipePlane === plane);
  const h = hint();
  if (h) {
    if (store.pipeActive) {
      const n = store.pendingPoints.length;
      if (n === 0) {
        h.textContent = 'パイプ配置中: 始点をクリック（物体の面・配置面） ／ 左の「ルート座標で指定」でも可 ／ Escキャンセル';
      } else if (n === 1) {
        h.textContent = 'パイプ配置中: 終点をクリック ／ ルート座標入力可 ／ 始点はドラッグで移動可（Shift=面垂直） ／ Escキャンセル';
      } else {
        h.textContent = 'パイプ配置中: 黄色い◆をドラッグして間を曲げる（区間中央の◆で曲げ点追加） ／ 白い●で制御点移動 ／ Backspace最後の点削除 ／ Enterまたはパイプボタンで確定 ／ Esc取消';
      }
    } else if (isFacePicking()) {
      h.textContent = '面選択中: 計測したい面をクリック（面の向きが対象の軸になります） ／ もう一度ボタンで解除';
    } else if (isEdgePicking()) {
      h.textContent = '辺選択中: 平行な2辺をそれぞれクリック（3D・2D両対応） ／ もう一度ボタンで解除';
    } else {
      h.textContent = '左ドラッグ: 回転 ／ パン: 中・右・Shift+左ドラッグ ／ ズーム: ホイール ／ 移動は図形に吸着(Altで無効) ／ W移動 E回転 R拡大 ／ Del削除 ／ Ctrl+Z 戻す';
    }
  }
  if (routeInput && !routeDirty) routeInput.value = formatRouteText(store.pendingPoints);
}

export function refreshList(): void {
  const root = listRoot();
  root.textContent = '';
  if (store.items.length === 0) {
    root.append(el('div', { class: 'empty', text: 'オブジェクトがありません' }));
    return;
  }
  const selId = store.selection?.id ?? null;
  for (const item of store.items) {
    const swatch = el('span', { class: 'swatch', style: `background:${item.color}` });
    const suffix = item.kind === 'pipe' ? ' (パイプ)' : item.kind === 'extrude' ? ' (押出し)' : '';
    const label = el('span', { text: `${item.name}${suffix}` });
    const eye = el('button', {
      class: 'eye-btn',
      title: item.visible === false ? '表示する' : '非表示にする',
      text: item.visible === false ? '○' : '●',
      on: {
        click: (e: Event) => {
          e.stopPropagation();
          store.toggleVisible(item);
        },
      },
    });
    const row = el('div', {
      class: 'list-item' + (item.id === selId ? ' selected' : '') + (item.visible === false ? ' hidden' : ''),
      on: { click: () => store.selectObject(item.id) },
    }, [swatch, label, eye]);
    root.append(row);
  }
}

export function refreshProperties(): void {
  setGapAnnotation(null, null);
  const root = propsRoot();
  root.textContent = '';
  const item = store.getSelectedItem();
  if (!item) {
    setEdgeItems(null, null);
    root.append(el('div', { class: 'empty', text: 'オブジェクトを選択してください' }));
    return;
  }

  root.append(el('label', { class: 'prop-label', text: '名前' }));
  const nameInput = el('input', { type: 'text', value: item.name });
  nameInput.addEventListener('change', () => {
    const v = nameInput.value.trim();
    if (v) store.renameItem(item, v);
  });
  root.append(nameInput);

  root.append(el('label', { class: 'prop-label', text: '色' }));
  const colorInput = el('input', { type: 'color', value: normalizeHex(item.color) });
  let colorDirty = false;
  colorInput.addEventListener('input', () => {
    if (!colorDirty) { store.beginUndo(); colorDirty = true; }
    store.setItemColor(item, colorInput.value);
    refreshList();
  });
  colorInput.addEventListener('change', () => {
    colorDirty = false;
  });
  root.append(colorInput);

  // 透過表示（不透明度）。ドラッグ中は1回の操作を1 undoにまとめる。
  const opacity = item.opacity ?? 1;
  const opacityGroup = el('div', { class: 'prop-group' });
  const opacityLabel = el('label', {
    class: 'prop-label',
    text: `透過（不透明度）: ${Math.round(opacity * 100)}%`,
  });
  const opacityInput = el('input', {
    type: 'range',
    min: String(Math.round(MIN_OPACITY * 100)),
    max: '100',
    step: '1',
    value: String(Math.round(opacity * 100)),
    title: '左へ動かすと半透明になり、内部や奥の物体が見えます',
  });
  let opacityDirty = false;
  opacityInput.addEventListener('input', () => {
    if (!opacityDirty) {
      store.beginUndo();
      opacityDirty = true;
    }
    const pct = Math.round(parseFloat(opacityInput.value));
    store.setItemOpacity(item, pct / 100);
    opacityLabel.textContent = `透過（不透明度）: ${pct}%`;
  });
  opacityInput.addEventListener('change', () => {
    opacityDirty = false;
  });
  opacityGroup.append(opacityLabel, opacityInput);
  root.append(opacityGroup);

  if (item.kind === 'pipe') {
    root.append(pipeProperties(item));
  } else if (item.kind === 'extrude') {
    root.append(extrudeProperties(item));
  } else {
    root.append(primitiveProperties(item));
  }

  if (item.kind !== 'pipe') root.append(occtPanel(item));

  if (store.items.some((other) => other.id !== item.id && other.visible !== false)) {
    root.append(gapAdjuster(item));
  } else {
    setEdgeItems(null, null);
  }
  const del = el('button', { class: 'btn danger', text: '削除 (Del)', on: { click: () => store.removeSelected() } });
  root.append(del);
}

function addTransformFields(parent: HTMLElement, obj: THREE.Object3D): void {
  const vec = (
    title: string,
    get: () => { x: number; y: number; z: number },
    set: (axis: 'x' | 'y' | 'z', v: number) => void,
    asDeg = false,
  ) => {
    const group = el('div', { class: 'prop-group' });
    group.append(el('label', { class: 'prop-label', text: title }));
    const axes: ('x' | 'y' | 'z')[] = ['x', 'y', 'z'];
    for (const axis of axes) {
      const raw = get()[axis];
      const display = asDeg ? deg(raw) : raw;
      const inp = el('input', { type: 'number', step: 'any', value: String(round(display)) });
      bindNumberInput(inp, (v) => set(axis, asDeg ? rad(v) : v));
      group.append(el('div', { class: 'prop-row' }, [el('span', { class: 'axis', text: axis.toUpperCase() }), inp]));
    }
    return group;
  };

  parent.append(vec('位置', () => obj.position, (a, v) => { obj.position[a] = v; }));
  parent.append(vec('回転（度）', () => obj.rotation, (a, v) => { obj.rotation[a] = v; }, true));
  parent.append(vec('スケール', () => obj.scale, (a, v) => { obj.scale[a] = v; }));
}

function primitiveProperties(item: Item): Node {
  const wrap = el('div');
  if (item.primitive) {
    const defs = PRIMITIVE_PARAMS[item.primitive.type];
    for (const def of defs) {
      const group = el('div', { class: 'prop-group' });
      group.append(el('label', { class: 'prop-label', text: def.label }));
      const inp = el('input', {
        type: 'number',
        step: 'any',
        min: String(def.min),
        value: String(round(item.primitive.params[def.key] ?? 0)),
      });
      bindNumberInput(inp, (v) => store.setPrimitiveParam(item, def.key, v), (v) => v >= def.min);
      group.append(inp);
      wrap.append(group);
    }
  }
  addTransformFields(wrap, item.object as THREE.Object3D);
  return wrap;
}

function extrudeProperties(item: Item): Node {
  const wrap = el('div');
  const ex = item.extrude!;

  const group = el('div', { class: 'prop-group' });
  group.append(el('label', { class: 'prop-label', text: '押し出し深さ (mm)' }));
  const dInput = el('input', { type: 'number', step: 'any', min: String(MIN_DIMENSION), value: String(round(ex.depth)) });
  bindNumberInput(dInput, (v) => store.setExtrudeDepth(item, v));
  group.append(dInput);
  wrap.append(group);

  addTransformFields(wrap, item.object as THREE.Object3D);
  return wrap;
}

function pipeProperties(item: Item): Node {
  const wrap = el('div');
  const pipe = item.pipe!;

  const group = el('div', { class: 'prop-group' });
  group.append(el('label', { class: 'prop-label', text: '直径' }));
  const dInput = el('input', { type: 'number', step: 'any', min: String(MIN_DIMENSION), value: String(round(pipe.diameter)) });
  bindNumberInput(dInput, (v) => store.setPipeDiameter(item, v));
  group.append(dInput);
  wrap.append(group);

  const editToggle = el('input', { type: 'checkbox', checked: pipe.editingPoints });
  editToggle.addEventListener('change', () => store.setPipePointEdit(item, editToggle.checked));
  wrap.append(el('label', { class: 'prop-label' }, [editToggle, '制御点編集']));

  const closedToggle = el('input', { type: 'checkbox', checked: pipe.closed });
  closedToggle.addEventListener('change', () => store.setPipeClosed(item, closedToggle.checked));
  wrap.append(el('label', { class: 'prop-label' }, [closedToggle, '閉じる（ループ）']));

  wrap.append(el('div', { class: 'muted', text: `制御点数: ${pipe.points.length}` }));
  wrap.append(
    el('button', {
      class: 'btn',
      text: '＋ 制御点を追加',
      title: '最も長い区間の中央に制御点を追加し、制御点編集をONにします',
      on: { click: () => store.addPipeControlPoint(item) },
    }),
  );
  wrap.append(el('div', { class: 'muted', text: '最長区間の中央に追加し、その点を選択します。' }));

  // 既存ハーネスのルートを座標で編集
  const routeGroup = el('div', { class: 'prop-group' });
  routeGroup.append(el('label', { class: 'prop-label', text: 'ルート座標（制御点）' }));
  routeGroup.append(el('div', { class: 'muted', text: '1行に X, Y, Z。2点以上。' }));
  const routeArea = el('textarea', {
    class: 'route-input',
    rows: 4,
    spellcheck: 'false',
    value: formatRouteText(pipe.points),
  });
  const routeErr = el('div', { class: 'route-error' });
  const applyRoute = (): void => {
    const result = routePointsFromText(routeArea.value);
    if ('error' in result) {
      setRouteMessage(routeErr, result.error);
      return;
    }
    if (result.points.length < 2) {
      setRouteMessage(routeErr, '制御点は2点以上必要です');
      return;
    }
    if (!store.setPipeRoute(item, result.points)) setRouteMessage(routeErr, 'ルートを適用できませんでした');
  };
  routeGroup.append(
    routeArea,
    routeErr,
    el('div', { class: 'route-actions' }, [
      el('button', { class: 'tool-btn', text: '座標を適用', on: { click: applyRoute } }),
    ]),
  );
  wrap.append(routeGroup);
  return wrap;
}

/** OCCT（WebAssembly B-repカーネル）によるブーリアン・フィレット・STEP出力パネル。 */
function occtPanel(item: Item): Node {
  const wrap = el('div', { class: 'prop-group occt-panel' });
  wrap.append(el('label', { class: 'prop-label', text: 'OCCT B-repツール' }));
  const kernelStatus = occtBusy
    ? 'カーネル: 読み込み／計算中…'
    : isOcctReady()
      ? 'カーネル: 準備完了（Open CASCADE WASM）'
      : 'カーネル: 未ロード（初回操作時に読み込み）';
  wrap.append(el('div', { class: 'muted', style: 'margin-top:4px', text: kernelStatus }));

  const partners = occtCandidateItems(item.id);
  if (partners.length > 0) {
    if (!occtPartnerId || !partners.some((p) => p.id === occtPartnerId)) occtPartnerId = partners[0].id;
    const select = el('select', { class: 'gap-select' });
    for (const p of partners) {
      const opt = el('option', { value: p.id, text: p.name });
      if (p.id === occtPartnerId) opt.selected = true;
      select.append(opt);
    }
    select.disabled = occtBusy;
    select.addEventListener('change', () => { occtPartnerId = select.value; });
    wrap.append(el('label', { class: 'prop-label', style: 'margin-top:6px', text: 'ブーリアン相手（選択中がベース）' }), select);
  }

  const start = (task: () => Promise<void>): void => {
    if (occtBusy) return;
    occtBusy = true;
    occtMessage = '';
    occtMessageIsError = false;
    refreshProperties();
    task()
      .catch((err: unknown) => {
        occtMessage = err instanceof Error ? err.message : String(err);
        occtMessageIsError = true;
      })
      .finally(() => {
        occtBusy = false;
        refreshProperties();
      });
  };

  const boolRow = el('div', { style: 'display:flex;flex-wrap:wrap;gap:4px;margin-top:6px' });
  const boolOps: [OcctBooleanOp, string, string][] = [
    ['fuse', '結合', '選択中の物体に相手を結合（Union）'],
    ['cut', '切取', '選択中の物体から相手を切り取る（Cut）'],
    ['common', '共通', '2物体の共通部分を生成（Intersection）'],
  ];
  for (const [op, label, title] of boolOps) {
    const btn = el('button', {
      class: 'tool-btn',
      text: label,
      title,
      on: {
        click: () => {
          start(async () => {
            if (!occtPartnerId) throw new Error('ブーリアンの相手を選択してください');
            const partner = store.getItem(occtPartnerId);
            if (!partner) throw new Error('ブーリアンの相手が見つかりません');
            const data = await occtBoolean(item, partner, op);
            const result = store.replaceItemsWithBrep(item, partner, `${item.name} ${label}`, data);
            if (!result) throw new Error('対象の物体が変更されたため、ブーリアンを適用できませんでした');
            occtMessage = `${label}を生成しました（${Math.round(data.mesh.indices.length / 3)}三角形）`;
          });
        },
      },
    });
    if (occtBusy) btn.disabled = true;
    boolRow.append(btn);
  }
  wrap.append(boolRow);
  if (partners.length === 0) {
    wrap.append(el('div', { class: 'muted', style: 'margin-top:4px', text: 'ブーリアンには変換可能な他物体が必要です。' }));
  }

  const edgeRow = el('div', { style: 'display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin-top:6px' });
  edgeRow.append(el('span', { class: 'muted', text: '全辺の半径/距離' }));
  const amountInput = el('input', {
    type: 'number', step: 'any', min: String(MIN_DIMENSION), value: occtAmountText, style: 'width:78px',
  });
  amountInput.addEventListener('input', () => { occtAmountText = amountInput.value; });
  if (occtBusy) amountInput.disabled = true;
  edgeRow.append(amountInput);
  const edgeButtons: [boolean, string, string][] = [
    [false, 'フィレット', '選択中の形状の全辺にフィレットを適用（初回はB-repへ変換）'],
    [true, '面取り', '選択中の形状の全辺に面取りを適用（初回はB-repへ変換）'],
  ];
  for (const [isChamfer, label, title] of edgeButtons) {
    const btn = el('button', {
      class: 'tool-btn',
      text: label,
      title,
      on: {
        click: () => {
          occtAmountText = amountInput.value;
          start(async () => {
            const amount = parseFloat(occtAmountText);
            if (!Number.isFinite(amount) || amount <= 0) throw new Error('0より大きい半径／距離を入力してください');
            const data = isChamfer ? await occtChamfer(item, amount) : await occtFillet(item, amount);
            const result = store.replaceItemsWithBrep(item, null, `${item.name} ${label}`, data);
            if (!result) throw new Error('対象の物体が変更されたため適用できませんでした');
            occtMessage = `${label}を適用しました（${Math.round(data.mesh.indices.length / 3)}三角形）`;
          });
        },
      },
    });
    if (occtBusy) btn.disabled = true;
    edgeRow.append(btn);
  }
  wrap.append(edgeRow);

  const exportBtn = el('button', {
    class: 'tool-btn',
    text: 'STEP出力',
    title: '選択中の形状をSTEP（ISO 10303-21）形式で書き出す',
    style: 'margin-top:6px',
    on: {
      click: () => {
        start(async () => {
          const step = await occtExportStep(item);
          const blob = new Blob([step], { type: 'model/step' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `${item.name.replace(/[\\/:*?"<>|]/g, '_')}.step`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(url);
          occtMessage = `STEPを書き出しました（${Math.round(step.length / 1024)} KB）`;
        });
      },
    },
  });
  if (occtBusy) exportBtn.disabled = true;
  wrap.append(exportBtn);

  if (occtMessage) {
    wrap.append(el('div', { class: occtMessageIsError ? 'route-error' : 'muted', style: 'margin-top:4px', text: occtMessage }));
  }
  return wrap;
}

/** 選択中の物体と別の物体との面間隔を軸方向に数値調整するパネル。 */
function gapAdjuster(item: Item): Node {
  const details = el('details', { class: 'gap-details' });
  details.open = gapOpen;
  details.append(el('summary', { text: '物体間の間隔を調整' }));

  const others = store.items.filter((o) => o.id !== item.id && o.visible !== false);
  gapOtherId = others.some((o) => o.id === gapOtherId) ? gapOtherId : others[0].id;
  let other = others.find((o) => o.id === gapOtherId) ?? others[0];
  setEdgeItems(item.id, other.id);

  const syncAnnotation = (): void => {
    if (details.open && !isEdgeOverlayActive()) setGapAnnotation(item.object, other.object, gapAxis);
    else setGapAnnotation(null, null);
  };
  let refreshEdgeUi: () => void = () => {};
  let updateGapUi: (resetInput: boolean) => void = () => {};
  details.addEventListener('toggle', () => {
    gapOpen = details.open;
    if (!gapOpen) {
      setEdgePicking(false);
      clearEdges();
      setFacePicking(false);
      clearFaceSelection();
      refreshToolbar();
    }
    refreshEdgeUi();
    updateGapUi(true);
    syncAnnotation();
  });

  const select = el('select', { class: 'gap-select' });
  for (const o of others) {
    const suffix = o.kind === 'pipe' ? ' (パイプ)' : o.kind === 'extrude' ? ' (押出し)' : '';
    const opt = el('option', { value: o.id, text: `${o.name}${suffix}` });
    if (o.id === other.id) opt.selected = true;
    select.append(opt);
  }
  details.append(el('label', { class: 'prop-label', text: '相手の物体' }), select);

  const optSelected = el('option', { value: 'selected', text: `${item.name}（選択中）` });
  const optOther = el('option', { value: 'other', text: `${other.name}（相手）` });
  const moveSelect = el('select', { class: 'gap-select' }, [optSelected, optOther]);
  moveSelect.value = gapMoveWhich;
  moveSelect.addEventListener('change', () => {
    gapMoveWhich = moveSelect.value === 'other' ? 'other' : 'selected';
    gapError.textContent = '';
  });
  details.append(
    el('label', { class: 'prop-label', style: 'margin-top:6px', text: '移動する物体' }),
    moveSelect,
  );

  const edgeCapable = item.kind !== 'pipe' && other.kind !== 'pipe';
  const edgeInfo = edgeCapable ? getEdgeGapInfo() : null;
  const anyEdge = edgeCapable && (getSelectedEdgeA() !== null || getSelectedEdgeB() !== null);
  const anyFace = edgeCapable && getSelectedFace() !== null;
  let faceToggleButton: HTMLButtonElement | null = null;
  let edgeToggleButton: HTMLButtonElement | null = null;
  let edgeStatusLine: HTMLDivElement | null = null;
  refreshEdgeUi = (): void => {
    if (faceToggleButton) {
      faceToggleButton.textContent = isFacePicking() ? '面選択中（クリックで面を指定）' : '面を選んで計測';
    }
    if (edgeToggleButton) {
      edgeToggleButton.textContent = isEdgePicking() ? '辺選択中（クリックで辺を指定）' : '辺を選んで計測';
    }
    if (edgeStatusLine) {
      const aMark = getSelectedEdgeA() ? '選択済み' : '未選択';
      const bMark = getSelectedEdgeB() ? '選択済み' : '未選択';
      const face = getSelectedFace();
      const faceMark = face
        ? ` ／ 面（${face.itemId === item.id ? item.name : other.name}）: ${face.axis.toUpperCase()}軸`
        : '';
      edgeStatusLine.textContent = `辺A（${item.name}）: ${aMark} ／ 辺B（${other.name}）: ${bMark}${faceMark}`;
    }
  };
  if (edgeCapable) {
    const pickRow = el('div', { class: 'gap-row', style: 'margin-top:6px; flex-wrap:wrap' });
    faceToggleButton = el('button', {
      class: 'tool-btn',
      title: '面をクリックして、その面の向き（X/Y/Z）を計測軸にします',
      on: {
        click: () => {
          setFacePicking(!isFacePicking());
          refreshProperties();
          refreshToolbar();
        },
      },
    });
    edgeToggleButton = el('button', {
      class: 'tool-btn',
      title: '平行な2辺をクリックして辺間の距離を測ります（3D・2D両対応）',
      on: {
        click: () => {
          setEdgePicking(!isEdgePicking());
          refreshProperties();
          refreshToolbar();
        },
      },
    });
    pickRow.append(faceToggleButton, edgeToggleButton);
    if (anyEdge || anyFace) {
      pickRow.append(
        el('button', {
          class: 'tool-btn',
          text: '辺・面選択をクリア',
          on: {
            click: () => {
              setEdgePicking(false);
              setFacePicking(false);
              clearEdges();
              clearFaceSelection();
              refreshProperties();
              refreshToolbar();
            },
          },
        }),
      );
    }
    edgeStatusLine = el('div', { class: 'muted', style: 'margin-top:4px' });
    details.append(
      pickRow,
      edgeStatusLine,
      el('div', { class: 'muted', style: 'margin-top:4px', text: '面はクリックで向きを選択。辺は平行な2辺を選ぶと距離を表示します（3D・2D両対応）。' }),
    );
    if (anyEdge && edgeInfo && !edgeInfo.parallel && edgeInfo.error) {
      details.append(el('div', { class: 'route-error', text: edgeInfo.error }));
    }
    refreshEdgeUi();
  }

  // 2D表示では奥行き軸を除外し、画面内の2軸だけで距離調整する
  const visibleAxes = getVisibleGapAxes();
  if (!visibleAxes.includes(gapAxis)) {
    gapAxis = visibleAxes.includes('z') ? 'z' : visibleAxes[0];
  }
  if (is2DView()) {
    const hidden = (['x', 'y', 'z'] as GapAxis[]).find((a) => !visibleAxes.includes(a));
    if (hidden) {
      details.append(
        el('div', {
          class: 'muted',
          style: 'margin-top:5px',
          text: `2D表示: 奥行き軸（${hidden.toUpperCase()}）は距離計算から除外されます`,
        }),
      );
    }
    const face = getSelectedFace();
    if (face && !visibleAxes.includes(face.axis)) {
      details.append(
        el('div', {
          class: 'route-error',
          style: 'margin-top:4px',
          text: `選択した面の向き（${face.axis.toUpperCase()}）は2D表示の奥行き軸のため計測軸に使えません。3D表示で面を選ぶか、画面内の軸（${visibleAxes.map((a) => a.toUpperCase()).join('・')}）を選んでください。`,
        }),
      );
    }
  }

  const axisSeg = el('div', { class: 'seg gap-axis' });
  const axisButtons = new Map<GapAxis, HTMLButtonElement>();
  const current = el('div', { class: 'muted gap-current' });
  const gapInput = el('input', { type: 'number', step: '0.1', min: '0', value: '0' });
  const gapError = el('div', { class: 'route-error' });
  const applyBtn = el('button', {
    class: 'tool-btn',
    text: '間隔を適用',
    title: '「移動する物体」を動かして面間隔を合わせます',
  });

  const update = (resetInput: boolean): void => {
    for (const [a, b] of axisButtons) b.classList.toggle('active', gapAxis === a);
    if (anyEdge) {
      if (edgeInfo && edgeInfo.parallel) {
        const r = round(edgeInfo.distance);
        current.textContent = `現在の辺間の間隔: ${r}`;
        if (resetInput) gapInput.value = String(Math.max(0, r));
        gapInput.disabled = false;
        applyBtn.disabled = false;
      } else if (edgeInfo) {
        current.textContent = '辺間の間隔を計算できません';
        if (resetInput) gapInput.value = '';
        gapInput.disabled = true;
        applyBtn.disabled = true;
      } else {
        current.textContent = '辺A・辺Bの両方を選択してください';
        if (resetInput) gapInput.value = '';
        gapInput.disabled = true;
        applyBtn.disabled = true;
      }
      return;
    }
    gapInput.disabled = false;
    applyBtn.disabled = false;
    const gap = store.getObjectGap(item, other, gapAxis);
    if (gap === null) {
      current.textContent = '間隔を計算できません';
      gapInput.value = '';
      return;
    }
    const r = round(gap);
    current.textContent = `現在の間隔: ${r}${gap < -1e-9 ? '（重なり）' : ''}`;
    if (resetInput) gapInput.value = String(Math.max(0, r));
  };
  updateGapUi = update;

  for (const a of visibleAxes) {
    const label = a.toUpperCase();
    const b = el('button', {
      text: label,
      on: {
        click: () => {
          gapAxis = a;
          gapError.textContent = '';
          update(true);
          syncAnnotation();
        },
      },
    });
    axisButtons.set(a, b);
    axisSeg.append(b);
  }

  select.addEventListener('change', () => {
    gapOtherId = select.value;
    gapError.textContent = '';
    refreshProperties();
  });

  applyBtn.addEventListener('click', () => {
    const target = parseFloat(gapInput.value);
    if (!Number.isFinite(target) || target < 0) {
      gapError.textContent = '0 以上の数値を入力してください';
      return;
    }
    if (anyEdge) {
      if (!edgeInfo || !edgeInfo.parallel) {
        gapError.textContent = edgeInfo?.error ?? '辺A・辺Bの両方を選択してください';
        return;
      }
      const mover = gapMoveWhich === 'selected' ? item : other;
      const delta = mover === item ? edgeInfo.distance - target : target - edgeInfo.distance;
      if (!store.moveItemByVector(mover, edgeInfo.dirWorld.clone().multiplyScalar(delta))) {
        gapError.textContent = '間隔を適用できませんでした';
      } else {
        gapError.textContent = '';
      }
      return;
    }
    const mover = gapMoveWhich === 'selected' ? item : other;
    const fixed = gapMoveWhich === 'selected' ? other : item;
    if (!store.setObjectGap(mover, fixed, gapAxis, target)) {
      gapError.textContent = '間隔を適用できませんでした';
    } else {
      syncAnnotation();
    }
  });

  details.append(
    el('label', { class: 'prop-label', style: 'margin-top:6px', text: '対象の軸' }),
    axisSeg,
    el('div', { class: 'gap-row' }, [
      el('div', {}, [el('label', { class: 'prop-label', text: '目標の間隔' }), gapInput]),
      applyBtn,
    ]),
    current,
    gapError,
    el('div', { class: 'muted', text: '「移動する物体」を動かして面間の間隔を合わせます。' }),
  );
  update(true);
  syncAnnotation();
  return details;
}

function normalizeHex(c: string): string {
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  const color = new THREE.Color(c);
  return `#${color.getHexString()}`;
}
