import * as THREE from 'three';
import { getCamera, getRenderer, is2DView } from './scene';
import { store, type Item, type GapAxis } from './store';

export interface EdgeRef {
  itemId: string;
  a: [number, number, number];
  b: [number, number, number];
}

export interface EdgeGapInfo {
  parallel: boolean;
  error?: string;
  distance: number;
  dirWorld: THREE.Vector3;
  pointAWorld: THREE.Vector3;
  pointBWorld: THREE.Vector3;
}

export interface FaceRef {
  itemId: string;
  /** ローカル座標系での三角形番号（面ハイライトのクラスタ検索に使用）。 */
  triangleIndex: number;
  /** ローカル座標系での面法線と平面定数（n·p = d）。 */
  normal: [number, number, number];
  d: number;
  /** 面の向きから決めた計測軸（ワールド軸 X/Y/Z）。 */
  axis: GapAxis;
}

interface Pt {
  x: number;
  y: number;
}

const edgeCache = new WeakMap<THREE.BufferGeometry, Float32Array>();
const PICK_RADIUS_PX = 11;

let itemAId: string | null = null;
let itemBId: string | null = null;
let edgeA: EdgeRef | null = null;
let edgeB: EdgeRef | null = null;
let hovered: EdgeRef | null = null;
let picking = false;
let changeCallback: ((axis?: GapAxis) => void) | null = null;
let edgeSvg: SVGSVGElement | null = null;
let lastMarkup = '';

// 面選択（面の向きを計測軸に採用する）状態
let facePicking = false;
let hoveredFace: FaceRef | null = null;
let selectedFace: FaceRef | null = null;
let faceSvg: SVGSVGElement | null = null;
let lastFaceMarkup = '';

export function setEdgeChangeCallback(cb: ((axis?: GapAxis) => void) | null): void {
  changeCallback = cb;
}

function notifyChanged(axis?: GapAxis): void {
  changeCallback?.(axis);
}

/** ギャップパネルが対象とする2物体を設定する。対象が変わったら辺選択をクリアする。 */
export function setEdgeItems(aId: string | null, bId: string | null): void {
  if (aId !== itemAId || bId !== itemBId) {
    edgeA = null;
    edgeB = null;
    hovered = null;
    picking = false;
    hoveredFace = null;
    selectedFace = null;
    facePicking = false;
  }
  itemAId = aId;
  itemBId = bId;
  if (!aId || !bId) {
    edgeA = null;
    edgeB = null;
    hovered = null;
    picking = false;
    hoveredFace = null;
    selectedFace = null;
    facePicking = false;
  }
}

export function setEdgePicking(on: boolean): void {
  picking = on;
  if (on) {
    facePicking = false;
    hoveredFace = null;
  } else {
    hovered = null;
  }
}

export function isEdgePicking(): boolean {
  return picking;
}

export function clearEdges(): void {
  edgeA = null;
  edgeB = null;
  hovered = null;
}

export function setFacePicking(on: boolean): void {
  facePicking = on;
  if (on) {
    picking = false;
    hovered = null;
  } else {
    hoveredFace = null;
  }
}

export function isFacePicking(): boolean {
  return facePicking;
}

/** 面・辺どちらかのギャップ選択モード中か（カメラ回転・通常選択へ渡さない）。 */
export function isGapPicking(): boolean {
  return picking || facePicking;
}

export function clearFaceSelection(): void {
  hoveredFace = null;
  selectedFace = null;
}

export function getSelectedFace(): FaceRef | null {
  return selectedFace;
}

export function getSelectedFaceAxis(): GapAxis | null {
  return selectedFace?.axis ?? null;
}

export function clearEdgeHover(): void {
  hovered = null;
}

export function clearFaceHover(): void {
  hoveredFace = null;
}

export function hasEdgeSelection(): boolean {
  return edgeA !== null && edgeB !== null;
}

export function isEdgeOverlayActive(): boolean {
  return picking || edgeA !== null || edgeB !== null;
}

export function getSelectedEdgeA(): EdgeRef | null {
  return edgeA;
}

export function getSelectedEdgeB(): EdgeRef | null {
  return edgeB;
}

function localEdges(item: Item): Float32Array {
  const mesh = item.object as THREE.Mesh;
  const geometry = mesh.geometry;
  if (!geometry) return new Float32Array(0);
  const cached = edgeCache.get(geometry);
  if (cached) return cached;
  const eg = new THREE.EdgesGeometry(geometry, 20);
  const pos = eg.getAttribute('position') as THREE.BufferAttribute;
  const arr = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    arr[i * 3] = pos.getX(i);
    arr[i * 3 + 1] = pos.getY(i);
    arr[i * 3 + 2] = pos.getZ(i);
  }
  eg.dispose();
  edgeCache.set(geometry, arr);
  return arr;
}

function viewBasis(camera: THREE.Camera): { right: THREE.Vector3; up: THREE.Vector3 } {
  camera.updateMatrixWorld();
  return {
    right: new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize(),
    up: new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize(),
  };
}

function worldEndpoints(ref: EdgeRef, item: Item): [THREE.Vector3, THREE.Vector3] {
  item.object.updateMatrixWorld(true);
  const a = new THREE.Vector3(ref.a[0], ref.a[1], ref.a[2]).applyMatrix4(item.object.matrixWorld);
  const b = new THREE.Vector3(ref.b[0], ref.b[1], ref.b[2]).applyMatrix4(item.object.matrixWorld);
  return [a, b];
}

function projectScreen(pWorld: THREE.Vector3, camera: THREE.Camera, w: number, h: number): Pt {
  const v = pWorld.clone().project(camera);
  return { x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h };
}

function to2D(p: THREE.Vector3, right: THREE.Vector3, up: THREE.Vector3): Pt {
  return { x: p.dot(right), y: p.dot(up) };
}

function distPointSegment(px: number, py: number, a: Pt, b: Pt): { dist: number; t: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) return { dist: Math.hypot(px - a.x, py - a.y), t: 0 };
  let t = ((px - a.x) * dx + (py - a.y) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return { dist: Math.hypot(px - (a.x + dx * t), py - (a.y + dy * t)), t };
}

function closestPointOnSegment(p: Pt, a: Pt, b: Pt): { point: Pt; t: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) return { point: { x: a.x, y: a.y }, t: 0 };
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return { point: { x: a.x + dx * t, y: a.y + dy * t }, t };
}

interface CandidateHit {
  itemId: string;
  ref: EdgeRef;
  dist: number;
}

function nearestEdgeAt(clientX: number, clientY: number): CandidateHit | null {
  if (!itemAId || !itemBId) return null;
  const camera = getCamera();
  const canvas = getRenderer().domElement;
  const rect = canvas.getBoundingClientRect();
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  let best: CandidateHit | null = null;

  for (const id of [itemAId, itemBId]) {
    const item = store.getItem(id);
    if (!item || item.kind === 'pipe' || item.visible === false) continue;
    item.object.updateMatrixWorld(true);
    const arr = localEdges(item);
    const v = new THREE.Vector3();
    for (let i = 0; i < arr.length; i += 6) {
      v.set(arr[i], arr[i + 1], arr[i + 2]).applyMatrix4(item.object.matrixWorld);
      const sa = projectScreen(v, camera, w, h);
      v.set(arr[i + 3], arr[i + 4], arr[i + 5]).applyMatrix4(item.object.matrixWorld);
      const sb = projectScreen(v, camera, w, h);
      const d = distPointSegment(px, py, sa, sb).dist;
      if (d <= PICK_RADIUS_PX && (!best || d < best.dist)) {
        best = {
          itemId: id,
          ref: {
            itemId: id,
            a: [arr[i], arr[i + 1], arr[i + 2]],
            b: [arr[i + 3], arr[i + 4], arr[i + 5]],
          },
          dist: d,
        };
      }
    }
  }
  return best;
}

/** 辺ピッキング中のクリック処理。常に true を返し、オブジェクト選択へ落とさない。 */
export function handleEdgeClick(clientX: number, clientY: number): boolean {
  if (!picking) return false;
  const hit = nearestEdgeAt(clientX, clientY);
  if (hit) {
    if (hit.itemId === itemAId) edgeA = hit.ref;
    else if (hit.itemId === itemBId) edgeB = hit.ref;
    hovered = hit.ref;
    notifyChanged();
  }
  return true;
}

export function updateEdgeHover(clientX: number, clientY: number): void {
  if (!picking) {
    hovered = null;
    return;
  }
  const hit = nearestEdgeAt(clientX, clientY);
  hovered = hit ? hit.ref : null;
}

function edgeWorld(ref: EdgeRef, item: Item): [THREE.Vector3, THREE.Vector3] {
  return worldEndpoints(ref, item);
}

/** 選択した2辺の2D（正射影ビュー面）距離と、辺A最近点→辺B最近点のワールド方向を返す。 */
export function getEdgeGapInfo(): EdgeGapInfo | null {
  if (!edgeA || !edgeB || !itemAId || !itemBId) return null;
  const itemA = store.getItem(itemAId);
  const itemB = store.getItem(itemBId);
  if (!itemA || !itemB) return null;

  const camera = getCamera();
  const [a1w, a2w] = edgeWorld(edgeA, itemA);
  const [b1w, b2w] = edgeWorld(edgeB, itemB);
  const fail = (error: string): EdgeGapInfo => ({
    parallel: false, error, distance: 0, dirWorld: new THREE.Vector3(),
    pointAWorld: a1w.clone(), pointBWorld: b1w.clone(),
  });

  // 2D正射影ビューでは奥行き（視線方向）を完全に除外し、画面内2軸だけで測る。
  // 3Dビューでは平行な2辺の最短距離をそのまま3次元で測る。
  if (!is2DView()) {
    const da = a2w.clone().sub(a1w);
    const db = b2w.clone().sub(b1w);
    const alen = da.length();
    const blen = db.length();
    if (alen < 1e-9 || blen < 1e-9) return fail('辺の長さがゼロのため計測できません');
    const cross = da.clone().cross(db).length() / (alen * blen);
    if (cross > 0.02) return fail('選択した2辺が平行ではありません。平行な辺を選んでください。');
    const closestOn = (p: THREE.Vector3, s0: THREE.Vector3, s1: THREE.Vector3): THREE.Vector3 => {
      const d = s1.clone().sub(s0);
      const l2 = d.lengthSq();
      if (l2 < 1e-16) return s0.clone();
      const t = Math.max(0, Math.min(1, p.clone().sub(s0).dot(d) / l2));
      return s0.clone().addScaledVector(d, t);
    };
    const candidates: { pa: THREE.Vector3; pb: THREE.Vector3; dist: number }[] = [
      { pa: a1w.clone(), pb: closestOn(a1w, b1w, b2w) },
      { pa: a2w.clone(), pb: closestOn(a2w, b1w, b2w) },
      { pa: closestOn(b1w, a1w, a2w), pb: b1w.clone() },
      { pa: closestOn(b2w, a1w, a2w), pb: b2w.clone() },
    ].map((cand) => ({ ...cand, dist: cand.pa.distanceTo(cand.pb) }));
    let best = candidates[0];
    for (const cand of candidates) if (cand.dist < best.dist) best = cand;
    let dirWorld: THREE.Vector3;
    if (best.dist > 1e-9) {
      dirWorld = best.pb.clone().sub(best.pa).normalize();
    } else {
      const u = da.clone().divideScalar(alen);
      const offset = b1w.clone().add(b2w).multiplyScalar(0.5).sub(a1w.clone().add(a2w).multiplyScalar(0.5));
      offset.addScaledVector(u, -offset.dot(u));
      if (offset.lengthSq() > 1e-12) dirWorld = offset.normalize();
      else dirWorld = new THREE.Vector3().crossVectors(u, camera.up).normalize();
    }
    return {
      parallel: true,
      distance: best.dist,
      dirWorld,
      pointAWorld: best.pa.clone(),
      pointBWorld: best.pb.clone(),
    };
  }

  const { right, up } = viewBasis(camera);
  const a1 = to2D(a1w, right, up);
  const a2 = to2D(a2w, right, up);
  const b1 = to2D(b1w, right, up);
  const b2 = to2D(b2w, right, up);

  const adx = a2.x - a1.x;
  const ady = a2.y - a1.y;
  const bdx = b2.x - b1.x;
  const bdy = b2.y - b1.y;
  const alen = Math.hypot(adx, ady);
  const blen = Math.hypot(bdx, bdy);
  if (alen < 1e-9 || blen < 1e-9) return fail('辺の長さがゼロのため計測できません');
  const cross = Math.abs((adx / alen) * (bdy / blen) - (ady / alen) * (bdx / blen));
  if (cross > 0.02) return fail('選択した2辺が平行ではありません。平行な辺を選んでください。');

  // 4通りの端点射影から最短ペアを選ぶ（平行な線分では垂線または最近接端点になる）
  const mk = (pa: Pt, pb: Pt, tA: number, tB: number): { pa: Pt; pb: Pt; tA: number; tB: number; dist: number } => ({
    pa, pb, tA, tB, dist: Math.hypot(pb.x - pa.x, pb.y - pa.y),
  });
  const c1 = closestPointOnSegment(a1, b1, b2);
  const c2 = closestPointOnSegment(a2, b1, b2);
  const c3 = closestPointOnSegment(b1, a1, a2);
  const c4 = closestPointOnSegment(b2, a1, a2);
  const candidates = [
    mk(a1, c1.point, 0, c1.t),
    mk(a2, c2.point, 1, c2.t),
    mk(c3.point, b1, c3.t, 0),
    mk(c4.point, b2, c4.t, 1),
  ];
  let best = candidates[0];
  for (const cand of candidates) {
    if (cand.dist < best.dist) best = cand;
  }

  const pointAWorld = a1w.clone().lerp(a2w, best.tA);
  const pointBWorld = b1w.clone().lerp(b2w, best.tB);
  let dirWorld: THREE.Vector3;
  if (best.dist > 1e-9) {
    dirWorld = right.clone().multiplyScalar((best.pb.x - best.pa.x) / best.dist)
      .addScaledVector(up, (best.pb.y - best.pa.y) / best.dist)
      .normalize();
  } else {
    // 重なっている場合は辺Aの法線方向を移動方向とする
    dirWorld = right.clone().multiplyScalar(-ady / alen).addScaledVector(up, adx / alen).normalize();
  }
  return { parallel: true, distance: best.dist, dirWorld, pointAWorld, pointBWorld };
}

function ensureEdgeSvg(): SVGSVGElement | null {
  if (edgeSvg && edgeSvg.isConnected) return edgeSvg;
  edgeSvg = document.getElementById('edge-layer') as SVGSVGElement | null;
  return edgeSvg;
}

function clearEdgeMarkup(s: SVGSVGElement | null): void {
  if (s && lastMarkup !== '') {
    s.innerHTML = '';
    lastMarkup = '';
  }
}

function sameEdge(a: EdgeRef | null, b: EdgeRef | null): boolean {
  if (!a || !b) return false;
  return a.itemId === b.itemId && a.a[0] === b.a[0] && a.a[1] === b.a[1] && a.a[2] === b.a[2] && a.b[0] === b.b[0] && a.b[1] === b.b[1] && a.b[2] === b.b[2];
}

function f2(n: number): string {
  return n.toFixed(2);
}

/** 辺の候補・選択状態・辺間寸法線を SVG オーバーレイへ描画する。 */
export function updateEdgeOverlay(): void {
  const s = ensureEdgeSvg();
  if (!s) return;
  if (!isEdgeOverlayActive() || !itemAId || !itemBId) {
    clearEdgeMarkup(s);
    return;
  }
  const itemA = store.getItem(itemAId);
  const itemB = store.getItem(itemBId);
  if (!itemA || !itemB || itemA.visible === false || itemB.visible === false) {
    clearEdgeMarkup(s);
    return;
  }

  const camera = getCamera();
  const canvas = getRenderer().domElement;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w <= 0 || h <= 0) return;
  if (s.getAttribute('viewBox') !== `0 0 ${w} ${h}`) s.setAttribute('viewBox', `0 0 ${w} ${h}`);

  const parts: string[] = [];
  const drawEdgeRef = (ref: EdgeRef, item: Item, stroke: string, width: number, opacity = 1, halo = false): void => {
    const [wa, wb] = edgeWorld(ref, item);
    const sa = projectScreen(wa, camera, w, h);
    const sb = projectScreen(wb, camera, w, h);
    if (halo) {
      parts.push(`<line x1="${f2(sa.x)}" y1="${f2(sa.y)}" x2="${f2(sb.x)}" y2="${f2(sb.y)}" stroke="#ffffff" stroke-width="${f2(width + 2.8)}" stroke-linecap="round" opacity="0.9"/>`);
    }
    parts.push(`<line x1="${f2(sa.x)}" y1="${f2(sa.y)}" x2="${f2(sb.x)}" y2="${f2(sb.y)}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" opacity="${opacity}"/>`);
  };
  const drawCandidates = (item: Item, stroke: string): void => {
    if (item.kind === 'pipe') return;
    const arr = localEdges(item);
    const v = new THREE.Vector3();
    for (let i = 0; i < arr.length; i += 6) {
      v.set(arr[i], arr[i + 1], arr[i + 2]).applyMatrix4(item.object.matrixWorld);
      const sa = projectScreen(v, camera, w, h);
      v.set(arr[i + 3], arr[i + 4], arr[i + 5]).applyMatrix4(item.object.matrixWorld);
      const sb = projectScreen(v, camera, w, h);
      parts.push(`<line x1="${f2(sa.x)}" y1="${f2(sa.y)}" x2="${f2(sb.x)}" y2="${f2(sb.y)}" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" opacity="0.62"/>`);
      parts.push(`<line x1="${f2(sa.x)}" y1="${f2(sa.y)}" x2="${f2(sb.x)}" y2="${f2(sb.y)}" stroke="${stroke}" stroke-width="1.1" opacity="0.55"/>`);
    }
  };

  if (picking) {
    drawCandidates(itemA, '#1d6fd0');
    drawCandidates(itemB, '#1d6fd0');
    if (hovered) {
      const item = hovered.itemId === itemAId ? itemA : itemB;
      drawEdgeRef(hovered, item, '#e8590c', 3.2, 1, true);
    }
  }
  if (edgeA) drawEdgeRef(edgeA, itemA, '#c2410c', 3.2, 1, true);
  if (edgeB) drawEdgeRef(edgeB, itemB, '#0f766e', 3.2, 1, true);

  const info = getEdgeGapInfo();
  if (info && info.parallel) {
    const sa = projectScreen(info.pointAWorld, camera, w, h);
    const sb = projectScreen(info.pointBWorld, camera, w, h);
    const len = Math.hypot(sb.x - sa.x, sb.y - sa.y);
    const label = info.distance.toFixed(3);
    const mid = { x: (sa.x + sb.x) / 2, y: (sa.y + sb.y) / 2 };
    const color = '#0b4f9c';
    if (len > 6) {
      const dx = (sb.x - sa.x) / len;
      const dy = (sb.y - sa.y) / len;
      const arrow = (tip: Pt, dirx: number, diry: number): string => {
        const bx = tip.x + dirx * 8;
        const by = tip.y + diry * 8;
        const px = -diry * 3.2;
        const py = dirx * 3.2;
        return `${f2(tip.x)},${f2(tip.y)} ${f2(bx + px)},${f2(by + py)} ${f2(bx - px)},${f2(by - py)}`;
      };
      parts.push(
        `<line x1="${f2(sa.x)}" y1="${f2(sa.y)}" x2="${f2(sb.x)}" y2="${f2(sb.y)}" stroke="#ffffff" stroke-width="4" opacity="0.9"/>`,
        `<line x1="${f2(sa.x)}" y1="${f2(sa.y)}" x2="${f2(sb.x)}" y2="${f2(sb.y)}" stroke="${color}" stroke-width="1.3" stroke-dasharray="0" opacity="0.95"/>`,
        `<polygon points="${arrow(sa, dx, dy)}" fill="${color}"/>`,
        `<polygon points="${arrow(sb, -dx, -dy)}" fill="${color}"/>`,
      );
    }
    const tw = label.length * 7.6 + 14;
    parts.push(
      `<g><rect x="${f2(mid.x - tw / 2)}" y="${f2(mid.y - 10)}" width="${f2(tw)}" height="20" rx="4" fill="rgba(255,255,255,0.96)" stroke="${color}" stroke-width="1.2"/>` +
      `<text x="${f2(mid.x)}" y="${f2(mid.y)}" text-anchor="middle" dominant-baseline="central" font-family="Consolas, 'Courier New', monospace" font-size="13" font-weight="700" fill="#0b3768">${label}</text></g>`,
    );
  }

  const markup = `<g>${parts.join('')}</g>`;
  if (markup !== lastMarkup) {
    s.innerHTML = markup;
    lastMarkup = markup;
  }
}

// ---- face picking (面の向きを計測軸に採用し、面をハイライトする) ----

interface TriCache {
  pos: THREE.BufferAttribute;
  index: THREE.BufferAttribute | null;
  count: number;
}

const triCache = new WeakMap<THREE.BufferGeometry, TriCache>();
const clusterCache = new WeakMap<THREE.BufferGeometry, Map<number, Float32Array>>();

function getTriCache(geometry: THREE.BufferGeometry): TriCache | null {
  const cached = triCache.get(geometry);
  if (cached) return cached;
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos) return null;
  const index = (geometry.getIndex() as THREE.BufferAttribute | null) ?? null;
  const count = Math.floor((index ? index.count : pos.count) / 3);
  const entry = { pos, index, count };
  triCache.set(geometry, entry);
  return entry;
}

function triVerts(tc: TriCache, t: number): [THREE.Vector3, THREE.Vector3, THREE.Vector3] {
  const i0 = tc.index ? tc.index.getX(t * 3) : t * 3;
  const i1 = tc.index ? tc.index.getX(t * 3 + 1) : t * 3 + 1;
  const i2 = tc.index ? tc.index.getX(t * 3 + 2) : t * 3 + 2;
  return [
    new THREE.Vector3(tc.pos.getX(i0), tc.pos.getY(i0), tc.pos.getZ(i0)),
    new THREE.Vector3(tc.pos.getX(i1), tc.pos.getY(i1), tc.pos.getZ(i1)),
    new THREE.Vector3(tc.pos.getX(i2), tc.pos.getY(i2), tc.pos.getZ(i2)),
  ];
}

function triNormal(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): THREE.Vector3 | null {
  const n = b.clone().sub(a).cross(c.clone().sub(a));
  if (n.lengthSq() < 1e-18) return null;
  return n.normalize();
}

/** 選んだ三角形と同じ平面上にある三角形群をローカル座標で返す（箱なら面全体、円柱なら円や側面片）。 */
function faceCluster(geometry: THREE.BufferGeometry, triIndex: number): Float32Array {
  let map = clusterCache.get(geometry);
  if (!map) {
    map = new Map();
    clusterCache.set(geometry, map);
  }
  const cached = map.get(triIndex);
  if (cached) return cached;
  const tc = getTriCache(geometry);
  if (!tc || triIndex < 0 || triIndex >= tc.count) return new Float32Array(0);
  const [a0, b0, c0] = triVerts(tc, triIndex);
  const refN = triNormal(a0, b0, c0);
  if (!refN) return new Float32Array(0);
  const refD = refN.dot(a0);
  const scale = Math.max(
    a0.distanceTo(b0), b0.distanceTo(c0), c0.distanceTo(a0), 1e-3,
  );
  const planeTol = Math.max(1e-4, scale * 5e-4);
  const out: number[] = [];
  const matched: number[] = [];
  for (let t = 0; t < tc.count; t++) {
    const [a, b, c] = triVerts(tc, t);
    const n = triNormal(a, b, c);
    if (!n) continue;
    if (n.dot(refN) < 0.9995) continue;
    if (Math.abs(refN.dot(a) - refD) > planeTol) continue;
    out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    matched.push(t);
  }
  const arr = new Float32Array(out);
  for (const t of matched) map.set(t, arr);
  return arr;
}

const faceRaycaster = new THREE.Raycaster();
const faceNdc = new THREE.Vector2();

function pickFaceTargets(): { mesh: THREE.Mesh; item: Item }[] {
  const out: { mesh: THREE.Mesh; item: Item }[] = [];
  for (const id of [itemAId, itemBId]) {
    if (!id) continue;
    const item = store.getItem(id);
    if (!item || item.kind === 'pipe' || item.visible === false || (item.opacity ?? 1) <= 0) continue;
    const mesh = item.object as THREE.Mesh;
    if (!mesh.geometry) continue;
    item.object.updateMatrixWorld(true);
    out.push({ mesh, item });
  }
  return out;
}

function faceRefFromHit(item: Item, hit: THREE.Intersection): FaceRef | null {
  const mesh = item.object as THREE.Mesh;
  const geometry = mesh.geometry as THREE.BufferGeometry;
  const tc = getTriCache(geometry);
  if (!tc) return null;
  const tri = hit.faceIndex ?? (hit.face ? Math.floor(hit.face.a / 3) : -1);
  if (tri < 0 || tri >= tc.count) return null;
  const [a, b, c] = triVerts(tc, tri);
  const n = triNormal(a, b, c);
  if (!n) return null;
  const worldN = n.clone().transformDirection(mesh.matrixWorld).normalize();
  const ax = Math.abs(worldN.x);
  const ay = Math.abs(worldN.y);
  const az = Math.abs(worldN.z);
  const axis: GapAxis = ax >= ay && ax >= az ? 'x' : ay >= az ? 'y' : 'z';
  return {
    itemId: item.id,
    triangleIndex: tri,
    normal: [n.x, n.y, n.z],
    d: n.dot(a),
    axis,
  };
}

function nearestFaceAt(clientX: number, clientY: number): { itemId: string; ref: FaceRef } | null {
  if (!itemAId || !itemBId) return null;
  const targets = pickFaceTargets();
  if (targets.length === 0) return null;
  const camera = getCamera();
  const canvas = getRenderer().domElement;
  const rect = canvas.getBoundingClientRect();
  faceNdc.set(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1,
  );
  faceRaycaster.setFromCamera(faceNdc, camera);
  const hits = faceRaycaster.intersectObjects(targets.map((t) => t.mesh), false);
  if (hits.length === 0) return null;
  const hit = hits[0];
  const target = targets.find((t) => t.mesh === hit.object);
  if (!target) return null;
  const ref = faceRefFromHit(target.item, hit);
  return ref ? { itemId: target.item.id, ref } : null;
}

export function updateFaceHover(clientX: number, clientY: number): void {
  if (!facePicking) {
    hoveredFace = null;
    return;
  }
  hoveredFace = nearestFaceAt(clientX, clientY)?.ref ?? null;
}

/** 面ピッキング中のクリック処理。面の向き（X/Y/Z）を計測軸として通知し、常に true を返す。 */
export function handleFaceClick(clientX: number, clientY: number): boolean {
  if (!facePicking) return false;
  const hit = nearestFaceAt(clientX, clientY);
  if (hit) {
    selectedFace = hit.ref;
    hoveredFace = hit.ref;
    notifyChanged(hit.ref.axis);
  }
  return true;
}

function ensureFaceSvg(): SVGSVGElement | null {
  if (faceSvg && faceSvg.isConnected) return faceSvg;
  faceSvg = document.getElementById('face-layer') as SVGSVGElement | null;
  return faceSvg;
}

function clearFaceMarkup(s: SVGSVGElement | null): void {
  if (s && lastFaceMarkup !== '') {
    s.innerHTML = '';
    lastFaceMarkup = '';
  }
}

/** 選択・ホバー中の面を半透明ポリゴンでハイライトする（ライト背景でも見える青／橙）。 */
export function updateFaceOverlay(): void {
  const s = ensureFaceSvg();
  if (!s) return;
  if ((!facePicking && !selectedFace) || !itemAId || !itemBId) {
    clearFaceMarkup(s);
    return;
  }
  const itemA = store.getItem(itemAId);
  const itemB = store.getItem(itemBId);
  if (!itemA || !itemB || itemA.visible === false || itemB.visible === false) {
    clearFaceMarkup(s);
    return;
  }
  const camera = getCamera();
  const canvas = getRenderer().domElement;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w <= 0 || h <= 0) return;
  if (s.getAttribute('viewBox') !== `0 0 ${w} ${h}`) s.setAttribute('viewBox', `0 0 ${w} ${h}`);

  const parts: string[] = [];
  const drawFace = (
    ref: FaceRef, item: Item, fill: string, fillOpacity: number, stroke: string, strokeWidth: number,
  ): void => {
    if (item.kind === 'pipe') return;
    const mesh = item.object as THREE.Mesh;
    const arr = faceCluster(mesh.geometry as THREE.BufferGeometry, ref.triangleIndex);
    if (arr.length === 0) return;
    item.object.updateMatrixWorld(true);
    const m = item.object.matrixWorld;
    const v = new THREE.Vector3();
    for (let i = 0; i < arr.length; i += 9) {
      const pts: string[] = [];
      let ok = true;
      for (let k = 0; k < 3; k++) {
        v.set(arr[i + k * 3], arr[i + k * 3 + 1], arr[i + k * 3 + 2]).applyMatrix4(m);
        const p = projectScreen(v, camera, w, h);
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
          ok = false;
          break;
        }
        pts.push(`${f2(p.x)},${f2(p.y)}`);
      }
      if (ok) {
        parts.push(
          `<polygon points="${pts.join(' ')}" fill="${fill}" fill-opacity="${fillOpacity}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linejoin="round"/>`,
        );
      }
    }
  };

  if (facePicking && hoveredFace) {
    const item = hoveredFace.itemId === itemAId ? itemA : itemB;
    drawFace(hoveredFace, item, '#f59e0b', 0.30, '#b45309', 1.8);
  }
  if (selectedFace) {
    const item = selectedFace.itemId === itemAId ? itemA : itemB;
    drawFace(selectedFace, item, '#d946ef', 0.40, '#86198f', 2.2);
  }
  const markup = `<g>${parts.join('')}</g>`;
  if (parts.length === 0) {
    clearFaceMarkup(s);
    return;
  }
  if (markup !== lastFaceMarkup) {
    s.innerHTML = markup;
    lastFaceMarkup = markup;
  }
}
