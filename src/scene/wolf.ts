import * as THREE from 'three';

export interface WolfAnimationState {
  /** Horizontal speed in m/s. */
  speed: number;
  /** Vertical velocity in m/s (positive rising, negative falling). */
  verticalVelocity: number;
  /** Whether the character is touching the ground. */
  isGrounded: boolean;
  /** Whether dash is active. */
  isDashing: boolean;
  /** Normalized turn indicator (-1..1) for subtle head and tail counter-sway. */
  turnFactor?: number;
}

export interface WolfRig {
  /** Root group (+Z forward, paws seated flush on y = 0 at rest). */
  readonly root: THREE.Group;
  /** Updates procedural breathing, trot/gallop run, dash, and jump poses. */
  update(dt: number, state: WolfAnimationState): void;
  /** Releases geometries, materials, and textures owned by the wolf rig. */
  dispose(): void;
}

interface LegRig {
  upperPivot: THREE.Group;
  lowerPivot: THREE.Group;
  isFront: boolean;
  isLeft: boolean;
}

const BASE_BODY_Y = 0.78;
const HIP_OFFSET_Y = -0.04;
const WALK_SPEED_REF = 10.5;
const DASH_SPEED_REF = 19.0;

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
 * Generates a snow-white fur texture with bold jagged cobalt-blue and ice-blue
 * tiger stripes inspired by Garurumon.
 */
function createWolfStripeTexture(): THREE.CanvasTexture {
  const width = 512;
  const height = 256;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not create 2D context for wolf fur texture.');
  }

  const rng = createSeededRng(4207);

  // Soft snow-white fur base
  ctx.fillStyle = '#f4f7fb';
  ctx.fillRect(0, 0, width, height);

  // Subtle cool-silver fur directional strokes
  for (let i = 0; i < 1800; i++) {
    const x = rng() * width;
    const y = rng() * height;
    const len = 8 + rng() * 14;
    ctx.strokeStyle =
      rng() > 0.45
        ? 'rgba(203, 213, 225, 0.24)'
        : 'rgba(255, 255, 255, 0.42)';
    ctx.lineWidth = 1 + rng() * 1.4;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rng() - 0.5) * 4, y + len);
    ctx.stroke();
  }

  // Bold cobalt-blue jagged tiger stripes across upper back and flanks
  const stripeCenters = [58, 134, 210, 290, 368, 446];
  stripeCenters.forEach((cx, idx) => {
    const halfW = 14 + (idx % 2) * 5;
    const depth = height * (0.64 + (idx % 3) * 0.08);

    // Outer ice-blue edge glow for crisp stylized readability
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.moveTo(cx - halfW - 4, 0);
    ctx.lineTo(cx - halfW * 0.65 - 6, depth * 0.36);
    ctx.lineTo(cx - 2, depth + 6);
    ctx.lineTo(cx + halfW * 0.55 + 5, depth * 0.42);
    ctx.lineTo(cx + halfW + 4, 0);
    ctx.closePath();
    ctx.fill();

    // Primary deep cobalt-blue stripe
    ctx.fillStyle = '#1d4ed8';
    ctx.beginPath();
    ctx.moveTo(cx - halfW, 0);
    ctx.lineTo(cx - halfW * 0.55 - 3, depth * 0.32);
    ctx.lineTo(cx + halfW * 0.15, depth * 0.55);
    ctx.lineTo(cx - 1, depth);
    ctx.lineTo(cx + halfW * 0.55, depth * 0.46);
    ctx.lineTo(cx + halfW * 0.3, depth * 0.25);
    ctx.lineTo(cx + halfW, 0);
    ctx.closePath();
    ctx.fill();
  });

  // Soft white belly fade along bottom edge
  const bellyFade = ctx.createLinearGradient(0, height * 0.68, 0, height);
  bellyFade.addColorStop(0, 'rgba(244, 247, 251, 0)');
  bellyFade.addColorStop(1, 'rgba(244, 247, 251, 1)');
  ctx.fillStyle = bellyFade;
  ctx.fillRect(0, height * 0.68, width, height * 0.32);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

function enableShadows(object: THREE.Object3D): void {
  object.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });
}

function shortestDelta(current: number, target: number): number {
  return target - current;
}

/**
 * Builds a procedural Garurumon-inspired quadruped wolf model using Three.js primitives.
 * Local orientation: +Z forward, resting paw soles flush at y = 0.
 */
export function createWolfModel(): WolfRig {
  const disposables: Array<{ dispose: () => void }> = [];
  const trackGeo = <T extends THREE.BufferGeometry>(geo: T): T => {
    disposables.push(geo);
    return geo;
  };
  const trackMat = <T extends THREE.Material>(mat: T): T => {
    disposables.push(mat);
    return mat;
  };

  // Materials
  const stripeTexture = createWolfStripeTexture();
  disposables.push(stripeTexture);

  const whiteFurMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf4f7fb,
      roughness: 0.62,
      metalness: 0.02,
    }),
  );
  const stripedBodyMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: stripeTexture,
      roughness: 0.58,
      metalness: 0.03,
    }),
  );
  const stripeBlueMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1d4ed8,
      roughness: 0.42,
      metalness: 0.06,
      emissive: 0x1e3a8a,
      emissiveIntensity: 0.08,
    }),
  );
  const iceBlueMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      roughness: 0.38,
      metalness: 0.04,
      emissive: 0x0284c7,
      emissiveIntensity: 0.12,
    }),
  );
  const darkAccentMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.36,
      metalness: 0.1,
    }),
  );
  const eyeGoldMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.55,
      roughness: 0.2,
    }),
  );

  // Root and articulated skeleton pivots
  const root = new THREE.Group();
  root.name = 'WolfModelRoot';

  const bodyGroup = new THREE.Group();
  bodyGroup.name = 'WolfBodyGroup';
  bodyGroup.position.set(0, BASE_BODY_Y, 0);
  root.add(bodyGroup);

  // --- Torso (broad chest, athletic waist, muscular hindquarters) ---
  const chestGeo = trackGeo(new THREE.BoxGeometry(0.60, 0.48, 0.58));
  const chest = new THREE.Mesh(chestGeo, stripedBodyMat);
  chest.position.set(0, 0.06, 0.30);
  bodyGroup.add(chest);

  const midTorsoGeo = trackGeo(new THREE.BoxGeometry(0.49, 0.40, 0.52));
  const midTorso = new THREE.Mesh(midTorsoGeo, stripedBodyMat);
  midTorso.position.set(0, 0.05, -0.06);
  bodyGroup.add(midTorso);

  const rumpGeo = trackGeo(new THREE.BoxGeometry(0.54, 0.43, 0.46));
  const rump = new THREE.Mesh(rumpGeo, stripedBodyMat);
  rump.position.set(0, 0.06, -0.40);
  bodyGroup.add(rump);

  // Crisp white belly plate under torso
  const bellyGeo = trackGeo(new THREE.BoxGeometry(0.42, 0.10, 1.02));
  const belly = new THREE.Mesh(bellyGeo, whiteFurMat);
  belly.position.set(0, -0.16, -0.02);
  bodyGroup.add(belly);

  // Sculpted 3D dorsal blue stripe arches & flank bars so silhouette pops from behind
  const spineBandGeo = trackGeo(new THREE.BoxGeometry(0.63, 0.16, 0.10));
  const spineBandNarrowGeo = trackGeo(new THREE.BoxGeometry(0.53, 0.15, 0.10));
  const spinePositions: Array<{ z: number; y: number; tilt: number; narrow: boolean }> = [
    { z: 0.42, y: 0.23, tilt: -0.22, narrow: false },
    { z: 0.18, y: 0.23, tilt: -0.18, narrow: false },
    { z: -0.08, y: 0.21, tilt: -0.16, narrow: true },
    { z: -0.34, y: 0.22, tilt: -0.20, narrow: true },
  ];
  for (const s of spinePositions) {
    const band = new THREE.Mesh(
      s.narrow ? spineBandNarrowGeo : spineBandGeo,
      stripeBlueMat,
    );
    band.position.set(0, s.y, s.z);
    band.rotation.x = s.tilt;
    bodyGroup.add(band);
  }

  // Swept-back shoulder & dorsal fur fins (ice-blue + cobalt accents)
  const finGeo = trackGeo(new THREE.ConeGeometry(0.11, 0.34, 4));
  const dorsalFinCoords: Array<{ x: number; y: number; z: number; rotX: number; rotZ: number; scale: number; mat: THREE.Material }> = [
    { x: 0, y: 0.36, z: 0.28, rotX: -1.05, rotZ: 0, scale: 1.05, mat: stripeBlueMat },
    { x: 0, y: 0.31, z: -0.02, rotX: -1.12, rotZ: 0, scale: 0.85, mat: iceBlueMat },
    { x: 0, y: 0.30, z: -0.28, rotX: -1.18, rotZ: 0, scale: 0.78, mat: stripeBlueMat },
    { x: 0.28, y: 0.22, z: 0.28, rotX: -1.05, rotZ: -0.38, scale: 0.82, mat: whiteFurMat },
    { x: -0.28, y: 0.22, z: 0.28, rotX: -1.05, rotZ: 0.38, scale: 0.82, mat: whiteFurMat },
  ];
  for (const f of dorsalFinCoords) {
    const fin = new THREE.Mesh(finGeo, f.mat);
    fin.position.set(f.x, f.y, f.z);
    fin.rotation.set(f.rotX, 0, f.rotZ);
    fin.scale.setScalar(f.scale);
    bodyGroup.add(fin);
  }

  // --- Neck & Spiky Garurumon Mane Ruff ---
  const neckGroup = new THREE.Group();
  neckGroup.name = 'WolfNeckGroup';
  neckGroup.position.set(0, 0.14, 0.46);
  bodyGroup.add(neckGroup);

  const neckGeo = trackGeo(new THREE.CylinderGeometry(0.20, 0.28, 0.46, 8));
  const neck = new THREE.Mesh(neckGeo, whiteFurMat);
  neck.position.set(0, 0.10, 0.08);
  neck.rotation.x = 0.56;
  neckGroup.add(neck);

  // Fluffy chest bib protruding forward
  const chestBibGeo = trackGeo(new THREE.ConeGeometry(0.26, 0.46, 6));
  const chestBib = new THREE.Mesh(chestBibGeo, whiteFurMat);
  chestBib.position.set(0, -0.04, 0.18);
  chestBib.rotation.x = Math.PI * 0.78;
  neckGroup.add(chestBib);

  // Spiky shoulder/neck mane tufts framing the head
  const ruffGeo = trackGeo(new THREE.ConeGeometry(0.11, 0.40, 4));
  const ruffSpecs: Array<{ x: number; y: number; z: number; rx: number; rz: number; mat: THREE.Material }> = [
    { x: 0, y: 0.26, z: -0.06, rx: -1.02, rz: 0, mat: whiteFurMat },
    { x: 0.20, y: 0.20, z: -0.03, rx: -0.92, rz: -0.58, mat: whiteFurMat },
    { x: -0.20, y: 0.20, z: -0.03, rx: -0.92, rz: 0.58, mat: whiteFurMat },
    { x: 0.26, y: 0.08, z: 0.05, rx: -0.78, rz: -0.96, mat: iceBlueMat },
    { x: -0.26, y: 0.08, z: 0.05, rx: -0.78, rz: 0.96, mat: iceBlueMat },
    { x: 0.16, y: 0.02, z: 0.16, rx: -0.60, rz: -0.72, mat: stripeBlueMat },
    { x: -0.16, y: 0.02, z: 0.16, rx: -0.60, rz: 0.72, mat: stripeBlueMat },
  ];
  for (const r of ruffSpecs) {
    const spike = new THREE.Mesh(ruffGeo, r.mat);
    spike.position.set(r.x, r.y, r.z);
    spike.rotation.set(r.rx, 0, r.rz);
    neckGroup.add(spike);
  }

  // --- Head, Snout, Ears, Eyes & Cheek Tufts ---
  const headGroup = new THREE.Group();
  headGroup.name = 'WolfHeadGroup';
  headGroup.position.set(0, 0.22, 0.18);
  neckGroup.add(headGroup);

  const craniumGeo = trackGeo(new THREE.BoxGeometry(0.42, 0.33, 0.42));
  const cranium = new THREE.Mesh(craniumGeo, whiteFurMat);
  cranium.position.set(0, 0.04, 0.02);
  headGroup.add(cranium);

  // Bold cobalt-blue forehead blaze stripe & side markings
  const blazeGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.06, 0.40));
  const blaze = new THREE.Mesh(blazeGeo, stripeBlueMat);
  blaze.position.set(0, 0.20, 0.05);
  blaze.rotation.x = 0.08;
  headGroup.add(blaze);

  const headStripeGeo = trackGeo(new THREE.BoxGeometry(0.05, 0.14, 0.26));
  const leftHeadStripe = new THREE.Mesh(headStripeGeo, iceBlueMat);
  leftHeadStripe.position.set(0.20, 0.07, -0.02);
  leftHeadStripe.rotation.x = -0.18;
  const rightHeadStripe = new THREE.Mesh(headStripeGeo, iceBlueMat);
  rightHeadStripe.position.set(-0.20, 0.07, -0.02);
  rightHeadStripe.rotation.x = -0.18;
  headGroup.add(leftHeadStripe, rightHeadStripe);

  // Swept-back angular cheek fur tufts
  const cheekTuftGeo = trackGeo(new THREE.ConeGeometry(0.09, 0.28, 4));
  const leftCheek = new THREE.Mesh(cheekTuftGeo, whiteFurMat);
  leftCheek.position.set(0.26, -0.04, -0.02);
  leftCheek.rotation.set(-0.75, 0, -1.25);
  const rightCheek = new THREE.Mesh(cheekTuftGeo, whiteFurMat);
  rightCheek.position.set(-0.26, -0.04, -0.02);
  rightCheek.rotation.set(-0.75, 0, 1.25);
  headGroup.add(leftCheek, rightCheek);

  // Upper snout (+Z forward) + blue dorsal bridge + dark obsidian nose tip
  const snoutGeo = trackGeo(new THREE.BoxGeometry(0.22, 0.16, 0.36));
  const snout = new THREE.Mesh(snoutGeo, whiteFurMat);
  snout.position.set(0, -0.01, 0.34);
  snout.rotation.x = 0.06;
  headGroup.add(snout);

  const snoutStripeGeo = trackGeo(new THREE.BoxGeometry(0.09, 0.04, 0.28));
  const snoutStripe = new THREE.Mesh(snoutStripeGeo, stripeBlueMat);
  snoutStripe.position.set(0, 0.07, 0.32);
  snoutStripe.rotation.x = 0.06;
  headGroup.add(snoutStripe);

  const noseGeo = trackGeo(new THREE.BoxGeometry(0.11, 0.08, 0.08));
  const nose = new THREE.Mesh(noseGeo, darkAccentMat);
  nose.position.set(0, 0.02, 0.52);
  headGroup.add(nose);

  // Lower jaw
  const jawGeo = trackGeo(new THREE.BoxGeometry(0.17, 0.075, 0.28));
  const jaw = new THREE.Mesh(jawGeo, whiteFurMat);
  jaw.position.set(0, -0.10, 0.30);
  jaw.rotation.x = 0.04;
  headGroup.add(jaw);

  // Fierce glowing amber-gold wolf eyes & dark angled brows
  const eyeGeo = trackGeo(new THREE.BoxGeometry(0.045, 0.07, 0.10));
  const browGeo = trackGeo(new THREE.BoxGeometry(0.07, 0.035, 0.15));

  const leftEye = new THREE.Mesh(eyeGeo, eyeGoldMat);
  leftEye.position.set(0.20, 0.07, 0.17);
  leftEye.rotation.y = 0.18;
  const rightEye = new THREE.Mesh(eyeGeo, eyeGoldMat);
  rightEye.position.set(-0.20, 0.07, 0.17);
  rightEye.rotation.y = -0.18;

  const leftBrow = new THREE.Mesh(browGeo, darkAccentMat);
  leftBrow.position.set(0.20, 0.125, 0.17);
  leftBrow.rotation.set(0.22, 0.18, 0);
  const rightBrow = new THREE.Mesh(browGeo, darkAccentMat);
  rightBrow.position.set(-0.20, 0.125, 0.17);
  rightBrow.rotation.set(0.22, -0.18, 0);
  headGroup.add(leftEye, rightEye, leftBrow, rightBrow);

  // Pointed wolf ears with blue tips & dark/ice inner ears
  const earOuterGeo = trackGeo(new THREE.ConeGeometry(0.105, 0.36, 4));
  const earTipGeo = trackGeo(new THREE.ConeGeometry(0.056, 0.15, 4));
  const earInnerGeo = trackGeo(new THREE.ConeGeometry(0.056, 0.24, 3));

  const buildEar = (side: 1 | -1): THREE.Group => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.15, 0.18, -0.02);
    pivot.rotation.set(-0.18, 0, -side * 0.16);

    const outer = new THREE.Mesh(earOuterGeo, whiteFurMat);
    outer.position.set(0, 0.15, 0);
    outer.scale.set(0.95, 1, 0.62);

    const tip = new THREE.Mesh(earTipGeo, stripeBlueMat);
    tip.position.set(0, 0.28, 0);
    tip.scale.set(0.95, 1, 0.62);

    const inner = new THREE.Mesh(earInnerGeo, iceBlueMat);
    inner.position.set(0, 0.13, 0.042);
    inner.scale.set(0.85, 1, 0.35);

    pivot.add(outer, tip, inner);
    return pivot;
  };

  const leftEarPivot = buildEar(1);
  const rightEarPivot = buildEar(-1);
  headGroup.add(leftEarPivot, rightEarPivot);

  // --- 3-Segment Bushy Wolf Tail (extending along -Z) ---
  const tailBasePivot = new THREE.Group();
  tailBasePivot.name = 'WolfTailBase';
  tailBasePivot.position.set(0, 0.12, -0.58);
  tailBasePivot.rotation.x = 0.26;
  bodyGroup.add(tailBasePivot);

  const tailBaseGeo = trackGeo(new THREE.BoxGeometry(0.22, 0.22, 0.36));
  const tailBase = new THREE.Mesh(tailBaseGeo, stripedBodyMat);
  tailBase.position.set(0, 0, -0.16);
  tailBasePivot.add(tailBase);

  const tailBaseBandGeo = trackGeo(new THREE.BoxGeometry(0.24, 0.24, 0.09));
  const tailBaseBand = new THREE.Mesh(tailBaseBandGeo, stripeBlueMat);
  tailBaseBand.position.set(0, 0, -0.22);
  tailBasePivot.add(tailBaseBand);

  const tailMidPivot = new THREE.Group();
  tailMidPivot.name = 'WolfTailMid';
  tailMidPivot.position.set(0, 0.02, -0.32);
  tailMidPivot.rotation.x = 0.16;
  tailBasePivot.add(tailMidPivot);

  const tailMidGeo = trackGeo(new THREE.BoxGeometry(0.28, 0.27, 0.38));
  const tailMid = new THREE.Mesh(tailMidGeo, whiteFurMat);
  tailMid.position.set(0, 0, -0.17);
  tailMidPivot.add(tailMid);

  const tailMidStripeGeo = trackGeo(new THREE.BoxGeometry(0.30, 0.29, 0.10));
  const tailMidStripe = new THREE.Mesh(tailMidStripeGeo, stripeBlueMat);
  tailMidStripe.position.set(0, 0, -0.14);
  tailMidPivot.add(tailMidStripe);

  const tailFluffGeo = trackGeo(new THREE.ConeGeometry(0.11, 0.26, 4));
  const tailFluffL = new THREE.Mesh(tailFluffGeo, iceBlueMat);
  tailFluffL.position.set(0.15, 0.02, -0.18);
  tailFluffL.rotation.set(-1.15, 0, -0.58);
  const tailFluffR = new THREE.Mesh(tailFluffGeo, iceBlueMat);
  tailFluffR.position.set(-0.15, 0.02, -0.18);
  tailFluffR.rotation.set(-1.15, 0, 0.58);
  tailMidPivot.add(tailFluffL, tailFluffR);

  const tailTipPivot = new THREE.Group();
  tailTipPivot.name = 'WolfTailTip';
  tailTipPivot.position.set(0, 0.02, -0.34);
  tailTipPivot.rotation.x = 0.12;
  tailMidPivot.add(tailTipPivot);

  const tailTipGeo = trackGeo(new THREE.ConeGeometry(0.18, 0.46, 6));
  tailTipGeo.rotateX(-Math.PI / 2);
  const tailTip = new THREE.Mesh(tailTipGeo, whiteFurMat);
  tailTip.position.set(0, 0, -0.22);
  tailTipPivot.add(tailTip);

  const tailTipAccentGeo = trackGeo(new THREE.ConeGeometry(0.125, 0.24, 6));
  tailTipAccentGeo.rotateX(-Math.PI / 2);
  const tailTipAccent = new THREE.Mesh(tailTipAccentGeo, stripeBlueMat);
  tailTipAccent.position.set(0, 0, -0.34);
  tailTipPivot.add(tailTipAccent);

  // --- 4 Articulated 2-Segment Legs (exact grounding: hip Y 0.74 -> sole Y 0.00) ---
  const frontUpperGeo = trackGeo(new THREE.BoxGeometry(0.16, 0.38, 0.20));
  const backUpperGeo = trackGeo(new THREE.BoxGeometry(0.19, 0.38, 0.25));
  const frontCuffGeo = trackGeo(new THREE.BoxGeometry(0.178, 0.09, 0.218));
  const backCuffGeo = trackGeo(new THREE.BoxGeometry(0.208, 0.10, 0.268));
  const lowerLegGeo = trackGeo(new THREE.BoxGeometry(0.125, 0.32, 0.14));
  const ankleBandGeo = trackGeo(new THREE.BoxGeometry(0.145, 0.075, 0.158));
  const pawGeo = trackGeo(new THREE.BoxGeometry(0.17, 0.10, 0.23));
  const clawGeo = trackGeo(new THREE.BoxGeometry(0.032, 0.04, 0.08));
  const legTuftGeo = trackGeo(new THREE.ConeGeometry(0.06, 0.18, 4));

  const buildLeg = (
    name: string,
    x: number,
    z: number,
    isFront: boolean,
    isLeft: boolean,
  ): LegRig => {
    const upperPivot = new THREE.Group();
    upperPivot.name = `${name}Upper`;
    upperPivot.position.set(x, HIP_OFFSET_Y, z);
    bodyGroup.add(upperPivot);

    const upper = new THREE.Mesh(isFront ? frontUpperGeo : backUpperGeo, whiteFurMat);
    upper.position.set(0, -0.19, 0);
    upperPivot.add(upper);

    // Blue stripe wrap cuff on shoulder / thigh
    const cuff = new THREE.Mesh(isFront ? frontCuffGeo : backCuffGeo, stripeBlueMat);
    cuff.position.set(0, -0.11, 0);
    upperPivot.add(cuff);

    const lowerStripe = new THREE.Mesh(isFront ? frontCuffGeo : backCuffGeo, iceBlueMat);
    lowerStripe.position.set(0, -0.25, 0);
    lowerStripe.scale.set(0.96, 0.55, 0.96);
    upperPivot.add(lowerStripe);

    // Swept rear fur tuft on upper leg
    const tuft = new THREE.Mesh(legTuftGeo, whiteFurMat);
    tuft.position.set(0, -0.26, -0.11);
    tuft.rotation.x = -0.85;
    upperPivot.add(tuft);

    // Lower leg joint at -0.36
    const lowerPivot = new THREE.Group();
    lowerPivot.name = `${name}Lower`;
    lowerPivot.position.set(0, -0.36, 0);
    upperPivot.add(lowerPivot);

    const lower = new THREE.Mesh(lowerLegGeo, whiteFurMat);
    lower.position.set(0, -0.16, 0);
    lowerPivot.add(lower);

    const ankleBand = new THREE.Mesh(ankleBandGeo, stripeBlueMat);
    ankleBand.position.set(0, -0.20, 0);
    lowerPivot.add(ankleBand);

    // Paw centered at y = -0.33, height = 0.10 -> bottom is -0.38
    // Total hip-to-sole = -0.04 + (-0.36) + (-0.38) = -0.78 -> world Y = 0.00!
    const paw = new THREE.Mesh(pawGeo, whiteFurMat);
    paw.position.set(0, -0.33, 0.05);
    lowerPivot.add(paw);

    // 3 dark claws protruding slightly forward (+Z)
    for (let c = -1; c <= 1; c++) {
      const claw = new THREE.Mesh(clawGeo, darkAccentMat);
      claw.position.set(c * 0.052, -0.355, 0.175);
      lowerPivot.add(claw);
    }

    return { upperPivot, lowerPivot, isFront, isLeft };
  };

  const legs: LegRig[] = [
    buildLeg('FrontLeft', 0.24, 0.38, true, true),
    buildLeg('FrontRight', -0.24, 0.38, true, false),
    buildLeg('BackLeft', 0.23, -0.42, false, true),
    buildLeg('BackRight', -0.23, -0.42, false, false),
  ];

  enableShadows(root);

  // Animation state
  let idleTime = 0;
  let stridePhase = 0;
  let smoothedTurn = 0;

  // Target storage
  const legTargetUpper = [0, 0, 0, 0];
  const legTargetLower = [0, 0, 0, 0];

  return {
    root,

    update(dt: number, state: WolfAnimationState): void {
      const safeDt = Math.min(Math.max(dt, 0), 0.05);
      idleTime += safeDt;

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
        1 - Math.exp(-10 * safeDt),
      );

      let targetBodyY = BASE_BODY_Y;
      let targetBodyZ = 0;
      let targetBodyPitch = 0;
      let targetNeckPitch = 0;
      let targetHeadPitch = 0;
      let targetHeadYaw = -smoothedTurn * 0.24;
      let targetEarSweep = 0;
      let targetTailBaseX = 0.26;
      let targetTailBaseY = 0;
      let targetTailMidX = 0.16;
      let targetTailMidY = 0;
      let targetTailTipX = 0.12;
      let targetTailTipY = 0;

      if (!state.isGrounded) {
        // --- JUMP (rising stretch vs falling brace) ---
        const riseFactor = THREE.MathUtils.clamp(
          (state.verticalVelocity + 1.5) / 10,
          0,
          1,
        );

        targetBodyY = BASE_BODY_Y + 0.04;
        targetBodyPitch = THREE.MathUtils.lerp(0.20, -0.24, riseFactor);
        targetNeckPitch = THREE.MathUtils.lerp(0.14, -0.18, riseFactor);
        targetHeadPitch = THREE.MathUtils.lerp(-0.12, 0.12, riseFactor);
        targetEarSweep = -0.32;

        // Front legs: reach forward-up while rising, brace forward-down while falling
        const frontUpper = THREE.MathUtils.lerp(-0.58, -0.95, riseFactor);
        const frontLower = THREE.MathUtils.lerp(0.12, 0.45, riseFactor);
        // Back legs: tuck forward while falling, kick back while rising
        const backUpper = THREE.MathUtils.lerp(-0.32, 0.92, riseFactor);
        const backLower = THREE.MathUtils.lerp(0.48, -0.20, riseFactor);

        legTargetUpper[0] = frontUpper;
        legTargetUpper[1] = frontUpper + 0.08;
        legTargetLower[0] = frontLower;
        legTargetLower[1] = frontLower;

        legTargetUpper[2] = backUpper;
        legTargetUpper[3] = backUpper - 0.08;
        legTargetLower[2] = backLower;
        legTargetLower[3] = backLower;

        targetTailBaseX = THREE.MathUtils.lerp(0.32, -0.18, riseFactor);
        targetTailMidX = THREE.MathUtils.lerp(0.18, -0.10, riseFactor);
        targetTailTipX = THREE.MathUtils.lerp(0.12, -0.05, riseFactor);
        const jumpSway = Math.sin(idleTime * 6.5) * 0.12;
        targetTailBaseY = jumpSway - smoothedTurn * 0.25;
        targetTailMidY = jumpSway * 1.1;
        targetTailTipY = jumpSway * 1.2;
      } else if (speed >= 0.35) {
        // --- RUN -> DASH quadruped cycle ---
        const freq =
          THREE.MathUtils.lerp(7.5, 13.5, moveRatio) +
          dashBlend * 7.0 +
          (state.isDashing ? 0.6 : 0);
        stridePhase += safeDt * freq;

        // Blend smoothly from diagonal trot (FL/BR paired) to bounding gallop (lead/trail)
        const trotOffsets = [0, Math.PI, Math.PI, 0];
        const gallopOffsets = [0, 0.65, Math.PI, Math.PI + 0.65];
        const swingAmp = THREE.MathUtils.lerp(0.68, 1.04, dashBlend) * Math.max(0.38, moveRatio);

        for (let i = 0; i < legs.length; i++) {
          const leg = legs[i];
          const offset = THREE.MathUtils.lerp(trotOffsets[i], gallopOffsets[i], dashBlend);
          const phase = stridePhase + offset;
          const s = Math.sin(phase);
          const c = Math.cos(phase);

          // Negative X swings downward leg forward (+Z)
          const upperBias = leg.isFront ? -0.06 : 0.08;
          legTargetUpper[i] = -s * swingAmp + upperBias * moveRatio;

          // Fold lower leg backward (+X) during forward recovery swing (when c > 0 / moving forward)
          const lift = Math.max(0, c);
          const bendBase = leg.isFront ? 0.12 : 0.18;
          const bendAmp = THREE.MathUtils.lerp(0.56, 0.88, dashBlend) * Math.max(0.35, moveRatio);
          legTargetLower[i] = bendBase * moveRatio + lift * bendAmp;
        }

        // Torso vertical bounce, subtle fore-aft lunge, and dynamic spine pitch
        const bounceHarmonic = Math.abs(Math.sin(stridePhase));
        const gallopWave = Math.sin(stridePhase - 0.35);
        const bobAmp = THREE.MathUtils.lerp(0.055, 0.115, dashBlend) * moveRatio;
        targetBodyY = BASE_BODY_Y + (bounceHarmonic - 0.35) * bobAmp;
        targetBodyZ = Math.cos(stridePhase) * THREE.MathUtils.lerp(0.025, 0.065, dashBlend) * moveRatio;
        targetBodyPitch =
          gallopWave * THREE.MathUtils.lerp(0.055, 0.135, dashBlend) * moveRatio +
          dashBlend * 0.06;

        // Aerodynamic neck lowering when dashing, counter-pitched head keeps gaze forward
        targetNeckPitch = dashBlend * 0.24 + moveRatio * 0.08 + gallopWave * 0.04;
        targetHeadPitch = -targetNeckPitch * 0.72;
        targetEarSweep = -THREE.MathUtils.lerp(0.18, 0.56, dashBlend) * moveRatio;

        // Energetic trailing tail wave + counter-sway into turns
        const tailWave = Math.sin(stridePhase * 0.85 - 0.4);
        const tailWaveDelayed = Math.sin(stridePhase * 0.85 - 1.1);
        const tailWaveTip = Math.sin(stridePhase * 0.85 - 1.8);
        const tailSwayAmp = THREE.MathUtils.lerp(0.16, 0.28, dashBlend) * moveRatio;

        targetTailBaseX = THREE.MathUtils.lerp(0.24, 0.04, dashBlend) + gallopWave * 0.07;
        targetTailMidX = THREE.MathUtils.lerp(0.14, 0.02, dashBlend) - gallopWave * 0.06;
        targetTailTipX = THREE.MathUtils.lerp(0.10, -0.02, dashBlend) - gallopWave * 0.08;

        targetTailBaseY = tailWave * tailSwayAmp - smoothedTurn * 0.35;
        targetTailMidY = tailWaveDelayed * tailSwayAmp * 1.15 - smoothedTurn * 0.22;
        targetTailTipY = tailWaveTip * tailSwayAmp * 1.35 - smoothedTurn * 0.16;
      } else {
        // --- IDLE (gentle breathing & relaxed swaying tail) ---
        stridePhase = 0;
        const breath = Math.sin(idleTime * 2.2);
        targetBodyY = BASE_BODY_Y + breath * 0.02;
        targetBodyPitch = breath * 0.016;
        targetNeckPitch = -breath * 0.022;
        targetHeadPitch = breath * 0.018;
        targetHeadYaw = Math.sin(idleTime * 0.9) * 0.05 - smoothedTurn * 0.18;
        targetEarSweep = Math.sin(idleTime * 1.5) * 0.03;

        // Neutral grounded stance (paws stay flush on y = 0)
        for (let i = 0; i < 4; i++) {
          legTargetUpper[i] = 0;
          legTargetLower[i] = 0;
        }

        targetTailBaseX = 0.26 + breath * 0.025;
        targetTailMidX = 0.16;
        targetTailTipX = 0.12;
        targetTailBaseY = Math.sin(idleTime * 1.6) * 0.16;
        targetTailMidY = Math.sin(idleTime * 1.6 - 0.65) * 0.20;
        targetTailTipY = Math.sin(idleTime * 1.6 - 1.3) * 0.24;
      }

      // Frame-rate independent exponential smoothing across all joints
      const bodyAlpha = 1 - Math.exp(-16 * safeDt);
      const legAlpha = 1 - Math.exp(-(state.isGrounded ? 18 : 12) * safeDt);
      const tailAlpha = 1 - Math.exp(-12 * safeDt);

      bodyGroup.position.y += shortestDelta(bodyGroup.position.y, targetBodyY) * bodyAlpha;
      bodyGroup.position.z += shortestDelta(bodyGroup.position.z, targetBodyZ) * bodyAlpha;
      bodyGroup.rotation.x += shortestDelta(bodyGroup.rotation.x, targetBodyPitch) * bodyAlpha;

      neckGroup.rotation.x += shortestDelta(neckGroup.rotation.x, targetNeckPitch) * bodyAlpha;
      headGroup.rotation.x += shortestDelta(headGroup.rotation.x, targetHeadPitch) * bodyAlpha;
      headGroup.rotation.y += shortestDelta(headGroup.rotation.y, targetHeadYaw) * bodyAlpha;

      leftEarPivot.rotation.x += shortestDelta(leftEarPivot.rotation.x, -0.18 + targetEarSweep) * bodyAlpha;
      rightEarPivot.rotation.x += shortestDelta(rightEarPivot.rotation.x, -0.18 + targetEarSweep) * bodyAlpha;

      for (let i = 0; i < legs.length; i++) {
        const leg = legs[i];
        leg.upperPivot.rotation.x += shortestDelta(leg.upperPivot.rotation.x, legTargetUpper[i]) * legAlpha;
        leg.lowerPivot.rotation.x += shortestDelta(leg.lowerPivot.rotation.x, legTargetLower[i]) * legAlpha;
      }

      tailBasePivot.rotation.x += shortestDelta(tailBasePivot.rotation.x, targetTailBaseX) * tailAlpha;
      tailBasePivot.rotation.y += shortestDelta(tailBasePivot.rotation.y, targetTailBaseY) * tailAlpha;
      tailMidPivot.rotation.x += shortestDelta(tailMidPivot.rotation.x, targetTailMidX) * tailAlpha;
      tailMidPivot.rotation.y += shortestDelta(tailMidPivot.rotation.y, targetTailMidY) * tailAlpha;
      tailTipPivot.rotation.x += shortestDelta(tailTipPivot.rotation.x, targetTailTipX) * tailAlpha;
      tailTipPivot.rotation.y += shortestDelta(tailTipPivot.rotation.y, targetTailTipY) * tailAlpha;
    },

    dispose(): void {
      for (const item of disposables) {
        item.dispose();
      }
    },
  };
}
