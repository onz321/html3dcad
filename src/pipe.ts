import * as THREE from 'three';
import { createBodyMaterial } from './appearance';

export function buildTubeGeometry(points: THREE.Vector3[], diameter: number, closed = false): THREE.TubeGeometry {
  const radius = Math.max(diameter, 1e-4) / 2;
  const curve = new THREE.CatmullRomCurve3(points, closed, 'centripetal', 0.5);
  const tubularSegments = Math.max(8, points.length * 24);
  return new THREE.TubeGeometry(curve, tubularSegments, radius, 14, closed);
}

export function createPipeMesh(points: THREE.Vector3[], diameter: number, color: string, closed = false): THREE.Mesh {
  const material = createBodyMaterial(color);
  const mesh = new THREE.Mesh(buildTubeGeometry(points, diameter, closed), material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function rebuildTube(mesh: THREE.Mesh, points: THREE.Vector3[], diameter: number, closed = false): void {
  const old = mesh.geometry;
  mesh.geometry = buildTubeGeometry(points, diameter, closed);
  old.dispose();
}

/** Unit-sphere marker; scale is set per-pipe via setMarkerScale(). */
export function createMarker(color = '#ffffff'): THREE.Mesh {
  const geometry = new THREE.SphereGeometry(1, 16, 16);
  const material = new THREE.MeshBasicMaterial({ color: new THREE.Color(color) });
  const marker = new THREE.Mesh(geometry, material);
  marker.visible = false;
  marker.renderOrder = 2;
  return marker;
}

export function markerRadiusFor(diameter: number): number {
  return Math.max(0.16, diameter / 2 + 0.12);
}
