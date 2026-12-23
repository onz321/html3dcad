import { MIN_DIMENSION } from './defaults';

export type PrimitiveType = 'box' | 'sphere' | 'cylinder' | 'cone' | 'torus';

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

const DEFAULT_PARAMS: Record<PrimitiveType, Record<string, number>> = {
  box: { width: 2, height: 2, depth: 2 },
  sphere: { radius: 1 },
  cylinder: { radiusTop: 0.75, radiusBottom: 0.75, height: 2 },
  cone: { radius: 1, height: 2 },
  torus: { radius: 1, tube: 0.4 },
};

/** 新規作成・旧保存データ復元で使う既定寸法（すべてOCCTの形状生成へ渡す）。 */
export function defaultPrimitiveParams(type: PrimitiveType): Record<string, number> {
  return { ...DEFAULT_PARAMS[type] };
}

/** 保存値に欠損や下限未満があってもOCCTへ渡せるよう、有限値・下限で補完する。 */
export function resolvePrimitiveParams(type: PrimitiveType, raw: Record<string, number> | undefined): Record<string, number> {
  const out = defaultPrimitiveParams(type);
  if (raw && typeof raw === 'object') {
    for (const def of PRIMITIVE_PARAMS[type]) {
      const value = raw[def.key];
      if (typeof value === 'number' && Number.isFinite(value)) out[def.key] = Math.max(value, def.min);
    }
  }
  return out;
}

/** 地面上（Y=0）に置くための中心高さ。OCCT形状は原点中心で生成する。 */
export function primitiveHalfHeight(type: PrimitiveType, params: Record<string, number>): number {
  switch (type) {
    case 'box':
    case 'cylinder':
    case 'cone':
      return (params.height ?? 2) / 2;
    case 'sphere':
      return params.radius ?? 1;
    case 'torus':
      return params.tube ?? 0.4;
    default:
      return 0;
  }
}
