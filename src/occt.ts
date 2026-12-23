import * as THREE from 'three';
import opencascadeFactory from 'opencascade.js/dist/opencascade.wasm.js';
import { store, type Item, type BrepData } from './store';
import type { BrepMeshData } from './brepMesh';

export type OcctBooleanOp = 'fuse' | 'cut' | 'common';

const MESH_LINEAR_DEFLECTION = 0.08;
const MESH_ANGULAR_DEFLECTION = 0.4;

let occt: any = null;
let occtLoading: Promise<any> | null = null;

export function isOcctReady(): boolean {
  return occt !== null;
}

export async function ensureOcct(): Promise<any> {
  if (occt) return occt;
  if (!occtLoading) {
    occtLoading = (async () => {
      const inlineBase64 = (window as unknown as { __OCCT_WASM_BASE64__?: string }).__OCCT_WASM_BASE64__;
      if (typeof inlineBase64 === 'string' && inlineBase64.length > 0) {
        const raw = atob(inlineBase64);
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        return opencascadeFactory({ wasmBinary: bytes });
      }
      const wasmUrl = new URL('./opencascade.wasm', document.baseURI).href;
      return opencascadeFactory({
        locateFile: (path: string) => (path.endsWith('.wasm') ? wasmUrl : path),
      });
    })()
      .then((instance: any) => {
        occt = instance;
        return instance;
      })
      .catch((err: unknown) => {
        occtLoading = null;
        const reason = err instanceof Error ? err.message : String(err);
        throw new Error(
          `OCCT WASM の読み込みに失敗しました（${reason}）。単一HTML版ではWASMが埋め込まれているか、外部版ではHTTPサーバー経由で開いているかを確認してください。`,
        );
      });
  }
  return occtLoading;
}

class OcctScope {
  private objects: any[] = [];

  add<T>(obj: T): T {
    if (obj) this.objects.push(obj);
    return obj;
  }

  dispose(): void {
    for (let i = this.objects.length - 1; i >= 0; i--) {
      const obj = this.objects[i];
      try {
        if (obj && typeof obj.delete === 'function') obj.delete();
      } catch {
        /* ignore double-dispose of an Embind value */
      }
    }
    this.objects = [];
  }
}

function point(oc: any, scope: OcctScope, x: number, y: number, z: number): any {
  return scope.add(new oc.gp_Pnt_3(x, y, z));
}

function direction(oc: any, scope: OcctScope, x: number, y: number, z: number): any {
  return scope.add(new oc.gp_Dir_4(x, y, z));
}

function vector(oc: any, scope: OcctScope, x: number, y: number, z: number): any {
  return scope.add(new oc.gp_Vec_4(x, y, z));
}

function cleanContour(points: { x: number; y: number }[]): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-5) out.push({ x: p.x, y: p.y });
  }
  if (out.length > 2 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= 1e-5) {
    out.pop();
  }
  return out;
}

function primitiveShape(oc: any, scope: OcctScope, item: Item): any {
  const primitive = item.primitive;
  if (!primitive) throw new Error('プリミティブデータがありません');
  const params = primitive.params;
  const make = (maker: any): any => {
    scope.add(maker);
    const shape = maker.Shape();
    scope.add(shape);
    return shape;
  };
  switch (primitive.type) {
    case 'box': {
      const w = params.width ?? 2;
      const h = params.height ?? 2;
      const d = params.depth ?? 2;
      return make(
        new oc.BRepPrimAPI_MakeBox_3(
          point(oc, scope, -w / 2, -h / 2, -d / 2),
          point(oc, scope, w / 2, h / 2, d / 2),
        ),
      );
    }
    case 'sphere': {
      const r = params.radius ?? 1;
      return make(new oc.BRepPrimAPI_MakeSphere_1(r));
    }
    case 'cylinder': {
      const rTop = params.radiusTop ?? 0.75;
      const rBottom = params.radiusBottom ?? 0.75;
      const h = params.height ?? 2;
      const ax = scope.add(
        new oc.gp_Ax2_3(point(oc, scope, 0, -h / 2, 0), direction(oc, scope, 0, 1, 0)),
      );
      if (Math.abs(rTop - rBottom) < 1e-9) {
        return make(new oc.BRepPrimAPI_MakeCylinder_3(ax, rBottom, h));
      }
      return make(new oc.BRepPrimAPI_MakeCone_3(ax, rBottom, rTop, h));
    }
    case 'cone': {
      const r = params.radius ?? 1;
      const h = params.height ?? 2;
      const ax = scope.add(
        new oc.gp_Ax2_3(point(oc, scope, 0, -h / 2, 0), direction(oc, scope, 0, 1, 0)),
      );
      return make(new oc.BRepPrimAPI_MakeCone_3(ax, r, 0, h));
    }
    case 'torus': {
      const r = params.radius ?? 1;
      const tube = params.tube ?? 0.4;
      const ax = scope.add(
        new oc.gp_Ax2_3(point(oc, scope, 0, 0, 0), direction(oc, scope, 0, 1, 0)),
      );
      return make(new oc.BRepPrimAPI_MakeTorus_5(ax, r, tube));
    }
    default:
      throw new Error(`OCCTで未対応のプリミティブ種別です: ${String(primitive.type)}`);
  }
}

function extrudeShape(oc: any, scope: OcctScope, item: Item): any {
  const ex = item.extrude;
  if (!ex) throw new Error('押し出しデータがありません');
  const pts = cleanContour(ex.points);
  if (pts.length < 3) throw new Error('押し出し輪郭の頂点が不足しています');
  const polygon = scope.add(new oc.BRepBuilderAPI_MakePolygon_1());
  for (const p of pts) {
    polygon.Add_1(point(oc, scope, p.x, 0, p.y));
  }
  polygon.Close();
  const wire = scope.add(polygon.Wire());
  const faceMaker = scope.add(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
  if (faceMaker.IsDone && !faceMaker.IsDone()) throw new Error('押し出しの基準面を生成できませんでした');
  const face = scope.add(faceMaker.Face());
  const depth = Math.max(ex.depth, 0.01);
  const prism = scope.add(new oc.BRepPrimAPI_MakePrism_1(face, vector(oc, scope, 0, depth, 0), true, true));
  if (prism.IsDone && !prism.IsDone()) throw new Error('押し出し形状を生成できませんでした');
  const shape = scope.add(prism.Shape());
  return shape;
}

function shapeToWorld(oc: any, scope: OcctScope, localShape: any, obj: THREE.Object3D): any {
  obj.updateMatrixWorld(true);
  const e = obj.matrixWorld.elements;
  const trsf = scope.add(new oc.gp_Trsf_1());
  trsf.SetValues(
    e[0], e[4], e[8], e[12],
    e[1], e[5], e[9], e[13],
    e[2], e[6], e[10], e[14],
  );
  const transform = scope.add(new oc.BRepBuilderAPI_Transform_2(localShape, trsf, true));
  const shape = scope.add(transform.Shape());
  return shape;
}

function readStepShape(oc: any, scope: OcctScope, stepText: string): any {
  // opencascade.js 1.1.1 の Standard_CString バインディングは長いパスで壊れるため、短い固定名を使う。
  oc.FS.writeFile('/i.step', stepText);
  try {
    const reader = scope.add(new oc.STEPControl_Reader_1());
    const status = reader.ReadFile('/i.step');
    if (status !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) {
      throw new Error('保存されたOCCT STEPデータを読み込めませんでした');
    }
    reader.TransferRoots();
    const shape = scope.add(reader.OneShape());
    if (!shape || (shape.IsNull && shape.IsNull())) throw new Error('STEPデータに形状が含まれていません');
    return shape;
  } catch (err) {
    if (err instanceof Error) throw err;
    throw new Error(`STEPの読込に失敗しました (${String(err)})`);
  } finally {
    try { oc.FS.unlink('/i.step'); } catch { /* ignore */ }
  }
}

function writeStep(oc: any, scope: OcctScope, shape: any): string {
  const writer = scope.add(new oc.STEPControl_Writer_1());
  const transferStatus = writer.Transfer(shape, oc.STEPControl_StepModelType.STEPControl_AsIs, true);
  if (transferStatus !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) {
    throw new Error('STEPへの変換に失敗しました');
  }
  const writeStatus = writer.Write('/o.step');
  if (writeStatus !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) {
    throw new Error('STEPファイルの書き出しに失敗しました');
  }
  try {
    try {
      return oc.FS.readFile('/o.step', { encoding: 'utf8' });
    } catch (err) {
      throw new Error(`STEP書出し後の読込に失敗しました (${err instanceof Error ? err.message : String(err)})`);
    }
  } finally {
    try { oc.FS.unlink('/o.step'); } catch { /* ignore */ }
  }
}

function itemToWorldShape(oc: any, scope: OcctScope, item: Item): any {
  let localShape: any;
  if (item.kind === 'brep') {
    if (!item.brep || !item.brep.step) throw new Error('B-repデータがありません');
    localShape = readStepShape(oc, scope, item.brep.step);
  } else if (item.kind === 'primitive') {
    localShape = primitiveShape(oc, scope, item);
  } else if (item.kind === 'extrude') {
    localShape = extrudeShape(oc, scope, item);
  } else {
    throw new Error('パイプはOCCT B-rep演算の対象外です');
  }
  return shapeToWorld(oc, scope, localShape, item.object);
}

function tessellate(oc: any, scope: OcctScope, shape: any): BrepMeshData {
  const mesher = scope.add(
    new oc.BRepMesh_IncrementalMesh_2(shape, MESH_LINEAR_DEFLECTION, false, MESH_ANGULAR_DEFLECTION, true),
  );
  if (mesher.IsDone && !mesher.IsDone()) throw new Error('OCCTのメッシュ生成に失敗しました');
  const positions: number[] = [];
  const indices: number[] = [];
  let vertexCount = 0;
  const explorer = scope.add(
    new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE),
  );
  while (explorer.More()) {
    const face = scope.add(oc.TopoDS.Face_1(explorer.Current()));
    const loc = scope.add(new oc.TopLoc_Location_1());
    const triHandle = oc.BRep_Tool.Triangulation(face, loc);
    if (triHandle && !triHandle.IsNull()) {
      const tri = triHandle.get();
      const nodeCount = tri.NbNodes();
      const triCount = tri.NbTriangles();
      let locationTransform: any = null;
      try {
        if (loc.IsIdentity && !loc.IsIdentity()) locationTransform = loc.Transformation();
      } catch { /* ignore non-identity location when unavailable */ }
      const base = vertexCount;
      for (let i = 1; i <= nodeCount; i++) {
        let p = tri.Node(i);
        if (locationTransform) {
          try { p = p.Transformed(locationTransform); } catch { /* keep local point */ }
        }
        positions.push(p.X(), p.Y(), p.Z());
      }
      for (let j = 1; j <= triCount; j++) {
        const t = tri.Triangle(j);
        indices.push(base + t.Value(1) - 1, base + t.Value(2) - 1, base + t.Value(3) - 1);
      }
      vertexCount += nodeCount;
    }
    explorer.Next();
  }
  if (positions.length === 0 || indices.length === 0) {
    throw new Error('OCCT形状から表示用メッシュを取得できませんでした');
  }
  return { positions, indices };
}

function resultFromShape(oc: any, scope: OcctScope, shape: any): BrepData {
  if (!shape || (shape.IsNull && shape.IsNull())) throw new Error('OCCTの演算結果が空です');
  const step = writeStep(oc, scope, shape);
  const mesh = tessellate(oc, scope, shape);
  return { step, mesh };
}

export async function occtBoolean(base: Item, tool: Item, op: OcctBooleanOp): Promise<BrepData> {
  const oc = await ensureOcct();
  const scope = new OcctScope();
  let stage = 'convert base';
  try {
    const s1 = itemToWorldShape(oc, scope, base);
    stage = 'convert tool';
    const s2 = itemToWorldShape(oc, scope, tool);
    stage = 'boolean';
    let maker: any;
    if (op === 'fuse') maker = new oc.BRepAlgoAPI_Fuse_3(s1, s2);
    else if (op === 'cut') maker = new oc.BRepAlgoAPI_Cut_3(s1, s2);
    else maker = new oc.BRepAlgoAPI_Common_3(s1, s2);
    scope.add(maker);
    if (maker.IsDone && !maker.IsDone()) throw new Error('OCCTブーリアン演算に失敗しました');
    const shape = scope.add(maker.Shape());
    stage = 'result';
    return resultFromShape(oc, scope, shape);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`OCCT ${op} (${stage}): ${reason}`);
  } finally {
    scope.dispose();
  }
}

function roundEdges(oc: any, scope: OcctScope, item: Item, radius: number, chamfer: boolean): BrepData {
  if (!Number.isFinite(radius) || radius <= 0) throw new Error('半径／距離は0より大きい値を指定してください');
  let stage = 'convert';
  try {
    const shape = itemToWorldShape(oc, scope, item);
    stage = 'create';
    const fillet = chamfer
      ? scope.add(new oc.BRepFilletAPI_MakeChamfer(shape))
      : scope.add(new oc.BRepFilletAPI_MakeFillet(shape, oc.ChFi3d_FilletShape.ChFi3d_Rational));
    stage = 'add edges';
    const explorer = scope.add(
      new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE),
    );
    let edges = 0;
    while (explorer.More()) {
      const edge = scope.add(oc.TopoDS.Edge_1(explorer.Current()));
      fillet.Add_2(radius, edge);
      edges++;
      explorer.Next();
    }
    if (edges === 0) throw new Error('処理対象の辺がありません');
    stage = 'build';
    fillet.Build();
    if (fillet.IsDone && !fillet.IsDone()) {
      throw new Error(
        chamfer
          ? '面取りの生成に失敗しました（距離が大きすぎる可能性があります）'
          : 'フィレットの生成に失敗しました（半径が大きすぎる可能性があります）',
      );
    }
    stage = 'shape';
    const result = scope.add(fillet.Shape());
    if (!result || (result.IsNull && result.IsNull())) {
      throw new Error(chamfer ? '面取り結果が空です' : 'フィレット結果が空です');
    }
    stage = 'result';
    return resultFromShape(oc, scope, result);
  } catch (err) {
    if (err instanceof Error) throw err;
    throw new Error(
      `${chamfer ? '面取り' : 'フィレット'}の生成に失敗しました（${stage}: 半径/距離が大きすぎるか、既に処理済みの辺が含まれています）`,
    );
  }
}

export async function occtFillet(item: Item, radius: number): Promise<BrepData> {
  const oc = await ensureOcct();
  const scope = new OcctScope();
  try {
    return roundEdges(oc, scope, item, radius, false);
  } finally {
    scope.dispose();
  }
}

export async function occtChamfer(item: Item, distance: number): Promise<BrepData> {
  const oc = await ensureOcct();
  const scope = new OcctScope();
  try {
    return roundEdges(oc, scope, item, distance, true);
  } finally {
    scope.dispose();
  }
}

export async function occtExportStep(item: Item): Promise<string> {
  if (item.kind === 'pipe') throw new Error('パイプはOCCT STEP出力の対象外です');
  if (item.kind === 'brep' && item.brep) {
    item.object.updateMatrixWorld(true);
    const e = item.object.matrixWorld.elements;
    const identity = e.every((v: number, i: number) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) < 1e-9);
    if (identity) return item.brep.step;
  }
  const oc = await ensureOcct();
  const scope = new OcctScope();
  try {
    const shape = itemToWorldShape(oc, scope, item);
    return writeStep(oc, scope, shape);
  } finally {
    scope.dispose();
  }
}

/** 選択中のB-rep形状をOCCTへ渡せるItem配列から探すための補助。 */
export function occtCandidateItems(excludeId?: string): Item[] {
  return store.items.filter((it) => it.id !== excludeId && it.kind !== 'pipe' && it.visible !== false);
}
