import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';

// Minimal FileReader shim for GLTFExporter binary output under Node 22
if (typeof globalThis.FileReader === 'undefined') {
  class NodeFileReader {
    result = null;
    onloadend = null;
    onerror = null;

    readAsArrayBuffer(blob) {
      blob
        .arrayBuffer()
        .then((buffer) => {
          this.result = buffer;
          if (typeof this.onloadend === 'function') {
            this.onloadend({ target: this });
          }
        })
        .catch((err) => {
          if (typeof this.onerror === 'function') {
            this.onerror(err);
          }
        });
    }

    readAsDataURL(blob) {
      blob
        .arrayBuffer()
        .then((buffer) => {
          const base64 = Buffer.from(buffer).toString('base64');
          this.result = `data:${blob.type || 'application/octet-stream'};base64,${base64}`;
          if (typeof this.onloadend === 'function') {
            this.onloadend({ target: this });
          }
        })
        .catch((err) => {
          if (typeof this.onerror === 'function') {
            this.onerror(err);
          }
        });
    }
  }
  globalThis.FileReader = NodeFileReader;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT_PATH = resolve(__dirname, '../public/models/omegamon.glb');

function addPart(parent, name, geometry, material, pos, rot = [0, 0, 0], scale = [1, 1, 1]) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.position.set(pos[0], pos[1], pos[2]);
  mesh.rotation.set(rot[0], rot[1], rot[2]);
  mesh.scale.set(scale[0], scale[1], scale[2]);
  parent.add(mesh);
  return mesh;
}

/**
 * Builds a subdivided cloth plane geometry for the skinned cape.
 * Top edge sits at y = topY, z = zOffset; hangs downward toward y = bottomY.
 * Uses 3 horizontal bone columns (left=0, center=1, right=2) and 3 vertical
 * segments per column (bone indices 1..9, root bone 0).
 */
function buildCapeGeometry(topY, bottomY, topHalfWidth, bottomHalfWidth, zBase, flipZ) {
  const segX = 12;
  const segY = 12;
  const positions = [];
  const uvs = [];
  const indices = [];
  const skinIndices = [];
  const skinWeights = [];

  for (let iy = 0; iy <= segY; iy++) {
    const v = iy / segY; // 0 = top shoulder edge, 1 = bottom hem
    const y = THREE.MathUtils.lerp(topY, bottomY, v);
    const halfW = THREE.MathUtils.lerp(topHalfWidth, bottomHalfWidth, v);
    // Slight natural backward drape along -Z as the cloth descends
    const zCurve = zBase - v * v * 0.14 - (flipZ ? 0.014 : 0);

    for (let ix = 0; ix <= segX; ix++) {
      const u = ix / segX; // 0 = left (+X), 1 = right (-X)
      const x = THREE.MathUtils.lerp(halfW, -halfW, u);
      const arch = Math.sin(u * Math.PI) * 0.06;
      const ripple = Math.sin(u * Math.PI * 3) * 0.018 * v;
      positions.push(x, y, zCurve - arch + ripple);
      uvs.push(u, 1 - v);

      // Horizontal chain blend weights (0: left, 1: center, 2: right)
      let wL = 0;
      let wC = 0;
      let wR = 0;
      if (u <= 0.5) {
        const t = u * 2; // 0 -> left, 1 -> center
        wL = 1 - t;
        wC = t;
      } else {
        const t = (u - 0.5) * 2; // 0 -> center, 1 -> right
        wC = 1 - t;
        wR = t;
      }

      // Vertical bone level blend: bone chain order is [01, 02, 03]
      // Bones: 0=Cape_Root, 1..3=Left, 4..6=Center, 7..9=Right
      const vScaled = v * 2.4;
      const level = Math.min(2, Math.floor(vScaled));
      const nextLevel = Math.min(2, level + 1);
      const frac = level === nextLevel ? 0 : Math.min(1, vScaled - level);

      // Pick dominant two chains (always at most 2 chains non-zero)
      const chainPairs = [];
      if (wL > 0.001) chainPairs.push([1, wL]);
      if (wC > 0.001) chainPairs.push([4, wC]);
      if (wR > 0.001) chainPairs.push([7, wR]);
      while (chainPairs.length < 2) {
        chainPairs.push([chainPairs[0][0], 0]);
      }

      const b0 = chainPairs[0][0] + level;
      const b1 = chainPairs[0][0] + nextLevel;
      const b2 = chainPairs[1][0] + level;
      const b3 = chainPairs[1][0] + nextLevel;

      const s0 = chainPairs[0][1] * (1 - frac);
      const s1 = chainPairs[0][1] * frac;
      const s2 = chainPairs[1][1] * (1 - frac);
      const s3 = chainPairs[1][1] * frac;
      const sum = s0 + s1 + s2 + s3 || 1;

      skinIndices.push(b0, b1, b2, b3);
      skinWeights.push(s0 / sum, s1 / sum, s2 / sum, s3 / sum);
    }
  }

  const stride = segX + 1;
  for (let iy = 0; iy < segY; iy++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = (iy + 1) * stride + ix;
      const d = c + 1;
      if (!flipZ) {
        indices.push(a, c, b, b, c, d);
      } else {
        indices.push(a, b, c, b, d, c);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildOmegamonScene() {
  const scene = new THREE.Scene();
  const root = new THREE.Group();
  root.name = 'Omegamon';
  scene.add(root);

  // Materials (named cleanly so omegamon.ts classifies Armor / Weapon / Cape)
  const armorWhiteMat = new THREE.MeshStandardMaterial({
    name: 'Armor_WhiteMat',
    color: 0xf4f7fb,
    metalness: 0.28,
    roughness: 0.26,
  });
  const armorGoldMat = new THREE.MeshStandardMaterial({
    name: 'Armor_GoldMat',
    color: 0xeab308,
    metalness: 0.82,
    roughness: 0.24,
  });
  const armorUndersuitMat = new THREE.MeshStandardMaterial({
    name: 'Armor_UndersuitMat',
    color: 0x1e293b,
    metalness: 0.35,
    roughness: 0.48,
  });
  const armorEmissiveMat = new THREE.MeshStandardMaterial({
    name: 'Armor_EmissiveMat',
    color: 0x38bdf8,
    emissive: 0x0284c7,
    emissiveIntensity: 0.7,
    metalness: 0.3,
    roughness: 0.2,
  });
  const weaponOrangeMat = new THREE.MeshStandardMaterial({
    name: 'Weapon_WarGreyMat',
    color: 0xf97316,
    metalness: 0.72,
    roughness: 0.24,
  });
  const weaponBlueMat = new THREE.MeshStandardMaterial({
    name: 'Weapon_MetalGaruruMat',
    color: 0x2563eb,
    metalness: 0.75,
    roughness: 0.22,
  });
  const weaponChromeMat = new THREE.MeshStandardMaterial({
    name: 'Weapon_ChromeMat',
    color: 0xe2e8f0,
    metalness: 0.92,
    roughness: 0.14,
  });
  const weaponDarkChromeMat = new THREE.MeshStandardMaterial({
    name: 'Weapon_DarkChromeMat',
    color: 0x64748b,
    metalness: 0.90,
    roughness: 0.18,
  });
  const weaponGlowMat = new THREE.MeshStandardMaterial({
    name: 'Weapon_EnergyMat',
    color: 0x7dd3fc,
    emissive: 0x0ea5e9,
    emissiveIntensity: 0.85,
    metalness: 0.3,
    roughness: 0.15,
  });
  const capeWhiteMat = new THREE.MeshStandardMaterial({
    name: 'Cape_WhiteMat',
    color: 0xf8fafc,
    metalness: 0.04,
    roughness: 0.72,
    side: THREE.DoubleSide,
  });
  const capeCrimsonMat = new THREE.MeshStandardMaterial({
    name: 'Cape_CrimsonMat',
    color: 0xdc2626,
    metalness: 0.04,
    roughness: 0.75,
    side: THREE.DoubleSide,
  });

  // --- Torso & Waist (sleek heroic knight silhouette, +Z forward) ---
  addPart(root, 'Armor_Torso', new THREE.BoxGeometry(0.68, 0.54, 0.42), armorWhiteMat, [0, 1.56, 0.0]);
  addPart(root, 'Armor_ChestPlate', new THREE.BoxGeometry(0.74, 0.34, 0.16), armorWhiteMat, [0, 1.66, 0.18], [-0.14, 0, 0]);
  addPart(root, 'Armor_ChestCrest', new THREE.OctahedronGeometry(0.11, 0), armorEmissiveMat, [0, 1.66, 0.27], [0, 0, Math.PI / 4], [0.9, 1.1, 0.5]);
  addPart(root, 'Armor_CollarGold', new THREE.BoxGeometry(0.46, 0.10, 0.42), armorGoldMat, [0, 1.85, 0.02]);
  addPart(root, 'Armor_Waist', new THREE.CylinderGeometry(0.20, 0.24, 0.32, 8), armorUndersuitMat, [0, 1.18, 0.0]);
  addPart(root, 'Armor_Belt', new THREE.BoxGeometry(0.50, 0.12, 0.34), armorWhiteMat, [0, 1.04, 0.0]);
  addPart(root, 'Armor_BeltBuckle', new THREE.BoxGeometry(0.18, 0.10, 0.08), armorGoldMat, [0, 1.04, 0.18]);
  addPart(root, 'Armor_Backpack', new THREE.BoxGeometry(0.50, 0.38, 0.20), armorUndersuitMat, [0, 1.62, -0.22]);

  // --- Head & Helmet Crest ---
  addPart(root, 'Armor_Neck', new THREE.CylinderGeometry(0.10, 0.12, 0.16, 8), armorUndersuitMat, [0, 1.94, 0.02]);
  addPart(root, 'Armor_Head', new THREE.BoxGeometry(0.32, 0.32, 0.34), armorWhiteMat, [0, 2.10, 0.03]);
  addPart(root, 'Armor_Visor', new THREE.BoxGeometry(0.26, 0.09, 0.06), armorEmissiveMat, [0, 2.09, 0.19]);
  addPart(root, 'Armor_ChinGuard', new THREE.BoxGeometry(0.24, 0.10, 0.10), armorUndersuitMat, [0, 1.99, 0.17]);
  addPart(root, 'Armor_HelmetHornC', new THREE.ConeGeometry(0.05, 0.28, 4), armorGoldMat, [0, 2.34, 0.08], [0.22, 0, 0]);
  addPart(root, 'Armor_HelmetHornL', new THREE.ConeGeometry(0.04, 0.24, 4), armorWhiteMat, [0.16, 2.28, 0.02], [-0.24, 0, -0.45]);
  addPart(root, 'Armor_HelmetHornR', new THREE.ConeGeometry(0.04, 0.24, 4), armorWhiteMat, [-0.16, 2.28, 0.02], [-0.24, 0, 0.45]);

  // --- Shoulders ---
  addPart(root, 'Armor_ShoulderL', new THREE.BoxGeometry(0.34, 0.32, 0.42), armorWhiteMat, [0.50, 1.72, 0.02], [0, 0, -0.22]);
  addPart(root, 'Armor_ShoulderTrimL', new THREE.BoxGeometry(0.36, 0.08, 0.44), armorGoldMat, [0.50, 1.86, 0.02], [0, 0, -0.22]);
  addPart(root, 'Armor_ShoulderR', new THREE.BoxGeometry(0.34, 0.32, 0.42), armorWhiteMat, [-0.50, 1.72, 0.02], [0, 0, 0.22]);
  addPart(root, 'Armor_ShoulderTrimR', new THREE.BoxGeometry(0.36, 0.08, 0.44), armorGoldMat, [-0.50, 1.86, 0.02], [0, 0, 0.22]);

  // --- Left Arm (+X): WarGreymon Head & Grey Sword ---
  addPart(root, 'Armor_UpperArmL', new THREE.CylinderGeometry(0.095, 0.085, 0.38, 8), armorUndersuitMat, [0.54, 1.44, 0.04], [-0.18, 0, -0.10]);
  addPart(root, 'Weapon_WarGreymonHead', new THREE.BoxGeometry(0.30, 0.26, 0.38), weaponOrangeMat, [0.60, 1.24, 0.20], [0.18, 0, 0]);
  addPart(root, 'Weapon_WarGreymonSnout', new THREE.BoxGeometry(0.24, 0.14, 0.18), armorGoldMat, [0.60, 1.22, 0.40], [0.22, 0, 0]);
  addPart(root, 'Weapon_WarGreymonHornL', new THREE.ConeGeometry(0.036, 0.24, 4), weaponChromeMat, [0.70, 1.38, 0.22], [-0.65, 0, -0.25]);
  addPart(root, 'Weapon_WarGreymonHornR', new THREE.ConeGeometry(0.036, 0.24, 4), weaponChromeMat, [0.50, 1.38, 0.22], [-0.65, 0, 0.25]);
  // Grey Sword broad blade extending along +Z
  addPart(root, 'Weapon_GreySwordBase', new THREE.BoxGeometry(0.14, 0.18, 0.20), weaponDarkChromeMat, [0.60, 1.18, 0.50]);
  addPart(root, 'Weapon_GreySword', new THREE.BoxGeometry(0.06, 0.16, 1.12), weaponChromeMat, [0.60, 1.18, 1.08]);
  addPart(root, 'Weapon_GreySwordTip', new THREE.ConeGeometry(0.11, 0.28, 4), weaponChromeMat, [0.60, 1.18, 1.76], [Math.PI / 2, Math.PI / 4, 0], [0.42, 1.0, 1.0]);
  addPart(root, 'Weapon_GreySwordEdge', new THREE.BoxGeometry(0.072, 0.035, 1.02), weaponGlowMat, [0.60, 1.18, 1.06]);

  // --- Right Arm (-X): MetalGarurumon Head & Garuru Cannon ---
  addPart(root, 'Armor_UpperArmR', new THREE.CylinderGeometry(0.095, 0.085, 0.38, 8), armorUndersuitMat, [-0.54, 1.44, 0.04], [-0.18, 0, 0.10]);
  addPart(root, 'Weapon_MetalGarurumonHead', new THREE.BoxGeometry(0.30, 0.26, 0.40), weaponBlueMat, [-0.60, 1.24, 0.20], [0.16, 0, 0]);
  addPart(root, 'Weapon_MetalGarurumonEarL', new THREE.ConeGeometry(0.04, 0.22, 4), weaponChromeMat, [-0.51, 1.40, 0.16], [-0.6, 0, -0.18]);
  addPart(root, 'Weapon_MetalGarurumonEarR', new THREE.ConeGeometry(0.04, 0.22, 4), weaponChromeMat, [-0.69, 1.40, 0.16], [-0.6, 0, 0.18]);
  // Garuru Cannon barrel extending along +Z
  addPart(root, 'Weapon_GaruruCannon', new THREE.CylinderGeometry(0.105, 0.125, 0.72, 10), weaponDarkChromeMat, [-0.60, 1.20, 0.68], [Math.PI / 2, 0, 0]);
  addPart(root, 'Weapon_GaruruCannonRing', new THREE.TorusGeometry(0.105, 0.022, 8, 16), weaponChromeMat, [-0.60, 1.20, 1.02]);
  addPart(root, 'Weapon_GaruruCannonMuzzle', new THREE.CylinderGeometry(0.068, 0.068, 0.06, 10), weaponGlowMat, [-0.60, 1.20, 1.04], [Math.PI / 2, 0, 0]);

  // --- Legs & Boots (feet soles flush at y = 0.00) ---
  for (const [side, suffix] of [[1, 'L'], [-1, 'R']]) {
    const x = side * 0.21;
    addPart(root, `Armor_Thigh${suffix}`, new THREE.BoxGeometry(0.20, 0.44, 0.24), armorWhiteMat, [x, 0.78, 0.0]);
    addPart(root, `Armor_KneeGold${suffix}`, new THREE.BoxGeometry(0.22, 0.14, 0.10), armorGoldMat, [x, 0.56, 0.12]);
    addPart(root, `Armor_Leg${suffix}`, new THREE.BoxGeometry(0.18, 0.42, 0.22), armorWhiteMat, [x, 0.36, -0.01]);
    addPart(root, `Armor_Boot${suffix}`, new THREE.BoxGeometry(0.22, 0.15, 0.38), armorWhiteMat, [x, 0.075, 0.08]);
    addPart(root, `Armor_BootTip${suffix}`, new THREE.BoxGeometry(0.18, 0.10, 0.10), armorGoldMat, [x, 0.05, 0.27]);
  }

  // --- Rigged Skinned Cape (10 bones: Cape_Root + 3 chains x 3 segments) ---
  const capeRoot = new THREE.Bone();
  capeRoot.name = 'Cape_Root';
  capeRoot.position.set(0, 1.82, -0.26);

  const makeChain = (label, xOffset) => {
    const b1 = new THREE.Bone();
    b1.name = `Cape_${label}_01`;
    b1.position.set(xOffset, 0.0, 0.0);
    capeRoot.add(b1);

    const b2 = new THREE.Bone();
    b2.name = `Cape_${label}_02`;
    b2.position.set(0, -0.52, -0.04);
    b1.add(b2);

    const b3 = new THREE.Bone();
    b3.name = `Cape_${label}_03`;
    b3.position.set(0, -0.54, -0.05);
    b2.add(b3);

    return [b1, b2, b3];
  };

  const leftChain = makeChain('Left', 0.42);
  const centerChain = makeChain('Center', 0.0);
  const rightChain = makeChain('Right', -0.42);
  const bones = [capeRoot, ...leftChain, ...centerChain, ...rightChain];

  const capeOuterGeo = buildCapeGeometry(1.82, 0.28, 0.46, 0.78, -0.26, false);
  const capeInnerGeo = buildCapeGeometry(1.82, 0.28, 0.45, 0.77, -0.26, true);

  const capeOuter = new THREE.SkinnedMesh(capeOuterGeo, capeWhiteMat);
  capeOuter.name = 'Cape_Outer';
  const capeInner = new THREE.SkinnedMesh(capeInnerGeo, capeCrimsonMat);
  capeInner.name = 'Cape_Inner';

  capeOuter.add(capeRoot);
  const skeleton = new THREE.Skeleton(bones);
  capeOuter.bind(skeleton);
  capeInner.bind(skeleton);
  root.add(capeOuter, capeInner);

  return scene;
}

async function main() {
  await mkdir(dirname(OUTPUT_PATH), { recursive: true });
  const scene = buildOmegamonScene();
  const exporter = new GLTFExporter();
  const glb = await exporter.parseAsync(scene, { binary: true });
  if (!(glb instanceof ArrayBuffer)) {
    throw new Error('Expected binary ArrayBuffer from GLTFExporter.');
  }
  await writeFile(OUTPUT_PATH, Buffer.from(glb));
  console.log(`Generated ${OUTPUT_PATH} (${(glb.byteLength / 1024).toFixed(1)} KB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
