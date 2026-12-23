import * as THREE from 'three';
import { getCamera, getRenderer } from './scene';
import { measureGap } from './gap';

export type DimensionAxis = 'x' | 'y' | 'z';

interface GapAnnotation {
  a: THREE.Object3D;
  b: THREE.Object3D;
  axis: DimensionAxis;
}

let current: GapAnnotation | null = null;
let svg: SVGSVGElement | null = null;
let lastMarkup = '';

// ライトモードの明るい床・グリッド上でも沈まない濃い青
const DIM_COLOR = '#0f5cad';
const ARROW_LEN = 8;
const ARROW_HALF = 3.2;
const LABEL_CHAR_W = 7.6;
const LABEL_HEIGHT = 20;

type Pt = { x: number; y: number };

const f = (n: number): string => n.toFixed(2);

function midpoint(a: Pt, b: Pt): Pt {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function ensureSvg(): SVGSVGElement | null {
  if (svg && svg.isConnected) return svg;
  svg = document.getElementById('dimension-layer') as SVGSVGElement | null;
  return svg;
}

function clearMarkup(s: SVGSVGElement | null): void {
  if (s && lastMarkup !== '') {
    s.innerHTML = '';
    lastMarkup = '';
  }
}

function polygonPoints(points: Pt[]): string {
  return points.map((p) => `${f(p.x)},${f(p.y)}`).join(' ');
}

function arrowPoints(tip: Pt, dir: Pt, perp: Pt): string {
  const bx = tip.x + dir.x * ARROW_LEN;
  const by = tip.y + dir.y * ARROW_LEN;
  return polygonPoints([
    tip,
    { x: bx + perp.x * ARROW_HALF, y: by + perp.y * ARROW_HALF },
    { x: bx - perp.x * ARROW_HALF, y: by - perp.y * ARROW_HALF },
  ]);
}

function labelSvg(text: string, center: Pt): string {
  const w = text.length * LABEL_CHAR_W + 14;
  return (
    `<g><rect x="${f(center.x - w / 2)}" y="${f(center.y - LABEL_HEIGHT / 2)}" width="${f(w)}" height="${LABEL_HEIGHT}" rx="4" fill="rgba(255,255,255,0.96)" stroke="${DIM_COLOR}" stroke-width="1.2"/>` +
    `<text x="${f(center.x)}" y="${f(center.y)}" text-anchor="middle" dominant-baseline="central" font-family="Consolas, 'Courier New', monospace" font-size="13" font-weight="700" fill="#0b3768">${text}</text></g>`
  );
}

function svgLine(a: Pt, b: Pt, extra = ''): string {
  return `<line x1="${f(a.x)}" y1="${f(a.y)}" x2="${f(b.x)}" y2="${f(b.y)}"${extra ? ' ' + extra : ''}/>`;
}

/** 表示する間隔（寸法線）を設定する。null で非表示。 */
export function setGapAnnotation(a: THREE.Object3D | null, b: THREE.Object3D | null, axis: DimensionAxis = 'x'): void {
  current = a && b ? { a, b, axis } : null;
  updateDimensionOverlay();
}

/** 2D CAD 風の寸法線（補助線・矢印・数値）を画面座標へ描画する。 */
export function updateDimensionOverlay(): void {
  const s = ensureSvg();
  if (!s) return;
  if (!current) {
    clearMarkup(s);
    return;
  }

  const { a, b, axis } = current;
  a.updateMatrixWorld(true);
  b.updateMatrixWorld(true);
  const boxA = new THREE.Box3().setFromObject(a);
  const boxB = new THREE.Box3().setFromObject(b);
  if (boxA.isEmpty() || boxB.isEmpty()) {
    clearMarkup(s);
    return;
  }

  const centerA = boxA.getCenter(new THREE.Vector3());
  const centerB = boxB.getCenter(new THREE.Vector3());
  const ai = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  const { gap, faceA, faceB } = measureGap(boxA, boxB, axis);

  // 寸法線を置くための基準点（軸方向は向かい合う面、他軸は中心の中間）
  const anchor = centerA.clone().add(centerB).multiplyScalar(0.5);
  const ptA = anchor.clone();
  const ptB = anchor.clone();
  ptA.setComponent(ai, faceA);
  ptB.setComponent(ai, faceB);

  const camera = getCamera();
  const canvas = getRenderer().domElement;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w <= 0 || h <= 0) return;
  if (s.getAttribute('viewBox') !== `0 0 ${w} ${h}`) {
    s.setAttribute('viewBox', `0 0 ${w} ${h}`);
  }

  const project = (p: THREE.Vector3): Pt => {
    const v = p.clone().project(camera);
    return { x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h };
  };
  const sa = project(ptA);
  const sb = project(ptB);

  const label = gap.toFixed(3);
  const ux = sb.x - sa.x;
  const uy = sb.y - sa.y;
  const len = Math.hypot(ux, uy);
  const axisVec = new THREE.Vector3();
  axisVec.setComponent(ai, 1);
  const alongView = Math.abs(camera.getWorldDirection(new THREE.Vector3()).dot(axisVec));

  let markup = '';

  if (len < 8 || alongView > 0.96) {
    // 測定軸が視線に重なって長さが潰れる場合：引出線＋数値ラベルで表示
    const p0 = midpoint(sa, sb);
    const kx = p0.x + 26;
    const ky = p0.y + 26;
    const ex = Math.min(w - 8, kx + 96);
    const txt = `${axis.toUpperCase()} ${label}`;
    const dirLen = Math.hypot(kx - p0.x, ky - p0.y);
    const dir = { x: (kx - p0.x) / dirLen, y: (ky - p0.y) / dirLen };
    const perp = { x: -dir.y, y: dir.x };
    const textW = txt.length * LABEL_CHAR_W + 14;
    const tx = Math.min(w - textW / 2 - 4, kx + textW / 2);
    const ty = ky - 11;
    markup =
      `<g stroke="${DIM_COLOR}" stroke-width="1.2" fill="none" stroke-linecap="round" stroke-linejoin="round">` +
      `<polyline points="${f(p0.x)},${f(p0.y)} ${f(kx)},${f(ky)} ${f(ex)},${f(ky)}"/>` +
      `<polygon points="${arrowPoints(p0, dir, perp)}" fill="${DIM_COLOR}" stroke="none"/>` +
      `</g>` +
      labelSvg(txt, { x: tx, y: ty });
  } else {
    const dx = ux / len;
    const dy = uy / len;
    let nx = -dy;
    let ny = dx;
    // 横方向の寸法は下側、縦方向は右側へ配置（画面外へはみ出す場合は反転）
    if (Math.abs(dx) >= Math.abs(dy)) {
      if (ny < 0) {
        nx = -nx;
        ny = -ny;
      }
    } else if (nx < 0) {
      nx = -nx;
      ny = -ny;
    }
    const offset = 34;
    const mid = midpoint(sa, sb);
    const checkX = mid.x + nx * (offset + 14);
    const checkY = mid.y + ny * (offset + 14);
    const outside = checkX < 10 || checkX > w - 10 || checkY < 10 || checkY > h - 10;
    if (outside) {
      nx = -nx;
      ny = -ny;
    }

    const da: Pt = { x: sa.x + nx * offset, y: sa.y + ny * offset };
    const db: Pt = { x: sb.x + nx * offset, y: sb.y + ny * offset };
    const extA0: Pt = { x: sa.x + nx * 3, y: sa.y + ny * 3 };
    const extA1: Pt = { x: da.x + nx * 6, y: da.y + ny * 6 };
    const extB0: Pt = { x: sb.x + nx * 3, y: sb.y + ny * 3 };
    const extB1: Pt = { x: db.x + nx * 6, y: db.y + ny * 6 };

    const arrowA = arrowPoints(da, { x: dx, y: dy }, { x: -dy, y: dx });
    const arrowB = arrowPoints(db, { x: -dx, y: -dy }, { x: dy, y: -dx });
    markup =
      `<g stroke="${DIM_COLOR}" stroke-width="1.2" fill="none" stroke-linecap="round" stroke-linejoin="round">` +
      svgLine(extA0, extA1, 'opacity="0.85"') +
      svgLine(extB0, extB1, 'opacity="0.85"') +
      svgLine(da, db) +
      `<polygon points="${arrowA}" fill="${DIM_COLOR}" stroke="none"/>` +
      `<polygon points="${arrowB}" fill="${DIM_COLOR}" stroke="none"/>` +
      `</g>` +
      labelSvg(label, midpoint(da, db));
  }

  if (markup !== lastMarkup) {
    s.innerHTML = markup;
    lastMarkup = markup;
  }
}
