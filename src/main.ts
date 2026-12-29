import './style.css';
import * as THREE from 'three';
import { createWorld } from './scene/world';
import { PlayerController } from './core/controller';
import { ThirdPersonCamera } from './core/camera';
import { InputManager, type InputSource } from './core/input';
import { TouchPad } from './ui/touchPad';
import { createWolfModel, type WolfAnimationState } from './scene/wolf';
import { createEnvironmentMap } from './scene/env';
import { loadOmegamonModel } from './scene/omegamon';

type CharacterMode = 'wolf' | 'omegamon';

interface ActiveCharacterRig {
  readonly root: THREE.Group;
  update(dt: number, state: WolfAnimationState): void;
  dispose(): void;
}

interface HudRefs {
  modelTag: HTMLSpanElement;
  speedValue: HTMLSpanElement;
  statePill: HTMLSpanElement;
  sourcePill: HTMLSpanElement;
  modelToggleBtn: HTMLButtonElement;
  modelToggleLabel: HTMLSpanElement;
  touchToggleBtn: HTMLButtonElement;
  helpToggleBtn: HTMLButtonElement;
  fullscreenBtn: HTMLButtonElement;
  helpPanel: HTMLElement;
  loadGlbBtn: HTMLButtonElement;
  glbFileInput: HTMLInputElement;
  glbStatus: HTMLSpanElement;
}

const SOURCE_LABELS: Record<InputSource, string> = {
  keyboard: 'KB',
  touch: 'TOUCH',
  gamepad: 'PAD',
};

const MODEL_LABELS: Record<CharacterMode, string> = {
  wolf: 'WOLF',
  omegamon: 'OMEGAMON',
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
        <span class="hud-step-tag" id="hud-model-tag">WOLF</span>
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
      <button type="button" class="hud-btn" id="btn-toggle-model" title="モデル切替 (M)" aria-label="モデル切替">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M17 2l4 4-4 4"/>
          <path d="M3 11V9a4 4 0 0 1 4-4h14"/>
          <path d="M7 22l-4-4 4-4"/>
          <path d="M21 13v2a4 4 0 0 1-4 4H3"/>
        </svg>
        <span class="hud-btn-label" id="btn-toggle-model-label">Omegamon</span>
      </button>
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
      <dd>WASD / 矢印：移動<br />Shift：ダッシュ<br />Space：ジャンプ<br />M：モデル切替</dd>
      <dt>マウス</dt>
      <dd>左ドラッグ：カメラ回転</dd>
      <dt>タッチ</dt>
      <dd>左下スティック：移動<br />右下ボタン：DASH / JUMP<br />画面右側ドラッグ：カメラ回転</dd>
      <dt>DualSense</dt>
      <dd>左スティック：移動<br />右スティック：カメラ回転<br />×：ジャンプ　R2 / R1：ダッシュ</dd>
    </dl>
    <div class="help-actions">
      <button type="button" class="help-btn" id="btn-load-glb">GLB読込</button>
      <input type="file" id="input-glb-file" accept=".glb,.gltf" hidden />
      <span class="help-status" id="glb-status"></span>
    </div>
    <p class="help-note">四方のゲート（75m先）を目指して草原を駆け回ってみてください。Wolf / Omegamon 切替時に旧モデルの GPU リソースを解放します。</p>
  `;

  container.append(hud, helpPanel);

  return {
    modelTag: hud.querySelector('#hud-model-tag') as HTMLSpanElement,
    speedValue: hud.querySelector('#hud-speed-value') as HTMLSpanElement,
    statePill: hud.querySelector('#hud-state-pill') as HTMLSpanElement,
    sourcePill: hud.querySelector('#hud-source-pill') as HTMLSpanElement,
    modelToggleBtn: hud.querySelector('#btn-toggle-model') as HTMLButtonElement,
    modelToggleLabel: hud.querySelector('#btn-toggle-model-label') as HTMLSpanElement,
    touchToggleBtn: hud.querySelector('#btn-toggle-touch') as HTMLButtonElement,
    helpToggleBtn: hud.querySelector('#btn-toggle-help') as HTMLButtonElement,
    fullscreenBtn: hud.querySelector('#btn-fullscreen') as HTMLButtonElement,
    helpPanel,
    loadGlbBtn: helpPanel.querySelector('#btn-load-glb') as HTMLButtonElement,
    glbFileInput: helpPanel.querySelector('#input-glb-file') as HTMLInputElement,
    glbStatus: helpPanel.querySelector('#glb-status') as HTMLSpanElement,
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

  // Generate shared PMREM environment map once and reuse across all model switches
  const envMap = createEnvironmentMap(renderer);
  scene.environment = envMap.texture;
  scene.environmentIntensity = 0.45;

  const world = createWorld(scene);
  const cameraRig = new ThirdPersonCamera(
    window.innerWidth / Math.max(1, window.innerHeight),
  );
  const player = new PlayerController(scene);
  const touchPad = new TouchPad(app);
  const inputManager = new InputManager(canvas, touchPad);
  const hud = createHud(app);

  // Initial active character rig (Wolf)
  let currentMode: CharacterMode = 'wolf';
  let activeRig: ActiveCharacterRig = createWolfModel();
  player.setModel(activeRig.root);
  player.setShadowShape(0.85, 1.32);
  cameraRig.setPivotOffsetY(1.25);

  let switchToken = 0;

  const syncModelHud = (mode: CharacterMode, loading: boolean): void => {
    hud.modelTag.textContent = MODEL_LABELS[mode];
    hud.modelToggleBtn.disabled = loading;
    hud.loadGlbBtn.disabled = loading;
    hud.modelToggleBtn.classList.toggle('is-active', mode === 'omegamon');
    if (loading) {
      hud.modelToggleLabel.textContent = 'Loading...';
    } else {
      hud.modelToggleLabel.textContent = mode === 'wolf' ? 'Omegamon' : 'Wolf';
    }
  };

  const switchCharacter = async (
    nextMode: CharacterMode,
    options?: { customUrl?: string; label?: string; revokeUrlOnDispose?: boolean },
  ): Promise<void> => {
    const token = ++switchToken;
    syncModelHud(currentMode, true);

    try {
      let nextRig: ActiveCharacterRig;
      if (nextMode === 'wolf') {
        nextRig = createWolfModel();
        hud.glbStatus.textContent = '';
      } else {
        const omegamon = await loadOmegamonModel({
          url: options?.customUrl,
          envMap: envMap.texture,
          revokeUrlOnDispose: options?.revokeUrlOnDispose,
        });
        if (token !== switchToken) {
          omegamon.dispose();
          return;
        }
        nextRig = omegamon;
        hud.glbStatus.textContent =
          `${options?.label ?? 'omegamon.glb'} (bones:${omegamon.stats.capeBoneCount})`;
      }

      if (token !== switchToken) {
        nextRig.dispose();
        return;
      }

      const previousRig = activeRig;
      activeRig = nextRig;
      currentMode = nextMode;

      player.setModel(activeRig.root);
      if (nextMode === 'wolf') {
        player.setShadowShape(0.85, 1.32);
        cameraRig.setPivotOffsetY(1.25);
      } else {
        player.setShadowShape(1.05, 1.05);
        cameraRig.setPivotOffsetY(1.45);
      }

      // Immediately release GPU resources of the outgoing model
      previousRig.dispose();
      syncModelHud(currentMode, false);
    } catch (err) {
      if (token !== switchToken) return;
      const msg = err instanceof Error ? err.message : '読込エラー';
      hud.glbStatus.textContent = `GLB読込失敗: ${msg}`;
      console.error('Failed to switch character model:', err);
      syncModelHud(currentMode, false);
    }
  };

  syncModelHud(currentMode, false);

  // Sync initial Touch button state
  hud.touchToggleBtn.classList.toggle('is-active', touchPad.isVisible());

  hud.modelToggleBtn.addEventListener('click', () => {
    if (hud.modelToggleBtn.disabled) return;
    void switchCharacter(currentMode === 'wolf' ? 'omegamon' : 'wolf');
  });

  hud.loadGlbBtn.addEventListener('click', () => {
    if (hud.loadGlbBtn.disabled) return;
    hud.glbFileInput.click();
  });

  hud.glbFileInput.addEventListener('change', () => {
    const file = hud.glbFileInput.files?.[0];
    hud.glbFileInput.value = '';
    if (!file) return;
    const blobUrl = URL.createObjectURL(file);
    void switchCharacter('omegamon', {
      customUrl: blobUrl,
      label: file.name,
      revokeUrlOnDispose: true,
    });
  });

  const onModelHotkey = (e: KeyboardEvent): void => {
    if (e.code === 'KeyM' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (hud.modelToggleBtn.disabled) return;
      void switchCharacter(currentMode === 'wolf' ? 'omegamon' : 'wolf');
    }
  };
  window.addEventListener('keydown', onModelHotkey);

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
    activeRig.update(dt, {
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
    switchToken += 1;
    window.removeEventListener('keydown', onModelHotkey);
    window.removeEventListener('resize', handleResize);
    window.visualViewport?.removeEventListener('resize', handleResize);
    screen.orientation?.removeEventListener('change', handleResize);
    inputManager.dispose();
    touchPad.dispose();
    activeRig.dispose();
    player.dispose();
    world.dispose();
    scene.environment = null;
    envMap.dispose();
    renderer.dispose();
  };

  window.addEventListener('pagehide', cleanup, { once: true });
}

bootstrap();
