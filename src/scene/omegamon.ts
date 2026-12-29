import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export interface OmegamonAnimationState {
  /** Horizontal speed in m/s. */
  speed: number;
  /** Vertical velocity in m/s (positive rising, negative falling). */
  verticalVelocity: number;
  /** Whether the character is touching the ground. */
  isGrounded: boolean;
  /** Whether dash is active. */
  isDashing: boolean;
  /** Normalized turn indicator (-1..1) for subtle cape lateral sway. */
  turnFactor?: number;
}

export interface OmegamonLoadOptions {
  /** Relative GLB/GLTF URL (default: './models/omegamon.glb'). */
  url?: string;
  /** Shared PMREM environment texture created by src/scene/env.ts. */
  envMap: THREE.Texture;
  /** Normalized character height in meters (default: 2.35). */
  targetHeight?: number;
  /** Extra Y rotation in radians (e.g. Math.PI if source GLB faces -Z). */
  forwardRotationY?: number;
  /** Reflection intensity for armor PBR materials (default: 1.15). */
  armorEnvMapIntensity?: number;
  /** Reflection intensity for weapon/chrome PBR materials (default: 1.75). */
  weaponEnvMapIntensity?: number;
  /** Reflection intensity for cloth cape materials (default: 0.35). */
  capeEnvMapIntensity?: number;
  /** Revoke blob URL on dispose() when loaded from a local file picker. */
  revokeUrlOnDispose?: boolean;
}

export interface OmegamonStats {
  boneCount: number;
  capeBoneCount: number;
  armorMaterialCount: number;
  weaponMaterialCount: number;
  capeMaterialCount: number;
}

export interface OmegamonRig {
  /** Normalized root group (+Z forward, feet flush at y = 0). */
  readonly root: THREE.Group;
  /** Diagnostic counts for verification and HUD/console inspection. */
  readonly stats: OmegamonStats;
  /** Updates cape damped-spring physics, optional glTF clips, and locomotion bob. */
  update(dt: number, state: OmegamonAnimationState): void;
  /** Frees all GPU resources owned by this model (preserves shared envMap). */
  dispose(): void;
}

interface CapeBoneSpring {
  bone: THREE.Object3D;
  restX: number;
  restY: number;
  restZ: number;
  pitch: number;
  pitchVel: number;
  roll: number;
  rollVel: number;
  yaw: number;
  yawVel: number;
  depth: number;
  side: number;
  stiffness: number;
  damping: number;
}

const DEFAULT_MODEL_URL = './models/omegamon.glb';
const DEFAULT_TARGET_HEIGHT = 2.35;
const DEFAULT_ARMOR_ENV_INTENSITY = 1.15;
const DEFAULT_WEAPON_ENV_INTENSITY = 1.75;
const DEFAULT_CAPE_ENV_INTENSITY = 0.35;

const WALK_SPEED_REF = 10.5;
const DASH_SPEED_REF = 21.0;
// Clamp dt to 1/30s so tab switches or frame hitches never explode spring integration
const MAX_SPRING_DT = 1 / 30;

const CAPE_PATTERN = /cape|cloak|mantle|manto|cloth|fabric/i;
const WEAPON_PATTERN =
  /weapon|sword|blade|grey|cannon|garuru|gun|barrel|claw|missile|wargrey|metalgaruru|chrome/i;
const ARMOR_PATTERN =
  /armor|armour|body|chest|torso|head|helm|shoulder|pauldron|leg|boot|greave|crest|visor|gold|white|knight|plate/i;

const TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
  'alphaMap',
  'bumpMap',
  'displacementMap',
  'lightMap',
  'clearcoatMap',
  'clearcoatNormalMap',
  'clearcoatRoughnessMap',
  'sheenColorMap',
  'sheenRoughnessMap',
  'specularColorMap',
  'specularIntensityMap',
  'iridescenceMap',
  'thicknessMap',
  'transmissionMap',
] as const;

type MaterialKind = 'armor' | 'weapon' | 'cape';

function isStandardLikeMaterial(
  mat: THREE.Material,
): mat is THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial {
  return mat instanceof THREE.MeshStandardMaterial;
}

function classifyMaterial(
  meshName: string,
  mat: THREE.MeshStandardMaterial,
): MaterialKind {
  const label = `${meshName} ${mat.name}`;
  if (CAPE_PATTERN.test(label)) return 'cape';
  if (WEAPON_PATTERN.test(label)) return 'weapon';
  if (ARMOR_PATTERN.test(label)) {
    return mat.metalness >= 0.9 ? 'weapon' : 'armor';
  }
  return mat.metalness >= 0.7 ? 'weapon' : 'armor';
}

function inferBoneSide(name: string, localX: number): number {
  if (/left|_l\b|\bl_/i.test(name)) return -1;
  if (/right|_r\b|\br_/i.test(name)) return 1;
  if (Math.abs(localX) > 0.05) return localX > 0 ? -1 : 1;
  return 0;
}

const CAPE_ROOT_PATTERN = /root/i;

function computeCapeDepth(node: THREE.Object3D): number {
  let depth = 0;
  let current = node.parent;
  while (current) {
    if (
      current instanceof THREE.Bone &&
      CAPE_PATTERN.test(current.name) &&
      !CAPE_ROOT_PATTERN.test(current.name)
    ) {
      depth += 1;
    }
    current = current.parent;
  }
  return depth;
}

function disposeMaterialTextures(
  material: THREE.Material,
  sharedEnvMap: THREE.Texture,
): void {
  const record = material as unknown as Record<string, unknown>;
  const disposedTextures = new Set<THREE.Texture>();
  for (const slot of TEXTURE_SLOTS) {
    const candidate = record[slot];
    if (
      candidate instanceof THREE.Texture &&
      candidate !== sharedEnvMap &&
      !disposedTextures.has(candidate)
    ) {
      candidate.dispose();
      disposedTextures.add(candidate);
    }
  }
  if (isStandardLikeMaterial(material) && material.envMap === sharedEnvMap) {
    material.envMap = null;
  }
}

/**
 * Loads an Omegamon `.glb` via GLTFLoader, normalizes orientation (+Z forward)
 * and grounding (feet at y = 0), applies shared PMREM reflections tuned per
 * armor/weapon/cape material, sets up dt-clamped damped cape bone physics, and
 * provides complete GPU resource disposal.
 */
export async function loadOmegamonModel(
  options: OmegamonLoadOptions,
): Promise<OmegamonRig> {
  const url = options.url ?? DEFAULT_MODEL_URL;
  const targetHeight = options.targetHeight ?? DEFAULT_TARGET_HEIGHT;
  const forwardRotationY = options.forwardRotationY ?? 0;
  const armorEnvIntensity = options.armorEnvMapIntensity ?? DEFAULT_ARMOR_ENV_INTENSITY;
  const weaponEnvIntensity = options.weaponEnvMapIntensity ?? DEFAULT_WEAPON_ENV_INTENSITY;
  const capeEnvIntensity = options.capeEnvMapIntensity ?? DEFAULT_CAPE_ENV_INTENSITY;
  const sharedEnvMap = options.envMap;

  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(url);

  const root = new THREE.Group();
  root.name = 'OmegamonModelRoot';

  const locomotionGroup = new THREE.Group();
  locomotionGroup.name = 'OmegamonLocomotionGroup';
  root.add(locomotionGroup);

  const modelScene = gltf.scene;
  modelScene.rotation.y += forwardRotationY;
  locomotionGroup.add(modelScene);

  // Normalize uniform scale so model height equals targetHeight
  modelScene.updateMatrixWorld(true);
  const initialBox = new THREE.Box3().setFromObject(modelScene);
  const initialSize = new THREE.Vector3();
  initialBox.getSize(initialSize);
  if (initialSize.y > 1e-4) {
    const scaleFactor = targetHeight / initialSize.y;
    modelScene.scale.multiplyScalar(scaleFactor);
  }

  // Recompute bounds after scaling and seat feet flush at y = 0, centered on feet X/Z
  modelScene.updateMatrixWorld(true);
  const scaledBox = new THREE.Box3().setFromObject(modelScene);
  const footBox = new THREE.Box3();
  const meshBox = new THREE.Box3();
  const footMaxY = scaledBox.min.y + targetHeight * 0.25;
  modelScene.traverse((obj) => {
    if (obj instanceof THREE.Mesh && !(obj instanceof THREE.SkinnedMesh)) {
      meshBox.setFromObject(obj);
      if (!meshBox.isEmpty() && meshBox.min.y <= footMaxY) {
        footBox.union(meshBox);
      }
    }
  });
  const center = new THREE.Vector3();
  if (!footBox.isEmpty()) {
    footBox.getCenter(center);
  } else {
    scaledBox.getCenter(center);
  }
  modelScene.position.x -= center.x;
  modelScene.position.z -= center.z;
  modelScene.position.y -= scaledBox.min.y;
  modelScene.updateMatrixWorld(true);

  // Tune envMapIntensity per material category (cloning if a material spans categories)
  const appliedMaterials = new Map<THREE.Material, MaterialKind>();
  const clonedMaterials: THREE.Material[] = [];
  const armorMaterials = new Set<THREE.Material>();
  const weaponMaterials = new Set<THREE.Material>();
  const capeMaterials = new Set<THREE.Material>();

  const applyEnvTuning = (
    mesh: THREE.Mesh,
    originalMat: THREE.Material,
  ): THREE.Material => {
    if (!isStandardLikeMaterial(originalMat)) {
      return originalMat;
    }

    const desiredKind = classifyMaterial(mesh.name, originalMat);
    const prevKind = appliedMaterials.get(originalMat);
    let targetMat = originalMat;

    if (prevKind !== undefined && prevKind !== desiredKind) {
      targetMat = originalMat.clone();
      clonedMaterials.push(targetMat);
    }
    appliedMaterials.set(targetMat, desiredKind);

    if (isStandardLikeMaterial(targetMat)) {
      targetMat.envMap = sharedEnvMap;
      if (desiredKind === 'cape') {
        targetMat.envMapIntensity = capeEnvIntensity;
        targetMat.side = THREE.DoubleSide;
        capeMaterials.add(targetMat);
      } else if (desiredKind === 'weapon') {
        targetMat.envMapIntensity = weaponEnvIntensity;
        weaponMaterials.add(targetMat);
      } else {
        targetMat.envMapIntensity = armorEnvIntensity;
        armorMaterials.add(targetMat);
      }
      targetMat.needsUpdate = true;
    }
    return targetMat;
  };

  let boneCount = 0;
  const boneSet = new Set<THREE.Bone>();
  const capeCandidateBones: THREE.Bone[] = [];
  const capeSprings: CapeBoneSpring[] = [];
  const tempPos = new THREE.Vector3();

  modelScene.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;

      if (obj instanceof THREE.SkinnedMesh) {
        // SkinnedMesh bounding spheres don't track dynamic bone sway
        obj.frustumCulled = false;
      }

      if (Array.isArray(obj.material)) {
        obj.material = obj.material.map((m) => applyEnvTuning(obj, m));
      } else if (obj.material) {
        obj.material = applyEnvTuning(obj, obj.material);
      }
    }

    if (obj instanceof THREE.Bone) {
      boneSet.add(obj);
      boneCount = boneSet.size;
      if (CAPE_PATTERN.test(obj.name)) {
        capeCandidateBones.push(obj);
      }
    }
  });

  const hasNonRootCapeBones = capeCandidateBones.some(
    (b) => !CAPE_ROOT_PATTERN.test(b.name),
  );
  for (const bone of capeCandidateBones) {
    if (hasNonRootCapeBones && CAPE_ROOT_PATTERN.test(bone.name)) {
      continue;
    }
    const depth = computeCapeDepth(bone);
    const stiffness = Math.max(20, 44 - depth * 7);
    const damping = Math.max(5.2, 8.6 - depth * 1.0);
    bone.getWorldPosition(tempPos);
    capeSprings.push({
      bone,
      restX: bone.rotation.x,
      restY: bone.rotation.y,
      restZ: bone.rotation.z,
      pitch: 0,
      pitchVel: 0,
      roll: 0,
      rollVel: 0,
      yaw: 0,
      yawVel: 0,
      depth,
      side: inferBoneSide(bone.name, tempPos.x),
      stiffness,
      damping,
    });
  }

  // Fallback for non-skinned GLBs that animate cape pivots using plain Groups/Object3Ds
  if (capeSprings.length === 0) {
    modelScene.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj === modelScene) return;
      if (CAPE_PATTERN.test(obj.name)) {
        obj.getWorldPosition(tempPos);
        capeSprings.push({
          bone: obj,
          restX: obj.rotation.x,
          restY: obj.rotation.y,
          restZ: obj.rotation.z,
          pitch: 0,
          pitchVel: 0,
          roll: 0,
          rollVel: 0,
          yaw: 0,
          yawVel: 0,
          depth: 1,
          side: inferBoneSide(obj.name, tempPos.x),
          stiffness: 34,
          damping: 7.2,
        });
      }
    });
  }

  // Play embedded animation clip if present in an external GLB
  let mixer: THREE.AnimationMixer | null = null;
  if (gltf.animations.length > 0) {
    mixer = new THREE.AnimationMixer(modelScene);
    const clip = gltf.animations[0];
    const action = mixer.clipAction(clip);
    action.play();
  }

  let elapsed = 0;
  let smoothedTurn = 0;
  let disposed = false;

  const stats: OmegamonStats = {
    boneCount,
    capeBoneCount: capeSprings.length,
    armorMaterialCount: armorMaterials.size,
    weaponMaterialCount: weaponMaterials.size,
    capeMaterialCount: capeMaterials.size,
  };

  return {
    root,
    stats,

    update(dt: number, state: OmegamonAnimationState): void {
      if (disposed) return;

      // Strict dt clamp prevents spring instability after tab switches or frame stalls
      const clampedDt = Math.min(Math.max(dt, 0), MAX_SPRING_DT);
      elapsed += clampedDt;

      if (mixer) {
        mixer.update(clampedDt);
      }

      const speed = Math.max(0, state.speed);
      const moveRatio = THREE.MathUtils.clamp(speed / WALK_SPEED_REF, 0, 1);
      const dashBlend = THREE.MathUtils.clamp(
        (speed - WALK_SPEED_REF) / (DASH_SPEED_REF - WALK_SPEED_REF),
        0,
        1,
      );
      const turnInput = THREE.MathUtils.clamp(state.turnFactor ?? 0, -1, 1);
      smoothedTurn = THREE.MathUtils.lerp(
        smoothedTurn,
        turnInput,
        1 - Math.exp(-9 * clampedDt),
      );

      // Subtle heroic hover/stride bob (>= 0 so feet never sink beneath y = 0)
      const hoverFreq = state.isGrounded
        ? moveRatio > 0.05
          ? THREE.MathUtils.lerp(5.5, 11.5, dashBlend)
          : 1.9
        : 2.6;
      const hoverAmp = state.isGrounded
        ? moveRatio > 0.05
          ? THREE.MathUtils.lerp(0.03, 0.065, dashBlend)
          : 0.02
        : 0.015;
      const bobTarget = state.isGrounded
        ? (Math.sin(elapsed * hoverFreq) * 0.5 + 0.5) * hoverAmp
        : 0.04;
      const leanTarget = state.isGrounded
        ? moveRatio * 0.08 + dashBlend * 0.14
        : THREE.MathUtils.clamp(-state.verticalVelocity * 0.016, -0.14, 0.16);

      const bodyAlpha = 1 - Math.exp(-12 * clampedDt);
      locomotionGroup.position.y += (bobTarget - locomotionGroup.position.y) * bodyAlpha;
      locomotionGroup.rotation.x += (leanTarget - locomotionGroup.rotation.x) * bodyAlpha;

      // Damped second-order spring sway across every discovered cape bone
      const windSpeed = 2.1 + moveRatio * 4.4 + dashBlend * 4.8;
      for (const spring of capeSprings) {
        const d = spring.depth;
        const depthScale = 1.0 + d * 0.15;
        const flutterPhase = elapsed * windSpeed - d * 1.15 + spring.side * 0.65;

        // Positive rotation.x swings downward cape backward (-Z) away from legs;
        // angles are scaled per segment so 3-bone chains add smoothly (~0.12 idle .. ~0.85 dash).
        const idleWave =
          0.025 + d * 0.015 + Math.sin(flutterPhase) * (0.02 + d * 0.015);
        const speedBillow =
          moveRatio * (0.10 + d * 0.035) +
          dashBlend * (0.11 + d * 0.04) +
          Math.sin(flutterPhase * 1.25) * (0.03 * moveRatio + 0.04 * dashBlend);

        let jumpOffset = 0;
        if (!state.isGrounded) {
          jumpOffset =
            state.verticalVelocity < 0
              ? THREE.MathUtils.clamp(-state.verticalVelocity * 0.018, 0.03, 0.14) * depthScale
              : -0.02;
        }

        const targetPitch = THREE.MathUtils.clamp(
          idleWave + speedBillow + jumpOffset,
          -0.04,
          0.45,
        );
        const targetRoll =
          THREE.MathUtils.clamp(
            -smoothedTurn * (0.14 + d * 0.06) +
              Math.cos(flutterPhase * 0.8) * (0.025 + 0.045 * moveRatio + 0.03 * dashBlend) +
              spring.side * (0.03 + 0.06 * dashBlend),
            -0.42,
            0.42,
          );
        const targetYaw =
          THREE.MathUtils.clamp(
            -smoothedTurn * (0.10 + d * 0.04) +
              Math.sin(flutterPhase * 0.7) * (0.02 + 0.035 * moveRatio),
            -0.32,
            0.32,
          );

        // Semi-implicit Euler spring integration
        const pitchAcc =
          (targetPitch - spring.pitch) * spring.stiffness -
          spring.pitchVel * spring.damping;
        spring.pitchVel = THREE.MathUtils.clamp(
          spring.pitchVel + pitchAcc * clampedDt,
          -4.5,
          4.5,
        );
        spring.pitch = THREE.MathUtils.clamp(
          spring.pitch + spring.pitchVel * clampedDt,
          -0.05,
          0.55,
        );

        const rollAcc =
          (targetRoll - spring.roll) * spring.stiffness -
          spring.rollVel * spring.damping;
        spring.rollVel = THREE.MathUtils.clamp(
          spring.rollVel + rollAcc * clampedDt,
          -4.0,
          4.0,
        );
        spring.roll = THREE.MathUtils.clamp(
          spring.roll + spring.rollVel * clampedDt,
          -0.55,
          0.55,
        );

        const yawAcc =
          (targetYaw - spring.yaw) * spring.stiffness -
          spring.yawVel * spring.damping;
        spring.yawVel = THREE.MathUtils.clamp(
          spring.yawVel + yawAcc * clampedDt,
          -4.0,
          4.0,
        );
        spring.yaw = THREE.MathUtils.clamp(
          spring.yaw + spring.yawVel * clampedDt,
          -0.45,
          0.45,
        );

        spring.bone.rotation.x = spring.restX + spring.pitch;
        spring.bone.rotation.y = spring.restY + spring.yaw;
        spring.bone.rotation.z = spring.restZ + spring.roll;
      }
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;

      if (mixer) {
        mixer.stopAllAction();
        mixer.uncacheRoot(modelScene);
        mixer = null;
      }

      root.removeFromParent();

      const geometries = new Set<THREE.BufferGeometry>();
      const materials = new Set<THREE.Material>();
      const skeletons = new Set<THREE.Skeleton>();

      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (obj.geometry) {
            geometries.add(obj.geometry);
          }
          if (Array.isArray(obj.material)) {
            for (const mat of obj.material) {
              materials.add(mat);
            }
          } else if (obj.material) {
            materials.add(obj.material);
          }
          if (obj instanceof THREE.SkinnedMesh && obj.skeleton) {
            skeletons.add(obj.skeleton);
          }
        }
      });

      for (const mat of clonedMaterials) {
        materials.add(mat);
      }

      for (const skeleton of skeletons) {
        skeleton.dispose();
      }

      for (const geometry of geometries) {
        geometry.dispose();
      }

      for (const material of materials) {
        disposeMaterialTextures(material, sharedEnvMap);
        material.dispose();
      }

      if (options.revokeUrlOnDispose) {
        URL.revokeObjectURL(url);
      }
    },
  };
}
