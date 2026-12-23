import * as THREE from 'three';

function projectToPlane(p: THREE.Vector3, normal: THREE.Vector3, offset: number): THREE.Vector3 {
  const d = normal.dot(p) - offset;
  return p.clone().addScaledVector(normal, -d);
}

/** 面の法線から、グリッドスナップをかける 2 軸を決定する。 */
function axesForPlane(normal: THREE.Vector3): ('x' | 'y' | 'z')[] {
  const ax = Math.abs(normal.x);
  const ay = Math.abs(normal.y);
  const az = Math.abs(normal.z);
  if (ax >= ay && ax >= az) return ['y', 'z'];
  if (ay >= ax && ay >= az) return ['x', 'z'];
  return ['x', 'y'];
}

/**
 * 配置点のスナップ。
 * 候補（既存形状の頂点・中心）が radius 内にあればその 3D 位置へ、
 * なければ面内でグリッドへ丸める。
 */
export function snapPoint(
  raw: THREE.Vector3,
  normal: THREE.Vector3,
  offset: number,
  gridStep: number,
  candidates: THREE.Vector3[],
  radius: number,
): THREE.Vector3 {
  const onPlane = projectToPlane(raw, normal, offset);

  const grid = onPlane.clone();
  const axes = axesForPlane(normal);
  for (const a of axes) grid[a] = Math.round(grid[a] / gridStep) * gridStep;

  let best: THREE.Vector3 | null = null;
  let bestD = radius;
  for (const c of candidates) {
    const d = c.distanceTo(onPlane);
    if (d < bestD) {
      bestD = d;
      best = c.clone();
    }
  }
  return best ?? grid;
}

export interface SnapHit {
  /** 移動側を吸着先へ合わせるためのワールド移動量。 */
  delta: THREE.Vector3;
  /** 吸着先の点（インジケータ表示用）。 */
  target: THREE.Vector3;
}

/**
 * 移動中のキーポイント群と、他図形のスナップ候補群を比較し、
 * しきい値内で最も近いペアの移動量を返す。
 * axis に 'X'/'Y'/'Z' を渡すとその軸方向のみ、'XY'/'XZ'/'YZ' なら面内方向のみに拘束する。
 */
export function findSnapDelta(
  moving: THREE.Vector3[],
  targets: THREE.Vector3[],
  threshold: number,
  axis: string | null | undefined,
): SnapHit | null {
  if (moving.length === 0 || targets.length === 0) return null;

  const ax = axis === 'X' || axis === 'XY' || axis === 'XZ';
  const ay = axis === 'Y' || axis === 'XY' || axis === 'YZ';
  const az = axis === 'Z' || axis === 'XZ' || axis === 'YZ';
  const constrained = ax || ay || az;

  let best: { score: number; delta: THREE.Vector3; target: THREE.Vector3 } | null = null;

  for (const m of moving) {
    for (const t of targets) {
      const dx = t.x - m.x;
      const dy = t.y - m.y;
      const dz = t.z - m.z;

      // 拘束軸方向の差
      const sx = ax ? dx : 0;
      const sy = ay ? dy : 0;
      const sz = az ? dz : 0;
      const along = Math.hypot(sx, sy, sz);
      if (along > threshold) continue;

      // 拘束軸以外（面外・軸外）の差
      const ox = ax ? 0 : dx;
      const oy = ay ? 0 : dy;
      const oz = az ? 0 : dz;
      const off = Math.hypot(ox, oy, oz);
      if (!constrained && off > threshold) continue;
      if (constrained && off > threshold * 0.55) continue;

      const score = along + off * 2;
      if (!best || score < best.score) {
        best = {
          score,
          delta: new THREE.Vector3(constrained ? sx : dx, constrained ? sy : dy, constrained ? sz : dz),
          target: t.clone(),
        };
      }
    }
  }
  return best ? { delta: best.delta, target: best.target } : null;
}

/** 指定点に最も近い候補（radius 以内）へ吸着する。無ければ元の点を返す。 */
export function snapToCandidates(
  point: THREE.Vector3,
  candidates: THREE.Vector3[],
  radius: number,
): THREE.Vector3 {
  let best: THREE.Vector3 | null = null;
  let bestD = radius;
  for (const c of candidates) {
    const d = c.distanceTo(point);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best ? best.clone() : point.clone();
}
