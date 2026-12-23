import * as THREE from 'three';

export type GapAxis = 'x' | 'y' | 'z';

export interface GapMeasurement {
  gap: number;
  faceA: number;
  faceB: number;
  aOnNegativeSide: boolean;
}

/** 2つの Box3 の軸方向の面間隔（中心比較で向かい合う面を決め、符号付きで返す）。 */
export function measureGap(boxA: THREE.Box3, boxB: THREE.Box3, axis: GapAxis): GapMeasurement {
  const axisIndex = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  const aCenter = boxA.getCenter(new THREE.Vector3()).getComponent(axisIndex);
  const bCenter = boxB.getCenter(new THREE.Vector3()).getComponent(axisIndex);
  const aOnNegativeSide = aCenter <= bCenter;
  const faceA = aOnNegativeSide ? boxA.max.getComponent(axisIndex) : boxA.min.getComponent(axisIndex);
  const faceB = aOnNegativeSide ? boxB.min.getComponent(axisIndex) : boxB.max.getComponent(axisIndex);
  const gap = aOnNegativeSide ? faceB - faceA : faceA - faceB;
  return { gap, faceA, faceB, aOnNegativeSide };
}
