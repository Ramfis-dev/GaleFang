import * as THREE from 'three';
import type { InputState } from './input';
import { WORLD_HALF_SIZE } from '../scene/world';

const WALK_SPEED = 10.5;
const DASH_SPEED = 21.0;
const GROUND_ACCEL = 52;
const GROUND_DECEL = 44;
const AIR_ACCEL = 22;
const AIR_DECEL = 6;
const JUMP_VELOCITY = 11.6;
const GRAVITY = -30.0;
const FALL_GRAVITY_MULT = 1.25;
const JUMP_CUT_GRAVITY_MULT = 1.55;
const COYOTE_TIME = 0.1;
const JUMP_BUFFER_TIME = 0.12;
const TURN_LAMBDA = 14;
const WORLD_BOUND = WORLD_HALF_SIZE - 8;

interface DustPuff {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  age: number;
  lifetime: number;
  active: boolean;
  startScale: number;
}

function normalizeAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function moveToward(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  if (Math.abs(diff) <= maxDelta) return target;
  return current + Math.sign(diff) * maxDelta;
}

/**
 * Character movement, physics, facing rotation, squash/stretch feedback, and
 * hot-swappable model container designed for Step 2 wolf glTF/GLB replacement.
 *
 * Local forward convention: +Z (matches glTF 2.0 standard).
 */
export class PlayerController {
  public readonly root = new THREE.Group();

  private readonly visualRoot = new THREE.Group();
  private readonly modelContainer = new THREE.Group();
  private readonly contactShadow: THREE.Mesh;
  private readonly dustPuffs: DustPuff[] = [];
  private readonly dustMaterial: THREE.MeshBasicMaterial;
  private readonly dustGeometry: THREE.SphereGeometry;
  private dustCursor = 0;
  private dashDustTimer = 0;

  private readonly velocity = new THREE.Vector3();
  private readonly scaleCurrent = new THREE.Vector3(1, 1, 1);
  private readonly scaleTarget = new THREE.Vector3(1, 1, 1);

  private grounded = true;
  private dashing = false;
  // Initial yaw faces -Z (away from the initial camera at yaw = 0)
  private currentYaw = Math.PI;
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;
  private runCycle = 0;
  private currentLean = 0;
  private currentBank = 0;
  private currentBob = 0;
  private currentTurnFactor = 0;
  private isPlaceholderModel = true;
  private shadowScaleX = 0.85;
  private shadowScaleZ = 1.32;

  private readonly scene: THREE.Scene;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.root.name = 'PlayerRoot';
    this.root.position.set(0, 0, 0);
    this.root.rotation.y = this.currentYaw;

    this.visualRoot.name = 'PlayerVisualRoot';
    this.modelContainer.name = 'PlayerModelContainer';
    this.visualRoot.add(this.modelContainer);
    this.root.add(this.visualRoot);

    // Attach default placeholder white box with unmistakable blue +Z front marker
    this.modelContainer.add(this.createPlaceholderModel());

    // Soft grounded contact shadow that stays at y = 0.02 while jumping
    const shadowGeo = new THREE.CircleGeometry(0.82, 24);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x0f1f14,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    this.contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.contactShadow.position.y = 0.02;
    this.contactShadow.scale.set(this.shadowScaleX, 1, this.shadowScaleZ);
    this.root.add(this.contactShadow);

    this.scene.add(this.root);

    // Pooled lightweight dust puffs for jump, landing, and dashing
    this.dustGeometry = new THREE.SphereGeometry(0.18, 7, 5);
    this.dustMaterial = new THREE.MeshBasicMaterial({
      color: 0xf4f7ec,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    for (let i = 0; i < 16; i++) {
      const mesh = new THREE.Mesh(this.dustGeometry, this.dustMaterial);
      mesh.visible = false;
      this.scene.add(mesh);
      this.dustPuffs.push({
        mesh,
        velocity: new THREE.Vector3(),
        age: 0,
        lifetime: 0.45,
        active: false,
        startScale: 0.6,
      });
    }
  }

  public get position(): THREE.Vector3 {
    return this.root.position;
  }

  public get speed(): number {
    return Math.hypot(this.velocity.x, this.velocity.z);
  }

  public get verticalVelocity(): number {
    return this.velocity.y;
  }

  public get turnFactor(): number {
    return this.currentTurnFactor;
  }

  public get isGrounded(): boolean {
    return this.grounded;
  }

  public get isDashing(): boolean {
    return this.dashing;
  }

  public get facingYaw(): number {
    return this.currentYaw;
  }

  public setShadowShape(scaleX: number, scaleZ: number): void {
    this.shadowScaleX = scaleX;
    this.shadowScaleZ = scaleZ;
  }

  /**
   * Replaces the active character mesh (used to swap between Wolf and Omegamon
   * or a future rigged GLB). Expected orientation: model faces +Z, feet sit on y = 0.
   */
  public setModel(model: THREE.Object3D): void {
    while (this.modelContainer.children.length > 0) {
      const existing = this.modelContainer.children[0];
      if (this.isPlaceholderModel) {
        const geos = new Set<THREE.BufferGeometry>();
        const mats = new Set<THREE.Material>();
        existing.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            geos.add(obj.geometry);
            if (Array.isArray(obj.material)) {
              obj.material.forEach((m) => mats.add(m));
            } else {
              mats.add(obj.material);
            }
          }
        });
        geos.forEach((g) => g.dispose());
        mats.forEach((m) => m.dispose());
      }
      this.modelContainer.remove(existing);
    }
    this.modelContainer.add(model);
    this.isPlaceholderModel = false;
  }

  public update(dt: number, input: InputState, cameraYaw: number): void {
    // Camera-relative horizontal basis
    const forwardX = -Math.sin(cameraYaw);
    const forwardZ = -Math.cos(cameraYaw);
    const rightX = Math.cos(cameraYaw);
    const rightZ = -Math.sin(cameraYaw);

    const inputMag = Math.min(1, Math.hypot(input.moveX, input.moveY));
    let wishX = rightX * input.moveX + forwardX * input.moveY;
    let wishZ = rightZ * input.moveX + forwardZ * input.moveY;
    const wishLen = Math.hypot(wishX, wishZ);
    if (wishLen > 1e-4) {
      wishX /= wishLen;
      wishZ /= wishLen;
    } else {
      wishX = 0;
      wishZ = 0;
    }

    // Dashing & target horizontal velocity
    this.dashing = input.dash && inputMag > 0.05;
    const maxSpeed = this.dashing ? DASH_SPEED : WALK_SPEED * inputMag;
    const targetVx = wishX * maxSpeed;
    const targetVz = wishZ * maxSpeed;

    const isAccelerating = inputMag > 0.05;
    const accelRate = this.grounded
      ? isAccelerating
        ? GROUND_ACCEL
        : GROUND_DECEL
      : isAccelerating
        ? AIR_ACCEL
        : AIR_DECEL;

    const dvX = targetVx - this.velocity.x;
    const dvZ = targetVz - this.velocity.z;
    const dvLen = Math.hypot(dvX, dvZ);
    const maxStep = accelRate * dt;
    if (dvLen <= maxStep || dvLen === 0) {
      this.velocity.x = targetVx;
      this.velocity.z = targetVz;
    } else {
      this.velocity.x += (dvX / dvLen) * maxStep;
      this.velocity.z += (dvZ / dvLen) * maxStep;
    }

    // Smooth shortest-angle facing rotation toward movement direction (+Z local forward)
    let yawError = 0;
    if (wishLen > 0.05) {
      const targetYaw = Math.atan2(wishX, wishZ);
      yawError = normalizeAngle(targetYaw - this.currentYaw);
      const turnAlpha = 1 - Math.exp(-TURN_LAMBDA * dt);
      this.currentYaw = normalizeAngle(this.currentYaw + yawError * turnAlpha);
      this.root.rotation.y = this.currentYaw;
    }

    // Coyote time & jump buffer for crisp, forgiving jumping
    if (this.grounded) {
      this.coyoteTimer = COYOTE_TIME;
    } else {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }

    if (input.jumpPressed) {
      this.jumpBufferTimer = JUMP_BUFFER_TIME;
    } else {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    }

    if (this.jumpBufferTimer > 0 && this.coyoteTimer > 0) {
      this.velocity.y = JUMP_VELOCITY;
      this.grounded = false;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;
      if (this.isPlaceholderModel) {
        this.scaleCurrent.set(0.86, 1.22, 0.86);
      } else {
        this.scaleCurrent.set(0.92, 1.10, 0.92);
      }
      this.spawnDustBurst(4, 2.8, 0.75);
    }

    // Asymmetric gravity for punchy jump arcs & responsive short hops
    const wasGrounded = this.grounded;
    let gravityScale = 1;
    if (this.velocity.y < 0) {
      gravityScale = FALL_GRAVITY_MULT;
    } else if (this.velocity.y > 0 && !input.jumpHeld) {
      gravityScale = JUMP_CUT_GRAVITY_MULT;
    }
    this.velocity.y += GRAVITY * gravityScale * dt;

    // Integrate position
    this.root.position.x += this.velocity.x * dt;
    this.root.position.y += this.velocity.y * dt;
    this.root.position.z += this.velocity.z * dt;

    // World boundary clamp
    this.root.position.x = Math.max(-WORLD_BOUND, Math.min(WORLD_BOUND, this.root.position.x));
    this.root.position.z = Math.max(-WORLD_BOUND, Math.min(WORLD_BOUND, this.root.position.z));

    // Flat ground collision (y = 0)
    if (this.root.position.y <= 0) {
      this.root.position.y = 0;
      if (!wasGrounded && this.velocity.y < -3.5) {
        if (this.isPlaceholderModel) {
          this.scaleCurrent.set(1.18, 0.78, 1.18);
        } else {
          this.scaleCurrent.set(1.10, 0.88, 1.10);
        }
        this.spawnDustBurst(5, 3.2, 0.85);
      }
      this.velocity.y = 0;
      this.grounded = true;
    } else {
      this.grounded = false;
    }

    // Keep contact shadow planted at ground level with active model footprint
    const height = Math.max(0, this.root.position.y);
    this.contactShadow.position.y = 0.02 - height;
    const shadowScale = Math.max(0.45, 1 - height * 0.09);
    this.contactShadow.scale.set(
      this.shadowScaleX * shadowScale,
      1,
      this.shadowScaleZ * shadowScale,
    );
    const shadowMat = this.contactShadow.material as THREE.MeshBasicMaterial;
    shadowMat.opacity = Math.max(0.08, 0.34 - height * 0.045);

    // Procedural animation feel (shared banking/turnFactor + placeholder-only bob/pitch)
    const speed = this.speed;
    const speedNorm = Math.min(1.4, speed / WALK_SPEED);
    const targetTurnFactor = THREE.MathUtils.clamp(yawError * Math.min(1, speedNorm), -1, 1);
    const targetLean = this.grounded ? (this.dashing ? 0.16 : speedNorm * 0.07) : THREE.MathUtils.clamp(-this.velocity.y * 0.015, -0.14, 0.16);
    const targetBank = this.grounded ? THREE.MathUtils.clamp(-yawError * 0.18 * Math.min(1, speedNorm), -0.2, 0.2) : 0;

    if (this.grounded && speed > 0.6) {
      this.runCycle += dt * (this.dashing ? 18 : 12) * Math.max(0.55, Math.min(1.25, speedNorm));
    } else {
      this.runCycle = moveToward(this.runCycle, 0, dt * 6);
    }

    const targetBob = this.grounded && speed > 0.6 ? Math.abs(Math.sin(this.runCycle)) * (this.dashing ? 0.1 : 0.055) : 0;
    const animAlpha = 1 - Math.exp(-16 * dt);
    this.currentTurnFactor = THREE.MathUtils.lerp(this.currentTurnFactor, targetTurnFactor, animAlpha);
    this.currentLean = THREE.MathUtils.lerp(this.currentLean, targetLean, animAlpha);
    this.currentBank = THREE.MathUtils.lerp(this.currentBank, targetBank, animAlpha);
    this.currentBob = THREE.MathUtils.lerp(this.currentBob, targetBob, animAlpha);

    const scaleAlpha = 1 - Math.exp(-14 * dt);
    this.scaleCurrent.lerp(this.scaleTarget, scaleAlpha);

    // Skip box-specific bob/pitch when an articulated custom model drives its own motion
    this.visualRoot.position.y = this.isPlaceholderModel ? this.currentBob : 0;
    this.visualRoot.rotation.x = this.isPlaceholderModel ? this.currentLean : 0;
    this.visualRoot.rotation.z = this.currentBank;
    this.visualRoot.scale.copy(this.scaleCurrent);

    // Emit periodic dust puffs while dashing on the ground
    if (this.grounded && this.dashing && speed > 10) {
      this.dashDustTimer -= dt;
      if (this.dashDustTimer <= 0) {
        this.dashDustTimer = 0.075;
        this.spawnSingleDust(0.18, 1.4, 0.55);
      }
    } else {
      this.dashDustTimer = 0;
    }

    this.updateDustPuffs(dt);
  }

  public dispose(): void {
    this.scene.remove(this.root);
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    });
    for (const puff of this.dustPuffs) {
      this.scene.remove(puff.mesh);
    }
    this.dustGeometry.dispose();
    this.dustMaterial.dispose();
  }

  /**
   * Builds the Step 1 placeholder character: a crisp white box facing +Z with
   * a prominent blue front visor/nose block and top sky-blue forward arrow.
   */
  private createPlaceholderModel(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'PlaceholderBoxCharacter';

    const whiteMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.42,
      metalness: 0.04,
    });
    const frontBlueMat = new THREE.MeshStandardMaterial({
      color: 0x2563eb,
      roughness: 0.32,
      metalness: 0.08,
      emissive: 0x1d4ed8,
      emissiveIntensity: 0.14,
    });
    const arrowCyanMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      roughness: 0.3,
      metalness: 0.05,
      emissive: 0x0284c7,
      emissiveIntensity: 0.16,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      roughness: 0.65,
      metalness: 0.1,
    });

    // Main white body (0.76 W x 0.72 H x 1.18 L), seated flush at y = 0
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.72, 1.18), whiteMat);
    body.position.set(0, 0.36, 0);
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);

    // Prominent blue forward indicator bar/snout on +Z face
    const frontBar = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.24, 0.16), frontBlueMat);
    frontBar.position.set(0, 0.45, 0.62);
    frontBar.castShadow = true;
    group.add(frontBar);

    // Forward-pointing flat cyan arrow on top face pointing toward +Z
    const arrowShaft = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.04, 0.42), arrowCyanMat);
    arrowShaft.position.set(0, 0.74, -0.06);
    group.add(arrowShaft);

    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0, 0.34);     // tip (becomes +Z after rotateX)
    arrowShape.lineTo(-0.24, 0);    // left corner
    arrowShape.lineTo(0.24, 0);     // right corner
    arrowShape.closePath();
    const arrowHeadGeo = new THREE.ExtrudeGeometry(arrowShape, {
      depth: 0.04,
      bevelEnabled: false,
    });
    // Map shape +Y to world +Z and keep extrusion flat along +Y
    arrowHeadGeo.rotateX(Math.PI / 2);
    const arrowHead = new THREE.Mesh(arrowHeadGeo, arrowCyanMat);
    arrowHead.position.set(0, 0.76, 0.12);
    group.add(arrowHead);

    // Subtle dark slate rear accent bar so front vs back reads at a glance
    const rearTrim = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.12, 0.06), trimMat);
    rearTrim.position.set(0, 0.22, -0.6);
    group.add(rearTrim);

    return group;
  }

  private spawnDustBurst(count: number, radialSpeed: number, scale: number): void {
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + Math.random() * 0.5;
      const puff = this.nextDustPuff();
      puff.active = true;
      puff.age = 0;
      puff.lifetime = 0.36 + Math.random() * 0.18;
      puff.startScale = scale * (0.75 + Math.random() * 0.45);
      puff.mesh.visible = true;
      puff.mesh.position.set(
        this.root.position.x + Math.cos(angle) * 0.35,
        0.12,
        this.root.position.z + Math.sin(angle) * 0.35,
      );
      puff.mesh.scale.setScalar(puff.startScale);
      puff.velocity.set(
        Math.cos(angle) * radialSpeed * (0.6 + Math.random() * 0.5),
        1.1 + Math.random() * 1.4,
        Math.sin(angle) * radialSpeed * (0.6 + Math.random() * 0.5),
      );
    }
  }

  private spawnSingleDust(spread: number, lift: number, scale: number): void {
    const puff = this.nextDustPuff();
    const backX = -Math.sin(this.currentYaw);
    const backZ = -Math.cos(this.currentYaw);
    puff.active = true;
    puff.age = 0;
    puff.lifetime = 0.34 + Math.random() * 0.16;
    puff.startScale = scale * (0.7 + Math.random() * 0.4);
    puff.mesh.visible = true;
    puff.mesh.position.set(
      this.root.position.x + backX * 0.78 + (Math.random() - 0.5) * spread * 2,
      0.14,
      this.root.position.z + backZ * 0.78 + (Math.random() - 0.5) * spread * 2,
    );
    puff.mesh.scale.setScalar(puff.startScale);
    puff.velocity.set(
      backX * 1.2 + (Math.random() - 0.5) * 1.4,
      lift + Math.random() * 0.6,
      backZ * 1.2 + (Math.random() - 0.5) * 1.4,
    );
  }

  private nextDustPuff(): DustPuff {
    const puff = this.dustPuffs[this.dustCursor];
    this.dustCursor = (this.dustCursor + 1) % this.dustPuffs.length;
    return puff;
  }

  private updateDustPuffs(dt: number): void {
    for (const puff of this.dustPuffs) {
      if (!puff.active) continue;
      puff.age += dt;
      if (puff.age >= puff.lifetime) {
        puff.active = false;
        puff.mesh.visible = false;
        continue;
      }
      const t = puff.age / puff.lifetime;
      puff.mesh.position.addScaledVector(puff.velocity, dt);
      puff.velocity.multiplyScalar(Math.max(0, 1 - 4.5 * dt));
      const s = puff.startScale * (1 - t * 0.82);
      puff.mesh.scale.setScalar(Math.max(0.05, s));
    }
  }
}
