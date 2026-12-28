import './style.css';
import * as THREE from 'three';
import { createWorld } from './scene/world';
import { PlayerController } from './core/controller';
import { ThirdPersonCamera } from './core/camera';
import { InputManager, type InputSource } from './core/input';
import { TouchPad } from './ui/touchPad';
import { createWolfModel } from './scene/wolf';

interface HudRefs {
  speedValue: HTMLSpanElement;
  statePill: HTMLSpanElement;
  sourcePill: HTMLSpanElement;
  touchToggleBtn: HTMLButtonElement;
  helpToggleBtn: HTMLButtonElement;
  fullscreenBtn: HTMLButtonElement;
  helpPanel: HTMLElement;
}

const SOURCE_LABELS: Record<InputSource, string> = {
  keyboard: 'KB',
  touch: 'TOUCH',
  gamepad: 'PAD',
};

function renderWebglFallback(container: HTMLElement, errorMessage: string): void {
  const fallback = document.createElement('div');
  fallback.className = 'webgl-fallback';
  fallback.innerHTML = `
    <div class="webgl-fallback-card">
      <h2>WebGL を初期化できませんでした</h2>
      <p>お使いのブラウザまたは端末で WebGL が有効になっているかご確認ください。<br />${errorMessage}</p>
    </div>
  `;
  container.append(fallback);
}

function createHud(container: HTMLElement): HudRefs {
  const hud = document.createElement('header');
  hud.className = 'hud';
  hud.innerHTML = `
    <div class="hud-brand">
      <div class="hud-title-row">
        <h1 class="hud-title">GaleFang</h1>
        <span class="hud-step-tag">STEP 2</span>
      </div>
      <div class="hud-telemetry" aria-live="polite">
        <span class="hud-speed">
          <span class="hud-speed-value" id="hud-speed-value">0.0</span>
          <span class="hud-speed-unit">m/s</span>
        </span>
        <span class="hud-divider" aria-hidden="true"></span>
        <span class="hud-pill" id="hud-state-pill">IDLE</span>
        <span class="hud-pill" id="hud-source-pill">KB</span>
      </div>
    </div>
    <nav class="hud-actions" aria-label="表示設定">
      <button type="button" class="hud-btn" id="btn-toggle-touch" title="タッチ操作UIの表示切替" aria-label="タッチ操作UIの表示切替">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="6" width="18" height="12" rx="4"/>
          <path d="M8 12h4M10 10v4"/>
          <circle cx="16.5" cy="11" r="1"/>
          <circle cx="14.5" cy="13.5" r="1"/>
        </svg>
        <span class="hud-btn-label">Touch</span>
      </button>
      <button type="button" class="hud-btn" id="btn-toggle-help" title="操作ガイド" aria-label="操作ガイド" aria-expanded="false">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9"/>
          <path d="M9.5 9.5a2.5 2.5 0 0 1 4.9.8c0 1.6-2.4 2-2.4 3.4"/>
          <circle cx="12" cy="17" r="0.6" fill="currentColor"/>
        </svg>
      </button>
      <button type="button" class="hud-btn" id="btn-fullscreen" title="全画面表示" aria-label="全画面表示">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>
        </svg>
      </button>
    </nav>
  `;

  const helpPanel = document.createElement('aside');
  helpPanel.id = 'help-panel';
  helpPanel.className = 'help-panel is-hidden';
  helpPanel.setAttribute('aria-label', '操作方法');
  helpPanel.innerHTML = `
    <h2 class="help-title">操作ガイド</h2>
    <dl class="help-grid">
      <dt>キーボード</dt>
      <dd>WASD / 矢印：移動<br />Shift：ダッシュ<br />Space：ジャンプ</dd>
      <dt>マウス</dt>
      <dd>左ドラッグ：カメラ回転</dd>
      <dt>タッチ</dt>
      <dd>左下スティック：移動<br />右下ボタン：DASH / JUMP<br />画面右側ドラッグ：カメラ回転</dd>
      <dt>DualSense</dt>
      <dd>左スティック：移動<br />右スティック：カメラ回転<br />×：ジャンプ　R2 / R1：ダッシュ</dd>
    </dl>
    <p class="help-note">四方のゲート（75m先）を目指して草原を駆け回ってみてください。</p>
  `;

  container.append(hud, helpPanel);

  return {
    speedValue: hud.querySelector('#hud-speed-value') as HTMLSpanElement,
    statePill: hud.querySelector('#hud-state-pill') as HTMLSpanElement,
    sourcePill: hud.querySelector('#hud-source-pill') as HTMLSpanElement,
    touchToggleBtn: hud.querySelector('#btn-toggle-touch') as HTMLButtonElement,
    helpToggleBtn: hud.querySelector('#btn-toggle-help') as HTMLButtonElement,
    fullscreenBtn: hud.querySelector('#btn-fullscreen') as HTMLButtonElement,
    helpPanel,
  };
}

function bootstrap(): void {
  const app = document.getElementById('app');
  if (!app) {
    throw new Error('#app root container not found.');
  }

  const canvas = document.createElement('canvas');
  canvas.id = 'game-canvas';
  canvas.className = 'game-canvas';
  app.append(canvas);

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
  } catch (err) {
    canvas.remove();
    const message = err instanceof Error ? err.message : '';
    renderWebglFallback(app, message);
    return;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  const world = createWorld(scene);
  const cameraRig = new ThirdPersonCamera(
    window.innerWidth / Math.max(1, window.innerHeight),
  );
  const player = new PlayerController(scene);
  const wolf = createWolfModel();
  player.setModel(wolf.root);
  const touchPad = new TouchPad(app);
  const inputManager = new InputManager(canvas, touchPad);
  const hud = createHud(app);

  // Sync initial Touch button state
  hud.touchToggleBtn.classList.toggle('is-active', touchPad.isVisible());

  hud.touchToggleBtn.addEventListener('click', () => {
    const nextVisible = !touchPad.isVisible();
    touchPad.setVisible(nextVisible);
    inputManager.setManualTouchHidden(!nextVisible);
    hud.touchToggleBtn.classList.toggle('is-active', nextVisible);
  });

  hud.helpToggleBtn.addEventListener('click', () => {
    const isHidden = hud.helpPanel.classList.toggle('is-hidden');
    hud.helpToggleBtn.classList.toggle('is-active', !isHidden);
    hud.helpToggleBtn.setAttribute('aria-expanded', String(!isHidden));
  });

  if (!document.fullscreenEnabled) {
    hud.fullscreenBtn.style.display = 'none';
  } else {
    hud.fullscreenBtn.addEventListener('click', async () => {
      try {
        if (!document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
        } else {
          await document.exitFullscreen();
        }
      } catch {
        // Ignore fullscreen permission rejections
      }
    });
  }

  // Responsive viewport / orientation handler (handles mobile URL bar collapse & rotation)
  const handleResize = (): void => {
    const width = window.visualViewport?.width ?? window.innerWidth;
    const height = window.visualViewport?.height ?? window.innerHeight;
    const safeW = Math.max(1, Math.round(width));
    const safeH = Math.max(1, Math.round(height));
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(safeW, safeH, false);
    cameraRig.resize(safeW, safeH);
  };

  window.addEventListener('resize', handleResize);
  window.visualViewport?.addEventListener('resize', handleResize);
  screen.orientation?.addEventListener('change', handleResize);

  // Cached HUD strings to avoid unnecessary DOM mutations each frame
  let lastSpeedText = '';
  let lastStateText = '';
  let lastSourceText = '';
  let lastGamepadConnected = false;

  // Main game loop
  let lastTime = performance.now();
  let rafId = 0;

  const animate = (now: number): void => {
    rafId = requestAnimationFrame(animate);
    const dt = Math.min(Math.max((now - lastTime) / 1000, 0), 0.05);
    lastTime = now;

    const input = inputManager.update(dt);
    cameraRig.applyLook(input.lookX, input.lookY);
    player.update(dt, input, cameraRig.getYaw());
    wolf.update(dt, {
      speed: player.speed,
      verticalVelocity: player.verticalVelocity,
      isGrounded: player.isGrounded,
      isDashing: player.isDashing,
      turnFactor: player.turnFactor,
    });
    cameraRig.update(dt, player.position, player.isDashing, input);
    world.update(dt, player.position);

    renderer.render(scene, cameraRig.camera);

    // Dim touch overlay gently while a DualSense / gamepad is actively driving
    touchPad.setDimmed(input.activeSource === 'gamepad');
    hud.touchToggleBtn.classList.toggle('is-active', touchPad.isVisible());

    // Update minimal telemetry HUD only when values change
    const speedText = player.speed.toFixed(1);
    if (speedText !== lastSpeedText) {
      hud.speedValue.textContent = speedText;
      lastSpeedText = speedText;
    }

    let stateText = 'IDLE';
    if (!player.isGrounded) {
      stateText = 'JUMP';
    } else if (player.isDashing && player.speed > 1) {
      stateText = 'DASH';
    } else if (player.speed > 0.35) {
      stateText = 'RUN';
    }
    if (stateText !== lastStateText) {
      hud.statePill.textContent = stateText;
      hud.statePill.classList.toggle('is-dash', stateText === 'DASH');
      hud.statePill.classList.toggle('is-air', stateText === 'JUMP');
      lastStateText = stateText;
    }

    const sourceText = SOURCE_LABELS[input.activeSource];
    const hasGamepad = input.gamepadName !== null;
    if (sourceText !== lastSourceText || hasGamepad !== lastGamepadConnected) {
      hud.sourcePill.textContent = hasGamepad && input.activeSource !== 'gamepad'
        ? `${sourceText} · PAD`
        : sourceText;
      lastSourceText = sourceText;
      lastGamepadConnected = hasGamepad;
    }
  };

  rafId = requestAnimationFrame(animate);

  // Clean shutdown on page unload / HMR
  const cleanup = (): void => {
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', handleResize);
    window.visualViewport?.removeEventListener('resize', handleResize);
    screen.orientation?.removeEventListener('change', handleResize);
    inputManager.dispose();
    touchPad.dispose();
    wolf.dispose();
    player.dispose();
    world.dispose();
    renderer.dispose();
  };

  window.addEventListener('pagehide', cleanup, { once: true });
}

bootstrap();
