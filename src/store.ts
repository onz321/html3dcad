import * as THREE from 'three';
import { getScene } from './scene';
import {
  defaultPrimitiveParams,
  primitiveHalfHeight,
  resolvePrimitiveParams,
  PRIMITIVE_LABELS,
  type PrimitiveType,
} from './primitives';
import { createPipeMesh, rebuildTube, createMarker, markerRadiusFor } from './pipe';
import { measureGap, type GapAxis } from './gap';
import { DEFAULT_PIPE_DIAMETER, MIN_DIMENSION } from './defaults';
import { createBrepDisplayMesh, updateBrepDisplayMesh, type BrepMeshData } from './brepMesh';
import { occtPrimitiveData } from './occt';
import {
  DEFAULT_BODY_COLOR,
  LEGACY_PALETTE,
  LEGACY_PALETTE_V2,
  LEGACY_PALETTE_V3,
  APPEARANCE_VERSION,
  SELECT_TINT,
  HOVER_TINT,
  SELECT_EMISSIVE,
  HOVER_EMISSIVE,
  SELECT_TINT_MIX,
  HOVER_TINT_MIX,
  OUTLINE_COLOR,
  PREVIEW_COLOR,
  clampOpacity,
  applyItemOpacity,
} from './appearance';

export type Selection =
  | { type: 'object'; id: string }
  | { type: 'point'; id: string; index: number }
  | null;

export type TransformMode = 'translate' | 'rotate' | 'scale';
export type PipePlane = 'xz' | 'xy' | 'yz';
export type { GapAxis };

export interface PrimitiveData {
  type: PrimitiveType;
  params: Record<string, number>;
}

export interface PipeData {
  points: THREE.Vector3[];
  diameter: number;
  closed: boolean;
  editingPoints: boolean;
  markers: THREE.Mesh[];
  handle: THREE.Group;
}

export interface BrepData {
  step: string;
  mesh: BrepMeshData;
}

interface PipeSpec {
  name: string;
  color: string;
  diameter: number;
  closed: boolean;
  points: THREE.Vector3[];
}

export interface Item {
  id: string;
  kind: 'primitive' | 'pipe' | 'brep';
  name: string;
  color: string;
  /** 不透明度（0..1、既定 1=不透明）。 */
  opacity?: number;
  visible?: boolean;
  object: THREE.Object3D;
  primitive?: PrimitiveData;
  pipe?: PipeData;
  brep?: BrepData;
}

export interface SerializedItem {
  id: string;
  kind: 'primitive' | 'pipe' | 'brep';
  name: string;
  color: string;
  opacity?: number;
  visible?: boolean;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
  type?: PrimitiveType;
  params?: Record<string, number>;
  diameter?: number;
  closed?: boolean;
  points?: [number, number, number][];
  brep?: string;
  mesh?: BrepMeshData;
}

export interface SerializedScene {
  version: 1;
  appearance?: number;
  items: SerializedItem[];
}

const MARKER_COLOR = '#ffffff';
const MARKER_ACTIVE = '#ffd23e';

type Listener = (payload?: unknown) => void;

let idCounter = 0;

function genId(): string {
  idCounter += 1;
  return `o${idCounter}-${Date.now().toString(36)}`;
}

function toArr(v: { x: number; y: number; z: number }): [number, number, number] {
  return [v.x, v.y, v.z];
}

function centroid(points: THREE.Vector3[]): THREE.Vector3 {
  if (points.length === 0) return new THREE.Vector3();
  const c = new THREE.Vector3();
  for (const p of points) c.add(p);
  return c.divideScalar(points.length);
}

class Store {
  items: Item[] = [];
  selection: Selection = null;
  mode: TransformMode = 'translate';
  hoverId: string | null = null;

  pipeActive = false;
  pipePlane: PipePlane = 'xz';
  pipeOffset = 0;
  pendingPoints: THREE.Vector3[] = [];
  previewMesh: THREE.Mesh | null = null;
  previewMarkers: THREE.Mesh[] = [];
  previewHandles: THREE.Mesh[] = [];

  private undoStack: SerializedScene[] = [];
  private redoStack: SerializedScene[] = [];
  private listeners: Record<string, Listener[]> = {};
  private outline: THREE.LineSegments | null = null;
  private outlineOwner: string | null = null;
  private outlineGeo: THREE.BufferGeometry | null = null;
  /** OCCTで再生成中のプリミティブ（保存時は古いSTEP/メッシュを書かず、復元時に再生成させる）。 */
  private pendingPrimitiveRebuild = new Map<string, number>();
  private primitiveTimers = new Map<string, number>();
  private primitiveRebuildCounter = 0;

  on(event: string, cb: Listener): void {
    (this.listeners[event] ||= []).push(cb);
  }

  emit(event: string, payload?: unknown): void {
    for (const cb of this.listeners[event] ?? []) cb(payload);
  }

  private nextName(label: string): string {
    let n = 1;
    let name = `${label} ${n}`;
    while (this.items.some((it) => it.name === name)) {
      n += 1;
      name = `${label} ${n}`;
    }
    return name;
  }

  // ---- selection ----
  getItem(id: string): Item | undefined {
    return this.items.find((it) => it.id === id);
  }

  getSelectedItem(): Item | undefined {
    if (!this.selection) return undefined;
    return this.getItem(this.selection.id);
  }

  selectObject(id: string): void {
    this.selection = { type: 'object', id };
    this.applyHighlight();
    this.emit('selection-changed');
  }

  selectPoint(id: string, index: number): void {
    this.selection = { type: 'point', id, index };
    this.applyHighlight();
    this.emit('selection-changed');
  }

  clearSelection(): void {
    if (this.selection === null) return;
    this.selection = null;
    this.applyHighlight();
    this.emit('selection-changed');
  }

  setMode(mode: TransformMode): void {
    this.mode = mode;
    this.emit('mode-changed');
  }

  setPipePlane(plane: PipePlane): void {
    this.pipePlane = plane;
    this.emit('pipe-state');
  }

  setPipeOffset(offset: number): void {
    this.pipeOffset = offset;
  }

  setHover(id: string | null): void {
    if (this.hoverId === id) return;
    this.hoverId = id;
    this.applyHighlight();
  }

  // ---- highlight ----
  private applyHighlight(): void {
    const selId = this.selection?.id ?? null;
    const selIndex = this.selection?.type === 'point' ? this.selection.index : -1;
    for (const item of this.items) {
      const mat = (item.object as THREE.Mesh).material as THREE.MeshStandardMaterial;
      const base = new THREE.Color(item.color);
      if (selId === item.id) {
        // Fusion 標準の選択色：明るいシアンブルーへ寄せる
        mat.color.copy(base).lerp(SELECT_TINT, SELECT_TINT_MIX);
        mat.emissive.copy(SELECT_EMISSIVE);
      } else if (item.id === this.hoverId) {
        mat.color.copy(base).lerp(HOVER_TINT, HOVER_TINT_MIX);
        mat.emissive.copy(HOVER_EMISSIVE);
      } else {
        mat.color.copy(base);
        mat.emissive.set(0x000000);
      }
      if (item.pipe) {
        item.pipe.markers.forEach((m, i) => {
          const mmat = m.material as THREE.MeshBasicMaterial;
          mmat.color.set(item.id === selId && i === selIndex ? MARKER_ACTIVE : MARKER_COLOR);
        });
      }
    }
    this.updateOutline(selId);
  }

  /** 選択オブジェクトの輪郭（エッジ）をアクセント色で表示する。 */
  private updateOutline(selId: string | null): void {
    const item = selId ? this.getItem(selId) : undefined;
    const geo = item ? (item.object as THREE.Mesh).geometry : null;
    if (this.outline && (this.outlineOwner !== (item?.id ?? null) || this.outlineGeo !== geo)) {
      this.disposeOutline();
    }
    if (!item || !geo) return;
    if (this.outline) return;
    const edges = new THREE.EdgesGeometry(geo, 30);
    const line = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: OUTLINE_COLOR, transparent: true, opacity: 0.9, depthTest: false }),
    );
    line.renderOrder = 3;
    item.object.add(line);
    this.outline = line;
    this.outlineOwner = item.id;
    this.outlineGeo = geo;
  }

  private disposeOutline(): void {
    if (!this.outline) return;
    this.outline.removeFromParent();
    this.disposeObject(this.outline);
    this.outline = null;
    this.outlineOwner = null;
    this.outlineGeo = null;
  }

  /** ジオメトリ再構築後に選択アウトラインを張り直す。 */
  refreshOutline(): void {
    const selId = this.selection?.id ?? null;
    this.disposeOutline();
    this.updateOutline(selId);
  }

  // ---- primitives ----
  /**
   * プリミティブはOCCT B-repとして生成し、テッセレーション結果を表示メッシュへ載せる。
   * 寸法パラメータとSTEPデータが形状の正本で、Three.jsメッシュは表示キャッシュ。
   */
  async addPrimitive(type: PrimitiveType): Promise<void> {
    const color = DEFAULT_BODY_COLOR;
    const params = defaultPrimitiveParams(type);
    this.emit('busy', `OCCT: ${PRIMITIVE_LABELS[type]} を生成中…`);
    try {
      const data = await occtPrimitiveData(type, params);
      const mesh = createBrepDisplayMesh(color, data.mesh);
      mesh.position.set(0, primitiveHalfHeight(type, params), 0);
      const name = this.nextName(PRIMITIVE_LABELS[type]);
      const item: Item = {
        id: genId(),
        kind: 'primitive',
        name,
        color,
        visible: true,
        object: mesh,
        primitive: { type, params },
        brep: data,
      };
      this.beginUndo();
      this.registerItem(item, () => getScene().add(mesh));
    } catch (err) {
      console.error('failed to create OCCT primitive', err);
      this.emit('operation-error', err instanceof Error ? err.message : String(err));
    } finally {
      this.emit('busy', null);
    }
  }

  // ---- pipe placement ----
  startPipe(): void {
    this.pipeActive = true;
    this.pendingPoints = [];
    this.clearPreview();
    this.clearSelection();
    this.emit('pipe-state');
  }

  addPipePoint(point: THREE.Vector3): void {
    if (!this.pipeActive) return;
    const last = this.pendingPoints[this.pendingPoints.length - 1];
    if (last && last.distanceTo(point) < 1e-3) return;
    this.pendingPoints.push(point);
    this.updatePreview();
    this.emit('pipe-state');
  }

  finishPipe(): void {
    if (!this.pipeActive) return;
    this.pipeActive = false;
    const points = this.pendingPoints;
    this.pendingPoints = [];
    this.clearPreview();
    if (points.length >= 2) {
      this.beginUndo();
      const color = DEFAULT_BODY_COLOR;
      const diameter = DEFAULT_PIPE_DIAMETER;
      const name = this.nextName('パイプ');
      const item = this.buildPipeItem({ name, color, diameter, closed: false, points });
      this.registerItem(item, () => this.attachPipe(item));
    }
    this.emit('pipe-state');
  }

  cancelPipe(): void {
    this.pipeActive = false;
    this.pendingPoints = [];
    this.clearPreview();
    this.emit('pipe-state');
  }

  updatePendingPoint(index: number, point: THREE.Vector3): void {
    if (!this.pipeActive || index < 0 || index >= this.pendingPoints.length) return;
    this.pendingPoints[index].copy(point);
    this.updatePreview();
  }

  removeLastPendingPoint(): void {
    if (!this.pipeActive || this.pendingPoints.length === 0) return;
    this.pendingPoints.pop();
    this.updatePreview();
    this.emit('pipe-state');
  }

  /** 始点・終点の間などに曲げ点を挿入する。 */
  insertPendingPoint(index: number, point: THREE.Vector3): void {
    if (!this.pipeActive) return;
    const i = Math.max(0, Math.min(index, this.pendingPoints.length));
    this.pendingPoints.splice(i, 0, point.clone());
    this.updatePreview();
    this.emit('pipe-state');
  }

  /** 配置中のハーネスの制御点列を座標指定で置き換える。 */
  setPendingRoute(points: THREE.Vector3[]): boolean {
    if (!this.pipeActive || points.length === 0) return false;
    this.pendingPoints = points.map((p) => p.clone());
    this.updatePreview();
    this.emit('pipe-state');
    return true;
  }

  /**
   * 図形1つ分のスナップ用キーポイント（ワールド座標）。
   * 中心・面中心、直方体は角と辺中点、曲面はサンプリング頂点を返す。
   */
  getItemSnapPoints(item: Item): THREE.Vector3[] {
    const pts: THREE.Vector3[] = [];
    const seen = new Set<string>();
    const push = (p: THREE.Vector3): void => {
      const k = `${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}`;
      if (seen.has(k)) return;
      seen.add(k);
      pts.push(p.clone());
    };
    item.object.updateMatrixWorld(true);

    if (item.pipe) {
      const pipe = item.pipe;
      pipe.points.forEach((p) => push(p));
      push(centroid(pipe.points));
      const count = pipe.closed ? pipe.points.length : pipe.points.length - 1;
      for (let i = 0; i < count; i++) {
        const a = pipe.points[i];
        const b = pipe.points[(i + 1) % pipe.points.length];
        push(a.clone().add(b).multiplyScalar(0.5));
      }
      return pts;
    }

    const box = new THREE.Box3().setFromObject(item.object);
    if (!box.isEmpty()) {
      const c = box.getCenter(new THREE.Vector3());
      const min = box.min;
      const max = box.max;
      push(c);
      // 6 面の中心
      push(new THREE.Vector3(min.x, c.y, c.z));
      push(new THREE.Vector3(max.x, c.y, c.z));
      push(new THREE.Vector3(c.x, min.y, c.z));
      push(new THREE.Vector3(c.x, max.y, c.z));
      push(new THREE.Vector3(c.x, c.y, min.z));
      push(new THREE.Vector3(c.x, c.y, max.z));
      if (item.kind === 'primitive' && item.primitive?.type === 'box') {
        // 直方体: 8 角と 12 辺の中点
        for (const x of [min.x, max.x]) {
          for (const y of [min.y, max.y]) {
            push(new THREE.Vector3(x, y, min.z));
            push(new THREE.Vector3(x, y, max.z));
          }
        }
        for (const x of [min.x, max.x]) {
          for (const y of [min.y, max.y]) {
            push(new THREE.Vector3(x, y, c.z));
          }
        }
        for (const x of [min.x, max.x]) {
          for (const z of [min.z, max.z]) {
            push(new THREE.Vector3(x, c.y, z));
          }
        }
        for (const y of [min.y, max.y]) {
          for (const z of [min.z, max.z]) {
            push(new THREE.Vector3(c.x, y, z));
          }
        }
      }
    }

    // 実際の形状頂点（OCCTテッセレーションの曲面など）をサンプリング
    const mesh = item.object as THREE.Mesh;
    const pos = mesh.geometry?.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!pos || !pos.count) return pts;
    const stride = Math.max(1, Math.floor(pos.count / 160));
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i += stride) {
      v.fromBufferAttribute(pos, i).applyMatrix4(item.object.matrixWorld);
      push(v);
    }
    return pts;
  }

  /** 全図形のスナップ候補（パイプ配置時の点スナップ用）。 */
  getSnapCandidates(excludeId?: string): THREE.Vector3[] {
    const pts: THREE.Vector3[] = [];
    for (const item of this.items) {
      if (item.id === excludeId || item.visible === false) continue;
      pts.push(...this.getItemSnapPoints(item));
    }
    return pts;
  }

  private registerItem(item: Item, beforeSelect?: (item: Item) => void): void {
    this.items.push(item);
    beforeSelect?.(item);
    this.selectObject(item.id);
    this.markDataChanged();
    this.emit('items-changed');
  }

  private attachPipe(item: Item): void {
    getScene().add(item.object);
    for (const m of item.pipe!.markers) getScene().add(m);
    getScene().add(item.pipe!.handle);
    this.rebuildPipe(item);
  }

  private addPipeMarker(item: Item, index = item.pipe!.markers.length): THREE.Mesh {
    const marker = createMarker(MARKER_COLOR);
    getScene().add(marker);
    item.pipe!.markers.splice(index, 0, marker);
    return marker;
  }

  private destroyMarker(marker: THREE.Mesh): void {
    getScene().remove(marker);
    this.disposeObject(marker);
  }

  private detachPipeExtras(item: Item): void {
    if (!item.pipe) return;
    for (const m of item.pipe.markers) this.destroyMarker(m);
    getScene().remove(item.pipe.handle);
  }

  private buildPipeItem({ name, color, diameter, closed, points }: PipeSpec): Item {
    const mesh = createPipeMesh(points, diameter, color, closed);
    const markers = points.map(() => createMarker(MARKER_COLOR));
    const handle = new THREE.Group();
    handle.position.copy(centroid(points));
    return {
      id: genId(),
      kind: 'pipe',
      name,
      color,
      object: mesh,
      pipe: { points: points.map((p) => p.clone()), diameter, closed, editingPoints: false, markers, handle },
    };
  }

  private updatePreview(): void {
    const pts = this.pendingPoints;

    // control-point markers (shown from the first point)
    while (this.previewMarkers.length < pts.length) {
      const m = createMarker(PREVIEW_COLOR);
      getScene().add(m);
      this.previewMarkers.push(m);
    }
    for (let i = 0; i < this.previewMarkers.length; i++) {
      const m = this.previewMarkers[i];
      if (i < pts.length) {
        m.position.copy(pts[i]);
        m.scale.setScalar(0.14);
        m.visible = true;
      } else {
        m.visible = false;
      }
    }

    // tube preview (only meaningful with 2+ points)
    if (pts.length < 2) {
      if (this.previewMesh) this.previewMesh.visible = false;
      for (const h of this.previewHandles) h.visible = false;
      return;
    }
    if (!this.previewMesh) {
      this.previewMesh = createPipeMesh(pts, DEFAULT_PIPE_DIAMETER, PREVIEW_COLOR);
      (this.previewMesh.material as THREE.Material).dispose();
      this.previewMesh.material = new THREE.MeshBasicMaterial({
        color: new THREE.Color(PREVIEW_COLOR),
        transparent: true,
        opacity: 0.6,
      });
      getScene().add(this.previewMesh);
    }
    rebuildTube(this.previewMesh, pts, DEFAULT_PIPE_DIAMETER);
    this.previewMesh.visible = true;

    // 各区間の中央に曲げ用ハンドル（黄色い◆）を表示
    const segCount = pts.length - 1;
    while (this.previewHandles.length < segCount) {
      const h = new THREE.Mesh(
        new THREE.OctahedronGeometry(1, 0),
        new THREE.MeshBasicMaterial({ color: 0xffc857, depthTest: false, transparent: true, opacity: 0.95 }),
      );
      h.renderOrder = 4;
      h.visible = false;
      getScene().add(h);
      this.previewHandles.push(h);
    }
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
    for (let i = 0; i < this.previewHandles.length; i++) {
      const h = this.previewHandles[i];
      if (i < segCount) {
        h.position.copy(curve.getPoint((i + 0.5) / segCount));
        h.scale.setScalar(0.14);
        h.visible = true;
      } else {
        h.visible = false;
      }
    }
  }

  private clearPreview(): void {
    if (this.previewMesh) {
      getScene().remove(this.previewMesh);
      this.disposeObject(this.previewMesh);
      this.previewMesh = null;
    }
    for (const m of this.previewMarkers) {
      getScene().remove(m);
      this.disposeObject(m);
    }
    this.previewMarkers = [];
    for (const h of this.previewHandles) {
      getScene().remove(h);
      this.disposeObject(h);
    }
    this.previewHandles = [];
  }

  // ---- pipe mutation helpers ----
  rebuildPipe(item: Item): void {
    const pipe = item.pipe;
    if (!pipe) return;
    const mesh = item.object as THREE.Mesh;
    rebuildTube(mesh, pipe.points, pipe.diameter, pipe.closed);
    const r = markerRadiusFor(pipe.diameter);
    pipe.markers.forEach((m, i) => {
      m.position.copy(pipe.points[i]);
      m.scale.setScalar(r);
      m.visible = pipe.editingPoints;
    });
    pipe.handle.position.copy(centroid(pipe.points));
  }

  setPipeDiameter(item: Item, diameter: number): void {
    if (!item.pipe) return;
    item.pipe.diameter = Math.max(diameter, MIN_DIMENSION);
    this.rebuildPipe(item);
  }

  setPipeClosed(item: Item, closed: boolean): void {
    if (!item.pipe) return;
    this.beginUndo();
    item.pipe.closed = closed;
    this.rebuildPipe(item);
    this.markDataChanged();
  }

  setPipePointEdit(item: Item, on: boolean): void {
    if (!item.pipe) return;
    item.pipe.editingPoints = on;
    if (!on && this.selection?.type === 'point' && this.selection.id === item.id) {
      this.selection = { type: 'object', id: item.id };
    }
    this.rebuildPipe(item);
    this.applyHighlight();
    this.emit('selection-changed');
  }

  /**
   * 既存ハーネスの最長区間の中央に制御点を追加する。
   * 追加後は制御点編集を有効にし、追加した点を選択してドラッグできる状態にする。
   */
  addPipeControlPoint(item: Item): number | null {
    if (!item.pipe) return null;
    const pipe = item.pipe;
    const pts = pipe.points;
    if (pts.length < 2) return null;

    const segCount = pipe.closed ? pts.length : pts.length - 1;
    let seg = 0;
    let longest = -1;
    for (let i = 0; i < segCount; i++) {
      const len = pts[i].distanceTo(pts[(i + 1) % pts.length]);
      if (len > longest) {
        longest = len;
        seg = i;
      }
    }
    const a = pts[seg];
    const b = pts[(seg + 1) % pts.length];
    const mid = a.clone().add(b).multiplyScalar(0.5);

    this.beginUndo();
    pts.splice(seg + 1, 0, mid);
    this.addPipeMarker(item, seg + 1);
    pipe.editingPoints = true;
    this.selection = { type: 'point', id: item.id, index: seg + 1 };
    this.rebuildPipe(item);
    this.applyHighlight();
    this.markDataChanged();
    this.emit('selection-changed');
    return seg + 1;
  }

  /** 既存ハーネスの制御点列（ルート）を座標指定で置き換える。 */
  setPipeRoute(item: Item, points: THREE.Vector3[]): boolean {
    if (!item.pipe || points.length < 2) return false;
    this.beginUndo();
    const pipe = item.pipe;
    pipe.points = points.map((p) => p.clone());
    while (pipe.markers.length < pipe.points.length) {
      this.addPipeMarker(item);
    }
    while (pipe.markers.length > pipe.points.length) {
      const m = pipe.markers.pop();
      if (m) this.destroyMarker(m);
    }
    if (this.selection?.id === item.id) this.selection = { type: 'object', id: item.id };
    this.rebuildPipe(item);
    this.applyHighlight();
    this.markDataChanged();
    this.emit('selection-changed');
    return true;
  }

  /**
   * 2物体の軸方向の間隔（符号付き）。
   * 選択物体が相手より負側なら (相手 min - 選択 max)、正側なら (選択 min - 相手 max)。
   * 正: 離れている、負: 重なっている。
   */
  private gapInfo(item: Item, other: Item, axis: GapAxis): { gap: number; aOnNegativeSide: boolean } | null {
    if (item.id === other.id) return null;
    item.object.updateMatrixWorld(true);
    other.object.updateMatrixWorld(true);
    const a = new THREE.Box3().setFromObject(item.object);
    const b = new THREE.Box3().setFromObject(other.object);
    if (a.isEmpty() || b.isEmpty()) return null;
    const { gap, aOnNegativeSide } = measureGap(a, b, axis);
    return { gap, aOnNegativeSide };
  }

  getObjectGap(item: Item, other: Item, axis: GapAxis): number | null {
    const info = this.gapInfo(item, other, axis);
    return info ? info.gap : null;
  }

  /**
   * 選択した物体を軸方向へ動かし、another との面間隔（バウンディングボックス基準）を
   * targetGap（0 以上）に合わせる。対象がパイプの場合は全制御点を移動する。
   */
  setObjectGap(item: Item, other: Item, axis: GapAxis, targetGap: number): boolean {
    if (!Number.isFinite(targetGap) || targetGap < 0) return false;
    const info = this.gapInfo(item, other, axis);
    if (!info) return false;
    const delta = info.aOnNegativeSide ? info.gap - targetGap : targetGap - info.gap;
    if (!Number.isFinite(delta)) return false;
    this.beginUndo();
    if (item.pipe) {
      for (const p of item.pipe.points) p[axis] += delta;
      this.rebuildPipe(item);
      this.refreshOutline();
    } else {
      const obj = item.object;
      obj.position[axis] += delta;
      obj.updateMatrixWorld(true);
    }
    this.markDataChanged();
    this.emitLive();
    return true;
  }

  /** 物体（またはハーネスの全制御点）を指定したワールドベクトルだけ移動する。 */
  moveItemByVector(item: Item, delta: THREE.Vector3): boolean {
    if (delta.lengthSq() < 1e-12) return true;
    this.beginUndo();
    if (item.pipe) {
      for (const p of item.pipe.points) p.add(delta);
      this.rebuildPipe(item);
      this.refreshOutline();
    } else {
      item.object.position.add(delta);
      item.object.updateMatrixWorld(true);
    }
    this.markDataChanged();
    this.emitLive();
    return true;
  }

  /** OCCTの結果をB-repアイテムとして登録し、元の1〜2アイテムを置き換える。 */
  replaceItemsWithBrep(base: Item, tool: Item | null, name: string, data: BrepData): Item | null {
    const targets = tool ? [base, tool] : [base];
    if (targets.some((t) => !this.items.includes(t))) return null;
    this.beginUndo();
    const mesh = createBrepDisplayMesh(base.color, data.mesh);
    const item: Item = {
      id: genId(),
      kind: 'brep',
      name,
      color: base.color,
      opacity: base.opacity,
      visible: true,
      object: mesh,
      brep: data,
    };
    applyItemOpacity(mesh, base.opacity ?? 1);
    getScene().add(mesh);
    this.items.push(item);
    // 先に選択を新しいB-repへ移してTransformControlsを旧オブジェクトから切り離す。
    this.selectObject(item.id);
    for (const old of targets) {
      const idx = this.items.indexOf(old);
      if (idx >= 0) this.items.splice(idx, 1);
      this.destroyItem(old);
    }
    this.markDataChanged();
    this.emit('items-changed');
    return item;
  }

  // ---- generic edits ----
  renameItem(item: Item, name: string): void {
    this.beginUndo();
    item.name = name;
    this.markDataChanged();
    this.emit('items-changed');
  }

  setItemColor(item: Item, color: string): void {
    item.color = color;
    this.applyHighlight();
    this.markDataChanged();
  }

  /** 物体の不透明度（透過表示）を設定する。1 で通常の不透明表示。 */
  setItemOpacity(item: Item, opacity: number): void {
    const value = clampOpacity(opacity);
    if ((item.opacity ?? 1) === value) return;
    item.opacity = value;
    applyItemOpacity(item.object, value);
    this.markDataChanged();
  }

  setPrimitiveParam(item: Item, key: string, value: number): void {
    if (!item.primitive || !Number.isFinite(value)) return;
    item.primitive.params = { ...item.primitive.params, [key]: Math.max(value, MIN_DIMENSION) };
    this.markDataChanged();
    this.schedulePrimitiveRebuild(item);
  }

  private schedulePrimitiveRebuild(item: Item, immediate = false): void {
    if (!item.primitive) return;
    const id = item.id;
    const oldTimer = this.primitiveTimers.get(id);
    if (oldTimer !== undefined) {
      clearTimeout(oldTimer);
      this.primitiveTimers.delete(id);
    }
    const seq = ++this.primitiveRebuildCounter;
    this.pendingPrimitiveRebuild.set(id, seq);
    const timer = window.setTimeout(() => {
      this.primitiveTimers.delete(id);
      void this.rebuildPrimitiveWithOcct(item, seq);
    }, immediate ? 0 : 45);
    this.primitiveTimers.set(id, timer);
  }

  /** 寸法変更をOCCTで再生成し、最新の要求だけを表示メッシュ・STEPキャッシュへ反映する。 */
  private async rebuildPrimitiveWithOcct(item: Item, seq: number): Promise<void> {
    const primitive = item.primitive;
    if (!primitive || this.pendingPrimitiveRebuild.get(item.id) !== seq) return;
    const type = primitive.type;
    const params = { ...primitive.params };
    this.emit('busy', `OCCT: ${PRIMITIVE_LABELS[type]} を更新中…`);
    try {
      const data = await occtPrimitiveData(type, params);
      if (
        this.pendingPrimitiveRebuild.get(item.id) !== seq ||
        !this.items.includes(item) ||
        !item.primitive
      ) {
        return;
      }
      item.brep = data;
      updateBrepDisplayMesh(item.object as THREE.Mesh, data.mesh);
      this.pendingPrimitiveRebuild.delete(item.id);
      if (this.selection?.id === item.id) this.refreshOutline();
      this.markDataChanged();
    } catch (err) {
      console.error('failed to rebuild OCCT primitive', err);
      if (this.pendingPrimitiveRebuild.get(item.id) === seq) this.pendingPrimitiveRebuild.delete(item.id);
      this.emit('operation-error', err instanceof Error ? err.message : String(err));
    } finally {
      this.emit('busy', null);
    }
  }

  toggleVisible(item: Item): void {
    const visible = item.visible === false ? true : false;
    item.visible = visible;
    item.object.visible = visible;
    if (item.pipe) {
      for (const m of item.pipe.markers) m.visible = visible && item.pipe.editingPoints;
      item.pipe.handle.visible = visible;
    }
    if (!visible && this.selection?.id === item.id) {
      this.selection = null;
      this.applyHighlight();
      this.emit('selection-changed');
    }
    if (!visible && this.hoverId === item.id) this.setHover(null);
    this.markDataChanged();
    this.emit('items-changed');
  }

  removeItem(item: Item): void {
    this.beginUndo();
    const idx = this.items.indexOf(item);
    if (idx >= 0) this.items.splice(idx, 1);
    this.destroyItem(item);
    if (this.selection?.id === item.id) this.selection = null;
    this.applyHighlight();
    this.markDataChanged();
    this.emit('items-changed');
    this.emit('selection-changed');
  }

  removeSelected(): void {
    const item = this.getSelectedItem();
    if (!item) return;
    if (this.selection?.type === 'point') {
      // delete a single control point
      this.beginUndo();
      const pitem = item;
      if (pitem.pipe && pitem.pipe.points.length > 2) {
        const i = this.selection.index;
        pitem.pipe.points.splice(i, 1);
        const marker = pitem.pipe.markers.splice(i, 1)[0];
        this.destroyMarker(marker);
        this.selection = null;
        this.rebuildPipe(pitem);
        this.applyHighlight();
        this.markDataChanged();
        this.emit('items-changed');
        this.emit('selection-changed');
      }
      return;
    }
    this.removeItem(item);
  }

  clearAll(): void {
    for (const item of [...this.items]) {
      this.destroyItem(item);
    }
    this.items = [];
    this.selection = null;
    this.clearPreview();
    this.pipeActive = false;
    this.pendingPoints = [];
  }

  private destroyItem(item: Item): void {
    const timer = this.primitiveTimers.get(item.id);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.primitiveTimers.delete(item.id);
    }
    this.pendingPrimitiveRebuild.delete(item.id);
    getScene().remove(item.object);
    this.disposeObject(item.object);
    this.detachPipeExtras(item);
  }

  private disposeObject(obj: THREE.Object3D): void {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else if (mat) mat.dispose();
  }

  // ---- serialization ----
  private serializeBase(item: Item): Pick<SerializedItem, 'id' | 'kind' | 'name' | 'color' | 'opacity' | 'visible'> {
    return {
      id: item.id,
      kind: item.kind,
      name: item.name,
      color: item.color,
      opacity: item.opacity ?? 1,
      visible: item.visible,
    };
  }

  private serializeTransform(item: Item): Pick<SerializedItem, 'position' | 'rotation' | 'scale'> {
    const o = item.object;
    return { position: toArr(o.position), rotation: toArr(o.rotation), scale: toArr(o.scale) };
  }

  private applySerializedTransform(obj: THREE.Object3D, ser: SerializedItem): void {
    if (ser.position) obj.position.set(...ser.position);
    if (ser.rotation) obj.rotation.set(...ser.rotation);
    if (ser.scale) obj.scale.set(...ser.scale);
  }

  private restoreBase(ser: SerializedItem, fallbackName: string): Pick<Item, 'id' | 'name' | 'color' | 'opacity' | 'visible'> {
    return {
      id: ser.id || genId(),
      name: ser.name || fallbackName,
      color: ser.color || DEFAULT_BODY_COLOR,
      opacity: clampOpacity(ser.opacity ?? 1),
      visible: ser.visible !== false,
    };
  }

  serialize(): SerializedScene {
    return {
      version: 1,
      appearance: APPEARANCE_VERSION,
      items: this.items.map((item) => {
        const base = { ...this.serializeBase(item), ...this.serializeTransform(item) };
        if (item.kind === 'primitive') {
          const ready = !!item.brep && !this.pendingPrimitiveRebuild.has(item.id);
          return {
            ...base,
            type: item.primitive!.type,
            params: item.primitive!.params,
            ...(ready ? { brep: item.brep!.step, mesh: item.brep!.mesh } : {}),
          };
        }
        if (item.kind === 'brep') {
          return { ...base, brep: item.brep!.step, mesh: item.brep!.mesh };
        }
        return {
          ...base,
          diameter: item.pipe!.diameter,
          closed: item.pipe!.closed,
          points: item.pipe!.points.map((p) => toArr(p)),
        };
      }),
    };
  }

  restore(data: SerializedScene): void {
    if (!data || data.version !== 1 || !Array.isArray(data.items)) {
      throw new Error('unsupported or corrupt scene data');
    }
    // 旧既定パレットの保存データは Fusion 風パレットへ移行（ユーザー指定色は維持）。
    const sourceItems = data.appearance === APPEARANCE_VERSION
      ? data.items
      : data.items.map((ser) => {
          const legacyColor = String(ser.color || '').toLowerCase();
          const isLegacyDefault =
            LEGACY_PALETTE.includes(legacyColor) ||
            LEGACY_PALETTE_V2.includes(legacyColor) ||
            LEGACY_PALETTE_V3.includes(legacyColor);
          return isLegacyDefault ? { ...ser, color: DEFAULT_BODY_COLOR } : ser;
        });
    this.clearAll();
    for (const ser of sourceItems) {
      try {
        if (ser.kind === 'primitive') {
          if (!ser.type) continue;
          const base = this.restoreBase(ser, PRIMITIVE_LABELS[ser.type]);
          const params = resolvePrimitiveParams(ser.type, ser.params);
          const cached =
            ser.brep && ser.mesh && Array.isArray(ser.mesh.positions) && Array.isArray(ser.mesh.indices)
              ? { step: ser.brep, mesh: ser.mesh }
              : null;
          // 旧保存データ（STEPキャッシュ無し）は空メッシュで復元し、直後にOCCTで再生成する
          const mesh = createBrepDisplayMesh(
            base.color,
            cached ? cached.mesh : { positions: [0, 0, 0], indices: [] },
          );
          this.applySerializedTransform(mesh, ser);
          mesh.visible = base.visible !== false;
          applyItemOpacity(mesh, base.opacity ?? 1);
          const item: Item = {
            ...base,
            kind: 'primitive',
            object: mesh,
            primitive: { type: ser.type, params },
            brep: cached ?? undefined,
          };
          this.items.push(item);
          getScene().add(mesh);
          if (!cached) this.schedulePrimitiveRebuild(item, true);
        } else if (ser.kind === 'pipe') {
          const points = (ser.points || []).map((p) => new THREE.Vector3(p[0], p[1], p[2]));
          if (points.length < 2) continue;
          const base = this.restoreBase(ser, 'パイプ');
          const item = this.buildPipeItem({
            name: base.name || 'パイプ',
            color: base.color || DEFAULT_BODY_COLOR,
            diameter: ser.diameter || DEFAULT_PIPE_DIAMETER,
            closed: ser.closed || false,
            points,
          });
          item.id = base.id;
          item.visible = base.visible !== false;
          item.object.visible = item.visible;
          item.opacity = base.opacity;
          applyItemOpacity(item.object, base.opacity ?? 1);
          this.items.push(item);
          this.attachPipe(item);
        } else if (ser.kind === 'brep') {
          if (!ser.brep || !ser.mesh || !Array.isArray(ser.mesh.positions) || !Array.isArray(ser.mesh.indices)) continue;
          const base = this.restoreBase(ser, 'B-rep');
          const mesh = createBrepDisplayMesh(base.color, ser.mesh);
          this.applySerializedTransform(mesh, ser);
          mesh.visible = base.visible !== false;
          applyItemOpacity(mesh, base.opacity ?? 1);
          this.items.push({
            ...base,
            kind: 'brep',
            object: mesh,
            brep: { step: ser.brep, mesh: ser.mesh },
          });
          getScene().add(mesh);
        }
      } catch (err) {
        console.warn('skipped invalid item on restore', err);
      }
    }
    this.selection = null;
    this.applyHighlight();
    this.emit('items-changed');
    this.emit('selection-changed');
  }

  // ---- undo / redo ----
  beginUndo(): void {
    this.undoStack.push(this.serialize());
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(): void {
    if (this.undoStack.length === 0) return;
    this.redoStack.push(this.serialize());
    const snap = this.undoStack.pop()!;
    this.restore(snap);
    this.markDataChanged();
  }

  redo(): void {
    if (this.redoStack.length === 0) return;
    this.undoStack.push(this.serialize());
    const snap = this.redoStack.pop()!;
    this.restore(snap);
    this.markDataChanged();
  }

  markDataChanged(): void {
    this.emit('data-changed');
  }

  emitLive(): void {
    this.emit('live');
  }
}

export const store = new Store();
