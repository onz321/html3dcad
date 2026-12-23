import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

let renderer: THREE.WebGLRenderer;
let scene: THREE.Scene;
export type SceneCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;
export type SceneAxis = 'x' | 'y' | 'z';

let perspCamera: THREE.PerspectiveCamera;
let orthoCamera: THREE.OrthographicCamera;
let camera: SceneCamera;
let orthoHeight = 12;
const cameraChangeListeners: ((cam: SceneCamera) => void)[] = [];
let orbit: OrbitControls;
let dragging = false;
let idleCursor = 'grab';

// ---- corner overlays (axis indicator + ViewCube) ----
let overlayCam: THREE.OrthographicCamera;
let axesScene: THREE.Scene;
let cubeScene: THREE.Scene;
interface CubeZone {
  key: string;
  /** 面は正射影の2Dビュー、辺・角は3Dの斜めビューへ移動する。 */
  kind: 'face' | 'edge' | 'corner';
  /** この面・辺・角をクリックしたときにカメラを置く方向（正規化済み）。 */
  dir: THREE.Vector3;
  highlight: THREE.Group;
}
let cubeHitBox: THREE.Mesh;
const cubeZones = new Map<string, CubeZone>();
let hoveredCubeZone: string | null = null;

// ---- camera tween ----
interface CameraAnim {
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  start: number;
  dur: number;
  near?: number;
  far?: number;
  /** true のとき、注視点のまわりを大円に沿って回る（視点プリセット用）。 */
  arc?: boolean;
}
let anim: CameraAnim | null = null;

const VIEWCUBE_SIZE = 152;
const VIEWCUBE_MARGIN = 14;
const AXES_SIZE = 92;

const ISO_DIR = new THREE.Vector3(1.1, 0.7, 1);

// ViewCube の当たり判定。面（ラベル）より少し外側の箱へレイを当て、
// 衝突点の正規化座標が端に近いほど「辺」「角」として扱う。
const CUBE_HIT_HALF = 0.962;
// 面の中央から外側へ 19% ずつの帯を「辺」、さらに角へかかる部分を「角」として扱う。
const CUBE_ZONE_THRESHOLD = 0.62;
const CUBE_HIGHLIGHT_RADIUS = 0.962;
const CUBE_ZONE_INNER = CUBE_ZONE_THRESHOLD * CUBE_HIT_HALF;
// オーバーレイの正射影範囲。どの向きでも当たり箱の角（半径 CUBE_HIT_HALF*√3）まで
// ViewCube の矩形内に収まるようにし、辺・角ゾーンが矩形の外へはみ出して押せなくなるのを防ぐ。
const OVERLAY_HALF = CUBE_HIT_HALF * Math.sqrt(3) * 1.08;
// 真上・真下は注視点からの向きを +Z へごく僅かだけ傾ける。
// up=(0,1,0) のまま特異点を避けつつ、画面上の向きを「右=+X／上=-Z（真上）」「右=+X／上=+Z（真下）」に固定する。
const POLE_EPS = 1e-5;

// ---- far rendering / adaptive framing ----
const SUN_DIR = new THREE.Vector3(14, 24, 12).normalize();
// 床は注視点へ追従させ、大きさもズームに合わせて拡縮する（updateGround）。
const GROUND_BASE = 1000;
let keyLight: THREE.DirectionalLight;
let gridHelper: THREE.GridHelper;
let groundMesh: THREE.Mesh;
let shadowPlaneMesh: THREE.Mesh;
/** 表示中の内容を包む球（遠方の物体もクリップせず、影・床・カメラ範囲を追従させる）。 */
const contentCenter = new THREE.Vector3(0, 0, 0);
let contentRadius = 10;

export function initScene(canvas: HTMLCanvasElement): void {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  scene = new THREE.Scene();
  scene.background = makeSkyTexture();

  perspCamera = new THREE.PerspectiveCamera(50, 1, 0.1, 2000);
  perspCamera.position.set(12, 10, 14);
  perspCamera.lookAt(0, 0, 0);
  orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 2000);
  camera = perspCamera;

  // ---- lighting (ライトモード：明るい床の照り返しを含めた自然な陰影) ----
  scene.add(new THREE.HemisphereLight(0xffffff, 0xcfd7e2, 0.72));
  scene.add(new THREE.AmbientLight(0xffffff, 0.22));
  keyLight = new THREE.DirectionalLight(0xffffff, 1.25);
  keyLight.position.copy(SUN_DIR).multiplyScalar(50);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.near = 0.5;
  keyLight.shadow.camera.far = 200;
  keyLight.shadow.camera.left = -60;
  keyLight.shadow.camera.right = 60;
  keyLight.shadow.camera.top = 60;
  keyLight.shadow.camera.bottom = -60;
  keyLight.shadow.bias = -0.0004;
  keyLight.shadow.normalBias = 0.02;
  scene.add(keyLight);
  scene.add(keyLight.target);
  // 逆側からのフィルライト（暗い面を作らず、どの向きでも面の形が読めるように）
  const fill = new THREE.DirectionalLight(0xe6f0ff, 0.45);
  fill.position.set(-11, 9, -10);
  scene.add(fill);
  const sideFill = new THREE.DirectionalLight(0xffffff, 0.18);
  sideFill.position.set(-6, 5, 12);
  scene.add(sideFill);

  // ---- ground plane (shadow catcher) ----
  // 床はライトモードの明るい面を保つため無照明の面にし、影だけ専用の面で重ねる。
  // 注視点へ追従させて拡縮するので、遠方でも床が途切れず深度精度も落ちにくい。
  groundMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(GROUND_BASE, GROUND_BASE),
    // 床は最背面なので深度書き込みせず、グリッドを深度競合なしで上に描く
    new THREE.MeshBasicMaterial({ color: 0xe7ecf3, depthWrite: false }),
  );
  groundMesh.rotation.x = -Math.PI / 2;
  groundMesh.position.y = 0;
  groundMesh.renderOrder = -20;
  scene.add(groundMesh);
  shadowPlaneMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(GROUND_BASE, GROUND_BASE),
    new THREE.ShadowMaterial({ color: 0x1b2a40, opacity: 0.22 }),
  );
  shadowPlaneMesh.rotation.x = -Math.PI / 2;
  shadowPlaneMesh.position.y = 0.004;
  shadowPlaneMesh.receiveShadow = true;
  scene.add(shadowPlaneMesh);

  // グリッドは毎フレーム、注視点へ追従させて刻み幅を可視高さに合わせる（updateGrid）。
  // 40単位のタイルを拡縮し、可視高さに応じて刻みを 1-2-5 系で切り替える。
  gridHelper = new THREE.GridHelper(40, 40, 0xbfc9d6, 0xbfc9d6);
  gridHelper.position.y = 0.01;
  gridHelper.renderOrder = -10;
  scene.add(gridHelper);

  const axes = new THREE.AxesHelper(4);
  scene.add(axes);

  orbit = new OrbitControls(camera, renderer.domElement);
  orbit.target.set(0, 0.5, 0);
  orbit.enableDamping = true;
  orbit.dampingFactor = 0.08;
  // 近接・遠方のどちらも扱えるよう、距離とズームの範囲を大きく取る（クリップ面は毎フレーム動的更新）。
  orbit.minDistance = 0.02;
  orbit.maxDistance = 1e8;
  orbit.minZoom = 0.01;
  orbit.maxZoom = 100;
  orbit.update();

  // 直感的なマウス割当: 左=回転, 中・右=パン, ホイール=ズーム
  orbit.mouseButtons = {
    LEFT: THREE.MOUSE.ROTATE,
    MIDDLE: THREE.MOUSE.PAN,
    RIGHT: THREE.MOUSE.PAN,
  };
  orbit.addEventListener('start', () => {
    dragging = true;
    renderer.domElement.style.cursor = 'grabbing';
  });
  orbit.addEventListener('end', () => {
    dragging = false;
    renderer.domElement.style.cursor = idleCursor;
  });
  // 2D正射影ビューで左ドラッグ回転を始めたら、透視3Dへ戻してそのまま回転を続ける
  orbit.addEventListener('change', handleOrbitChangeFor2DExit);
  renderer.domElement.style.cursor = idleCursor;
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (!dragging) updateViewCubeHover(e.clientX, e.clientY);
  });
  renderer.domElement.addEventListener('pointerleave', clearViewCubeHover);

  // Shift + 左ドラッグ = パン（トラックパッド・1ボタン環境向けの代替手段）
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Shift' && !e.repeat) orbit.mouseButtons.LEFT = THREE.MOUSE.PAN;
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Shift') orbit.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
  });
  window.addEventListener('blur', () => {
    orbit.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
  });

  initOverlays();

  resize();
  window.addEventListener('resize', resize);
  document.body.dataset.viewMode = 'persp3d';
}

/** OrbitControls.state: 0 = 左ドラッグの回転（ROTATE）。 */
const ORBIT_STATE_ROTATE = 0;

function handleOrbitChangeFor2DExit(): void {
  if (camera !== orthoCamera) return;
  // 左ドラッグ回転のときだけ。クリックだけ・パン・ホイールズームでは2D正射影のまま。
  // OrbitControls の state は型定義に無いが実行時は公開プロパティ（0=ROTATE, 2=PAN など）。
  const orbitState = (orbit as unknown as { state?: number }).state;
  if (orbitState !== ORBIT_STATE_ROTATE) return;
  // 現在の向きを保ったまま透視カメラへ切り替え、残りのドラッグ回転はOrbitControlsが継続する
  exit2DTo3D();
}

function makeSkyTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, '#f8fafc');
  g.addColorStop(0.55, '#eef2f7');
  g.addColorStop(1, '#e1e7ef');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const AXIS_NAMES = ['x', 'y', 'z'] as const;

function axisKey(axis: number, sign: number): string {
  return `${AXIS_NAMES[axis]}${sign > 0 ? '+' : '-'}`;
}

/** ViewCube のハイライト用の1枚の四角形を、指定した面の上へ張る。 */
function addZoneQuad(
  group: THREE.Group,
  fixedAxis: number,
  fixedCoord: number,
  axisA: number, a0: number, a1: number,
  axisB: number, b0: number, b1: number,
  material: THREE.Material,
): void {
  const corners: [number, number][] = [[a0, b0], [a1, b0], [a1, b1], [a0, b1]];
  const positions: number[] = [];
  for (const [a, b] of corners) {
    const p = [0, 0, 0];
    p[fixedAxis] = fixedCoord;
    p[axisA] = a;
    p[axisB] = b;
    positions.push(p[0], p[1], p[2]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 2;
  group.add(mesh);
}

function initOverlays(): void {
  overlayCam = new THREE.OrthographicCamera(-OVERLAY_HALF, OVERLAY_HALF, OVERLAY_HALF, -OVERLAY_HALF, 0.1, 20);
  overlayCam.position.set(0, 0, 5);

  // 軸インジケータ（左下）— 背景なしでビューポート上に重ねる
  axesScene = new THREE.Scene();
  const axesGroup = new THREE.Group();
  // オーバーレイ範囲を広げた分、軸インジケータは拡大して従来と同じ見た目に保つ
  axesGroup.scale.setScalar(OVERLAY_HALF / 1.35);
  axesGroup.add(new THREE.AxesHelper(1.15));
  axesScene.add(axesGroup);

  // ViewCube（右上）— ライトモードに合わせた明るい筐体と濃いラベル
  cubeScene = new THREE.Scene();
  cubeScene.add(new THREE.AmbientLight(0xffffff, 1.15));
  const keyLight = new THREE.DirectionalLight(0xffffff, 1.6);
  keyLight.position.set(2.5, 4, 3.5);
  cubeScene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0xe8f1ff, 0.7);
  fillLight.position.set(-3, 1.2, -3);
  cubeScene.add(fillLight);
  const rimLight = new THREE.DirectionalLight(0xffffff, 0.5);
  rimLight.position.set(0, -3, 1.5);
  cubeScene.add(rimLight);

  const cube = new THREE.Group();
  const body = new THREE.Mesh(
    new RoundedBoxGeometry(1.9, 1.9, 1.9, 5, 0.16),
    new THREE.MeshStandardMaterial({ color: 0xb0bfd0, roughness: 0.56, metalness: 0.1 }),
  );
  cube.add(body);

  // 面・辺・角を判定するための不可視の当たり箱（面ラベルより少し外側）
  cubeHitBox = new THREE.Mesh(
    new THREE.BoxGeometry(CUBE_HIT_HALF * 2, CUBE_HIT_HALF * 2, CUBE_HIT_HALF * 2),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  cubeHitBox.visible = false;
  cube.add(cubeHitBox);

  interface FaceDef {
    normal: THREE.Vector3;
    up: THREE.Vector3;
    label: string;
  }
  const faceDefs: FaceDef[] = [
    { normal: new THREE.Vector3(0, 0, 1), up: new THREE.Vector3(0, 1, 0), label: '前' },
    { normal: new THREE.Vector3(0, 0, -1), up: new THREE.Vector3(0, 1, 0), label: '後' },
    { normal: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 1, 0), label: '右' },
    { normal: new THREE.Vector3(-1, 0, 0), up: new THREE.Vector3(0, 1, 0), label: '左' },
    { normal: new THREE.Vector3(0, 1, 0), up: new THREE.Vector3(0, 0, -1), label: '上' },
    { normal: new THREE.Vector3(0, -1, 0), up: new THREE.Vector3(0, 0, 1), label: '下' },
  ];
  const labelGeo = new THREE.PlaneGeometry(1.84, 1.84);
  // 面のハイライトは中央の角丸矩形。辺は帯、角は3面にまたがる角片で示す。
  const faceHlGeo = new THREE.PlaneGeometry(
    (CUBE_ZONE_INNER * 2) / 0.90625,
    (CUBE_ZONE_INNER * 2) / 0.90625,
  );
  const faceHlMat = new THREE.MeshBasicMaterial({
    map: makeRoundedRectTexture(),
    color: 0x2384e8,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const stripHlMat = new THREE.MeshBasicMaterial({
    color: 0x2384e8,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const addZone = (key: string, kind: CubeZone['kind'], dir: THREE.Vector3, group: THREE.Group): void => {
    group.visible = false;
    cube.add(group);
    cubeZones.set(key, { key, kind, dir: dir.clone().normalize(), highlight: group });
  };

  // 面ゾーン（6面）
  for (const def of faceDefs) {
    const normal = def.normal.clone();
    const up = def.up.clone();
    const right = new THREE.Vector3().crossVectors(up, normal).normalize();
    const quat = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, normal));

    const face = new THREE.Mesh(
      labelGeo,
      new THREE.MeshBasicMaterial({
        map: makeFaceLabelTexture(def.label),
        transparent: true,
        depthWrite: false,
        side: THREE.FrontSide,
      }),
    );
    face.quaternion.copy(quat);
    face.position.copy(normal).multiplyScalar(0.956);
    face.renderOrder = 3;
    cube.add(face);

    const highlight = new THREE.Mesh(faceHlGeo, faceHlMat);
    highlight.quaternion.copy(quat);
    highlight.position.copy(normal).multiplyScalar(CUBE_HIGHLIGHT_RADIUS);
    highlight.renderOrder = 2;
    const group = new THREE.Group();
    group.add(highlight);
    const faceKey = [0, 1, 2]
      .filter((i) => Math.abs(normal.getComponent(i)) > 0.5)
      .map((i) => axisKey(i, Math.sign(normal.getComponent(i))))
      .join('');
    addZone(faceKey, 'face', normal, group);
  }

  // 辺ゾーン（12本）: 隣り合う2面の縁に沿って細長い帯を張る
  for (let along = 0; along < 3; along++) {
    const [a, b] = [0, 1, 2].filter((i) => i !== along);
    for (const sa of [1, -1]) {
      for (const sb of [1, -1]) {
        const group = new THREE.Group();
        addZoneQuad(
          group, a, sa * CUBE_HIGHLIGHT_RADIUS, along, -CUBE_HIGHLIGHT_RADIUS, CUBE_HIGHLIGHT_RADIUS,
          b, sb * CUBE_ZONE_INNER, sb * CUBE_HIGHLIGHT_RADIUS, stripHlMat,
        );
        addZoneQuad(
          group, b, sb * CUBE_HIGHLIGHT_RADIUS, along, -CUBE_HIGHLIGHT_RADIUS, CUBE_HIGHLIGHT_RADIUS,
          a, sa * CUBE_ZONE_INNER, sa * CUBE_HIGHLIGHT_RADIUS, stripHlMat,
        );
        const dir = new THREE.Vector3();
        dir.setComponent(a, sa);
        dir.setComponent(b, sb);
        addZone(axisKey(a, sa) + axisKey(b, sb), 'edge', dir, group);
      }
    }
  }

  // 角ゾーン（8個）: 角に接する3面それぞれへ小さな角片を張る
  for (const sx of [1, -1]) {
    for (const sy of [1, -1]) {
      for (const sz of [1, -1]) {
        const group = new THREE.Group();
        addZoneQuad(
          group, 0, sx * CUBE_HIGHLIGHT_RADIUS, 1, sy * CUBE_ZONE_INNER, sy * CUBE_HIGHLIGHT_RADIUS,
          2, sz * CUBE_ZONE_INNER, sz * CUBE_HIGHLIGHT_RADIUS, stripHlMat,
        );
        addZoneQuad(
          group, 1, sy * CUBE_HIGHLIGHT_RADIUS, 0, sx * CUBE_ZONE_INNER, sx * CUBE_HIGHLIGHT_RADIUS,
          2, sz * CUBE_ZONE_INNER, sz * CUBE_HIGHLIGHT_RADIUS, stripHlMat,
        );
        addZoneQuad(
          group, 2, sz * CUBE_HIGHLIGHT_RADIUS, 0, sx * CUBE_ZONE_INNER, sx * CUBE_HIGHLIGHT_RADIUS,
          1, sy * CUBE_ZONE_INNER, sy * CUBE_HIGHLIGHT_RADIUS, stripHlMat,
        );
        addZone(
          axisKey(0, sx) + axisKey(1, sy) + axisKey(2, sz),
          'corner',
          new THREE.Vector3(sx, sy, sz),
          group,
        );
      }
    }
  }

  cubeScene.add(cube);
  cube.updateMatrixWorld(true);
}


function makeFaceLabelTexture(text: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 256);
  ctx.beginPath();
  ctx.roundRect(8, 8, 240, 240, 36);
  ctx.fillStyle = 'rgba(255,255,255,0.34)';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(24,43,68,0.22)';
  ctx.stroke();
  ctx.font = '700 112px "Segoe UI", "Yu Gothic UI", "Hiragino Kaku Gothic ProN", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#162433';
  ctx.fillText(text, 128, 134);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

function makeRoundedRectTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);
  ctx.beginPath();
  ctx.roundRect(6, 6, 116, 116, 26);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function resize(): void {
  const wrap = renderer.domElement.parentElement;
  if (!wrap) return;
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  renderer.setSize(w, h, false);
  updateCameraProjection(w, h);
}

function updateCameraProjection(w: number, h: number): void {
  if (w <= 0 || h <= 0) return;
  const aspect = w / h;
  if (camera === perspCamera) {
    perspCamera.aspect = aspect;
    perspCamera.updateProjectionMatrix();
  } else {
    const halfH = orthoHeight / 2;
    orthoCamera.top = halfH;
    orthoCamera.bottom = -halfH;
    orthoCamera.left = -halfH * aspect;
    orthoCamera.right = halfH * aspect;
    orthoCamera.updateProjectionMatrix();
  }
}

function syncProjectionToViewport(): void {
  const wrap = renderer.domElement.parentElement;
  updateCameraProjection(
    wrap ? wrap.clientWidth : renderer.domElement.clientWidth,
    wrap ? wrap.clientHeight : renderer.domElement.clientHeight,
  );
}

function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
}

function viewCubeRect(): { x: number; y: number; w: number; h: number } {
  const w = renderer.domElement.clientWidth;
  return { x: w - VIEWCUBE_SIZE - VIEWCUBE_MARGIN, y: VIEWCUBE_MARGIN, w: VIEWCUBE_SIZE, h: VIEWCUBE_SIZE };
}

function axesRect(): { x: number; y: number; w: number; h: number } {
  const h = renderer.domElement.clientHeight;
  return { x: VIEWCUBE_MARGIN, y: h - AXES_SIZE - VIEWCUBE_MARGIN, w: AXES_SIZE, h: AXES_SIZE };
}

function inRect(x: number, y: number, r: { x: number; y: number; w: number; h: number }): boolean {
  const withinX = x >= r.x && x <= r.x + r.w;
  const withinY = y >= r.y && y <= r.y + r.h;
  return withinX && withinY;
}

/** 軸インジケータ／ViewCube のどちらかの上か。 */
export function isInOverlay(clientX: number, clientY: number): boolean {
  const r = renderer.domElement.getBoundingClientRect();
  const x = clientX - r.left;
  const y = clientY - r.top;
  return inRect(x, y, axesRect()) || inRect(x, y, viewCubeRect());
}

function updateOverlayCamera(): void {
  overlayCam.quaternion.copy(camera.quaternion);
  overlayCam.position.set(0, 0, 5).applyQuaternion(overlayCam.quaternion);
  overlayCam.updateMatrixWorld(true);
}

function rayFromViewCube(clientX: number, clientY: number): THREE.Raycaster {
  const r = renderer.domElement.getBoundingClientRect();
  const rect = viewCubeRect();
  const nx = ((clientX - r.left - rect.x) / rect.w) * 2 - 1;
  const ny = -(((clientY - r.top - rect.y) / rect.h) * 2 - 1);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(nx, ny), overlayCam);
  return ray;
}

/**
 * ポインタ位置の ViewCube ゾーン（面・辺・角）を返す。
 * レイと当たり箱の交点を正規化し、端に近い軸を2本なら「辺」、3本なら「角」と判定する。
 */
function pickCubeZone(clientX: number, clientY: number): CubeZone | null {
  updateOverlayCamera();
  const ray = rayFromViewCube(clientX, clientY);
  cubeHitBox.updateWorldMatrix(true, false);
  const hits = ray.intersectObject(cubeHitBox, false);
  if (hits.length === 0) return null;
  const p = hits[0].point;
  const n = [p.x / CUBE_HIT_HALF, p.y / CUBE_HIT_HALF, p.z / CUBE_HIT_HALF];
  let active = [0, 1, 2].filter((i) => Math.abs(n[i]) >= CUBE_ZONE_THRESHOLD);
  if (active.length === 0) {
    // 箱のいずれかの面には必ず当たるため通常ここへは来ないが、念のため最も外側の軸を使う
    let maxAxis = 0;
    for (let i = 1; i < 3; i++) if (Math.abs(n[i]) > Math.abs(n[maxAxis])) maxAxis = i;
    active = [maxAxis];
  }
  active.sort((a, b) => a - b);
  const key = active.map((i) => axisKey(i, n[i] >= 0 ? 1 : -1)).join('');
  return cubeZones.get(key) ?? null;
}

function setHoveredCubeZone(key: string | null): void {
  if (hoveredCubeZone === key) return;
  if (hoveredCubeZone) {
    const prev = cubeZones.get(hoveredCubeZone);
    if (prev) prev.highlight.visible = false;
  }
  hoveredCubeZone = key;
  if (key) {
    const zone = cubeZones.get(key);
    if (zone) zone.highlight.visible = true;
  }
}

function clearViewCubeHover(): void {
  setHoveredCubeZone(null);
}

export function updateViewCubeHover(clientX: number, clientY: number): void {
  if (!isInViewCube(clientX, clientY)) {
    clearViewCubeHover();
    return;
  }
  setHoveredCubeZone(pickCubeZone(clientX, clientY)?.key ?? null);
}

function renderOverlays(): void {
  const w = renderer.domElement.clientWidth;
  const h = renderer.domElement.clientHeight;
  updateOverlayCamera();
  renderer.setScissorTest(true);

  const ra = axesRect();
  const raY = h - (ra.y + ra.h);
  renderer.setViewport(ra.x, raY, ra.w, ra.h);
  renderer.setScissor(ra.x, raY, ra.w, ra.h);
  renderer.clearDepth();
  renderer.render(axesScene, overlayCam);

  const rc = viewCubeRect();
  const rcY = h - (rc.y + rc.h);
  renderer.setViewport(rc.x, rcY, rc.w, rc.h);
  renderer.setScissor(rc.x, rcY, rc.w, rc.h);
  renderer.clearDepth();
  renderer.render(cubeScene, overlayCam);

  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, w, h);
}

/** 内容の球（中心・半径）へ向けて太陽ライトと影の範囲を合わせる。遠方の物体でも影が切れない。 */
function applyLightingBounds(): void {
  if (!keyLight) return;
  const range = Math.max(60, contentRadius * 1.25);
  const cam = keyLight.shadow.camera;
  cam.left = -range;
  cam.right = range;
  cam.top = range;
  cam.bottom = -range;
  const dist = Math.max(50, contentRadius * 2 + 30);
  keyLight.position.copy(contentCenter).addScaledVector(SUN_DIR, dist);
  keyLight.target.position.copy(contentCenter);
  keyLight.target.updateMatrixWorld(true);
  cam.near = Math.max(0.5, dist - contentRadius * 2.5 - 20);
  cam.far = dist + contentRadius * 3 + 100;
  cam.updateProjectionMatrix();
}

/**
 * 表示中オブジェクトの外接球を更新する。
 * カメラのクリップ面・影の範囲・地面の追従に使い、遠く離れた物体でも正しく描画できるようにする。
 */
export function updateContentBounds(objects: THREE.Object3D[]): void {
  const box = new THREE.Box3();
  for (const o of objects) {
    if (!o) continue;
    o.updateMatrixWorld(true);
    box.expandByObject(o);
  }
  const nextCenter = new THREE.Vector3();
  let nextRadius: number;
  if (box.isEmpty()) {
    nextCenter.set(0, 0, 0);
    nextRadius = 10;
  } else {
    box.getCenter(nextCenter);
    const size = box.getSize(new THREE.Vector3());
    nextRadius = Math.max(size.length() / 2, 0.25);
  }
  if (nextCenter.distanceToSquared(contentCenter) < 1e-8 && Math.abs(nextRadius - contentRadius) < 1e-4) return;
  contentCenter.copy(nextCenter);
  contentRadius = nextRadius;
  applyLightingBounds();
}

/**
 * カメラの near/far を注視点距離と内容の広がりに合わせて毎フレーム更新する。
 * 固定の far=2000 や maxDistance=400 に縛られず、遠方の物体・広いシーン・近接ズームのどれでも切れない。
 */
function updateCameraClip(): void {
  if (camera === perspCamera) {
    const dist = Math.max(perspCamera.position.distanceTo(orbit.target), 1e-4);
    const dCenter = perspCamera.position.distanceTo(contentCenter);
    const near = Math.max(dist / 200, 0.001);
    const far = Math.max(dist * 100, 100, dCenter + contentRadius * 2 + 10);
    if (perspCamera.near !== near || perspCamera.far !== far) {
      perspCamera.near = near;
      perspCamera.far = far;
      perspCamera.updateProjectionMatrix();
    }
    return;
  }
  // 正射影: 距離は見た目に影響しないので、内容と可視高さを包む位置へカメラを置き、near/farを締める。
  const dir = orthoCamera.position.clone().sub(orbit.target);
  if (dir.lengthSq() < 1e-12) dir.set(0, 0, 1);
  else dir.normalize();
  const visibleH = orthoVisibleHeight();
  const desiredDist = Math.max(100, contentRadius * 2 + 100, visibleH * 2 + 100);
  orthoCamera.position.copy(orbit.target).addScaledVector(dir, desiredDist);
  const dCenter = orthoCamera.position.distanceTo(contentCenter);
  const near = Math.max(0.01, Math.min(desiredDist, dCenter) - contentRadius - 100);
  const far = Math.max(
    desiredDist + contentRadius * 2 + 200,
    dCenter + contentRadius * 2 + 100,
    desiredDist + 5000,
  );
  if (orthoCamera.near !== near || orthoCamera.far !== far) {
    orthoCamera.near = near;
    orthoCamera.far = far;
    orthoCamera.updateProjectionMatrix();
  }
}

/** グリッドを注視点へ追従させ、可視高さに合わせて刻みを 1-2-5 系で切り替える。 */
function updateGrid(): void {
  if (!gridHelper) return;
  const dist = Math.max(camera.position.distanceTo(orbit.target), 1e-4);
  const visibleH = camera === orthoCamera ? orthoVisibleHeight() : 2 * dist * getFovTanHalf();
  const raw = Math.max(visibleH / 25, 1e-6);
  const base = Math.pow(10, Math.floor(Math.log10(raw)));
  const mant = raw / base;
  const step = base * (mant < 1.5 ? 1 : mant < 3.5 ? 2 : mant < 7 ? 5 : 10);
  if (gridHelper.scale.x !== step) gridHelper.scale.set(step, 1, step);
  // カメラが遠いほど深度バッファの分解能が粗くなるため、床との高さ差も距離に応じて確保する
  const lift = Math.max(0.01, dist * 2e-4);
  gridHelper.position.set(
    Math.round(orbit.target.x / step) * step,
    lift,
    Math.round(orbit.target.z / step) * step,
  );
}

/** 床と影面を注視点へ追従させ、遠方でも途切れず深度精度も保てる大きさへ拡縮する。 */
function updateGround(): void {
  if (!groundMesh || !shadowPlaneMesh) return;
  const dist = Math.max(camera.position.distanceTo(orbit.target), 0.001);
  // 既定付近では従来より十分広く、遠方・ズームアウト時は視界を覆うだけ広げる
  const coverage = Math.max(500, dist * 60 + contentRadius * 12);
  const scale = coverage / (GROUND_BASE / 2);
  for (const m of [groundMesh, shadowPlaneMesh]) {
    m.scale.setScalar(scale);
    m.position.x = orbit.target.x;
    m.position.z = orbit.target.z;
  }
  shadowPlaneMesh.position.y = Math.max(0.004, dist * 1e-4);
}

export function render(): void {
  if (anim) {
    const t = Math.min(1, (performance.now() - anim.start) / anim.dur);
    const k = easeInOut(t);
    if (anim.arc) {
      // 視点プリセット: 注視点からの距離を保ち、方向だけを大円に沿って回す
      const fromOff = anim.fromPos.clone().sub(anim.fromTarget);
      const toOff = anim.toPos.clone().sub(anim.toTarget);
      const rFrom = fromOff.length();
      const rTo = toOff.length();
      if (rFrom > 1e-6 && rTo > 1e-6) {
        const fromDir = fromOff.divideScalar(rFrom);
        const toDir = toOff.divideScalar(rTo);
        const q = new THREE.Quaternion().setFromUnitVectors(fromDir, toDir);
        const step = new THREE.Quaternion().slerp(q, k);
        const dir = fromDir.clone().applyQuaternion(step);
        orbit.target.copy(anim.toTarget);
        camera.position.copy(anim.toTarget).addScaledVector(dir, rFrom + (rTo - rFrom) * k);
      } else {
        camera.position.lerpVectors(anim.fromPos, anim.toPos, k);
        orbit.target.lerpVectors(anim.fromTarget, anim.toTarget, k);
      }
    } else {
      camera.position.lerpVectors(anim.fromPos, anim.toPos, k);
      orbit.target.lerpVectors(anim.fromTarget, anim.toTarget, k);
    }
    if (t >= 1) {
      if (anim.near) camera.near = anim.near;
      if (anim.far) camera.far = anim.far;
      camera.updateProjectionMatrix();
      anim = null;
    }
  }
  orbit.update();
  updateCameraClip();
  updateGrid();
  updateGround();
  renderer.autoClear = true;
  renderer.render(scene, camera);
  renderer.autoClear = false;
  renderOverlays();
  renderer.autoClear = true;
}

export function getScene(): THREE.Scene {
  return scene;
}

export function getCamera(): SceneCamera {
  return camera;
}

export function getRenderer(): THREE.WebGLRenderer {
  return renderer;
}

export function getOrbit(): OrbitControls {
  return orbit;
}

/** 透視カメラの FOV 半分の tan。FOV 変更時に換算が一括で追従するようここへ集約する。 */
export function getFovTanHalf(): number {
  return Math.tan(THREE.MathUtils.degToRad(perspCamera.fov / 2));
}

function orthoVisibleHeight(): number {
  return orthoHeight / Math.max(orthoCamera.zoom, 1e-6);
}

function distanceForVisibleHeight(visibleH: number): number {
  return visibleH / (2 * getFovTanHalf());
}

/** 透視／正射のどちらでも、現在の見え方に相当するカメラ距離（スナップ強度などに使用）。 */
export function getViewDistance(): number {
  if (camera === orthoCamera) return distanceForVisibleHeight(orthoVisibleHeight());
  return Math.max(perspCamera.position.distanceTo(orbit.target), 0.1);
}

/** カメラ（透視／正射）が切り替わったときに通知する。 */
export function onSceneCameraChange(cb: (cam: SceneCamera) => void): void {
  cameraChangeListeners.push(cb);
}

function notifyCameraChange(): void {
  for (const cb of cameraChangeListeners) cb(camera);
}

function notifyViewModeChanged(): void {
  document.body.dataset.viewMode = camera === orthoCamera ? 'ortho2d' : 'persp3d';
  window.dispatchEvent(new CustomEvent('cad-view-mode'));
}

/** 現在が2D（正射影）表示かどうか。 */
export function is2DView(): boolean {
  return camera === orthoCamera;
}

/**
 * 2D表示で奥行きとして扱う軸。
 * 透視3D表示では null（全3軸が対象）。2D表示では視線に最も近い軸を奥行きとして除外する。
 */
function depthAxisForView(): SceneAxis | null {
  if (camera !== orthoCamera) return null;
  const dir = orthoCamera.getWorldDirection(new THREE.Vector3());
  const ax = Math.abs(dir.x);
  const ay = Math.abs(dir.y);
  const az = Math.abs(dir.z);
  if (ax >= ay && ax >= az) return 'x';
  if (ay >= ax && ay >= az) return 'y';
  return 'z';
}

/** 距離調整で扱う軸。2D表示では奥行き軸を除いた2軸だけを返す。 */
export function getVisibleGapAxes(): SceneAxis[] {
  const depth = depthAxisForView();
  return (['x', 'y', 'z'] as SceneAxis[]).filter((a) => a !== depth);
}

/**
 * ViewCube の面（前・後・左・右・上・下）から、その面に正対する2D（正射影・オルソ）ビューへ切り替える。
 * 透視による奥行きの大小関係がなくなり、画面内の2軸だけで表示・距離調整できる。
 * 真上・真下は注視点から +Z へごく僅かに傾けて特異点を避け、画面の向きを固定する。
 */
export function setOrthoFaceView(normal: THREE.Vector3): void {
  anim = null;
  flushOrbitInertia();
  const target = orbit.target.clone();
  const dir = normal.clone().normalize();
  if (Math.abs(dir.y) > 0.999) {
    dir.set(0, Math.sign(dir.y), POLE_EPS).normalize();
  }
  if (camera !== orthoCamera) {
    const dist = Math.max(perspCamera.position.distanceTo(target), 0.5);
    orthoHeight = 2 * dist * getFovTanHalf();
    orthoCamera.position.copy(perspCamera.position);
    orthoCamera.up.set(0, 1, 0);
    orthoCamera.near = 0.01;
    orthoCamera.far = 2000;
    orthoCamera.zoom = 1;
    camera = orthoCamera;
    syncProjectionToViewport();
    orbit.object = orthoCamera;
    notifyCameraChange();
  }
  orthoCamera.position.copy(target).addScaledVector(dir, 100);
  orthoCamera.up.set(0, 1, 0);
  orbit.target.copy(target);
  orbit.update();
  notifyViewModeChanged();
}

function exit2DTo3D(): void {
  if (camera !== orthoCamera) return;
  anim = null;
  const target = orbit.target.clone();
  const dir = orthoCamera.position.clone().sub(target).normalize();
  const dist = Math.max(distanceForVisibleHeight(orthoVisibleHeight()), 0.5);
  perspCamera.position.copy(target).addScaledVector(dir, dist);
  perspCamera.up.set(0, 1, 0);
  perspCamera.near = Math.max(dist / 100, 0.01);
  perspCamera.far = Math.max(dist * 100, 100);
  camera = perspCamera;
  syncProjectionToViewport();
  orbit.object = perspCamera;
  orbit.update();
  notifyCameraChange();
  notifyViewModeChanged();
}

export function setViewportCursor(cursor: string): void {
  renderer.domElement.style.cursor = cursor;
}

export function setIdleCursor(cursor: string): void {
  idleCursor = cursor;
  if (!dragging) renderer.domElement.style.cursor = cursor;
}

export function resetViewportCursor(): void {
  if (!dragging) renderer.domElement.style.cursor = idleCursor;
}

export function isOrbiting(): boolean {
  return dragging;
}

/** OrbitControls に残っているドラッグ慣性・ズーム慣性をここで消費しきる。 */
function flushOrbitInertia(): void {
  const wasDamping = orbit.enableDamping;
  orbit.enableDamping = false;
  orbit.update();
  orbit.enableDamping = wasDamping;
}

function animateCamera(toPos: THREE.Vector3, toTarget: THREE.Vector3, dur = 350, arc = false): void {
  anim = {
    fromPos: camera.position.clone(),
    toPos: toPos.clone(),
    fromTarget: orbit.target.clone(),
    toTarget: toTarget.clone(),
    start: performance.now(),
    dur,
    arc,
  };
}

/** 視線方向（world）へカメラを向ける（ViewCube 用）。 */
export function setView(dir: THREE.Vector3): void {
  // 直前のドラッグ慣性が残っていると、プリセット到着後に「若干回転」するため先に消化する
  flushOrbitInertia();
  const dist = Math.max(camera.position.distanceTo(orbit.target), 0.5);
  const d = dir.clone().normalize();
  if (Math.abs(d.y) > 0.999) {
    // 真上・真下: X 成分を 0 に保ち +Z へごく僅かに傾ける。
    // これで真上は「右=+X・上=-Z」、真下は「右=+X・上=+Z」のきれいな軸ビューになる。
    d.set(0, Math.sign(d.y), POLE_EPS).normalize();
  }
  animateCamera(orbit.target.clone().addScaledVector(d, dist), orbit.target.clone(), 380, true);
}

/** アイソメトリック視点へ。 */
export function homeView(): void {
  exit2DTo3D();
  setView(ISO_DIR);
}

interface Frame {
  pos: THREE.Vector3;
  target: THREE.Vector3;
  radius: number;
  near: number;
  far: number;
}

function computeFrame(objects: THREE.Object3D[], dir: THREE.Vector3): Frame | null {
  if (objects.length === 0) return null;
  const box = new THREE.Box3();
  for (const o of objects) {
    o.updateMatrixWorld(true);
    box.expandByObject(o);
  }
  if (box.isEmpty()) return null;
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  // 外接球の半径（半対角）を基準に余裕をもって収める。従来の「最大辺×1.9」は
  // 立方体の角が画面端で切れることがあった。
  const radius = Math.max(size.length() / 2, 0.001);
  const pos = center.clone().addScaledVector(dir.clone().normalize(), radius * 2.4);
  return {
    pos,
    target: center,
    radius,
    near: Math.max(radius / 1000, 0.01),
    far: Math.max(radius * 100, 100),
  };
}

/** 全オブジェクトが収まる位置へ（アニメーション）。 */
export function zoomFit(objects: THREE.Object3D[], animated = true): void {
  if (animated) flushOrbitInertia();
  if (camera === orthoCamera) {
    const dir = orthoCamera.position.clone().sub(orbit.target).normalize();
    const frame = computeFrame(objects, dir);
    if (!frame) return;
    anim = null;
    orthoHeight = frame.radius * 1.6;
    orthoCamera.zoom = 1;
    orthoCamera.position.copy(frame.target).addScaledVector(dir, 100);
    orthoCamera.near = 0.01;
    orthoCamera.far = 2000;
    orbit.target.copy(frame.target);
    syncProjectionToViewport();
    orbit.update();
    return;
  }
  const frame = computeFrame(objects, ISO_DIR);
  if (!frame) return;
  if (animated) {
    anim = {
      fromPos: camera.position.clone(),
      toPos: frame.pos,
      fromTarget: orbit.target.clone(),
      toTarget: frame.target,
      start: performance.now(),
      dur: 420,
      near: frame.near,
      far: frame.far,
    };
  } else {
    camera.position.copy(frame.pos);
    orbit.target.copy(frame.target);
    camera.near = frame.near;
    camera.far = frame.far;
    camera.updateProjectionMatrix();
    orbit.update();
  }
}

/** 即時フレーム（読み込み・インポート時用）。 */
export function frameScene(objects: THREE.Object3D[]): void {
  zoomFit(objects, false);
}

export function isInViewCube(clientX: number, clientY: number): boolean {
  const r = renderer.domElement.getBoundingClientRect();
  const x = clientX - r.left;
  const y = clientY - r.top;
  return inRect(x, y, viewCubeRect());
}

export function handleViewCubeClick(clientX: number, clientY: number): boolean {
  const zone = pickCubeZone(clientX, clientY);
  if (!zone) return false;
  const dir = zone.dir.clone();
  clearViewCubeHover();
  if (zone.kind === 'face') {
    // 6面すべてを正射影の2Dビューへ（右／左専用ボタンは廃止し、Cubeへ統合）
    setOrthoFaceView(dir);
    return true;
  }
  // 辺・角は3Dの斜めビュー（現在2Dなら透視3Dへ戻してから回り込む）
  exit2DTo3D();
  setView(dir);
  return true;
}

export function exportPNG(): void {
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = url;
  a.download = `cad-${Date.now()}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
