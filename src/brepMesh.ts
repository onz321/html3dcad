import * as THREE from 'three';
import { createBodyMaterial } from './appearance';

export interface BrepMeshData {
  positions: number[];
  indices: number[];
}

function buildBrepGeometry(data: BrepMeshData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
  geometry.setIndex(data.indices);
  if (data.indices.length > 0) geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  return geometry;
}

/** OCCTの三角形分割結果をThree.jsの表示用メッシュへ変換する。 */
export function createBrepDisplayMesh(color: string, data: BrepMeshData): THREE.Mesh {
  const mesh = new THREE.Mesh(buildBrepGeometry(data), createBodyMaterial(color, THREE.DoubleSide));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** OCCTで形状を作り直したとき、表示メッシュのジオメトリだけを差し替える。 */
export function updateBrepDisplayMesh(mesh: THREE.Mesh, data: BrepMeshData): void {
  const old = mesh.geometry;
  mesh.geometry = buildBrepGeometry(data);
  old.dispose();
}
