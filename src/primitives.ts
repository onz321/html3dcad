import * as THREE from 'three';
import { createBodyMaterial } from './appearance';
import { MIN_DIMENSION } from './defaults';

export type PrimitiveType = 'box' | 'sphere' | 'cylinder' | 'cone' | 'torus';

export interface PrimitiveBuild {
  mesh: THREE.Mesh;
  type: PrimitiveType;
  params: Record<string, number>;
  halfHeight: number;
}

export const PRIMITIVE_LABELS: Record<PrimitiveType, string> = {
  box: '直方体',
  sphere: '球',
  cylinder: '円柱',
  cone: '円錐',
  torus: 'トーラス',
};

export const PRIMITIVE_TYPES: PrimitiveType[] = ['box', 'sphere', 'cylinder', 'cone', 'torus'];

export interface ParamDef {
  key: string;
  label: string;
  min: number;
}

/** プロパティパネルに出す寸法パラメータ定義。 */
export const PRIMITIVE_PARAMS: Record<PrimitiveType, ParamDef[]> = {
  box: [
    { key: 'width', label: '幅 (X)', min: MIN_DIMENSION },
    { key: 'height', label: '高さ (Y)', min: MIN_DIMENSION },
    { key: 'depth', label: '奥行 (Z)', min: MIN_DIMENSION },
  ],
  sphere: [{ key: 'radius', label: '半径', min: MIN_DIMENSION }],
  cylinder: [
    { key: 'radiusTop', label: '上面半径', min: MIN_DIMENSION },
    { key: 'radiusBottom', label: '底面半径', min: MIN_DIMENSION },
    { key: 'height', label: '高さ', min: MIN_DIMENSION },
  ],
  cone: [
    { key: 'radius', label: '底面半径', min: MIN_DIMENSION },
    { key: 'height', label: '高さ', min: MIN_DIMENSION },
  ],
  torus: [
    { key: 'radius', label: 'リング半径', min: MIN_DIMENSION },
    { key: 'tube', label: '管の太さ', min: MIN_DIMENSION },
  ],
};

/** 既存メッシュのジオメトリだけを作り直す（トランスフォーム・マテリアルは維持）。 */
export function rebuildPrimitiveGeometry(mesh: THREE.Mesh, type: PrimitiveType, params: Record<string, number>): void {
  const built = createPrimitiveMesh(type, '#ffffff', params);
  const old = mesh.geometry;
  mesh.geometry = built.mesh.geometry;
  old.dispose();
}

export function createPrimitiveMesh(
  type: PrimitiveType,
  color: string,
  params: Record<string, number> = {},
): PrimitiveBuild {
  const material = createBodyMaterial(color);

  let geometry: THREE.BufferGeometry;
  let resolved: Record<string, number>;
  let halfHeight: number;

  switch (type) {
    case 'box': {
      const w = params.width ?? 2;
      const h = params.height ?? 2;
      const d = params.depth ?? 2;
      geometry = new THREE.BoxGeometry(w, h, d);
      resolved = { width: w, height: h, depth: d };
      halfHeight = h / 2;
      break;
    }
    case 'sphere': {
      const r = params.radius ?? 1;
      geometry = new THREE.SphereGeometry(r, 48, 32);
      resolved = { radius: r };
      halfHeight = r;
      break;
    }
    case 'cylinder': {
      const rt = params.radiusTop ?? 0.75;
      const rb = params.radiusBottom ?? 0.75;
      const h = params.height ?? 2;
      geometry = new THREE.CylinderGeometry(rt, rb, h, 48);
      resolved = { radiusTop: rt, radiusBottom: rb, height: h };
      halfHeight = h / 2;
      break;
    }
    case 'cone': {
      const r = params.radius ?? 1;
      const h = params.height ?? 2;
      geometry = new THREE.ConeGeometry(r, h, 48);
      resolved = { radius: r, height: h };
      halfHeight = h / 2;
      break;
    }
    case 'torus': {
      const R = params.radius ?? 1;
      const tube = params.tube ?? 0.4;
      geometry = new THREE.TorusGeometry(R, tube, 24, 64);
      geometry.rotateX(Math.PI / 2);
      resolved = { radius: R, tube };
      halfHeight = tube;
      break;
    }
    default:
      throw new Error(`unknown primitive type: ${type}`);
  }

  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return { mesh, type, params: resolved, halfHeight };
}
