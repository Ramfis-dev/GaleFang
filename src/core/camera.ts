import * as THREE from 'three';
import type { InputState } from './input';

const MIN_PITCH = -0.08;
const MAX_PITCH = 1.12;
const BASE_FOV = 58;
const DASH_FOV = 68;
const BASE_DISTANCE = 7.6;
const DASH_DISTANCE = 9.0;
const PIVOT_OFFSET_Y = 1.25;
const MIN_CAMERA_Y = 0.45;

/**
 * Smooth frame-rate-independent third-person follow camera.
 * Tuned to feel identical at 60Hz, 120Hz, and 144Hz (Xiaomi Pad 7).
 */
export class ThirdPersonCamera {
  public readonly camera: THREE.PerspectiveCamera;

  private targetYaw = 0;
  private currentYaw = 0;
  private targetPitch = 0.28;
  private currentPitch = 0.28;
  private currentDistance = BASE_DISTANCE;
  private manualLookCooldown = 0;

  private pivotOffsetY = 1.25;
  private targetPivotOffsetY = 1.25;
  private readonly smoothedPivot = new THREE.Vector3(0, PIVOT_OFFSET_Y, 0);
  private readonly desiredPivot = new THREE.Vector3();

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(BASE_FOV, aspect, 0.1, 650);
    this.camera.position.set(0, 3.3, BASE_DISTANCE);
    this.camera.lookAt(this.smoothedPivot);
  }

  public getYaw(): number {
    return this.currentYaw;
  }

  public setPivotOffsetY(offsetY: number): void {
    this.targetPivotOffsetY = offsetY;
  }

  public applyLook(lookX: number, lookY: number): void {
    if (Math.abs(lookX) > 1e-4 || Math.abs(lookY) > 1e-4) {
      this.manualLookCooldown = 1.6;
    }
    // Looking right decreases yaw so camera forward (-sin(yaw), 0, -cos(yaw)) turns toward +X
    this.targetYaw -= lookX;
    this.targetPitch = THREE.MathUtils.clamp(this.targetPitch + lookY, MIN_PITCH, MAX_PITCH);
  }

  public update(
    dt: number,
    targetPos: THREE.Vector3,
    isDashing: boolean,
    input: InputState,
  ): void {
    if (this.manualLookCooldown > 0) {
      this.manualLookCooldown = Math.max(0, this.manualLookCooldown - dt);
    }

    // Gentle lazy follow during lateral movement when player isn't manually orbiting
    if (
      this.manualLookCooldown <= 0 &&
      Math.abs(input.moveX) > 0.2 &&
      input.moveY >= -0.2
    ) {
      this.targetYaw -= input.moveX * 0.65 * dt;
    }

    // Frame-rate independent exponential smoothing
    const angleAlpha = 1 - Math.exp(-13 * dt);
    const pivotAlpha = 1 - Math.exp(-11 * dt);
    const zoomAlpha = 1 - Math.exp(-6.5 * dt);

    this.currentYaw += (this.targetYaw - this.currentYaw) * angleAlpha;
    this.currentPitch += (this.targetPitch - this.currentPitch) * angleAlpha;
    this.pivotOffsetY += (this.targetPivotOffsetY - this.pivotOffsetY) * zoomAlpha;

    const targetDistance = isDashing ? DASH_DISTANCE : BASE_DISTANCE;
    this.currentDistance += (targetDistance - this.currentDistance) * zoomAlpha;

    const targetFov = isDashing ? DASH_FOV : BASE_FOV;
    const nextFov = this.camera.fov + (targetFov - this.camera.fov) * zoomAlpha;
    if (Math.abs(nextFov - this.camera.fov) > 0.01) {
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }

    this.desiredPivot.set(targetPos.x, targetPos.y + this.pivotOffsetY, targetPos.z);
    this.smoothedPivot.lerp(this.desiredPivot, pivotAlpha);

    const cosPitch = Math.cos(this.currentPitch);
    const offsetX = Math.sin(this.currentYaw) * cosPitch * this.currentDistance;
    const offsetY = Math.sin(this.currentPitch) * this.currentDistance;
    const offsetZ = Math.cos(this.currentYaw) * cosPitch * this.currentDistance;

    this.camera.position.set(
      this.smoothedPivot.x + offsetX,
      Math.max(MIN_CAMERA_Y, this.smoothedPivot.y + offsetY),
      this.smoothedPivot.z + offsetZ,
    );
    this.camera.lookAt(this.smoothedPivot);
  }

  public resize(width: number, height: number): void {
    if (height <= 0) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }
}
