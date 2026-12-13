import * as THREE from 'three';
import type { AircraftId } from '@mach/shared';

/**
 * Placeholder airframe: -Z forward, +Y up, roughly 16 m long.
 * The aircraft workstream replaces this with real GLB models; keep the signature.
 */
export function createAircraftObject(_id: AircraftId): THREE.Object3D {
  const root = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x8b9096, metalness: 0.7, roughness: 0.45 });
  const body = new THREE.Mesh(new THREE.ConeGeometry(1.3, 16, 12), mat);
  body.rotation.x = -Math.PI / 2;
  const wing = new THREE.Mesh(new THREE.BoxGeometry(13, 0.25, 4.5), mat);
  wing.position.z = 2.5;
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.25, 3, 3), mat);
  fin.position.set(0, 1.5, 6);
  root.add(body, wing, fin);
  return root;
}
