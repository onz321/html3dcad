import * as THREE from 'three';
import { createBodyMaterial } from './appearance';

export interface BrepMeshData {
  positions: number[];
  indices: number[];
}

/** OCCTの三角形分割結果をThree.jsの表示用メッシュへ変換する。 */
export function createBrepDisplayMesh(color: string, data: BrepMeshData): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
  geometry.setIndex(data.indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  const mesh = new THREE.Mesh(geometry, createBodyMaterial(color, THREE.DoubleSide));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}
