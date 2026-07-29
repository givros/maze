import * as THREE from 'three';

/**
 * The input state consumed by one simulation frame. The same object is reused
 * by {@link InputController}; read it during the current frame rather than
 * retaining it.
 */
export interface InputSnapshot {
  /** Horizontal intent: -1 is left, +1 is right. */
  moveX: number;
  /** Longitudinal intent: -1 is backward, +1 is forward. */
  moveForward: number;
  sprint: boolean;
  crouch: boolean;
  mapPressed: boolean;
  flagPressed: boolean;
  flagHeld: boolean;
  flagReleased: boolean;
  flagHoldSeconds: number;
  pausePressed: boolean;
  pointerLocked: boolean;
  /** Accumulated mouse movement since the previous snapshot, in CSS pixels. */
  lookDeltaX: number;
  /** Accumulated mouse movement since the previous snapshot, in CSS pixels. */
  lookDeltaY: number;
}

const GAME_KEYS = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowLeft',
  'ArrowDown',
  'ArrowRight',
  'ShiftLeft',
  'ShiftRight',
  'KeyC',
  'KeyE',
  'KeyF',
]);

/**
 * Desktop input collector for the first-person game. It owns no gameplay
 * state: key and pointer events are converted into frame-sized intents by
 * {@link snapshot}.
 */
export class InputController {
  private readonly keys = new Set<string>();
  private readonly movement = new THREE.Vector2();
  private readonly frame: InputSnapshot = {
    moveX: 0,
    moveForward: 0,
    sprint: false,
    crouch: false,
    mapPressed: false,
    flagPressed: false,
    flagHeld: false,
    flagReleased: false,
    flagHoldSeconds: 0,
    pausePressed: false,
    pointerLocked: false,
    lookDeltaX: 0,
    lookDeltaY: 0,
  };

  private enabled = true;
  private disposed = false;
  private wasPointerLocked = false;
  private pointerLocked = false;
  private fallbackMouseLook = false;
  private lookDeltaX = 0;
  private lookDeltaY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private hasPointerSample = false;
  private mapPressedPending = false;
  private flagPressedPending = false;
  private flagReleasedPending = false;
  private pausePressedPending = false;
  private flagDown = false;
  private flagHoldSeconds = 0;

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.code === 'Escape') {
      if (!event.repeat) this.pausePressedPending = true;
      return;
    }

    if (!this.enabled || !GAME_KEYS.has(event.code)) return;
    if (this.pointerLocked) event.preventDefault();

    const wasDown = this.keys.has(event.code);
    this.keys.add(event.code);
    if (wasDown || event.repeat) return;

    if (event.code === 'KeyE') this.mapPressedPending = true;
    if (event.code === 'KeyF') {
      this.flagDown = true;
      this.flagHoldSeconds = 0;
      this.flagPressedPending = true;
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    const wasDown = this.keys.delete(event.code);
    if (event.code === 'KeyF' && (this.flagDown || wasDown)) {
      this.flagDown = false;
      this.flagReleasedPending = true;
    }
  };

  private readonly onMouseMove = (event: MouseEvent): void => {
    if (!this.enabled) return;

    if (this.pointerLocked) {
      this.lookDeltaX += event.movementX;
      this.lookDeltaY += event.movementY;
      return;
    }

    // HUD prompts and the physical map can sit above the renderer canvas.
    // Once fallback look is active, treat movement anywhere inside the game
    // document as camera input so those non-interactive layers cannot block it.
    if (this.fallbackMouseLook) {
      const clientDeltaX = this.hasPointerSample ? event.clientX - this.lastPointerX : 0;
      const clientDeltaY = this.hasPointerSample ? event.clientY - this.lastPointerY : 0;
      this.lookDeltaX += event.movementX || clientDeltaX;
      this.lookDeltaY += event.movementY || clientDeltaY;
    }

    this.lastPointerX = event.clientX;
    this.lastPointerY = event.clientY;
    this.hasPointerSample = true;
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (!this.enabled || event.button !== 0 || this.pointerLocked) return;
    this.fallbackMouseLook = true;
    this.lockElement.focus();
    void this.requestPointerLock();
  };

  private readonly onPointerLockChange = (): void => {
    this.pointerLocked = document.pointerLockElement === this.lockElement;
    if (this.pointerLocked) this.fallbackMouseLook = false;

    // Escape normally removes pointer lock before its key event reaches the
    // page. Treat an unexpected lock loss as the same pause intent.
    if (this.wasPointerLocked && !this.pointerLocked && !this.disposed) {
      this.pausePressedPending = true;
      this.clearHeldState();
    }
    this.wasPointerLocked = this.pointerLocked;
  };

  private readonly onBlur = (): void => {
    this.clearHeldState();
  };

  private readonly onVisibilityChange = (): void => {
    if (document.visibilityState !== 'visible') this.clearHeldState();
  };

  private readonly onLegacySprintDown = (event: PointerEvent): void => {
    event.preventDefault();
    if (this.enabled) this.keys.add('ShiftLeft');
  };

  private readonly onLegacySprintUp = (event: PointerEvent): void => {
    event.preventDefault();
    this.keys.delete('ShiftLeft');
  };

  /**
   * @param lockElement Element that receives click-to-lock behavior. In the
   * game this should be the renderer canvas.
   * @param legacyKnob Retained only so the previous scaffold can compile.
   * @param legacySprintButton Retained as a sprint input during migration.
   */
  constructor(
    private readonly lockElement: HTMLElement,
    _legacyKnob?: HTMLElement,
    private readonly legacySprintButton?: HTMLElement,
  ) {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    document.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    this.lockElement.addEventListener('pointerdown', this.onPointerDown);
    this.legacySprintButton?.addEventListener('pointerdown', this.onLegacySprintDown);
    this.legacySprintButton?.addEventListener('pointerup', this.onLegacySprintUp);
    this.legacySprintButton?.addEventListener('pointercancel', this.onLegacySprintUp);
    this.legacySprintButton?.addEventListener('pointerleave', this.onLegacySprintUp);
    this.onPointerLockChange();
  }

  /**
   * Samples held controls and consumes edge-triggered controls and accumulated
   * pointer movement. Call exactly once per animation/simulation frame.
   */
  snapshot(deltaSeconds = 0): Readonly<InputSnapshot> {
    const safeDelta = Number.isFinite(deltaSeconds)
      ? THREE.MathUtils.clamp(deltaSeconds, 0, 0.1)
      : 0;
    if (this.flagDown && this.enabled) this.flagHoldSeconds += safeDelta;

    let moveX = 0;
    let moveForward = 0;
    if (this.enabled) {
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveX -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveX += 1;
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveForward += 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveForward -= 1;
    }

    this.movement.set(moveX, moveForward);
    if (this.movement.lengthSq() > 1) this.movement.normalize();

    this.frame.moveX = this.movement.x;
    this.frame.moveForward = this.movement.y;
    this.frame.sprint = this.enabled
      && (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'));
    this.frame.crouch = this.enabled && this.keys.has('KeyC');
    this.frame.mapPressed = this.enabled && this.mapPressedPending;
    this.frame.flagPressed = this.enabled && this.flagPressedPending;
    this.frame.flagHeld = this.enabled && this.flagDown;
    this.frame.flagReleased = this.flagReleasedPending;
    this.frame.flagHoldSeconds = this.flagDown || this.flagReleasedPending
      ? this.flagHoldSeconds
      : 0;
    this.frame.pausePressed = this.pausePressedPending;
    this.frame.pointerLocked = this.pointerLocked;
    this.frame.lookDeltaX = this.enabled ? this.lookDeltaX : 0;
    this.frame.lookDeltaY = this.enabled ? this.lookDeltaY : 0;

    this.mapPressedPending = false;
    this.flagPressedPending = false;
    this.flagReleasedPending = false;
    this.pausePressedPending = false;
    this.lookDeltaX = 0;
    this.lookDeltaY = 0;
    if (!this.flagDown) this.flagHoldSeconds = 0;
    return this.frame;
  }

  /** Requests pointer lock. It is safe to call this from a Start button. */
  async requestPointerLock(): Promise<boolean> {
    if (!this.enabled || this.disposed) return false;
    if (this.pointerLocked) return true;
    try {
      const request = this.lockElement.requestPointerLock();
      if (request) await request;
    } catch {
      // Embedded browsers can deny pointer lock. Canvas-relative mouse motion
      // remains available so the game is still fully controllable.
    }
    this.pointerLocked = document.pointerLockElement === this.lockElement;
    this.fallbackMouseLook = !this.pointerLocked;
    return this.pointerLocked;
  }

  exitPointerLock(): void {
    this.fallbackMouseLook = false;
    if (document.pointerLockElement === this.lockElement) document.exitPointerLock();
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) {
      this.clearHeldState();
      this.lookDeltaX = 0;
      this.lookDeltaY = 0;
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  /** True when either native pointer lock or canvas-relative fallback look works. */
  isMouseLookActive(): boolean {
    return this.pointerLocked || this.fallbackMouseLook;
  }

  /** Drops pending one-frame actions without changing held movement keys. */
  clearTransient(): void {
    this.mapPressedPending = false;
    this.flagPressedPending = false;
    this.flagReleasedPending = false;
    this.pausePressedPending = false;
    this.lookDeltaX = 0;
    this.lookDeltaY = 0;
  }

  /** Compatibility helper for the original scaffold. W maps to -Y. */
  readMovement(target: THREE.Vector2): THREE.Vector2 {
    let x = 0;
    let y = 0;
    if (this.enabled) {
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) x -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) x += 1;
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) y -= 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) y += 1;
    }
    target.set(x, y);
    if (target.lengthSq() > 1) target.normalize();
    return target;
  }

  /** Compatibility alias for the original scaffold. */
  isDashHeld(): boolean {
    return this.enabled
      && (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    document.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.lockElement.removeEventListener('pointerdown', this.onPointerDown);
    this.legacySprintButton?.removeEventListener('pointerdown', this.onLegacySprintDown);
    this.legacySprintButton?.removeEventListener('pointerup', this.onLegacySprintUp);
    this.legacySprintButton?.removeEventListener('pointercancel', this.onLegacySprintUp);
    this.legacySprintButton?.removeEventListener('pointerleave', this.onLegacySprintUp);
    this.clearHeldState();
    this.clearTransient();
    this.exitPointerLock();
  }

  private clearHeldState(): void {
    this.keys.clear();
    if (this.flagDown) this.flagReleasedPending = true;
    this.flagDown = false;
  }
}
