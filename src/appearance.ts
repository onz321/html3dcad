import * as THREE from 'three';

/**
 * Fusion 360 の既定ボディと同じく、すべての新規図形は共通の明るいライトスチールグレー。
 * 色はユーザーがプロパティパネルから明示的に指定したものだけを使う。
 */
export const DEFAULT_BODY_COLOR = '#c0c4c8';

/** v1 の旧既定パレット（保存データ移行用）。 */
export const LEGACY_PALETTE = [
  '#4f8cff',
  '#39d98a',
  '#ffb02e',
  '#ff5c8a',
  '#9b6dff',
  '#2ee6d6',
  '#ff7a45',
  '#c0e218',
];

/** v2 の既定パレット（保存データ移行用）。 */
export const LEGACY_PALETTE_V2 = [
  '#9aa3ad',
  '#6f95b5',
  '#7fa892',
  '#c2a36d',
  '#b57e6c',
  '#908ab5',
  '#63a3a3',
  '#b58493',
];

/** v3 の自動巡回パレット（保存データ移行用）。 */
export const LEGACY_PALETTE_V3 = [
  '#c0c4c8',
  '#8fb4d2',
  '#98c0ab',
  '#d6b680',
  '#c9927f',
  '#aaa5cc',
  '#7fbdbd',
  '#cc97a6',
];

export const APPEARANCE_VERSION = 4;

export const BODY_ROUGHNESS = 0.48;
export const BODY_METALNESS = 0.05;
/** 透過表示（不透明度スライダー）の下限。0% は完全に透明（選択したままならアウトラインで位置を確認できる）。 */
export const MIN_OPACITY = 0;

/**
 * 選択・ホバー時の Fusion 標準アクセント。
 * 選択中はボディを明るいシアンブルーへ寄せ、青いアウトラインを重ねる。
 */
export const SELECT_TINT = new THREE.Color(0x3b9fe0);
export const HOVER_TINT = new THREE.Color(0x4a9bd8);
export const SELECT_EMISSIVE = new THREE.Color(0x123e5c);
export const HOVER_EMISSIVE = new THREE.Color(0x0b283b);
export const SELECT_TINT_MIX = 0.72;
export const HOVER_TINT_MIX = 0.28;
/** ライトな背景でも輪郭が沈まない濃いめの青。 */
export const OUTLINE_COLOR = 0x1668c1;

/** パイプ配置プレビューの色。 */
export const PREVIEW_COLOR = '#7db4df';

/** ボディ用の明るいサテン調マテリアルを生成する。 */
export function createBodyMaterial(color: string, side: THREE.Side = THREE.FrontSide): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(color),
    roughness: BODY_ROUGHNESS,
    metalness: BODY_METALNESS,
    side,
  });
  material.userData.baseSide = side;
  return material;
}

export function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(MIN_OPACITY, value));
}

/**
 * 物体の不透明度をマテリアルへ反映する。
 * 透過時は裏面も見えるよう両面描画にし、深度書き込みと影を切って内部まで表示する。
 * 100% に戻すと作成時の片面設定・影へ戻す。
 */
export function applyItemOpacity(object: THREE.Object3D, opacity: number): void {
  const mesh = object as THREE.Mesh;
  const material = mesh.material as THREE.MeshStandardMaterial | undefined;
  if (!material || Array.isArray(material)) return;
  const o = clampOpacity(opacity);
  const transparent = o < 0.999;
  const baseSide = (material.userData.baseSide as THREE.Side | undefined) ?? THREE.FrontSide;
  const nextSide = transparent ? THREE.DoubleSide : baseSide;
  const stateChanged = material.transparent !== transparent || material.side !== nextSide;
  material.opacity = o;
  material.transparent = transparent;
  material.depthWrite = !transparent;
  material.side = nextSide;
  if (stateChanged) material.needsUpdate = true;
  mesh.castShadow = !transparent;
}
