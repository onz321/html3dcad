import * as THREE from 'three';
import {
  getRenderer, getCamera, getOrbit, setViewportCursor, resetViewportCursor, isOrbiting,
  isInOverlay, isInViewCube, handleViewCubeClick, getViewDistance, getFovTanHalf,
} from './scene';
import { isTransforming } from './transform';
import { snapPoint, snapToCandidates } from './snap';
import { store, type Item, type PipePlane } from './store';
import {
  isEdgePicking, handleEdgeClick, updateEdgeHover, clearEdgeHover,
  isFacePicking, handleFaceClick, updateFaceHover, clearFaceHover, isGapPicking,
} from './edgegap';

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

let downX = 0;
let downY = 0;
let moved = false;
let pointerDown = false;

// パイプ配置中の「点のドラッグ編集」状態
let pipeMarkerHandled = false;
let pipeDragging = false;
type PipeDrag =
  | {
      mode: 'plane';
      index: number;
      normal: THREE.Vector3;
      normalCoord: number;
      startClientY: number;
      startPoint: THREE.Vector3;
    }
  | {
      mode: 'view';
      index: number;
      viewPlane: THREE.Plane;
    };
let pipeDrag: PipeDrag | null = null;

interface PickTargets {
  targets: THREE.Object3D[];
  map: Map<THREE.Object3D, { id: string; index?: number }>;
}

function buildTargets(): PickTargets {
  const targets: THREE.Object3D[] = [];
  const map = new Map<THREE.Object3D, { id: string; index?: number }>();
  for (const item of store.items) {
    // 完全に透明（不透明度 0%）の物体は画面クリックの対象から外す（一覧からは選んで戻せる）
    if (item.visible === false || (item.opacity ?? 1) <= 0) continue;
    targets.push(item.object);
    map.set(item.object, { id: item.id });
    if (item.pipe && item.pipe.editingPoints) {
      item.pipe.markers.forEach((m, i) => {
        targets.push(m);
        map.set(m, { id: item.id, index: i });
      });
    }
  }
  return { targets, map };
}

function planeNormal(plane: PipePlane): THREE.Vector3 {
  if (plane === 'xz') return new THREE.Vector3(0, 1, 0);
  if (plane === 'xy') return new THREE.Vector3(0, 0, 1);
  return new THREE.Vector3(1, 0, 0);
}

/** マウスイベントのクライアント座標から共有 raycaster を更新する。 */
function aimRay(e: MouseEvent): void {
  const rect = getRenderer().domElement.getBoundingClientRect();
  ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, getCamera());
}

function rayPlanePoint(e: MouseEvent, normal: THREE.Vector3, offset: number): THREE.Vector3 | null {
  aimRay(e);
  const target = new THREE.Vector3();
  return raycaster.ray.intersectPlane(new THREE.Plane(normal, -offset), target);
}

function hitPreviewInteractive(e: MouseEvent): { kind: 'point' | 'handle'; index: number } | null {
  aimRay(e);

  const objects: THREE.Object3D[] = [];
  const meta = new Map<THREE.Object3D, { kind: 'point' | 'handle'; index: number }>();
  for (let i = 0; i < store.pendingPoints.length && i < store.previewMarkers.length; i++) {
    const m = store.previewMarkers[i];
    if (!m.visible) continue;
    objects.push(m);
    meta.set(m, { kind: 'point', index: i });
  }
  for (let i = 0; i < store.previewHandles.length; i++) {
    const h = store.previewHandles[i];
    if (!h.visible) continue;
    objects.push(h);
    meta.set(h, { kind: 'handle', index: i });
  }
  if (objects.length === 0) return null;
  const hits = raycaster.intersectObjects(objects, false);
  if (hits.length === 0) return null;
  const info = meta.get(hits[0].object);
  return info ?? null;
}

function dragPendingPoint(e: MouseEvent): void {
  if (!pipeDrag) return;

  if (pipeDrag.mode === 'view') {
    aimRay(e);
    const target = new THREE.Vector3();
    const hit = raycaster.ray.intersectPlane(pipeDrag.viewPlane, target);
    if (hit) store.updatePendingPoint(pipeDrag.index, target);
    return;
  }

  const normal = pipeDrag.normal;
  const camDist = Math.max(getViewDistance(), 0.5);
  const factor = camDist * 0.006;

  if (e.shiftKey) {
    // 面に垂直方向のみ移動：開始点の面内座標 (X/Z など) を固定し、法線方向だけ変える
    const dy = pipeDrag.startClientY - e.clientY; // 上方向が正
    const newCoord = pipeDrag.normalCoord + dy * factor;
    const out = pipeDrag.startPoint.clone();
    out.addScaledVector(normal, newCoord - out.dot(normal));
    store.updatePendingPoint(pipeDrag.index, out);
    return;
  }

  const inPlane = rayPlanePoint(e, normal, pipeDrag.normalCoord);
  const out = inPlane ? inPlane.clone() : store.pendingPoints[pipeDrag.index].clone();
  out.addScaledVector(normal, pipeDrag.normalCoord - out.dot(normal));
  store.updatePendingPoint(pipeDrag.index, out);
}

export function setupSelection(): void {
  const canvas = getRenderer().domElement;

  // ViewCube／軸インジケータ／配置中の制御点はカメラ回転に渡さない（キャプチャ段階で遮断）
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (isInOverlay(e.clientX, e.clientY)) {
        e.stopImmediatePropagation();
        return;
      }
      if (e.button === 0 && isGapPicking()) {
        e.stopImmediatePropagation();
        return;
      }
      if (e.button === 0 && store.pipeActive) {
        const hit = hitPreviewInteractive(e);
        if (hit) {
          e.stopImmediatePropagation();
          pointerDown = true;
          downX = e.clientX;
          downY = e.clientY;
          moved = false;
          pipeMarkerHandled = true;
          pipeDragging = true;
          if (hit.kind === 'point') {
            const normal = planeNormal(store.pipePlane);
            const pt = store.pendingPoints[hit.index];
            pipeDrag = {
              mode: 'plane',
              index: hit.index,
              normal,
              normalCoord: pt.dot(normal),
              startClientY: e.clientY,
              startPoint: pt.clone(),
            };
          } else {
            // 区間中央の黄色い◆をドラッグ開始：その位置に曲げ点を挿入し、
            // カメラに正対する面内で自由に動かす
            const startPos = store.previewHandles[hit.index].position.clone();
            store.insertPendingPoint(hit.index + 1, startPos);
            const normal = getCamera().getWorldDirection(new THREE.Vector3()).clone();
            const viewPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, startPos);
            pipeDrag = {
              mode: 'view',
              index: hit.index + 1,
              viewPlane,
            };
          }
          getOrbit().enabled = false;
          setViewportCursor('grabbing');
          try {
            canvas.setPointerCapture(e.pointerId);
          } catch {
            /* ignore */
          }
        }
      }
    },
    true,
  );

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    pointerDown = true;
    downX = e.clientX;
    downY = e.clientY;
    moved = false;
  });

  canvas.addEventListener('pointermove', (e) => {
    if (pointerDown) {
      if (Math.abs(e.clientX - downX) > 4 || Math.abs(e.clientY - downY) > 4) {
        moved = true;
      }
    }
    if (pipeDragging) dragPendingPoint(e);
    updateHover(e);
  });

  canvas.addEventListener('pointerup', (e) => {
    if (e.button === 0) pointerDown = false;
    if (e.button === 0 && pipeDragging) {
      pipeDragging = false;
      pipeDrag = null;
      getOrbit().enabled = true;
      resetViewportCursor();
      try {
        if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
  });

  window.addEventListener('pointerup', () => {
    pointerDown = false;
  });

  canvas.addEventListener('pointerleave', () => {
    store.setHover(null);
    clearEdgeHover();
    clearFaceHover();
    resetViewportCursor();
  });

  canvas.addEventListener('click', (e) => {
    if (isInViewCube(e.clientX, e.clientY)) {
      handleViewCubeClick(e.clientX, e.clientY);
      return;
    }
    if (consumeIgnoredClick()) return;
    if (isEdgePicking()) {
      handleEdgeClick(e.clientX, e.clientY);
      return;
    }
    if (isFacePicking()) {
      handleFaceClick(e.clientX, e.clientY);
      return;
    }
    if (store.pipeActive) {
      // 始点・終点の2点がそろったら、以降は◆ハンドルのドラッグで間を曲げる
      if (store.pendingPoints.length < 2) {
        const point = pickPlacementPoint(e, store.pipePlane);
        if (point) store.addPipePoint(point);
      }
      return;
    }
    pick(e);
  });
}

function consumeIgnoredClick(): boolean {
  if (pipeMarkerHandled) {
    pipeMarkerHandled = false;
    return true;
  }
  return moved;
}

function pickTargetInfo(e: MouseEvent): { id: string; index?: number } | null {
  aimRay(e);
  const { targets, map } = buildTargets();
  const hits = raycaster.intersectObjects(targets, false);
  return hits.length > 0 ? (map.get(hits[0].object) ?? null) : null;
}

function updateHover(e: MouseEvent): void {
  if (isInOverlay(e.clientX, e.clientY)) {
    store.setHover(null);
    setViewportCursor(isInViewCube(e.clientX, e.clientY) ? 'pointer' : 'default');
    return;
  }
  if (isOrbiting() || isTransforming()) {
    store.setHover(null);
    return;
  }
  if (isEdgePicking()) {
    store.setHover(null);
    updateEdgeHover(e.clientX, e.clientY);
    setViewportCursor('crosshair');
    return;
  }
  if (isFacePicking()) {
    store.setHover(null);
    updateFaceHover(e.clientX, e.clientY);
    setViewportCursor('crosshair');
    return;
  }
  if (store.pipeActive) {
    store.setHover(null);
    if (!pipeDragging) setViewportCursor(hitPreviewInteractive(e) ? 'grab' : 'crosshair');
    return;
  }
  const info = pickTargetInfo(e);
  if (!info) {
    store.setHover(null);
    resetViewportCursor();
    return;
  }
  store.setHover(info.id);
  setViewportCursor('pointer');
}

function pick(e: MouseEvent): void {
  const info = pickTargetInfo(e);
  if (!info) {
    store.clearSelection();
    return;
  }
  if (info.index !== undefined) store.selectPoint(info.id, info.index);
  else store.selectObject(info.id);
}

export function pickPlacementPoint(e: MouseEvent, plane: PipePlane): THREE.Vector3 | null {
  // 1) 既存の立体図形の表面をクリックした場合は、その面上の点に配置する
  const surface = pickSurface(e);
  if (surface) {
    const cam = getCamera();
    const dist = (cam as THREE.PerspectiveCamera).isPerspectiveCamera
      ? Math.max(cam.position.distanceTo(surface.point), 0.5)
      : Math.max(getViewDistance(), 0.5);
    // 見た目（画面上の距離）で約 12px 以内なら特徴点へ吸着する
    const viewHeight = Math.max(getRenderer().domElement.clientHeight, 1);
    const worldPerPx = (2 * dist * getFovTanHalf()) / viewHeight;
    const radius = Math.max(0.03, Math.min(0.8, 12 * worldPerPx));
    return snapToCandidates(surface.point, store.getItemSnapPoints(surface.item), radius);
  }

  // 2) 何も無い所は従来どおり配置面（地面／正面／側面）へ配置
  const normal = planeNormal(plane);
  const raw = rayPlanePoint(e, normal, store.pipeOffset);
  if (!raw) return null;
  const dist = Math.max(getViewDistance(), 0.5);
  const radius = Math.max(0.05, Math.min(5, dist * 0.03));
  return snapPoint(raw, normal, store.pipeOffset, 0.5, store.getSnapCandidates(), radius);
}

/** 画面上のクリック位置で、表示中の立体図形（OCCT B-repソリッド）の表面を拾う。 */
function pickSurface(e: MouseEvent): { item: Item; point: THREE.Vector3 } | null {
  aimRay(e);

  const targets: THREE.Object3D[] = [];
  const map = new Map<THREE.Object3D, Item>();
  for (const item of store.items) {
    if (item.visible === false || item.kind === 'pipe' || (item.opacity ?? 1) <= 0) continue;
    item.object.updateMatrixWorld(true);
    targets.push(item.object);
    map.set(item.object, item);
  }
  if (targets.length === 0) return null;
  const hits = raycaster.intersectObjects(targets, false);
  if (hits.length === 0) return null;
  const item = map.get(hits[0].object);
  if (!item) return null;
  return { item, point: hits[0].point.clone() };
}
