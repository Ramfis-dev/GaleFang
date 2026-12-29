import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export interface EnvironmentHandle {
  /** Shared PMREM environment texture for PBR materials. */
  readonly texture: THREE.Texture;
  /** Disposes the PMREM render target (call once on application shutdown). */
  dispose(): void;
}

/**
 * Generates a single-shot PMREM environment map from RoomEnvironment.
 * Temporary scene and PMREMGenerator resources are freed immediately while
 * the returned texture remains valid for sharing across model switches.
 */
export function createEnvironmentMap(renderer: THREE.WebGLRenderer): EnvironmentHandle {
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  pmremGenerator.compileEquirectangularShader();

  const roomEnvironment = new RoomEnvironment();
  const renderTarget = pmremGenerator.fromScene(roomEnvironment, 0.04);

  roomEnvironment.dispose();
  pmremGenerator.dispose();

  let disposed = false;

  return {
    texture: renderTarget.texture,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      renderTarget.dispose();
    },
  };
}
