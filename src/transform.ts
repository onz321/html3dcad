import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { getScene, getCamera, getRenderer, getOrbit, onSceneCameraChange, getViewDistance } from './scene';
import { store, type Item } from './store';
import { findSnapDelta, type SnapHit } from './snap';

let tc: TransformControls;
let snapIndicator: THREE.Mesh;
let snapDisabled = false;
let snapTargets: THREE.Vector3[] = [];

type TransformTarget =
  | { type: 'primitive'; item: Item }
  | { type: 'pipe-move'; item: Item; startPoints: THREE.Vector3[]; startHandle: THREE.Vector3 }
  | { type: 'point'; item: Item; index: number }
  | null;

let current: TransformTarget = null;

export function initTransform(): void {
  tc = new TransformControls(getCamera(), getRenderer().domElement);
  tc.setSize(1.05);
  getScene().add(tc.getHelper());

  snapIndicator = new THREE.Mesh(
    new THREE.SphereGeometry(1, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0x8acfff, transparent: true, opacity: 0.95, depthTest: false }),
  );
  snapIndicator.renderOrder = 5;
  snapIndicator.visible = false;
  getScene().add(snapIndicator);

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Alt') snapDisabled = true;
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Alt') snapDisabled = false;
  });
  window.addEventListener('blur', () => {
    snapDisabled = false;
  });

  tc.addEventListener('mouseDown', onMouseDown);
  tc.addEventListener('objectChange', onObjectChange);
  tc.addEventListener('mouseUp', onMouseUp);
  onSceneCameraChange((cam) => {
    tc.camera = cam;
  });
}

function snapContext(): { threshold: number; camDist: number } {
  const camDist = Math.max(getViewDistance(), 0.5);
  return { threshold: Math.max(0.08, Math.min(1.2, camDist * 0.035)), camDist };
}

function findSnap(
  moving: THREE.Vector3[],
  mode: TransformControls['mode'],
  axis: TransformControls['axis'],
): { hit: SnapHit | null; camDist: number } {
  const { threshold, camDist } = snapContext();
  if (mode !== 'translate' || snapDisabled) return { hit: null, camDist };
  return { hit: findSnapDelta(moving, snapTargets, threshold, axis ?? null), camDist };
}

function showSnap(hit: SnapHit | null, camDist: number): void {
  if (hit) {
    snapIndicator.position.copy(hit.target);
    snapIndicator.scale.setScalar(Math.max(0.035, camDist * 0.007));
    snapIndicator.visible = true;
  } else {
    snapIndicator.visible = false;
  }
}

export function refresh(): void {
  const sel = store.selection;
  tc.detach();
  if (!sel) return;
  const item = store.getItem(sel.id);
  if (!item) return;

  if (sel.type === 'point') {
    if (!item.pipe) return;
    tc.setMode('translate');
    tc.attach(item.pipe.markers[sel.index]);
  } else if (item.kind === 'pipe') {
    tc.setMode('translate');
    tc.attach(item.pipe!.handle);
  } else {
    tc.setMode(store.mode);
    tc.attach(item.object);
  }
}

function onMouseDown(): void {
  getOrbit().enabled = false;
  snapIndicator.visible = false;
  store.beginUndo();
  const sel = store.selection;
  if (!sel) return;
  const item = store.getItem(sel.id);
  if (!item) return;

  if (sel.type === 'point') {
    if (!item.pipe) return;
    current = { type: 'point', item, index: sel.index };
  } else if (item.kind === 'pipe') {
    current = {
      type: 'pipe-move',
      item,
      startPoints: item.pipe!.points.map((p) => p.clone()),
      startHandle: item.pipe!.handle.position.clone(),
    };
  } else {
    current = { type: 'primitive', item };
  }
  snapTargets = store.getSnapCandidates(item.id);
}

function onObjectChange(): void {
  if (!current) return;
  const { axis, mode } = tc;

  if (current.type === 'pipe-move') {
    const item = current.item;
    const rawDelta = item.pipe!.handle.position.clone().sub(current.startHandle);
    let points = current.startPoints.map((p) => p.clone().add(rawDelta));
    const { hit, camDist } = findSnap(points, mode, axis);
    if (hit) {
      const delta = rawDelta.clone().add(hit.delta);
      points = current.startPoints.map((p) => p.clone().add(delta));
    }
    for (let i = 0; i < item.pipe!.points.length; i++) {
      item.pipe!.points[i].copy(points[i]);
    }
    store.rebuildPipe(item);
    showSnap(hit, camDist);
  } else if (current.type === 'point') {
    const item = current.item;
    const marker = item.pipe!.markers[current.index];
    const { hit, camDist } = findSnap([marker.position.clone()], mode, axis);
    if (hit) marker.position.add(hit.delta);
    item.pipe!.points[current.index].copy(marker.position);
    store.rebuildPipe(item);
    showSnap(hit, camDist);
  } else {
    const item = current.item;
    const { hit, camDist } = findSnap(store.getItemSnapPoints(item), mode, axis);
    if (hit) item.object.position.add(hit.delta);
    showSnap(hit, camDist);
  }
}

function onMouseUp(): void {
  getOrbit().enabled = true;
  snapIndicator.visible = false;
  if (current && current.type === 'pipe-move') {
    const item = current.item;
    store.rebuildPipe(item);
  }
  current = null;
  snapTargets = [];
  store.refreshOutline();
  store.markDataChanged();
  store.emitLive();
}

export function isTransforming(): boolean {
  return tc.dragging;
}
