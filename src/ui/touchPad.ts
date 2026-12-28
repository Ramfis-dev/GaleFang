export interface TouchInputSnapshot {
  /** Horizontal move axis (-1 left .. +1 right). */
  moveX: number;
  /** Forward move axis (-1 back .. +1 forward/up). */
  moveY: number;
  /** Accumulated camera horizontal drag in CSS pixels since last consume. */
  lookDeltaX: number;
  /** Accumulated camera vertical drag in CSS pixels since last consume. */
  lookDeltaY: number;
  /** Whether the dash button is currently held. */
  dash: boolean;
  /** Whether the jump button is currently held. */
  jumpHeld: boolean;
  /** Edge-triggered jump press (latched so fast 1-frame taps are never dropped). */
  jumpPressed: boolean;
  /** True if any touch control is actively interacted with this frame. */
  hasActiveTouch: boolean;
}

const JOYSTICK_DEADZONE = 0.08;

/**
 * Translucent virtual joystick + Dash/Jump buttons + right-side camera drag zone.
 * Tracks pointer IDs independently so 3+ simultaneous fingers work cleanly on
 * smartphones and tablets (e.g., Xiaomi Pad 7).
 */
export class TouchPad {
  private readonly layer: HTMLDivElement;
  private readonly lookZone: HTMLDivElement;
  private readonly joystickZone: HTMLDivElement;
  private readonly joystickKnob: HTMLDivElement;
  private readonly dashBtn: HTMLButtonElement;
  private readonly jumpBtn: HTMLButtonElement;

  private visible = false;
  private dimmed = false;

  // Joystick tracking
  private joystickPointerId: number | null = null;
  private joystickCenterX = 0;
  private joystickCenterY = 0;
  private joystickMaxRadius = 48;
  private moveX = 0;
  private moveY = 0;

  // Camera drag tracking (right side of screen)
  private lookPointerId: number | null = null;
  private lookLastX = 0;
  private lookLastY = 0;
  private lookDeltaX = 0;
  private lookDeltaY = 0;

  // Action button tracking
  private readonly dashPointerIds = new Set<number>();
  private readonly jumpPointerIds = new Set<number>();
  private pendingJumpPress = false;
  private hadActivitySinceConsume = false;

  // Bound listeners for clean disposal
  private readonly onJoystickDown: (e: PointerEvent) => void;
  private readonly onJoystickMove: (e: PointerEvent) => void;
  private readonly onJoystickUp: (e: PointerEvent) => void;
  private readonly onLookDown: (e: PointerEvent) => void;
  private readonly onLookMove: (e: PointerEvent) => void;
  private readonly onLookUp: (e: PointerEvent) => void;
  private readonly onDashDown: (e: PointerEvent) => void;
  private readonly onDashUp: (e: PointerEvent) => void;
  private readonly onJumpDown: (e: PointerEvent) => void;
  private readonly onJumpUp: (e: PointerEvent) => void;
  private readonly onContextMenu: (e: MouseEvent) => void;
  private readonly onWindowBlur: () => void;

  constructor(container: HTMLElement) {
    this.layer = document.createElement('div');
    this.layer.className = 'touch-layer';
    this.layer.setAttribute('aria-label', 'タッチ操作コントロール');

    // Right-side invisible camera look zone (above canvas, below buttons)
    this.lookZone = document.createElement('div');
    this.lookZone.className = 'touch-look-zone';
    this.lookZone.dataset.role = 'look-zone';

    // Bottom-left virtual joystick
    this.joystickZone = document.createElement('div');
    this.joystickZone.className = 'touch-joystick-zone';
    this.joystickZone.dataset.role = 'joystick-zone';
    this.joystickZone.setAttribute('aria-label', '移動ジョイスティック');

    const joystickBase = document.createElement('div');
    joystickBase.className = 'touch-joystick-base';

    const joystickCross = document.createElement('div');
    joystickCross.className = 'touch-joystick-cross';

    this.joystickKnob = document.createElement('div');
    this.joystickKnob.className = 'touch-joystick-knob';

    joystickBase.append(joystickCross, this.joystickKnob);
    this.joystickZone.append(joystickBase);

    // Bottom-right action cluster (Dash + Jump)
    const actionsCluster = document.createElement('div');
    actionsCluster.className = 'touch-actions';

    this.dashBtn = document.createElement('button');
    this.dashBtn.type = 'button';
    this.dashBtn.id = 'touch-btn-dash';
    this.dashBtn.className = 'touch-btn touch-btn-dash';
    this.dashBtn.setAttribute('aria-label', 'ダッシュ');
    this.dashBtn.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M5 12h11"/><path d="M12 7l5 5-5 5"/><path d="M3 7h4"/><path d="M3 17h4"/></svg>' +
      '<span class="touch-btn-label">DASH</span>';

    this.jumpBtn = document.createElement('button');
    this.jumpBtn.type = 'button';
    this.jumpBtn.id = 'touch-btn-jump';
    this.jumpBtn.className = 'touch-btn touch-btn-jump';
    this.jumpBtn.setAttribute('aria-label', 'ジャンプ');
    this.jumpBtn.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M12 18V6"/><path d="M6.5 11.5L12 6l5.5 5.5"/></svg>' +
      '<span class="touch-btn-label">JUMP</span>';

    actionsCluster.append(this.dashBtn, this.jumpBtn);
    this.layer.append(this.lookZone, this.joystickZone, actionsCluster);
    container.append(this.layer);

    // Bind handlers
    this.onJoystickDown = (e) => this.handleJoystickDown(e);
    this.onJoystickMove = (e) => this.handleJoystickMove(e);
    this.onJoystickUp = (e) => this.handleJoystickUp(e);
    this.onLookDown = (e) => this.handleLookDown(e);
    this.onLookMove = (e) => this.handleLookMove(e);
    this.onLookUp = (e) => this.handleLookUp(e);
    this.onDashDown = (e) => this.handleDashDown(e);
    this.onDashUp = (e) => this.handleDashUp(e);
    this.onJumpDown = (e) => this.handleJumpDown(e);
    this.onJumpUp = (e) => this.handleJumpUp(e);
    this.onContextMenu = (e) => e.preventDefault();
    this.onWindowBlur = () => this.resetAll();

    // Joystick listeners
    this.joystickZone.addEventListener('pointerdown', this.onJoystickDown);
    this.joystickZone.addEventListener('pointermove', this.onJoystickMove);
    this.joystickZone.addEventListener('pointerup', this.onJoystickUp);
    this.joystickZone.addEventListener('pointercancel', this.onJoystickUp);
    this.joystickZone.addEventListener('lostpointercapture', this.onJoystickUp);

    // Camera look zone listeners
    this.lookZone.addEventListener('pointerdown', this.onLookDown);
    this.lookZone.addEventListener('pointermove', this.onLookMove);
    this.lookZone.addEventListener('pointerup', this.onLookUp);
    this.lookZone.addEventListener('pointercancel', this.onLookUp);
    this.lookZone.addEventListener('lostpointercapture', this.onLookUp);

    // Dash button listeners
    this.dashBtn.addEventListener('pointerdown', this.onDashDown);
    this.dashBtn.addEventListener('pointerup', this.onDashUp);
    this.dashBtn.addEventListener('pointercancel', this.onDashUp);
    this.dashBtn.addEventListener('lostpointercapture', this.onDashUp);

    // Jump button listeners
    this.jumpBtn.addEventListener('pointerdown', this.onJumpDown);
    this.jumpBtn.addEventListener('pointerup', this.onJumpUp);
    this.jumpBtn.addEventListener('pointercancel', this.onJumpUp);
    this.jumpBtn.addEventListener('lostpointercapture', this.onJumpUp);

    this.layer.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('blur', this.onWindowBlur);

    // Auto-show on touch-capable devices (smartphones / tablets such as Xiaomi Pad 7)
    const isTouchCapable =
      'ontouchstart' in window ||
      navigator.maxTouchPoints > 0 ||
      window.matchMedia('(pointer: coarse)').matches;
    this.setVisible(isTouchCapable);
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    this.layer.classList.toggle('is-hidden', !visible);
    if (!visible) {
      this.resetAll();
    }
  }

  public setDimmed(dimmed: boolean): void {
    if (this.dimmed === dimmed) return;
    this.dimmed = dimmed;
    this.layer.classList.toggle('is-dimmed', dimmed);
  }

  public consumeSnapshot(): TouchInputSnapshot {
    const hasActiveTouch =
      this.hadActivitySinceConsume ||
      this.joystickPointerId !== null ||
      this.lookPointerId !== null ||
      this.dashPointerIds.size > 0 ||
      this.jumpPointerIds.size > 0 ||
      this.pendingJumpPress;

    const snapshot: TouchInputSnapshot = {
      moveX: this.moveX,
      moveY: this.moveY,
      lookDeltaX: this.lookDeltaX,
      lookDeltaY: this.lookDeltaY,
      dash: this.dashPointerIds.size > 0,
      jumpHeld: this.jumpPointerIds.size > 0,
      jumpPressed: this.pendingJumpPress,
      hasActiveTouch,
    };

    this.lookDeltaX = 0;
    this.lookDeltaY = 0;
    this.pendingJumpPress = false;
    this.hadActivitySinceConsume = false;
    return snapshot;
  }

  public dispose(): void {
    this.joystickZone.removeEventListener('pointerdown', this.onJoystickDown);
    this.joystickZone.removeEventListener('pointermove', this.onJoystickMove);
    this.joystickZone.removeEventListener('pointerup', this.onJoystickUp);
    this.joystickZone.removeEventListener('pointercancel', this.onJoystickUp);
    this.joystickZone.removeEventListener('lostpointercapture', this.onJoystickUp);

    this.lookZone.removeEventListener('pointerdown', this.onLookDown);
    this.lookZone.removeEventListener('pointermove', this.onLookMove);
    this.lookZone.removeEventListener('pointerup', this.onLookUp);
    this.lookZone.removeEventListener('pointercancel', this.onLookUp);
    this.lookZone.removeEventListener('lostpointercapture', this.onLookUp);

    this.dashBtn.removeEventListener('pointerdown', this.onDashDown);
    this.dashBtn.removeEventListener('pointerup', this.onDashUp);
    this.dashBtn.removeEventListener('pointercancel', this.onDashUp);
    this.dashBtn.removeEventListener('lostpointercapture', this.onDashUp);

    this.jumpBtn.removeEventListener('pointerdown', this.onJumpDown);
    this.jumpBtn.removeEventListener('pointerup', this.onJumpUp);
    this.jumpBtn.removeEventListener('pointercancel', this.onJumpUp);
    this.jumpBtn.removeEventListener('lostpointercapture', this.onJumpUp);

    this.layer.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('blur', this.onWindowBlur);
    this.layer.remove();
  }

  private resetAll(): void {
    this.joystickPointerId = null;
    this.moveX = 0;
    this.moveY = 0;
    this.joystickZone.classList.remove('is-active');
    this.joystickKnob.style.transform = 'translate3d(0px, 0px, 0px)';

    this.lookPointerId = null;
    this.lookDeltaX = 0;
    this.lookDeltaY = 0;

    this.dashPointerIds.clear();
    this.dashBtn.classList.remove('is-active');

    this.jumpPointerIds.clear();
    this.jumpBtn.classList.remove('is-active');
    this.pendingJumpPress = false;
  }

  private handleJoystickDown(e: PointerEvent): void {
    if (this.joystickPointerId !== null) return;
    e.preventDefault();
    e.stopPropagation();

    const rect = this.joystickZone.getBoundingClientRect();
    this.joystickCenterX = rect.left + rect.width * 0.5;
    this.joystickCenterY = rect.top + rect.height * 0.5;
    this.joystickMaxRadius = Math.max(24, rect.width * 0.36);

    this.joystickPointerId = e.pointerId;
    this.hadActivitySinceConsume = true;
    this.joystickZone.classList.add('is-active');

    try {
      this.joystickZone.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture errors
    }

    this.updateJoystickFromClient(e.clientX, e.clientY);
  }

  private handleJoystickMove(e: PointerEvent): void {
    if (e.pointerId !== this.joystickPointerId) return;
    e.preventDefault();
    this.hadActivitySinceConsume = true;
    this.updateJoystickFromClient(e.clientX, e.clientY);
  }

  private handleJoystickUp(e: PointerEvent): void {
    if (e.pointerId !== this.joystickPointerId) return;
    this.joystickPointerId = null;
    this.moveX = 0;
    this.moveY = 0;
    this.joystickZone.classList.remove('is-active');
    this.joystickKnob.style.transform = 'translate3d(0px, 0px, 0px)';
  }

  private updateJoystickFromClient(clientX: number, clientY: number): void {
    const rawDx = clientX - this.joystickCenterX;
    const rawDy = clientY - this.joystickCenterY;
    const distance = Math.hypot(rawDx, rawDy);
    const maxR = this.joystickMaxRadius;

    let clampedX = rawDx;
    let clampedY = rawDy;
    if (distance > maxR && distance > 0) {
      const scale = maxR / distance;
      clampedX = rawDx * scale;
      clampedY = rawDy * scale;
    }

    this.joystickKnob.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 0px)`;

    const normMag = Math.min(1, distance / maxR);
    if (normMag < JOYSTICK_DEADZONE || distance === 0) {
      this.moveX = 0;
      this.moveY = 0;
      return;
    }

    // Rescale smoothly outside deadzone so slow walking feels natural
    const scaledMag = (normMag - JOYSTICK_DEADZONE) / (1 - JOYSTICK_DEADZONE);
    const dirX = rawDx / distance;
    const dirY = rawDy / distance;
    this.moveX = dirX * scaledMag;
    // Invert screen Y so pushing upward produces forward (+1)
    this.moveY = -dirY * scaledMag;
  }

  private handleLookDown(e: PointerEvent): void {
    // Only handle touch / pen here; mouse drag is handled by InputManager on the canvas
    // so desktop pointer dragging is never double-counted.
    if (e.pointerType === 'mouse') return;
    if (this.lookPointerId !== null) return;
    e.preventDefault();

    this.lookPointerId = e.pointerId;
    this.lookLastX = e.clientX;
    this.lookLastY = e.clientY;
    this.hadActivitySinceConsume = true;

    try {
      this.lookZone.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture errors
    }
  }

  private handleLookMove(e: PointerEvent): void {
    if (e.pointerId !== this.lookPointerId) return;
    e.preventDefault();

    this.lookDeltaX += e.clientX - this.lookLastX;
    this.lookDeltaY += e.clientY - this.lookLastY;
    this.lookLastX = e.clientX;
    this.lookLastY = e.clientY;
    this.hadActivitySinceConsume = true;
  }

  private handleLookUp(e: PointerEvent): void {
    if (e.pointerId !== this.lookPointerId) return;
    this.lookPointerId = null;
  }

  private handleDashDown(e: PointerEvent): void {
    e.preventDefault();
    e.stopPropagation();

    this.dashPointerIds.add(e.pointerId);
    this.dashBtn.classList.add('is-active');
    this.hadActivitySinceConsume = true;

    try {
      this.dashBtn.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture errors
    }
  }

  private handleDashUp(e: PointerEvent): void {
    this.dashPointerIds.delete(e.pointerId);
    if (this.dashPointerIds.size === 0) {
      this.dashBtn.classList.remove('is-active');
    }
  }

  private handleJumpDown(e: PointerEvent): void {
    e.preventDefault();
    e.stopPropagation();

    const wasEmpty = this.jumpPointerIds.size === 0;
    this.jumpPointerIds.add(e.pointerId);
    this.jumpBtn.classList.add('is-active');
    this.hadActivitySinceConsume = true;

    if (wasEmpty) {
      this.pendingJumpPress = true;
    }

    try {
      this.jumpBtn.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture errors
    }
  }

  private handleJumpUp(e: PointerEvent): void {
    this.jumpPointerIds.delete(e.pointerId);
    if (this.jumpPointerIds.size === 0) {
      this.jumpBtn.classList.remove('is-active');
    }
  }
}
