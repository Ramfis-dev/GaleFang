import type { TouchPad } from '../ui/touchPad';

export type InputSource = 'keyboard' | 'touch' | 'gamepad';

export interface InputState {
  /** Combined horizontal movement (-1 left .. +1 right). */
  moveX: number;
  /** Combined forward movement (-1 back .. +1 forward). */
  moveY: number;
  /** Horizontal camera yaw delta in radians for this frame (positive = look right). */
  lookX: number;
  /** Vertical camera pitch delta in radians for this frame (positive = look down). */
  lookY: number;
  /** Whether dash is currently held. */
  dash: boolean;
  /** Whether jump is currently held. */
  jumpHeld: boolean;
  /** True only on the frame jump was newly pressed. */
  jumpPressed: boolean;
  /** Most recently active input device. */
  activeSource: InputSource;
  /** Connected gamepad identifier, or null when no controller is connected. */
  gamepadName: string | null;
}

const TOUCH_LOOK_SENSITIVITY = 0.0055;
const MOUSE_LOOK_SENSITIVITY = 0.0048;
const GAMEPAD_STICK_DEADZONE = 0.15;
const GAMEPAD_YAW_SPEED = 2.6;
const GAMEPAD_PITCH_SPEED = 1.9;

interface StickVector {
  x: number;
  y: number;
  magnitude: number;
}

function applyRadialDeadzone(rawX: number, rawY: number, deadzone: number): StickVector {
  const mag = Math.hypot(rawX, rawY);
  if (mag < deadzone || mag === 0) {
    return { x: 0, y: 0, magnitude: 0 };
  }
  const clamped = Math.min(1, mag);
  const rescaled = (clamped - deadzone) / (1 - deadzone);
  const nx = rawX / mag;
  const ny = rawY / mag;
  return {
    x: nx * rescaled,
    y: ny * rescaled,
    magnitude: rescaled,
  };
}

/**
 * Unified input layer combining:
 * - Keyboard (WASD / Arrow keys, Shift dash, Space jump) + optional mouse drag camera orbit
 * - Touch controls (via TouchPad virtual joystick, buttons, and right-side look drag)
 * - Gamepad API (DualSense layout: L-stick move, R-stick look, Cross jump, R2/R1 dash)
 */
export class InputManager {
  private readonly canvas: HTMLCanvasElement;
  private readonly touchPad: TouchPad;

  private readonly keys = new Set<string>();
  private pendingKeyboardJump = false;

  // Desktop mouse orbit drag state
  private mousePointerId: number | null = null;
  private mouseLastX = 0;
  private mouseLastY = 0;
  private mouseLookDeltaX = 0;
  private mouseLookDeltaY = 0;

  // Gamepad edge-detection state
  private prevGamepadJump = false;
  private activeSource: InputSource = 'keyboard';
  private gamepadName: string | null = null;

  // Bound event listeners
  private readonly onKeyDown: (e: KeyboardEvent) => void;
  private readonly onKeyUp: (e: KeyboardEvent) => void;
  private readonly onWindowBlur: () => void;
  private readonly onPointerDown: (e: PointerEvent) => void;
  private readonly onPointerMove: (e: PointerEvent) => void;
  private readonly onPointerUp: (e: PointerEvent) => void;
  private readonly onTouchReveal: (e: PointerEvent) => void;
  private readonly onGamepadConnected: (e: GamepadEvent) => void;
  private readonly onGamepadDisconnected: () => void;

  private manualTouchHidden = false;

  constructor(canvas: HTMLCanvasElement, touchPad: TouchPad) {
    this.canvas = canvas;
    this.touchPad = touchPad;

    this.onKeyDown = (e) => {
      if (
        e.code === 'Space' ||
        e.code === 'ArrowUp' ||
        e.code === 'ArrowDown' ||
        e.code === 'ArrowLeft' ||
        e.code === 'ArrowRight'
      ) {
        e.preventDefault();
      }
      if (e.code === 'Space' && !e.repeat) {
        this.pendingKeyboardJump = true;
      }
      this.keys.add(e.code);
      this.activeSource = 'keyboard';
    };

    this.onKeyUp = (e) => {
      this.keys.delete(e.code);
    };

    this.onWindowBlur = () => {
      this.keys.clear();
      this.pendingKeyboardJump = false;
      this.mousePointerId = null;
      this.mouseLookDeltaX = 0;
      this.mouseLookDeltaY = 0;
    };

    // Listen on window so desktop mouse dragging also works over the right-side look zone
    // when the touch overlay is toggled visible on a PC browser.
    this.onPointerDown = (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest('.hud, .help-panel, .touch-joystick-zone, .touch-btn')
      ) {
        return;
      }
      this.mousePointerId = e.pointerId;
      this.mouseLastX = e.clientX;
      this.mouseLastY = e.clientY;
    };

    this.onPointerMove = (e) => {
      if (e.pointerId !== this.mousePointerId) return;
      this.mouseLookDeltaX += e.clientX - this.mouseLastX;
      this.mouseLookDeltaY += e.clientY - this.mouseLastY;
      this.mouseLastX = e.clientX;
      this.mouseLastY = e.clientY;
      this.activeSource = 'keyboard';
    };

    this.onPointerUp = (e) => {
      if (e.pointerId !== this.mousePointerId) return;
      this.mousePointerId = null;
    };

    // Auto-reveal touch overlay if a touch input arrives on a hybrid device (e.g. tablet)
    this.onTouchReveal = (e) => {
      if (e.pointerType === 'touch' && !this.manualTouchHidden && !this.touchPad.isVisible()) {
        this.touchPad.setVisible(true);
      }
    };

    this.onGamepadConnected = (e) => {
      this.gamepadName = e.gamepad.id;
    };

    this.onGamepadDisconnected = () => {
      const next = this.selectGamepad();
      this.gamepadName = next ? next.id : null;
      if (!next) {
        this.prevGamepadJump = false;
      }
    };

    window.addEventListener('keydown', this.onKeyDown, { passive: false });
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('pointerdown', this.onTouchReveal);
    window.addEventListener('gamepadconnected', this.onGamepadConnected);
    window.addEventListener('gamepaddisconnected', this.onGamepadDisconnected);
  }

  /** Tracks whether the user explicitly toggled touch controls off via the HUD button. */
  public setManualTouchHidden(hidden: boolean): void {
    this.manualTouchHidden = hidden;
  }

  public update(dt: number): InputState {
    // --- 1. Keyboard ---
    let kbX = 0;
    let kbY = 0;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kbX += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kbX -= 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) kbY += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) kbY -= 1;

    const kbLen = Math.hypot(kbX, kbY);
    if (kbLen > 1) {
      kbX /= kbLen;
      kbY /= kbLen;
    }

    const kbDash = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const kbJumpHeld = this.keys.has('Space');
    const kbJumpPressed = this.pendingKeyboardJump;
    this.pendingKeyboardJump = false;

    const mouseLookX = this.mouseLookDeltaX * MOUSE_LOOK_SENSITIVITY;
    const mouseLookY = this.mouseLookDeltaY * MOUSE_LOOK_SENSITIVITY;
    this.mouseLookDeltaX = 0;
    this.mouseLookDeltaY = 0;

    if (kbLen > 0 || kbDash || kbJumpPressed || Math.abs(mouseLookX) > 0 || Math.abs(mouseLookY) > 0) {
      this.activeSource = 'keyboard';
    }

    // --- 2. Touch Controls ---
    const touch = this.touchPad.consumeSnapshot();
    const touchLookX = touch.lookDeltaX * TOUCH_LOOK_SENSITIVITY;
    const touchLookY = touch.lookDeltaY * TOUCH_LOOK_SENSITIVITY;
    if (touch.hasActiveTouch) {
      this.activeSource = 'touch';
    }

    // --- 3. Gamepad API (DualSense standard mapping) ---
    let gpX = 0;
    let gpY = 0;
    let gpLookX = 0;
    let gpLookY = 0;
    let gpDash = false;
    let gpJumpHeld = false;
    let gpJumpPressed = false;

    const pad = this.selectGamepad();
    if (pad) {
      this.gamepadName = pad.id;

      // Left stick: axes[0] (right +), axes[1] (down +, inverted for forward +)
      const leftStick = applyRadialDeadzone(
        pad.axes[0] ?? 0,
        -(pad.axes[1] ?? 0),
        GAMEPAD_STICK_DEADZONE,
      );
      gpX = leftStick.x;
      gpY = leftStick.y;

      // Right stick: axes[2] (right +), axes[3] (down +) with smooth quadratic response curve
      const rightStick = applyRadialDeadzone(
        pad.axes[2] ?? 0,
        pad.axes[3] ?? 0,
        GAMEPAD_STICK_DEADZONE,
      );
      if (rightStick.magnitude > 0) {
        const curve = rightStick.magnitude;
        gpLookX = rightStick.x * curve * GAMEPAD_YAW_SPEED * dt;
        gpLookY = rightStick.y * curve * GAMEPAD_PITCH_SPEED * dt;
      }

      // DualSense Cross (×) = button[0]
      const cross = pad.buttons[0];
      gpJumpHeld = Boolean(cross && (cross.pressed || cross.value > 0.5));
      gpJumpPressed = gpJumpHeld && !this.prevGamepadJump;
      this.prevGamepadJump = gpJumpHeld;

      // DualSense R2 = button[7], R1 = button[5]
      const r2 = pad.buttons[7];
      const r1 = pad.buttons[5];
      gpDash = Boolean(
        (r2 && (r2.pressed || r2.value > 0.25)) ||
          (r1 && (r1.pressed || r1.value > 0.5)),
      );

      if (
        leftStick.magnitude > 0 ||
        rightStick.magnitude > 0 ||
        gpDash ||
        gpJumpHeld
      ) {
        this.activeSource = 'gamepad';
      }
    } else {
      this.gamepadName = null;
      this.prevGamepadJump = false;
    }

    // --- 4. Merge all inputs into one normalized interface ---
    let moveX = kbX + touch.moveX + gpX;
    let moveY = kbY + touch.moveY + gpY;
    const moveLen = Math.hypot(moveX, moveY);
    if (moveLen > 1) {
      moveX /= moveLen;
      moveY /= moveLen;
    }

    return {
      moveX,
      moveY,
      lookX: mouseLookX + touchLookX + gpLookX,
      lookY: mouseLookY + touchLookY + gpLookY,
      dash: kbDash || touch.dash || gpDash,
      jumpHeld: kbJumpHeld || touch.jumpHeld || gpJumpHeld,
      jumpPressed: kbJumpPressed || touch.jumpPressed || gpJumpPressed,
      activeSource: this.activeSource,
      gamepadName: this.gamepadName,
    };
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('pointerdown', this.onTouchReveal);
    window.removeEventListener('gamepadconnected', this.onGamepadConnected);
    window.removeEventListener('gamepaddisconnected', this.onGamepadDisconnected);
  }

  private selectGamepad(): Gamepad | null {
    if (typeof navigator.getGamepads !== 'function') return null;
    const pads = navigator.getGamepads();
    let fallback: Gamepad | null = null;
    for (const pad of pads) {
      if (!pad || !pad.connected) continue;
      if (pad.mapping === 'standard') return pad;
      if (!fallback) fallback = pad;
    }
    return fallback;
  }
}
