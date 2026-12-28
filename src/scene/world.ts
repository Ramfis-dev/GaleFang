import * as THREE from 'three';

export const WORLD_HALF_SIZE = 220;

export interface WorldHandle {
  update(dt: number, playerPos: THREE.Vector3): void;
  groundSize: number;
  dispose(): void;
}

const SUN_DIR = new THREE.Vector3(0.46, 0.74, 0.49).normalize();
const SHADOW_FRUSTUM_HALF = 34;
const SUN_DISTANCE = 58;

/** Simple deterministic Mulberry32 PRNG so landmarks are always reproducible. */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a crisp repeating meadow texture (10m x 10m per tile when repeated 44x44
 * on a 440m plane) combining two-tone grass checkerboard, organic speckle, and subtle
 * 5m/1m meter grid lines so running speed and distance read immediately.
 */
function createMeadowTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize 2D context for meadow texture.');
  }

  const rng = createSeededRng(20261228);

  // Two-tone sunlit meadow checkerboard (2x2 blocks of 5m each)
  const half = size / 2;
  ctx.fillStyle = '#5ca84c';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#67b554';
  ctx.fillRect(0, 0, half, half);
  ctx.fillRect(half, half, half, half);

  // Soft organic grass speckle for tactile depth
  for (let i = 0; i < 4200; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 1 + rng() * 2.6;
    const bright = rng() > 0.48;
    ctx.fillStyle = bright
      ? `rgba(176, 226, 128, ${(0.07 + rng() * 0.1).toFixed(3)})`
      : `rgba(48, 108, 42, ${(0.06 + rng() * 0.09).toFixed(3)})`;
    ctx.fillRect(x, y, r, r * (1.2 + rng() * 1.4));
  }

  // Faint 1m sub-grid (10 cells per 10m tile)
  const meterStep = size / 10;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 1; i < 10; i++) {
    if (i === 5) continue;
    const p = i * meterStep + 0.5;
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
  }
  ctx.stroke();

  // Crisp subtle 5m major grid lines
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, size);
  ctx.moveTo(half, 0);
  ctx.lineTo(half, size);
  ctx.moveTo(0, 0);
  ctx.lineTo(size, 0);
  ctx.moveTo(0, half);
  ctx.lineTo(size, half);
  ctx.stroke();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(44, 44);
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Sky gradient dome with sunlit horizon and subtle glowing solar disc.
 */
function createSkyDome(): THREE.Mesh {
  const skyGeo = new THREE.SphereGeometry(480, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTopColor: { value: new THREE.Color('#2474cf') },
      uMidColor: { value: new THREE.Color('#7bc8f5') },
      uHorizonColor: { value: new THREE.Color('#e4f2d8') },
      uSunDir: { value: SUN_DIR.clone() },
      uSunColor: { value: new THREE.Color('#fff9dc') },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uTopColor;
      uniform vec3 uMidColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      varying vec3 vWorldDir;

      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = clamp(dir.y, 0.0, 1.0);

        // Smooth three-stop gradient from warm sunlit horizon to deep cerulean zenith
        vec3 lower = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.34, h));
        vec3 sky = mix(lower, uTopColor, smoothstep(0.28, 0.92, h));

        // Subtle atmospheric horizon glow & solar disc
        float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
        float sunHalo = pow(sunDot, 10.0) * 0.24;
        float sunCore = smoothstep(0.9965, 0.9992, sunDot) * 1.15;
        sky += uSunColor * (sunHalo + sunCore);

        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });

  const dome = new THREE.Mesh(skyGeo, skyMat);
  dome.name = 'SkyDome';
  return dome;
}

/**
 * Builds the Step 1 open grassland scene:
 * - Custom sky gradient dome & atmospheric horizon fog
 * - Hemisphere fill + player-tracking shadow-casting sun light
 * - 440m x 440m textured flat meadow with meter grid & spawn plaza
 * - Stylized instanced pine trees, faceted boulders/monoliths, 4 cardinal gates,
 *   and a distant low-poly ridge framing the horizon.
 */
export function createWorld(scene: THREE.Scene): WorldHandle {
  const groundSize = WORLD_HALF_SIZE * 2;
  const rng = createSeededRng(7331);
  const worldGroup = new THREE.Group();
  worldGroup.name = 'WorldRoot';
  scene.add(worldGroup);

  const disposables: Array<{ dispose: () => void }> = [];

  // 1. Atmospheric sky & fog
  scene.fog = new THREE.Fog(0xdbeed9, 105, 310);
  const skyDome = createSkyDome();
  worldGroup.add(skyDome);
  disposables.push(skyDome.geometry, skyDome.material as THREE.Material);

  // 2. Lighting (hemisphere ambient + directional sun with player-tracking shadows)
  const hemiLight = new THREE.HemisphereLight(0xaadfff, 0x4b7a38, 0.85);
  worldGroup.add(hemiLight);

  const shadowMapSize = window.innerWidth >= 900 ? 2048 : 1024;
  const sunLight = new THREE.DirectionalLight(0xfff4dc, 2.2);
  sunLight.position.copy(SUN_DIR).multiplyScalar(SUN_DISTANCE);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(shadowMapSize, shadowMapSize);
  sunLight.shadow.camera.left = -SHADOW_FRUSTUM_HALF;
  sunLight.shadow.camera.right = SHADOW_FRUSTUM_HALF;
  sunLight.shadow.camera.top = SHADOW_FRUSTUM_HALF;
  sunLight.shadow.camera.bottom = -SHADOW_FRUSTUM_HALF;
  sunLight.shadow.camera.near = 1;
  sunLight.shadow.camera.far = 140;
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.03;
  worldGroup.add(sunLight);
  worldGroup.add(sunLight.target);

  // 3. Expansive flat grassland ground plane
  const meadowTexture = createMeadowTexture();
  disposables.push(meadowTexture);

  const groundGeo = new THREE.PlaneGeometry(groundSize, groundSize);
  groundGeo.rotateX(-Math.PI / 2);
  const groundMat = new THREE.MeshStandardMaterial({
    map: meadowTexture,
    roughness: 0.92,
    metalness: 0.02,
  });
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.name = 'GrasslandGround';
  ground.receiveShadow = true;
  worldGroup.add(ground);
  disposables.push(groundGeo, groundMat);

  // Subtle circular spawn plaza landmark at (0, 0)
  const plazaGroup = new THREE.Group();
  plazaGroup.name = 'SpawnPlaza';
  const outerRingGeo = new THREE.RingGeometry(3.4, 4.15, 48);
  outerRingGeo.rotateX(-Math.PI / 2);
  const outerRingMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8da,
    roughness: 0.88,
    metalness: 0.02,
  });
  const outerRing = new THREE.Mesh(outerRingGeo, outerRingMat);
  outerRing.position.y = 0.015;
  outerRing.receiveShadow = true;
  plazaGroup.add(outerRing);

  const innerDiscGeo = new THREE.CircleGeometry(3.4, 48);
  innerDiscGeo.rotateX(-Math.PI / 2);
  const innerDiscMat = new THREE.MeshStandardMaterial({
    color: 0x76c260,
    roughness: 0.95,
    metalness: 0.01,
  });
  const innerDisc = new THREE.Mesh(innerDiscGeo, innerDiscMat);
  innerDisc.position.y = 0.01;
  innerDisc.receiveShadow = true;
  plazaGroup.add(innerDisc);

  // Small north compass triangle pointing along -Z (initial forward direction)
  const northMarkGeo = new THREE.ConeGeometry(0.45, 1.0, 3);
  northMarkGeo.rotateX(-Math.PI / 2);
  const northMarkMat = new THREE.MeshStandardMaterial({
    color: 0x2563eb,
    roughness: 0.5,
  });
  const northMark = new THREE.Mesh(northMarkGeo, northMarkMat);
  northMark.position.set(0, 0.03, -4.65);
  northMark.scale.set(1, 0.08, 1);
  plazaGroup.add(northMark);

  worldGroup.add(plazaGroup);
  disposables.push(
    outerRingGeo,
    outerRingMat,
    innerDiscGeo,
    innerDiscMat,
    northMarkGeo,
    northMarkMat,
  );

  // =========================================================================
  // Step 2 Extension Hook:
  // Attach wind-swaying InstancedMesh / custom ShaderMaterial grass blades here
  // as a child of `worldGroup` using player position for interactive bending.
  // =========================================================================

  // 4. Stylized low-poly pine trees (InstancedMesh) in natural groves
  const treeCount = 140;
  const trunkGeo = new THREE.CylinderGeometry(0.22, 0.36, 2.2, 6);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x735139, roughness: 0.92 });
  const coneLowerGeo = new THREE.ConeGeometry(1.9, 3.6, 7);
  const coneLowerMat = new THREE.MeshStandardMaterial({
    color: 0x2d7a47,
    roughness: 0.85,
    flatShading: true,
  });
  const coneUpperGeo = new THREE.ConeGeometry(1.38, 2.9, 7);
  const coneUpperMat = new THREE.MeshStandardMaterial({
    color: 0x3b9655,
    roughness: 0.82,
    flatShading: true,
  });

  const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
  const coneLowerMesh = new THREE.InstancedMesh(coneLowerGeo, coneLowerMat, treeCount);
  const coneUpperMesh = new THREE.InstancedMesh(coneUpperGeo, coneUpperMat, treeCount);
  trunkMesh.castShadow = true;
  trunkMesh.receiveShadow = true;
  coneLowerMesh.castShadow = true;
  coneLowerMesh.receiveShadow = true;
  coneUpperMesh.castShadow = true;
  coneUpperMesh.receiveShadow = true;

  // Grove centers across the plain (keep spawn and cardinal sightlines open)
  const groveCenters: Array<{ x: number; z: number; radius: number }> = [
    { x: -34, z: -40, radius: 18 },
    { x: 42, z: -38, radius: 20 },
    { x: -58, z: 22, radius: 22 },
    { x: 56, z: 32, radius: 22 },
    { x: -26, z: 68, radius: 19 },
    { x: 28, z: 86, radius: 21 },
    { x: -96, z: -84, radius: 28 },
    { x: 96, z: -92, radius: 28 },
    { x: -112, z: 96, radius: 28 },
    { x: 108, z: 104, radius: 28 },
  ];

  const dummy = new THREE.Object3D();
  const colorTmp = new THREE.Color();

  for (let i = 0; i < treeCount; i++) {
    let x = 0;
    let z = 0;
    for (let attempt = 0; attempt < 20; attempt++) {
      if (rng() < 0.72) {
        const grove = groveCenters[Math.floor(rng() * groveCenters.length)];
        const angle = rng() * Math.PI * 2;
        const dist = Math.sqrt(rng()) * grove.radius;
        x = grove.x + Math.cos(angle) * dist;
        z = grove.z + Math.sin(angle) * dist;
      } else {
        const angle = rng() * Math.PI * 2;
        const dist = 24 + rng() * 145;
        x = Math.cos(angle) * dist;
        z = Math.sin(angle) * dist;
      }

      // Keep spawn area and straight lines to cardinal gates reasonably clear
      const nearSpawn = Math.hypot(x, z) < 16;
      const onAxisCorridor = (Math.abs(x) < 7 && Math.abs(z) < 90) || (Math.abs(z) < 7 && Math.abs(x) < 90);
      const insideWorld = Math.abs(x) < WORLD_HALF_SIZE - 26 && Math.abs(z) < WORLD_HALF_SIZE - 26;
      if (!nearSpawn && !onAxisCorridor && insideWorld) {
        break;
      }
    }

    const scale = 0.8 + rng() * 1.15;
    const rotY = rng() * Math.PI * 2;

    dummy.position.set(x, 1.1 * scale, z);
    dummy.rotation.set(0, rotY, 0);
    dummy.scale.set(scale, scale, scale);
    dummy.updateMatrix();
    trunkMesh.setMatrixAt(i, dummy.matrix);

    dummy.position.set(x, 3.45 * scale, z);
    dummy.scale.set(scale, scale, scale);
    dummy.updateMatrix();
    coneLowerMesh.setMatrixAt(i, dummy.matrix);

    dummy.position.set(x, 5.25 * scale, z);
    dummy.rotation.set(0, rotY + 0.45, 0);
    dummy.scale.set(scale, scale, scale);
    dummy.updateMatrix();
    coneUpperMesh.setMatrixAt(i, dummy.matrix);

    // Subtle organic foliage tint variation
    const tint = 0.88 + rng() * 0.24;
    colorTmp.setRGB(tint, tint, tint);
    coneLowerMesh.setColorAt(i, colorTmp);
    coneUpperMesh.setColorAt(i, colorTmp);
  }

  trunkMesh.instanceMatrix.needsUpdate = true;
  coneLowerMesh.instanceMatrix.needsUpdate = true;
  coneUpperMesh.instanceMatrix.needsUpdate = true;
  if (coneLowerMesh.instanceColor) coneLowerMesh.instanceColor.needsUpdate = true;
  if (coneUpperMesh.instanceColor) coneUpperMesh.instanceColor.needsUpdate = true;

  worldGroup.add(trunkMesh, coneLowerMesh, coneUpperMesh);
  disposables.push(
    trunkGeo,
    trunkMat,
    coneLowerGeo,
    coneLowerMat,
    coneUpperGeo,
    coneUpperMat,
  );

  // 5. Low-poly boulders and monolith blocks (InstancedMesh)
  const rockCount = 55;
  const rockGeo = new THREE.DodecahedronGeometry(1.0, 0);
  const rockMat = new THREE.MeshStandardMaterial({
    color: 0x8b949e,
    roughness: 0.9,
    metalness: 0.05,
    flatShading: true,
  });
  const rockMesh = new THREE.InstancedMesh(rockGeo, rockMat, rockCount);
  rockMesh.castShadow = true;
  rockMesh.receiveShadow = true;

  for (let i = 0; i < rockCount; i++) {
    let x = 0;
    let z = 0;
    for (let attempt = 0; attempt < 15; attempt++) {
      const angle = rng() * Math.PI * 2;
      const dist = 14 + rng() * 140;
      x = Math.cos(angle) * dist;
      z = Math.sin(angle) * dist;
      if (Math.hypot(x, z) > 13) break;
    }

    const sx = 0.8 + rng() * 2.1;
    const sy = 0.55 + rng() * 1.4;
    const sz = 0.8 + rng() * 2.1;
    dummy.position.set(x, sy * 0.42, z);
    dummy.rotation.set(rng() * 0.35, rng() * Math.PI * 2, rng() * 0.35);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    rockMesh.setMatrixAt(i, dummy.matrix);

    const shade = 0.8 + rng() * 0.3;
    colorTmp.setRGB(shade, shade * 0.98, shade * 0.95);
    rockMesh.setColorAt(i, colorTmp);
  }
  rockMesh.instanceMatrix.needsUpdate = true;
  if (rockMesh.instanceColor) rockMesh.instanceColor.needsUpdate = true;
  worldGroup.add(rockMesh);
  disposables.push(rockGeo, rockMat);

  // Simple stone block monoliths for sharp speed-reference silhouettes
  const monolithCount = 30;
  const monolithGeo = new THREE.BoxGeometry(1, 1, 1);
  const monolithMat = new THREE.MeshStandardMaterial({
    color: 0xa2aab2,
    roughness: 0.84,
    metalness: 0.04,
  });
  const monolithMesh = new THREE.InstancedMesh(monolithGeo, monolithMat, monolithCount);
  monolithMesh.castShadow = true;
  monolithMesh.receiveShadow = true;

  for (let i = 0; i < monolithCount; i++) {
    let x = 0;
    let z = 0;
    for (let attempt = 0; attempt < 20; attempt++) {
      const angle = (i / monolithCount) * Math.PI * 2 + (rng() - 0.5) * 0.28;
      const dist = 26 + rng() * 115;
      x = Math.cos(angle) * dist;
      z = Math.sin(angle) * dist;
      const onAxisCorridor =
        (Math.abs(x) < 12 && Math.abs(z) < 95) ||
        (Math.abs(z) < 12 && Math.abs(x) < 95);
      if (!onAxisCorridor) break;
    }
    const w = 0.9 + rng() * 1.4;
    const h = 1.6 + rng() * 4.2;
    const d = 0.9 + rng() * 1.4;

    dummy.position.set(x, h * 0.5, z);
    dummy.rotation.set(0, rng() * Math.PI, 0);
    dummy.scale.set(w, h, d);
    dummy.updateMatrix();
    monolithMesh.setMatrixAt(i, dummy.matrix);

    const s = 0.86 + rng() * 0.22;
    colorTmp.setRGB(s, s * 0.99, s * 0.96);
    monolithMesh.setColorAt(i, colorTmp);
  }
  monolithMesh.instanceMatrix.needsUpdate = true;
  if (monolithMesh.instanceColor) monolithMesh.instanceColor.needsUpdate = true;
  worldGroup.add(monolithMesh);
  disposables.push(monolithGeo, monolithMat);

  // 6. Four Cardinal Vista Beacon Gates (~75m North / East / South / West)
  const gatePillarGeo = new THREE.BoxGeometry(1.4, 9.2, 1.4);
  const gateLintelGeo = new THREE.BoxGeometry(8.6, 1.35, 1.8);
  const gateStoneMat = new THREE.MeshStandardMaterial({
    color: 0xd6dcd4,
    roughness: 0.78,
    metalness: 0.05,
  });
  const crystalGeo = new THREE.OctahedronGeometry(1.15, 0);
  disposables.push(gatePillarGeo, gateLintelGeo, gateStoneMat, crystalGeo);

  const beacons: Array<{ x: number; z: number; rotY: number; color: number }> = [
    { x: 0, z: -75, rotY: 0, color: 0x38bdf8 },       // North — Sky Blue
    { x: 75, z: 0, rotY: Math.PI / 2, color: 0xfbbf24 }, // East — Amber
    { x: 0, z: 75, rotY: 0, color: 0xfb7185 },        // South — Coral
    { x: -75, z: 0, rotY: Math.PI / 2, color: 0x34d399 }, // West — Emerald
  ];

  const floatingCrystals: Array<{ mesh: THREE.Mesh; baseY: number; phase: number }> = [];

  beacons.forEach((b, idx) => {
    const gate = new THREE.Group();
    gate.position.set(b.x, 0, b.z);
    gate.rotation.y = b.rotY;

    const leftPillar = new THREE.Mesh(gatePillarGeo, gateStoneMat);
    leftPillar.position.set(-3.1, 4.6, 0);
    leftPillar.castShadow = true;
    leftPillar.receiveShadow = true;

    const rightPillar = new THREE.Mesh(gatePillarGeo, gateStoneMat);
    rightPillar.position.set(3.1, 4.6, 0);
    rightPillar.castShadow = true;
    rightPillar.receiveShadow = true;

    const lintel = new THREE.Mesh(gateLintelGeo, gateStoneMat);
    lintel.position.set(0, 9.4, 0);
    lintel.castShadow = true;
    lintel.receiveShadow = true;

    const crystalMat = new THREE.MeshStandardMaterial({
      color: b.color,
      emissive: b.color,
      emissiveIntensity: 0.45,
      roughness: 0.2,
      metalness: 0.25,
      flatShading: true,
    });
    const crystal = new THREE.Mesh(crystalGeo, crystalMat);
    crystal.position.set(0, 12.2, 0);
    floatingCrystals.push({ mesh: crystal, baseY: 12.2, phase: idx * 1.4 });
    disposables.push(crystalMat);

    gate.add(leftPillar, rightPillar, lintel, crystal);
    worldGroup.add(gate);
  });

  // 7. Distant perimeter low-poly mountain/hill ridge framing the horizon
  const ridgeCount = 40;
  const ridgeGeo = new THREE.ConeGeometry(28, 34, 6);
  const ridgeMat = new THREE.MeshStandardMaterial({
    color: 0x6ea07e,
    roughness: 0.96,
    flatShading: true,
  });
  const ridgeMesh = new THREE.InstancedMesh(ridgeGeo, ridgeMat, ridgeCount);
  for (let i = 0; i < ridgeCount; i++) {
    const angle = (i / ridgeCount) * Math.PI * 2 + (rng() - 0.5) * 0.08;
    const dist = 205 + rng() * 20;
    const sx = 0.85 + rng() * 0.95;
    const sy = 0.55 + rng() * 1.05;
    dummy.position.set(Math.cos(angle) * dist, 14 * sy - 4, Math.sin(angle) * dist);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(sx, sy, sx);
    dummy.updateMatrix();
    ridgeMesh.setMatrixAt(i, dummy.matrix);
  }
  ridgeMesh.instanceMatrix.needsUpdate = true;
  worldGroup.add(ridgeMesh);
  disposables.push(ridgeGeo, ridgeMat);

  // Shadow texel size used for snapping the tracking directional light to avoid shadow shimmer
  const texelSize = (SHADOW_FRUSTUM_HALF * 2) / shadowMapSize;
  let elapsed = 0;

  return {
    groundSize,
    update(dt: number, playerPos: THREE.Vector3): void {
      elapsed += dt;

      // Gently animate cardinal beacon crystals
      for (const item of floatingCrystals) {
        item.mesh.rotation.y += dt * 0.85;
        item.mesh.position.y = item.baseY + Math.sin(elapsed * 1.8 + item.phase) * 0.45;
      }

      // Track player with the directional shadow camera, snapped to shadow-map texel grid
      const snappedX = Math.round(playerPos.x / texelSize) * texelSize;
      const snappedZ = Math.round(playerPos.z / texelSize) * texelSize;

      sunLight.target.position.set(snappedX, 0, snappedZ);
      sunLight.position.set(
        snappedX + SUN_DIR.x * SUN_DISTANCE,
        SUN_DIR.y * SUN_DISTANCE,
        snappedZ + SUN_DIR.z * SUN_DISTANCE,
      );
      sunLight.target.updateMatrixWorld();
    },
    dispose(): void {
      scene.remove(worldGroup);
      for (const d of disposables) {
        d.dispose();
      }
      sunLight.dispose();
    },
  };
}
