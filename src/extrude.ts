import * as THREE from 'three';
import { createBodyMaterial } from './appearance';
import { MIN_DIMENSION } from './defaults';

export interface Vec2 {
  x: number;
  y: number;
}

function signedArea(points: Vec2[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    area += p.x * q.y - q.x * p.y;
  }
  return area / 2;
}

function cleanAndNormalize(points: Vec2[]): Vec2[] {
  const clean: Vec2[] = [];
  for (const p of points) {
    const last = clean[clean.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-6) clean.push({ x: p.x, y: p.y });
  }
  if (clean.length > 2 && Math.hypot(clean[0].x - clean[clean.length - 1].x, clean[0].y - clean[clean.length - 1].y) < 1e-6) {
    clean.pop();
  }
  if (clean.length < 3) return clean;
  return signedArea(clean) < 0 ? clean.reverse() : clean;
}

/**
 * 2D 輪郭（DXF の x,y）を「世界座標の XZ 平面に敷き、+Y 方向へ depth だけ押し出す」ジオメトリに変換する。
 * DXF (x, y) → 世界 (x, 0, y)。押し出し方向は +Y。
 */
export function extrudeGeometry(points: Vec2[], depth: number): THREE.ExtrudeGeometry {
  const d = Math.max(depth, MIN_DIMENSION);
  const pts = cleanAndNormalize(points);
  if (pts.length < 3) throw new Error('degenerate contour');

  const shape = new THREE.Shape();
  shape.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i].x, pts[i].y);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, { depth: d, bevelEnabled: false, steps: 1 });
  geo.rotateX(Math.PI / 2);
  geo.translate(0, d, 0);
  return geo;
}

export function createExtrudedMesh(points: Vec2[], depth: number, color: string): THREE.Mesh {
  const material = createBodyMaterial(color, THREE.DoubleSide);
  const mesh = new THREE.Mesh(extrudeGeometry(points, depth), material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}
